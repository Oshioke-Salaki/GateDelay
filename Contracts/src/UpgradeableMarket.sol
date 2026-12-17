// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import {ERC1967Utils} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Utils.sol";

/// @title UpgradeableMarket
/// @notice Implements UUPS upgradeable pattern for market contracts.
contract UpgradeableMarket is Initializable, UUPSUpgradeable, Ownable {
    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event UpgradeAuthorized(address indexed newImplementation, address indexed authorizer);
    event UpgradeExecuted(address indexed oldImplementation, address indexed newImplementation);

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    uint256 private _version;
    address[] private _upgradeHistory;
    mapping(address => uint256) private _upgradeTimestamps;
    bool private _upgradeLocked;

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

    /// @notice Authorize an upgrade to a new implementation.
    /// @param newImplementation The address of the new implementation.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: "Invalid implementation" if `newImplementation != address(0)` is false. "Same
    ///     implementation" if `newImplementation != _getImplementation()` is false. "Upgrade
    ///     locked" if `!_upgradeLocked` is false.
    function authorizeUpgrade(address newImplementation) public onlyOwner {
        require(newImplementation != address(0), "Invalid implementation");
        require(newImplementation != _getImplementation(), "Same implementation");
        require(!_upgradeLocked, "Upgrade locked");
        
        emit UpgradeAuthorized(newImplementation, msg.sender);
    }

    function _authorizeUpgrade(address newImplementation) internal override onlyOwner {
        require(newImplementation != address(0), "Invalid implementation");
        require(!_upgradeLocked, "Upgrade locked");
    }

    /// @notice Execute the upgrade to a new implementation.
    /// @param newImplementation The address of the new implementation.
    /// @param data Encoded data supplied to the operation.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: "Invalid implementation" if `newImplementation != address(0)` is false.
    ///     "Upgrade locked" if `!_upgradeLocked` is false.
    function upgradeToAndCall(address newImplementation, bytes memory data) public payable override onlyProxy onlyOwner {
        require(newImplementation != address(0), "Invalid implementation");
        require(!_upgradeLocked, "Upgrade locked");
        
        address oldImplementation = _getImplementation();
        require(newImplementation != oldImplementation, "Invalid implementation");
        
        // Validate upgrade safety
        _validateUpgradeSafety(oldImplementation, newImplementation);
        
        // Execute upgrade
        super.upgradeToAndCall(newImplementation, data);
        
        // Record upgrade
        _version++;
        _upgradeHistory.push(newImplementation);
        _upgradeTimestamps[newImplementation] = block.timestamp;
        
        emit UpgradeExecuted(oldImplementation, newImplementation);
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
