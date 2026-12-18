// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {PositionToken} from "../src/PositionToken.sol";
import {PositionTokenMigration} from "../src/PositionTokenMigration.sol";

contract LegacyPositionBalance {
    mapping(address => mapping(uint256 => uint256)) public balanceOf;
    address public burner;

    function seed(address holder, uint256 id, uint256 amount, address burner_) external {
        balanceOf[holder][id] = amount;
        burner = burner_;
    }

    function burn(address holder, uint256 id, uint256 amount) external {
        require(msg.sender == burner);
        balanceOf[holder][id] -= amount;
    }
}

contract PositionTokenMigrationTest is Test {
    PositionToken replacement;
    LegacyPositionBalance legacy;
    PositionTokenMigration migration;
    address constant HOLDER = address(0xA11CE);

    function setUp() public {
        legacy = new LegacyPositionBalance();
        replacement = new PositionToken(address(this));
        migration = new PositionTokenMigration(PositionToken(address(legacy)), replacement, address(this));
        legacy.seed(HOLDER, 6, 10, address(migration));
    }

    function test_splitLegacyCollisionAndPreventReplay() public {
        replacement.authoriseGlobalSettlement(address(migration));
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        ids[0] = replacement.noId(address(2));
        ids[1] = replacement.noId(address(3));
        amounts[0] = 4;
        amounts[1] = 6;

        migration.migrate(HOLDER, 6, ids, amounts);
        assertEq(legacy.balanceOf(HOLDER, 6), 0);
        assertEq(replacement.balanceOf(HOLDER, ids[0]), 4);
        assertEq(replacement.balanceOf(HOLDER, ids[1]), 6);

        vm.expectRevert(PositionTokenMigration.AlreadyMigrated.selector);
        migration.migrate(HOLDER, 6, ids, amounts);
    }

    function test_mintFailureRollsBackLegacyBurn() public {
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = replacement.noId(address(2));
        amounts[0] = 10;

        vm.expectRevert(PositionToken.UnauthorisedMinter.selector);
        migration.migrate(HOLDER, 6, ids, amounts);
        assertEq(legacy.balanceOf(HOLDER, 6), 10);
        assertFalse(migration.migrated(HOLDER, 6));
    }
}
