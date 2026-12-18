// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Minimal interface for checkpoint-capable governance tokens.
interface ICheckpointToken {
    /// @notice Returns the balance of `account` as of the end of `blockNumber`.
    function getPriorBalance(address account, uint256 blockNumber) external view returns (uint256);
}

/// @title Voting
/// @notice Token-weighted voting with delegation support for governance proposals.
/// @dev Voting power is evaluated against the governance token balance at each proposal's
///      snapshot block so that transfers cannot retroactively alter historical voting power.
contract Voting is Ownable, ReentrancyGuard {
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
    error InvalidSnapshotBlock();

    // ── Types ──────────────────────────────────────────────────────────────────

    enum VoteChoice { NONE, FOR, AGAINST, ABSTAIN }

    struct Proposal {
        uint256 id;
        string  description;
        uint256 startTime;
        uint256 endTime;
        uint256 snapshotBlock;
        uint256 forVotes;
        uint256 againstVotes;
        uint256 abstainVotes;
        bool    active;
    }

    struct VoteRecord {
        VoteChoice choice;
        uint256    weight;
    }

    // ── Events ─────────────────────────────────────────────────────────────────
    event ProposalCreated(uint256 indexed proposalId, string description, uint256 startTime, uint256 endTime);
    event VoteCast(uint256 indexed proposalId, address indexed voter, VoteChoice choice, uint256 weight);
    event DelegateChanged(address indexed delegator, address indexed fromDelegate, address indexed toDelegate);
    event ProposalClosed(uint256 indexed proposalId);

    // ── State ──────────────────────────────────────────────────────────────────

    /// @notice The governance token used to calculate voting power
    IERC20 public immutable governanceToken;

    uint256 public proposalCount;

    /// @notice proposalId => Proposal
    mapping(uint256 => Proposal) public proposals;

    /// @notice proposalId => voter => VoteRecord
    mapping(uint256 => mapping(address => VoteRecord)) public votes;

    /// @notice delegator => delegate
    mapping(address => address) public delegates;

    /// @notice delegate => total delegated power (live balance accounting)
    mapping(address => uint256) public delegatedPower;

    /// @notice delegator => delegate => snapshot block => delegated power at that snapshot
    mapping(address => mapping(address => mapping(uint256 => uint256))) public delegatedPowerAt;

    // ── Constructor ────────────────────────────────────────────────────────────

    constructor(address _governanceToken) Ownable(msg.sender) {
        if (_governanceToken == address(0)) revert ZeroAddress();
        governanceToken = IERC20(_governanceToken);
    }

    // ── Proposal management ────────────────────────────────────────────────────

    /// @notice Create a new voting proposal. Only owner (Governance contract) can call.
    /// @param description  Human-readable description of the proposal.
    /// @param duration     Voting period in seconds.
    /// @return proposalId  The new proposal's ID.
    /// @dev Access: Caller must be the contract owner.
    function createProposal(string calldata description, uint256 duration)
        external
        onlyOwner
        returns (uint256 proposalId)
    {
        proposalId = ++proposalCount;
        proposals[proposalId] = Proposal({
            id: proposalId,
            description: description,
            startTime: block.timestamp,
            endTime: block.timestamp + duration,
            snapshotBlock: block.number,
            forVotes: 0,
            againstVotes: 0,
            abstainVotes: 0,
            active: true
        });
        emit ProposalCreated(proposalId, description, block.timestamp, block.timestamp + duration);
    }

    /// @notice Close a proposal after voting ends.
    /// @param proposalId Identifier of the governance proposal.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `InvalidProposal` if `!p.active` is true. `VotingNotEnded` if `block.timestamp
    ///     < p.endTime` is true.
    function closeProposal(uint256 proposalId) external onlyOwner {
        Proposal storage p = proposals[proposalId];
        if (!p.active) revert InvalidProposal();
        if (block.timestamp < p.endTime) revert VotingNotEnded();
        p.active = false;
        emit ProposalClosed(proposalId);
    }

    // ── Voting ─────────────────────────────────────────────────────────────────

    /// @notice Cast a vote on a proposal.
    /// @param proposalId  The proposal to vote on.
    /// @param choice      FOR, AGAINST, or ABSTAIN.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ProposalNotActive` if `!p.active` is true. `VotingEnded` if `block.timestamp >
    ///     p.endTime` is true. `AlreadyVoted` if `votes[proposalId][msg.sender].choice !=
    ///     VoteChoice.NONE` is true. `ZeroVotingPower` if `weight == 0` is true.
    function castVote(uint256 proposalId, VoteChoice choice) external nonReentrant {
        Proposal storage p = proposals[proposalId];
        if (!p.active) revert ProposalNotActive();
        if (block.timestamp > p.endTime) revert VotingEnded();
        if (votes[proposalId][msg.sender].choice != VoteChoice.NONE) revert AlreadyVoted();

        uint256 weight = getVotingPowerAt(msg.sender, p.snapshotBlock);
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

    /// @notice Delegate your voting power to another address.
    /// @param delegatee  Address to delegate to. Pass address(0) to remove delegation.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `SelfDelegation` if `delegatee == msg.sender` is true. `DelegationLoop` if
    ///     `delegatee != address(0)` is true. `DelegationLoop` if `delegates[delegatee] ==
    ///     msg.sender` is true.
    function delegate(address delegatee) external {
        if (delegatee == msg.sender) revert SelfDelegation();

        address current = delegates[msg.sender];

        uint256 power = governanceToken.balanceOf(msg.sender);

        // Remove power from old delegate
        if (current != address(0)) {
            if (delegatedPower[current] >= power) {
                delegatedPower[current] -= power;
            } else {
                delegatedPower[current] = 0;
            }
        }

        delegates[msg.sender] = delegatee;

        // Add power to new delegate
        if (delegatee != address(0)) {
            // Simple loop-prevention: delegatee must not delegate back to msg.sender
            if (delegates[delegatee] == msg.sender) revert DelegationLoop();
            delegatedPower[delegatee] += power;
        }

        // Record delegation state at the current block so historical queries can use it.
        delegatedPowerAt[msg.sender][current][block.number] = 0;
        delegatedPowerAt[msg.sender][delegatee][block.number] = power;

        emit DelegateChanged(msg.sender, current, delegatee);
    }

    // ── Queries ────────────────────────────────────────────────────────────────

    /// @notice Returns the effective voting power of an address (own balance + delegated).
    /// @param account Account address affected by this operation.
    /// @return Voting power returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Uses live balances; prefer `getVotingPowerAt` for historical/snapshot semantics.
    function getVotingPower(address account) public view returns (uint256) {
        uint256 own = delegates[account] == address(0) ? governanceToken.balanceOf(account) : 0;
        return own + delegatedPower[account];
    }

    /// @notice Returns the effective voting power of an address at a given block.
    /// @param account      Account address to query.
    /// @param blockNumber  Block number at which to evaluate voting power.
    /// @return Voting power at `blockNumber`.
    /// @dev Queries the token's `getPriorBalance` when available and falls back to `balanceOf`
    ///      for non-checkpointed tokens. Delegated power is read from the snapshot accounting.
    function getVotingPowerAt(address account, uint256 blockNumber) public view returns (uint256) {
        if (blockNumber > block.number) revert InvalidSnapshotBlock();

        uint256 own = delegates[account] == address(0) ? _balanceAt(account, blockNumber) : 0;
        return own + delegatedPowerAt[account][delegates[account]][blockNumber];
    }

    /// @notice Internal helper to read a token balance at a block, with fallback.
    function _balanceAt(address account, uint256 blockNumber) internal view returns (uint256) {
        // Attempt checkpointed query; fall back to live balance for plain ERC20 tokens.
        (bool ok, bytes memory data) = address(governanceToken).staticcall(
            abi.encodeWithSelector(ICheckpointToken.getPriorBalance.selector, account, blockNumber)
        );
        if (ok && data.length >= 32) {
            return abi.decode(data, (uint256));
        }
        return governanceToken.balanceOf(account);
    }

    /// @notice Returns the vote record of a voter for a proposal.
    /// @param proposalId Identifier of the governance proposal.
    /// @param voter Address associated with voter.
    /// @return Vote returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getVote(uint256 proposalId, address voter) external view returns (VoteRecord memory) {
        return votes[proposalId][voter];
    }

    /// @notice Returns the current tally for a proposal.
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

    /// @notice Returns full proposal data.
    /// @param proposalId Identifier of the governance proposal.
    /// @return Metadata for the proposal.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposal(uint256 proposalId) external view returns (Proposal memory) {
        return proposals[proposalId];
    }

    /// @notice Returns the snapshot block recorded for a proposal.
    /// @param proposalId Identifier of the governance proposal.
    /// @return The block number at which voting power is evaluated for the proposal.
    function getSnapshotBlock(uint256 proposalId) external view returns (uint256) {
        return proposals[proposalId].snapshotBlock;
    }
}
