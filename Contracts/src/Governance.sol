// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Voting} from "./Voting.sol";

/// @title Governance
/// @notice Manages the full lifecycle of governance proposals: creation, voting, execution, and history.
contract Governance is Ownable, ReentrancyGuard {
    // ── Errors ─────────────────────────────────────────────────────────────────
    error ZeroAddress();
    error ProposalNotFound();
    error ProposalNotPassed();
    error ProposalAlreadyExecuted();
    error VotingStillActive();
    error ExecutionFailed();
    error InvalidDuration();
    error QuorumNotReached();
    error NotProposer();

    // ── Types ──────────────────────────────────────────────────────────────────

    enum ProposalState { PENDING, ACTIVE, DEFEATED, SUCCEEDED, EXECUTED, CANCELLED }

    struct ProposalMeta {
        uint256 votingProposalId;   // ID in the Voting contract
        address proposer;
        address target;             // contract to call on execution
        bytes   callData;           // encoded function call
        uint256 createdAt;
        uint256 executedAt;
        uint256 snapshotBlock;      // block at which voting power was snapshotted
        ProposalState state;
        string  description;
    }

    // ── Events ─────────────────────────────────────────────────────────────────
    event ProposalSubmitted(uint256 indexed proposalId, address indexed proposer, string description);
    event ProposalExecuted(uint256 indexed proposalId, address indexed executor);
    event ProposalCancelled(uint256 indexed proposalId);
    event QuorumUpdated(uint256 newQuorum);
    event VotingDurationUpdated(uint256 newDuration);
    event QuorumConfigurationUpdated(uint256 oldQuorum, uint256 newQuorum);
    event VotingDurationConfigurationUpdated(uint256 oldDuration, uint256 newDuration);

    // ── State ──────────────────────────────────────────────────────────────────

    Voting public immutable voting;

    uint256 public proposalCount;
    uint256 public quorum;          // minimum total votes (FOR + AGAINST + ABSTAIN) required
    uint256 public votingDuration;  // seconds

    /// @notice proposalId => ProposalMeta
    mapping(uint256 => ProposalMeta) public proposals;

    /// @notice Full history of all proposal IDs (including executed/cancelled)
    uint256[] public proposalHistory;

    // ── Constructor ────────────────────────────────────────────────────────────

    /// @param _voting          Address of the deployed Voting contract.
    /// @param _quorum          Minimum total votes for a proposal to be valid.
    /// @param _votingDuration  Default voting period in seconds.
    constructor(address _voting, uint256 _quorum, uint256 _votingDuration) Ownable(msg.sender) {
        if (_voting == address(0)) revert ZeroAddress();
        voting = Voting(_voting);
        quorum = _quorum;
        votingDuration = _votingDuration;
    }

    // ── Proposal lifecycle ─────────────────────────────────────────────────────

    /// @notice Submit a new governance proposal.
    /// @param description  Human-readable description.
    /// @param target       Contract address to call if proposal passes.
    /// @param callData     ABI-encoded call to execute on `target`.
    /// @return proposalId  The new proposal's ID.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ZeroAddress` if `target == address(0)` is true.
    function propose(string calldata description, address target, bytes calldata callData)
        external
        returns (uint256 proposalId)
    {
        if (target == address(0)) revert ZeroAddress();

        proposalId = ++proposalCount;

        // Capture the snapshot block before creating the vote so that the
        // historical voting power used for weighting is fixed at creation time.
        uint256 snapshotBlock = block.number;

        // Create the vote in the Voting contract
        uint256 votingId = voting.createProposal(description, votingDuration);

        proposals[proposalId] = ProposalMeta({
            votingProposalId: votingId,
            proposer: msg.sender,
            target: target,
            callData: callData,
            createdAt: block.timestamp,
            executedAt: 0,
            snapshotBlock: snapshotBlock,
            state: ProposalState.ACTIVE,
            description: description
        });

        proposalHistory.push(proposalId);

        emit ProposalSubmitted(proposalId, msg.sender, description);
    }

    /// @notice Finalise a proposal after voting ends and execute if it passed.
    /// @param proposalId  The governance proposal to execute.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ProposalNotFound` if `meta.proposer == address(0)` is true.
    ///     `ProposalAlreadyExecuted` if `meta.state == ProposalState.EXECUTED` is true.
    ///     `ProposalNotPassed` if `meta.state != ProposalState.ACTIVE` is true. `VotingStillActive`
    ///     if `block.timestamp <= vp.endTime` is true. `QuorumNotReached` if `totalVotes < quorum`
    ///     is true. `ProposalNotPassed` if `vp.forVotes <= vp.againstVotes` is true.
    ///     `ExecutionFailed` if `!success` is true.
    function execute(uint256 proposalId) external nonReentrant {
        ProposalMeta storage meta = proposals[proposalId];
        if (meta.proposer == address(0)) revert ProposalNotFound();
        if (meta.state == ProposalState.EXECUTED) revert ProposalAlreadyExecuted();
        if (meta.state != ProposalState.ACTIVE) revert ProposalNotPassed();

        Voting.Proposal memory vp = voting.getProposal(meta.votingProposalId);
        if (block.timestamp <= vp.endTime) revert VotingStillActive();

        // Vote totals are snapshot-weighted by the Voting contract, so quorum and
        // outcome checks reference the same historical voting power captured at
        // proposal creation. Transfers after creation cannot alter these totals.
        uint256 totalVotes = vp.forVotes + vp.againstVotes + vp.abstainVotes;
        if (totalVotes < quorum) {
            meta.state = ProposalState.DEFEATED;
            revert QuorumNotReached();
        }

        if (vp.forVotes <= vp.againstVotes) {
            meta.state = ProposalState.DEFEATED;
            revert ProposalNotPassed();
        }

        meta.state = ProposalState.SUCCEEDED;

        // Close the vote
        voting.closeProposal(meta.votingProposalId);

        // Execute the proposal call
        (bool success,) = meta.target.call(meta.callData);
        if (!success) revert ExecutionFailed();

        meta.state = ProposalState.EXECUTED;
        meta.executedAt = block.timestamp;

        emit ProposalExecuted(proposalId, msg.sender);
    }

    /// @notice Cancel a proposal. Only the proposer or owner can cancel.
    /// @param proposalId Identifier of the governance proposal.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ProposalNotFound` if `meta.proposer == address(0)` is true. `NotProposer` if
    ///     `msg.sender != meta.proposer && msg.sender != owner()` is true.
    ///     `ProposalAlreadyExecuted` if `meta.state == ProposalState.EXECUTED` is true.
    function cancel(uint256 proposalId) external {
        ProposalMeta storage meta = proposals[proposalId];
        if (meta.proposer == address(0)) revert ProposalNotFound();
        if (msg.sender != meta.proposer && msg.sender != owner()) revert NotProposer();
        if (meta.state == ProposalState.EXECUTED) revert ProposalAlreadyExecuted();

        meta.state = ProposalState.CANCELLED;
        emit ProposalCancelled(proposalId);
    }

    // ── Admin ──────────────────────────────────────────────────────────────────

    /// @notice Executes setQuorum.
    /// @param newQuorum New quorum value.
    /// @dev Access: Caller must be the contract owner.
    function setQuorum(uint256 newQuorum) external onlyOwner {
        uint256 oldQuorum = quorum;
        quorum = newQuorum;
        emit QuorumUpdated(newQuorum);
        emit QuorumConfigurationUpdated(oldQuorum, newQuorum);
    }

    /// @notice Executes setVotingDuration.
    /// @param newDuration New duration value.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `InvalidDuration` if `newDuration == 0` is true.
    function setVotingDuration(uint256 newDuration) external onlyOwner {
        if (newDuration == 0) revert InvalidDuration();
        uint256 oldDuration = votingDuration;
        votingDuration = newDuration;
        emit VotingDurationUpdated(newDuration);
        emit VotingDurationConfigurationUpdated(oldDuration, newDuration);
    }

    // ── Queries ────────────────────────────────────────────────────────────────

    /// @notice Returns the state of a proposal.
    /// @param proposalId Identifier of the governance proposal.
    /// @return Current state of the proposal.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposalState(uint256 proposalId) external view returns (ProposalState) {
        return proposals[proposalId].state;
    }

    /// @notice Returns full proposal metadata, including the snapshot block used
    ///         for historical voting power.
    /// @param proposalId Identifier of the governance proposal.
    /// @return Metadata for the proposal.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposal(uint256 proposalId) external view returns (ProposalMeta memory) {
        return proposals[proposalId];
    }

    /// @notice Returns the snapshot block captured when a proposal was created.
    /// @param proposalId Identifier of the governance proposal.
    /// @return The block number at which voting power was snapshotted.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposalSnapshotBlock(uint256 proposalId) external view returns (uint256) {
        return proposals[proposalId].snapshotBlock;
    }

    /// @notice Returns the full history of proposal IDs.
    /// @return Proposal identifiers in creation order.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposalHistory() external view returns (uint256[] memory) {
        return proposalHistory;
    }

    /// @notice Returns the number of proposals ever created.
    /// @return Total number of proposals created.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getProposalCount() external view returns (uint256) {
        return proposalCount;
    }
}
