// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";

/// @title UpgradeableMarket
/// @notice Implements UUPS upgradeable pattern for market contracts.
contract UpgradeableMarket is Initializable, UUPSUpgradeable, Ownable {
    uint256 public constant MIN_UPGRADE_DELAY = 2 days;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event UpgradeAuthorized(address indexed newImplementation, address indexed authorizer);
    event UpgradeProposed(
        bytes32 indexed proposalId,
        address indexed newImplementation,
        bytes32 calldataHash,
        uint256 executeAfter,
        address proposer
    );
    event UpgradeProposalCancelled(bytes32 indexed proposalId, address indexed canceller);
    event UpgradeExecuted(address indexed oldImplementation, address indexed newImplementation);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------
    error UpgradeProposalNotFound();
    error UpgradeProposalAlreadyExists();
    error UpgradeProposalIsCancelled();
    error UpgradeProposalAlreadyExecuted();
    error UpgradeDelayNotPassed();
    error UpgradeCalldataMismatch();
    error UpgradeProposalRequired();
    error InvalidUpgradeDelay();

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    struct UpgradeProposal {
        address implementation;
        bytes32 calldataHash;
        uint256 delay;
        uint256 executeAfter;
        bool cancelled;
        bool executed;
    }

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    uint256 private _version;
    address[] private _upgradeHistory;
    mapping(address => uint256) private _upgradeTimestamps;
    bool private _upgradeLocked;
    mapping(bytes32 => UpgradeProposal) public upgradeProposals;
    mapping(bytes32 => bytes32) private _activeUpgradeProposalIds;
    uint256 private _upgradeProposalNonce;
    bytes32 private _executingUpgradeProposalId;

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor() Ownable(msg.sender) {
        _disableInitializers();
    }

    // -------------------------------------------------------------------------
    // Initialization
    // -------------------------------------------------------------------------

    /// @notice Initialize the contract.
    /// @dev Access: No caller-specific access restriction is imposed.
    function initialize() public initializer {
        _transferOwnership(msg.sender);
        _version = 1;
        _upgradeHistory.push(address(this));
        _upgradeLocked = false;
    }

    // -------------------------------------------------------------------------
    // Upgrade Management
    // -------------------------------------------------------------------------

    /// @notice Propose an upgrade with empty calldata and the minimum execution delay.
    /// @param newImplementation The address of the new implementation.
    /// @dev Kept as a compatibility entrypoint; the proposal must still mature before execution.
    function authorizeUpgrade(address newImplementation) public onlyOwner {
        _proposeUpgrade(newImplementation, keccak256(""), MIN_UPGRADE_DELAY);
    }

    /// @notice Propose a delayed upgrade bound to the implementation and calldata hash.
    /// @param newImplementation The address of the new implementation.
    /// @param calldataHash The hash of the calldata to use when executing the upgrade.
    /// @param delay The execution delay, which must be at least `MIN_UPGRADE_DELAY`.
    /// @return proposalId Unique identifier for this proposal.
    function proposeUpgrade(address newImplementation, bytes32 calldataHash, uint256 delay)
        external
        onlyOwner
        returns (bytes32 proposalId)
    {
        return _proposeUpgrade(newImplementation, calldataHash, delay);
    }

    /// @notice Cancel an upgrade proposal that has not been executed.
    /// @param proposalId The identifier of the proposal to cancel.
    function cancelUpgradeProposal(bytes32 proposalId) external onlyOwner {
        UpgradeProposal storage proposal = upgradeProposals[proposalId];
        if (proposal.implementation == address(0)) revert UpgradeProposalNotFound();
        if (proposal.executed) revert UpgradeProposalAlreadyExecuted();
        if (proposal.cancelled) revert UpgradeProposalIsCancelled();

        proposal.cancelled = true;
        bytes32 callKey = _upgradeCallKey(proposal.implementation, proposal.calldataHash);
        if (_activeUpgradeProposalIds[callKey] == proposalId) {
            delete _activeUpgradeProposalIds[callKey];
        }

        emit UpgradeProposalCancelled(proposalId, msg.sender);
    }

    /// @notice Execute a matured upgrade proposal using its bound calldata.
    /// @param proposalId The identifier of the proposal to execute.
    /// @param data The calldata whose hash was committed to by the proposal.
    function executeUpgrade(bytes32 proposalId, bytes memory data)
        external
        payable
        onlyProxy
        onlyOwner
    {
        _executeUpgradeProposal(proposalId, data);
    }

    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {
        bytes32 proposalId = _executingUpgradeProposalId;
        if (proposalId == bytes32(0)) revert UpgradeProposalRequired();

        UpgradeProposal storage proposal = upgradeProposals[proposalId];
        if (
            proposal.implementation != newImplementation ||
            proposal.cancelled ||
            !proposal.executed ||
            block.timestamp < proposal.executeAfter
        ) {
            revert UpgradeProposalRequired();
        }

        require(!_upgradeLocked, "Upgrade locked");
        _executingUpgradeProposalId = bytes32(0);
    }

    /// @notice Execute a matured proposal through the standard UUPS entrypoint.
    /// @param newImplementation The address of the new implementation.
    /// @param data Encoded data whose hash must match the proposal.
    /// @dev Access: Caller must be the contract owner and call through the proxy.
    function upgradeToAndCall(address newImplementation, bytes memory data) public payable override onlyProxy onlyOwner {
        bytes32 proposalId = _activeUpgradeProposalIds[_upgradeCallKey(newImplementation, keccak256(data))];
        if (proposalId == bytes32(0)) revert UpgradeProposalRequired();
        _executeUpgradeProposal(proposalId, data);
    }

    /// @notice Lock upgrades to prevent further changes.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: "Already locked" if `!_upgradeLocked` is false.
    function lockUpgrades() external onlyOwner {
        require(!_upgradeLocked, "Already locked");
        _upgradeLocked = true;
    }

    /// @notice Unlock upgrades to allow changes.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: "Not locked" if `_upgradeLocked` is false.
    function unlockUpgrades() external onlyOwner {
        require(_upgradeLocked, "Not locked");
        _upgradeLocked = false;
    }

    /// @notice Check if upgrades are locked.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function isUpgradeLocked() external view returns (bool) {
        return _upgradeLocked;
    }

    /// @notice Get the current version.
    /// @return Version returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getVersion() external view returns (uint256) {
        return _version;
    }

    /// @notice Get the upgrade history.
    /// @return Upgrade history returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getUpgradeHistory() external view returns (address[] memory) {
        return _upgradeHistory;
    }

    /// @notice Get the timestamp of an upgrade.
    /// @param implementation The implementation address.
    /// @return Upgrade timestamp returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getUpgradeTimestamp(address implementation) external view returns (uint256) {
        return _upgradeTimestamps[implementation];
    }

    /// @notice Get the current implementation address.
    /// @return Implementation returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getImplementation() external view returns (address) {
        return _getImplementation();
    }

    // -------------------------------------------------------------------------
    // Safety Validation
    // -------------------------------------------------------------------------

    /// @notice Validate upgrade safety.
    /// @param oldImplementation The old implementation address.
    /// @param newImplementation The new implementation address.
    function _validateUpgradeSafety(address oldImplementation, address newImplementation) internal view {
        require(oldImplementation != address(0), "Invalid old implementation");
        require(newImplementation != address(0), "Invalid new implementation");
        
        // Check that new implementation is a contract
        uint256 size;
        assembly {
            size := extcodesize(newImplementation)
        }
        require(size > 0, "New implementation not a contract");
    }

    /// @notice Get the current implementation address.
    function _getImplementation() internal view returns (address) {
        return ERC1967Utils.getImplementation();
    }

    function _proposeUpgrade(address newImplementation, bytes32 calldataHash, uint256 delay)
        internal
        returns (bytes32 proposalId)
    {
        require(newImplementation != address(0), "Invalid implementation");
        require(newImplementation != _getImplementation(), "Same implementation");
        require(!_upgradeLocked, "Upgrade locked");
        if (delay < MIN_UPGRADE_DELAY) revert InvalidUpgradeDelay();

        _validateUpgradeSafety(_getImplementation(), newImplementation);

        bytes32 callKey = _upgradeCallKey(newImplementation, calldataHash);
        bytes32 existingProposalId = _activeUpgradeProposalIds[callKey];
        if (existingProposalId != bytes32(0)) {
            UpgradeProposal storage existingProposal = upgradeProposals[existingProposalId];
            if (!existingProposal.cancelled && !existingProposal.executed) {
                revert UpgradeProposalAlreadyExists();
            }
        }

        uint256 executeAfter = block.timestamp + delay;
        proposalId = keccak256(
            abi.encode(address(this), block.chainid, newImplementation, calldataHash, delay, _upgradeProposalNonce++)
        );
        upgradeProposals[proposalId] = UpgradeProposal({
            implementation: newImplementation,
            calldataHash: calldataHash,
            delay: delay,
            executeAfter: executeAfter,
            cancelled: false,
            executed: false
        });
        _activeUpgradeProposalIds[callKey] = proposalId;

        emit UpgradeAuthorized(newImplementation, msg.sender);
        emit UpgradeProposed(proposalId, newImplementation, calldataHash, executeAfter, msg.sender);
    }

    function _executeUpgradeProposal(bytes32 proposalId, bytes memory data) internal {
        UpgradeProposal storage proposal = upgradeProposals[proposalId];
        if (proposal.implementation == address(0)) revert UpgradeProposalNotFound();
        if (proposal.cancelled) revert UpgradeProposalIsCancelled();
        if (proposal.executed) revert UpgradeProposalAlreadyExecuted();
        if (block.timestamp < proposal.executeAfter) revert UpgradeDelayNotPassed();
        if (keccak256(data) != proposal.calldataHash) revert UpgradeCalldataMismatch();
        require(!_upgradeLocked, "Upgrade locked");

        address newImplementation = proposal.implementation;
        address oldImplementation = _getImplementation();
        require(newImplementation != oldImplementation, "Invalid implementation");
        _validateUpgradeSafety(oldImplementation, newImplementation);

        proposal.executed = true;
        delete _activeUpgradeProposalIds[_upgradeCallKey(newImplementation, proposal.calldataHash)];
        _executingUpgradeProposalId = proposalId;

        super.upgradeToAndCall(newImplementation, data);

        _executingUpgradeProposalId = bytes32(0);
        _version++;
        _upgradeHistory.push(newImplementation);
        _upgradeTimestamps[newImplementation] = block.timestamp;

        emit UpgradeExecuted(oldImplementation, newImplementation);
    }

    function _upgradeCallKey(address implementation, bytes32 calldataHash) private pure returns (bytes32) {
        return keccak256(abi.encode(implementation, calldataHash));
    }

    // -------------------------------------------------------------------------
    // Market Operations (Example)
    // -------------------------------------------------------------------------

    /// @notice Example market operation.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function executeMarketOperation() external returns (bool) {
        return true;
    }

    /// @notice Get contract state for validation.
    /// @return version version produced by the operation.
    /// @return locked locked produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getContractState() external view returns (uint256 version, bool locked) {
        return (_version, _upgradeLocked);
    }
}
