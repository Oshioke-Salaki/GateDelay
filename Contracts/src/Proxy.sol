// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Proxy
/// @notice Transparent proxy pattern for upgradeable contracts.
contract Proxy {
    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error ZeroImplementation();
    error DelegateCallFailed();
    error InvalidProxyAdmin();

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    // Keep proxy metadata outside the implementation's ordinary storage slots.
    struct ProxyStorage {
        address implementation;
        address admin;
        address[] upgradeHistory;
    }

    function _proxyStorage() private pure returns (ProxyStorage storage state) {
        bytes32 slot = keccak256("gatedelay.proxy.storage");
        assembly { state.slot := slot }
    }

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event Upgraded(address indexed newImplementation, address indexed admin);
    event AdminChanged(address indexed oldAdmin, address indexed newAdmin);

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(address implementation, address admin) {
        if (implementation == address(0)) revert ZeroImplementation();
        if (admin == address(0)) revert InvalidProxyAdmin();

        _proxyStorage().implementation = implementation;
        _proxyStorage().admin = admin;
        _proxyStorage().upgradeHistory.push(implementation);
    }

    // -------------------------------------------------------------------------
    // Admin functions
    // -------------------------------------------------------------------------

    /// @notice Upgrade the implementation contract.
    /// @param newImplementation Address of the new implementation.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `InvalidProxyAdmin` if `msg.sender != _proxyStorage().admin` is true.
    ///     `ZeroImplementation` if `newImplementation == address(0)` is true.
    function upgradeTo(address newImplementation) external {
        if (msg.sender != _proxyStorage().admin) revert InvalidProxyAdmin();
        if (newImplementation == address(0)) revert ZeroImplementation();

        _proxyStorage().implementation = newImplementation;
        _proxyStorage().upgradeHistory.push(newImplementation);

        emit Upgraded(newImplementation, msg.sender);
    }

    /// @notice Change the proxy admin.
    /// @param newAdmin Address of the new admin.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `InvalidProxyAdmin` if `msg.sender != _proxyStorage().admin` is true. `InvalidProxyAdmin`
    ///     if `newAdmin == address(0)` is true.
    function changeAdmin(address newAdmin) external {
        if (msg.sender != _proxyStorage().admin) revert InvalidProxyAdmin();
        if (newAdmin == address(0)) revert InvalidProxyAdmin();

        address oldAdmin = _proxyStorage().admin;
        _proxyStorage().admin = newAdmin;

        emit AdminChanged(oldAdmin, newAdmin);
    }

    // -------------------------------------------------------------------------
    // Query functions
    // -------------------------------------------------------------------------

    /// @notice Get the current implementation address.
    /// @return Implementation returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getImplementation() external view returns (address) {
        return _proxyStorage().implementation;
    }

    /// @notice Get the current proxy admin.
    /// @return Admin returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getAdmin() external view returns (address) {
        return _proxyStorage().admin;
    }

    /// @notice Get the upgrade history.
    /// @return Upgrade history returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getUpgradeHistory() external view returns (address[] memory) {
        return _proxyStorage().upgradeHistory;
    }

    /// @notice Get the number of upgrades.
    /// @return Upgrade count returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getUpgradeCount() external view returns (uint256) {
        return _proxyStorage().upgradeHistory.length;
    }

    // -------------------------------------------------------------------------
    // Fallback
    // -------------------------------------------------------------------------

    /// @notice Delegate all calls to the implementation contract.
    fallback() external payable {
        address impl = _proxyStorage().implementation;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let result := delegatecall(gas(), impl, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch result
            case 0 {
                revert(0, returndatasize())
            }
            default {
                return(0, returndatasize())
            }
        }
    }

    /// @notice Accept ETH transfers.
    receive() external payable {}
}
