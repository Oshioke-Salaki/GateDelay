// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Proxy
/// @notice Transparent proxy pattern for upgradeable contracts.
contract Proxy {
    bytes32 private constant _IMPLEMENTATION_SLOT =
        bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1);
    bytes32 private constant _ADMIN_SLOT =
        bytes32(uint256(keccak256("eip1967.proxy.admin")) - 1);

    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error ZeroImplementation();
    error DelegateCallFailed();
    error InvalidProxyAdmin();

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    // Keep proxy data isolated from implementation storage and preserve the original namespace layout.
    struct ProxyStorage {
        address _reservedImplementation;
        address _reservedAdmin;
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

        _setImplementation(implementation);
        _setAdmin(admin);
        _proxyStorage().upgradeHistory.push(implementation);
    }

    // -------------------------------------------------------------------------
    // Admin functions
    // -------------------------------------------------------------------------

    /// @notice Upgrade the implementation contract.
    /// @param newImplementation Address of the new implementation.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `InvalidProxyAdmin` if `msg.sender != _getAdmin()` is true.
    ///     `ZeroImplementation` if `newImplementation == address(0)` is true.
    function upgradeTo(address newImplementation) external {
        if (msg.sender != _getAdmin()) revert InvalidProxyAdmin();
        if (newImplementation == address(0)) revert ZeroImplementation();

        _setImplementation(newImplementation);
        _proxyStorage().upgradeHistory.push(newImplementation);

        emit Upgraded(newImplementation, msg.sender);
    }

    /// @notice Change the proxy admin.
    /// @param newAdmin Address of the new admin.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `InvalidProxyAdmin` if `msg.sender != _getAdmin()` is true. `InvalidProxyAdmin`
    ///     if `newAdmin == address(0)` is true.
    function changeAdmin(address newAdmin) external {
        if (msg.sender != _getAdmin()) revert InvalidProxyAdmin();
        if (newAdmin == address(0)) revert InvalidProxyAdmin();

        address oldAdmin = _getAdmin();
        _setAdmin(newAdmin);

        emit AdminChanged(oldAdmin, newAdmin);
    }

    // -------------------------------------------------------------------------
    // Query functions
    // -------------------------------------------------------------------------

    /// @notice Get the current implementation address.
    /// @return Implementation returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getImplementation() external view returns (address) {
        return _getImplementation();
    }

    /// @notice Get the current proxy admin.
    /// @return Admin returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getAdmin() external view returns (address) {
        return _getAdmin();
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
        address impl = _getImplementation();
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

    function _getImplementation() private view returns (address implementation) {
        bytes32 slot = _IMPLEMENTATION_SLOT;
        assembly {
            implementation := sload(slot)
        }
    }

    function _setImplementation(address implementation) private {
        bytes32 slot = _IMPLEMENTATION_SLOT;
        assembly {
            sstore(slot, implementation)
        }
    }

    function _getAdmin() private view returns (address admin) {
        bytes32 slot = _ADMIN_SLOT;
        assembly {
            admin := sload(slot)
        }
    }

    function _setAdmin(address admin) private {
        bytes32 slot = _ADMIN_SLOT;
        assembly {
            sstore(slot, admin)
        }
    }
}
