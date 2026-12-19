// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import "../src/UpgradeableMarket.sol";

contract UpgradeableMarketDelayTest is Test {
    UpgradeableMarket internal market;

    function setUp() public {
        UpgradeableMarket implementation = new UpgradeableMarket();
        bytes memory initData = abi.encodeCall(UpgradeableMarket.initialize, ());
        ERC1967Proxy proxy = new ERC1967Proxy(address(implementation), initData);
        market = UpgradeableMarket(address(proxy));
    }

    function test_UpgradeRequiresMatureMatchingProposal() public {
        UpgradeableMarket nextImplementation = new UpgradeableMarket();
        bytes memory data = bytes("");
        bytes32 proposalId = market.proposeUpgrade(
            address(nextImplementation),
            keccak256(data),
            market.MIN_UPGRADE_DELAY()
        );

        vm.expectRevert(UpgradeableMarket.UpgradeDelayNotPassed.selector);
        market.executeUpgrade(proposalId, data);

        vm.warp(block.timestamp + market.MIN_UPGRADE_DELAY());
        market.executeUpgrade(proposalId, data);

        assertEq(market.getImplementation(), address(nextImplementation));
        assertEq(market.getVersion(), 2);
    }

    function test_StandardUpgradeEntrypointUsesMatchingProposal() public {
        UpgradeableMarket nextImplementation = new UpgradeableMarket();
        bytes memory data = bytes("");
        market.proposeUpgrade(
            address(nextImplementation),
            keccak256(data),
            market.MIN_UPGRADE_DELAY()
        );

        vm.warp(block.timestamp + market.MIN_UPGRADE_DELAY());
        market.upgradeToAndCall(address(nextImplementation), data);

        assertEq(market.getImplementation(), address(nextImplementation));
    }

    function test_UpgradeRejectsDifferentCalldata() public {
        UpgradeableMarket nextImplementation = new UpgradeableMarket();
        bytes memory proposedData = bytes("");
        bytes32 proposalId = market.proposeUpgrade(
            address(nextImplementation),
            keccak256(proposedData),
            market.MIN_UPGRADE_DELAY()
        );

        vm.warp(block.timestamp + market.MIN_UPGRADE_DELAY());
        vm.expectRevert(UpgradeableMarket.UpgradeCalldataMismatch.selector);
        market.executeUpgrade(proposalId, abi.encode(uint256(1)));
    }

    function test_UpgradeProposalCanBeCancelled() public {
        UpgradeableMarket nextImplementation = new UpgradeableMarket();
        bytes memory data = bytes("");
        bytes32 proposalId = market.proposeUpgrade(
            address(nextImplementation),
            keccak256(data),
            market.MIN_UPGRADE_DELAY()
        );

        market.cancelUpgradeProposal(proposalId);

        vm.warp(block.timestamp + market.MIN_UPGRADE_DELAY());
        vm.expectRevert(UpgradeableMarket.UpgradeProposalIsCancelled.selector);
        market.executeUpgrade(proposalId, data);
    }

    function test_UpgradeCannotBypassProposalFlow() public {
        UpgradeableMarket nextImplementation = new UpgradeableMarket();

        vm.expectRevert(UpgradeableMarket.UpgradeProposalRequired.selector);
        market.upgradeToAndCall(address(nextImplementation), "");
    }

    function test_ProposalRejectsDelayBelowMinimum() public {
        UpgradeableMarket nextImplementation = new UpgradeableMarket();

        vm.expectRevert(UpgradeableMarket.InvalidUpgradeDelay.selector);
        market.proposeUpgrade(
            address(nextImplementation),
            keccak256(""),
            market.MIN_UPGRADE_DELAY() - 1
        );
    }
}
