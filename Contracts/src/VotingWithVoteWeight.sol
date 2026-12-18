// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {VoteWeight} from "./VoteWeight.sol";

/// @dev Minimal checkpoint-capable token interface used to resolve historical
///      balances when a VoteWeight snapshot is unavailable.
interface ICheckpointToken {
    function getPriorBalance(address account, uint256 blockNumber) external view returns (uint256);
}

/// @title VotingWithVoteWeight
/// @notice Enhanced voting contract that integrates with VoteWeight system
/// @dev Extends the original Voting contract with VoteWeight integration for advanced weight tracking
contract VotingWithVoteWeight is Ownable, ReentrancyGuard {
    // ── Errors ─────────────────────────────────────────────────────────────────
    error ZeroAddress();
    error ProposalNotActive();
    error AlreadyVoted();
    error VotingEnded();
    error VotingNotEnded();
    error InvalidProposal();
    error SelfDelegation();
    error DelegationLoop();
    error ZeroVotingPower();

    // ── Types ──────────────────────────────────────────────────────────────────

    enum VoteChoice {
        NONE,
        FOR,
        AGAINST,
        ABSTAIN
    }

    struct Proposal {
        uint256 id;
        string description;
        uint256 startTime;
        uint256 endTime;
        uint256 snapshotId; // VoteWeight snapshot for this proposal
        uint256 snapshotBlock; // Token checkpoint block for this proposal
        uint256 forVotes;
        uint256 againstVotes;
        uint256 abstainVotes;
        bool active;
    }

    struct VoteRecord {
        VoteChoice choice;
        uint256 weight;
    }

    // ── Events ─────────────────────────────────────────────────────────────────
    event ProposalCreated(
        uint256 indexed proposalId, string description, uint256 startTime, uint256 endTime, uint256 snapshotId
    );
    event VoteCast(uint256 indexed proposalId, address indexed voter, VoteChoice choice, uint256 weight);
    event DelegateChanged(address indexed delegator, address indexed fromDelegate, address indexed toDelegate);
    event ProposalClosed(uint256 indexed proposalId);
    event VoteWeightUpdated(address indexed newVoteWeight);

    // ── State ──────────────────────────────────────────────────────────────────

    /// @notice The governance token used to calculate voting power
    IERC20 public immutable governanceToken;

    /// @notice The VoteWeight contract for advanced weight tracking
    VoteWeight public voteWeight;

    uint256 public proposalCount;

    /// @notice proposalId => Proposal
    mapping(uint256 => Proposal) public proposals;

    /// @notice proposalId => voter => VoteRecord
    mapping(uint256 => mapping(address => VoteRecord)) public votes;

    // ── Constructor ────────────────────────────────────────────────────────────

    /// @param _governanceToken Address of the governance token
    /// @param _voteWeight Address of the VoteWeight contract
    constructor(address _governanceToken, address _voteWeight) Ownable(msg.sender) {
        if (_governanceToken == address(0)) revert ZeroAddress();
        if (_voteWeight == address(0)) revert ZeroAddress();

        governanceToken = IERC20(_governanceToken);
        voteWeight = VoteWeight(_voteWeight);
    }

    // ── Proposal management ────────────────────────────────────────────────────

    /// @notice Create a new voting proposal with automatic snapshot
    /// @param description  Human-readable description of the proposal
    /// @param duration     Voting period in seconds
    /// @return proposalId  The new proposal's ID
    /// @dev Access: Caller must be the contract owner.
    function createProposal(string calldata description, uint256 duration)
        external
        onlyOwner
        returns (uint256 proposalId)
    {
        // Update weights for all tracked accounts before snapshot
        // `syncWeight` is a no-op for accounts already in sync, so this no longer
        // needs a `try/catch {}` around it. That catch was there to absorb
        // `NoWeightChange`, but it also silently swallowed real failures.
        address[] memory trackedAccounts = voteWeight.getTrackedAccounts();
        for (uint256 i = 0; i < trackedAccounts.length; i++) {
            voteWeight.syncWeight(trackedAccounts[i]);
        }

        // Create snapshot for this proposal
        uint256 snapshotId = voteWeight.createSnapshot();

        proposalId = ++proposalCount;
        proposals[proposalId] = Proposal({
            id: proposalId,
            description: description,
            startTime: block.timestamp,
            endTime: block.timestamp + duration,
            snapshotId: snapshotId,
            snapshotBlock: block.number,
            forVotes: 0,
            againstVotes: 0,
            abstainVotes: 0,
            active: true
        });

        emit ProposalCreated(proposalId, description, block.timestamp, block.timestamp + duration, snapshotId);
    }

    /// @notice Close a proposal after voting ends
    /// @param proposalId Identifier of the governance proposal.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `InvalidProposal` if `!p.active` is true. `VotingNotEnded` if `block.timestamp
    ///     < p.endTime` is true.
    function closeProposal(uint256 proposalId) external onlyOwner {
        Proposal storage p = proposals[proposalId];
        if (!p.active) revert InvalidProposal();
        // Voting windows are measured in days, so the ~12s a validator can shift
        // `block.timestamp` by cannot change the outcome of this comparison.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < p.endTime) revert VotingNotEnded();
        p.active = false;
        emit ProposalClosed(proposalId);
    }

    // ── Voting ─────────────────────────────────────────────────────────────────

    /// @notice Cast a vote on a proposal using snapshot weight
    /// @param proposalId  The proposal to vote on
    /// @param choice      FOR, AGAINST, or ABSTAIN
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ProposalNotActive` if `!p.active` is true. `VotingEnded` if `block.timestamp >
    ///     p.endTime` is true. `AlreadyVoted` if `votes[proposalId][msg.sender].choice !=
    ///     VoteChoice.NONE` is true. `ZeroVotingPower` if `weight == 0` is true.
    function castVote(uint256 proposalId, VoteChoice choice) external nonReentrant {
        Proposal storage p = proposals[proposalId];
        if (!p.active) revert ProposalNotActive();
        // Same bounded-drift argument as `closeProposal`: a multi-day window is
        // not meaningfully movable by validator timestamp manipulation.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > p.endTime) revert VotingEnded();
        if (votes[proposalId][msg.sender].choice != VoteChoice.NONE) revert AlreadyVoted();

        // Get weight from snapshot (prevents vote buying after proposal creation).
        // Uses the O(1) maintained aggregate / snapshot lookup so high-fan-in
        // delegates can vote within gas limits.
        uint256 weight = _votingPowerAtSnapshot(p.snapshotId, p.snapshotBlock, msg.sender);
        if (weight == 0) revert ZeroVotingPower();

        votes[proposalId][msg.sender] = VoteRecord({choice: choice, weight: weight});

        if (choice == VoteChoice.FOR) {
            p.forVotes += weight;
        } else if (choice == VoteChoice.AGAINST) {
            p.againstVotes += weight;
        } else {
            p.abstainVotes += weight;
        }

        emit VoteCast(proposalId, msg.sender, choice, weight);
    }

    // ── Delegation ─────────────────────────────────────────────────────────────

    /// @notice Delegate your voting power through VoteWeight system
    /// @param delegatee  Address to delegate to
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `SelfDelegation` if `delegatee == msg.sender` is true. `ZeroAddress` if
    ///     `delegatee == address(0)` is true.
    function delegate(address delegatee) external {
        if (delegatee == msg.sender) revert SelfDelegation();
        if (delegatee == address(0)) revert ZeroAddress();

        // Update weights before delegation. These use `syncWeight`, not
        // `updateWeight`: an account whose balance has not moved since its last
        // sync is the common case, and `updateWeight` would revert on it —
        // which made delegation fail for exactly the accounts most likely to
        // delegate.
        voteWeight.syncWeight(msg.sender);
        voteWeight.syncWeight(delegatee);

        // Get old delegatee
        address oldDelegatee = voteWeight.getDelegatee(msg.sender);

        // Delegate through VoteWeight on the caller's behalf. `delegate()` would
        // key off msg.sender — this contract — and move its own weight instead.
        voteWeight.delegateFor(msg.sender, delegatee);

        emit DelegateChanged(msg.sender, oldDelegatee, delegatee);
    }

    /// @notice Remove delegation through VoteWeight system
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ZeroAddress` if `oldDelegatee == address(0)` is true.
    function undelegate() external {
        address oldDelegatee = voteWeight.getDelegatee(msg.sender);
        if (oldDelegatee == address(0)) revert ZeroAddress();

        voteWeight.undelegateFor(msg.sender);

        emit DelegateChanged(msg.sender, oldDelegatee, address(0));
    }

    // ── Queries ────────────────────────────────────────────────────────────────

    /// @notice Returns the current voting power of an address
    /// @param account Address to query
    /// @return uint256 Current voting power
    /// @dev Access: No caller-specific access restriction is imposed.
    function getVotingPower(address account) public view returns (uint256) {
        // Routed through VoteWeight's O(1) maintained aggregates; no per-delegator iteration.
        return voteWeight.getVotingWeight(account);
    }

    /// @notice Returns the voting power at a specific proposal's snapshot
    /// @param proposalId Proposal ID
    /// @param account Address to query
    /// @return uint256 Voting power at proposal snapshot
    /// @dev Access: No caller-specific access restriction is imposed.
    function getVotingPowerAtProposal(uint256 proposalId, address account) external view returns (uint256) {
        Proposal storage p = proposals[proposalId];
        return _votingPowerAtSnapshot(p.snapshotId, p.snapshotBlock, account);
    }

    /// @dev Resolves voting power at a proposal snapshot using the O(1) VoteWeight
    ///      snapshot lookup, falling back to the token's checkpointed balance at the
    ///      proposal's snapshot block when the VoteWeight snapshot is unavailable.
    function _votingPowerAtSnapshot(uint256 snapshotId, uint256 snapshotBlock, address account)
        internal
        view
        returns (uint256)
    {
        uint256 weight = voteWeight.getWeightAtSnapshot(snapshotId, account);
        if (weight != 0) return weight;

        // Fallback: checkpoint-consistent token balance at the proposal snapshot block.
        try ICheckpointToken(address(governanceToken)).getPriorBalance(account, snapshotBlock) returns (
            uint256 priorBalance
        ) {
            return priorBalance;
        } catch {
            return 0;
        }
    }

    /// @notice Returns the vote record of a voter for a proposal
    /// @param proposalId Identifier of the governance proposal.
    /// @param voter Address associated with voter.
    /// @return Vote returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getVote(uint256 proposalId, address voter) external view returns (VoteRecord memory) {
        return votes[proposalId][voter];
    }

    /// @notice Returns the current tally for a proposal
    /// @param proposalId Identifier of the governance proposal.
    /// @return forVotes for votes produced by the operation.
    /// @return againstVotes against votes produced by the operation.
    /// @return abstainVotes abstain votes produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getResults(uint256 proposalId)
        external
        view
        returns (uint256 forVotes, uint256 againstVotes, uint256 abstainVotes)
    {
        Proposal storage p = proposals[proposalId];
        return (p.forVotes, p.againstVotes, p.abstainVotes);
    }

    /// @notice Returns full proposal data
    /// @param proposalId Identifier of the governance proposal.
    /// @return Metadata for the proposal.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposal(uint256 proposalId) external view returns (Proposal memory) {
        return proposals[proposalId];
    }

    /// @notice Returns detailed weight breakdown for an account
    /// @param account Account address affected by this operation.
    /// @return base base produced by the operation.
    /// @return received received produced by the operation.
    /// @return given given produced by the operation.
    /// @return total total produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getWeightBreakdown(address account)
        external
        view
        returns (uint256 base, uint256 received, uint256 given, uint256 total)
    {
        return voteWeight.getWeightBreakdown(account);
    }

    /// @notice Returns delegation info for an account
    /// @param account Account address affected by this operation.
    /// @return DelegationInfo delegation info produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getDelegationInfo(address account) external view returns (VoteWeight.DelegationInfo memory) {
        return voteWeight.getDelegationInfo(account);
    }

    /// @notice Returns all delegators for a delegatee
    /// @param delegatee Address associated with delegatee.
    /// @return Delegators returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getDelegators(address delegatee) external view returns (address[] memory) {
        return voteWeight.getDelegators(delegatee);
    }

    /// @notice Returns a bounded page of delegators for a delegatee
    /// @param delegatee Address associated with delegatee.
    /// @param offset Starting index into the delegator set.
    /// @param limit Maximum number of delegators to return.
    /// @return page Bounded slice of delegators.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getDelegatorsPaginated(address delegatee, uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory page)
    {
        address[] memory all = voteWeight.getDelegators(delegatee);
        if (offset >= all.length || limit == 0) return new address[](0);

        uint256 remaining = all.length - offset;
        uint256 count = remaining < limit ? remaining : limit;
        page = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            page[i] = all[offset + i];
        }
    }

    /// @notice Returns weight change history for an account
    /// @param account Account address affected by this operation.
    /// @return WeightChange weight change produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getWeightChangeHistory(address account) external view returns (VoteWeight.WeightChange[] memory) {
        return voteWeight.getWeightChangeHistory(account);
    }

    /// @notice Check if an account has delegated
    /// @param account Account address affected by this operation.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function hasDelegated(address account) external view returns (bool) {
        return voteWeight.hasDelegated(account);
    }

    /// @notice Get the delegatee for an account
    /// @param account Account address affected by this operation.
    /// @return Delegatee returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getDelegatee(address account) external view returns (address) {
        return voteWeight.getDelegatee(account);
    }

    // ── Admin ──────────────────────────────────────────────────────────────────

    /// @notice Update the VoteWeight contract address (owner only)
    /// @param newVoteWeight Address of new VoteWeight contract
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroAddress` if `newVoteWeight == address(0)` is true.
    function setVoteWeight(address newVoteWeight) external onlyOwner {
        if (newVoteWeight == address(0)) revert ZeroAddress();
        voteWeight = VoteWeight(newVoteWeight);
        emit VoteWeightUpdated(newVoteWeight);
    }

    /// @notice Batch update weights for multiple accounts
    /// @param accounts Array of accounts to update
    /// @dev Access: No caller-specific access restriction is imposed.
    function batchUpdateWeights(address[] calldata accounts) external {
        voteWeight.batchUpdateWeights(accounts);
    }
}
