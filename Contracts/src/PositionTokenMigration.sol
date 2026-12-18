// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PositionToken} from "./PositionToken.sol";

/// @notice Executes reviewed migration allocations against a frozen legacy deployment.
contract PositionTokenMigration is ReentrancyGuard {
    error InvalidMigration();
    error NotOperator();
    error AlreadyMigrated();

    address public immutable operator;
    PositionToken public immutable legacy;
    PositionToken public immutable replacement;
    mapping(address => mapping(uint256 => bool)) public migrated;

    event Migrated(address indexed holder, uint256 indexed legacyId, uint256 amount);

    constructor(PositionToken legacy_, PositionToken replacement_, address operator_) {
        if (address(legacy_).code.length == 0 || address(replacement_).code.length == 0
            || legacy_ == replacement_ || operator_ == address(0)) revert InvalidMigration();
        legacy = legacy_;
        replacement = replacement_;
        operator = operator_;
    }

    /// @notice Burn a complete legacy balance and mint its reviewed allocations atomically.
    /// @dev IDs must be in ascending order. The legacy factory must authorize this
    ///      contract to burn and the replacement factory must authorize it to mint.
    function migrate(address holder, uint256 legacyId, uint256[] calldata ids, uint256[] calldata amounts)
        external
        nonReentrant
    {
        if (msg.sender != operator) revert NotOperator();
        if (migrated[holder][legacyId]) revert AlreadyMigrated();
        if (holder == address(0) || ids.length == 0 || ids.length != amounts.length) revert InvalidMigration();

        uint256 total;
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            uint256 market = id >> 2;
            uint256 outcome = id & 3;
            if (
                market == 0 || market > type(uint160).max || outcome > 1 || amounts[i] == 0
                    || (i > 0 && ids[i - 1] >= id) || ((market << 1) | (outcome + 1)) != legacyId
            ) revert InvalidMigration();
            total += amounts[i];
        }
        if (legacy.balanceOf(holder, legacyId) != total) revert InvalidMigration();

        migrated[holder][legacyId] = true;
        legacy.burn(holder, legacyId, total);
        replacement.mintBatch(holder, ids, amounts, "");
        emit Migrated(holder, legacyId, total);
    }
}
