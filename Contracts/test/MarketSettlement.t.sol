// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/MarketSettlement.sol";
import "../src/PositionToken.sol";
import "../src/MarketFactory.sol";
import "../src/LiquidityPool.sol";
import "../src/Resolution.sol";
import "../src/ERC20Token.sol";
import "../src/PriceOracle.sol";

contract MarketSettlementTest is Test {
    MarketSettlement settlement;
    PositionToken positionToken;
    MarketFactory factory;
    LiquidityPool pool;
    Resolution resolution;
    ERC20Token collateral;
    PriceOracle priceOracle;

    bytes32 constant ORACLE_FEED = keccak256("ORACLE/USD");

    address resolver = address(0xBEEF1);
    address admin = address(0xBEEF2);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address market;

    function setUp() public {
        collateral = new ERC20Token(1_000_000);

        uint256 nonce = vm.getNonce(address(this));
        address predictedFactory = vm.computeCreateAddress(address(this), nonce + 1);
        positionToken = new PositionToken(predictedFactory);
        factory = new MarketFactory(address(positionToken));

        market = factory.createMarket(
            address(collateral),
            block.timestamp + 2 hours,
            1 ether,
            "ipfs://settlement-market"
        );

        pool = new LiquidityPool(address(collateral), market);

        // Resolution enforces oracle freshness on resolve(): deploy a long-lived feed
        priceOracle = new PriceOracle();
        priceOracle.registerFeed(ORACLE_FEED, "Oracle/USD", 365 days);
        priceOracle.setUpdater(ORACLE_FEED, address(this), true);
        priceOracle.updatePrice(ORACLE_FEED, 1e18);

        resolution = new Resolution(
            1 days,
            resolver,
            admin,
            address(positionToken),
            address(priceOracle)
        );
        factory.setResolution(address(resolution));
        vm.prank(admin);
        resolution.setMarketFactory(address(factory));

        pool.setResolution(address(resolution));

        resolution.registerMarket(market, address(pool), block.timestamp + 2 hours, ORACLE_FEED);

        settlement = new MarketSettlement(
            address(positionToken),
            address(factory),
            address(resolution)
        );

        // Authorise the settlement contract to execute payout transfers
        pool.setSettlement(address(settlement));

        // Fund pool
        collateral.approve(address(pool), 10_000 ether);
        pool.deposit(10_000 ether);
    }

    function test_initiateSettlement() public {
        // Resolve market first
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        MarketSettlement.Settlement memory s = settlement.getSettlement(market);
        assertEq(s.totalAmount, 10_000 ether);
        assertEq(uint256(s.status), uint256(MarketSettlement.SettlementStatus.INITIALIZED));
        assertTrue(settlement.isSettlementInitialized(market));
        assertFalse(settlement.isSettlementComplete(market));
    }

    function test_initiateSettlement_revertsAfterPartialDistribution() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));
        settlement.processPayout(market, alice, 1000 ether);

        vm.expectRevert(MarketSettlement.SettlementAlreadyInitialized.selector);
        settlement.initiateSettlement(market, address(pool));

        MarketSettlement.Settlement memory s = settlement.getSettlement(market);
        assertEq(s.distributedAmount, 1000 ether);
        assertEq(s.remainingAmount, 9000 ether);
        assertEq(uint256(s.status), uint256(MarketSettlement.SettlementStatus.PARTIAL));
    }

    function test_initiateSettlement_retryPreservesDistributionTotals() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        // Retry initiation: totals are refreshed from the pool and no
        // distribution progress is reset
        settlement.initiateSettlement(market, address(pool));

        MarketSettlement.Settlement memory s = settlement.getSettlement(market);
        assertEq(s.totalAmount, 10_000 ether);
        assertEq(s.distributedAmount, 0);
        assertEq(s.remainingAmount, 10_000 ether);
        assertEq(s.participantCount, 0);
        assertEq(uint256(s.status), uint256(MarketSettlement.SettlementStatus.INITIALIZED));

        // Distribution progress recorded after a retry is never overwritten
        settlement.processPayout(market, alice, 2000 ether);

        vm.expectRevert(MarketSettlement.SettlementAlreadyInitialized.selector);
        settlement.initiateSettlement(market, address(pool));

        MarketSettlement.Settlement memory s2 = settlement.getSettlement(market);
        assertEq(s2.totalAmount, 10_000 ether);
        assertEq(s2.distributedAmount, 2000 ether);
        assertEq(s2.remainingAmount, 8000 ether);
        assertEq(s2.participantCount, 1);
        assertEq(uint256(s2.status), uint256(MarketSettlement.SettlementStatus.PARTIAL));
    }

    function test_processPayout_revertsWhenNotInitialized() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        vm.expectRevert(MarketSettlement.SettlementNotInitialized.selector);
        settlement.processPayout(market, alice, 0);

        assertFalse(settlement.isSettlementInitialized(market));
    }

    function test_processBatchPayouts_revertsWhenNotInitialized() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        address[] memory users = new address[](1);
        uint256[] memory amounts = new uint256[](1);
        users[0] = alice;
        amounts[0] = 0;

        vm.expectRevert(MarketSettlement.SettlementNotInitialized.selector);
        settlement.processBatchPayouts(market, users, amounts);
    }

    function test_processPayout() public {
        // Resolve and initiate settlement
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        // Process payout
        settlement.processPayout(market, alice, 1000 ether);

        uint256 claimed = settlement.getClaimedPayout(market, alice);
        assertEq(claimed, 1000 ether);

        // Collateral actually moved to the recipient and left the pool
        assertEq(collateral.balanceOf(alice), 1000 ether);
        assertEq(pool.totalLiquidity(), 9000 ether);

        MarketSettlement.Settlement memory s = settlement.getSettlement(market);
        assertEq(s.distributedAmount, 1000 ether);
        assertEq(s.remainingAmount, 9000 ether);

        MarketSettlement.PayoutRecord[] memory records = settlement.getPayoutRecords(market);
        assertEq(records.length, 1);
        assertEq(records[0].recipient, alice);
        assertEq(records[0].amount, 1000 ether);
        assertTrue(records[0].claimed);
    }

    function test_processBatchPayouts() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        address[] memory users = new address[](2);
        uint256[] memory amounts = new uint256[](2);
        users[0] = alice;
        users[1] = bob;
        amounts[0] = 3000 ether;
        amounts[1] = 2000 ether;

        settlement.processBatchPayouts(market, users, amounts);

        assertEq(settlement.getClaimedPayout(market, alice), 3000 ether);
        assertEq(settlement.getClaimedPayout(market, bob), 2000 ether);

        // Collateral actually moved to the recipients and left the pool
        assertEq(collateral.balanceOf(alice), 3000 ether);
        assertEq(collateral.balanceOf(bob), 2000 ether);
        assertEq(pool.totalLiquidity(), 5000 ether);

        MarketSettlement.Settlement memory s = settlement.getSettlement(market);
        assertEq(s.distributedAmount, 5000 ether);
        assertEq(s.participantCount, 2);

        MarketSettlement.PayoutRecord[] memory records = settlement.getPayoutRecords(market);
        assertEq(records.length, 2);
        assertTrue(records[0].claimed);
        assertTrue(records[1].claimed);
    }

    function test_processPayout_revertsWhenTransferFails() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        // A settlement contract the pool has not authorised cannot move
        // collateral, and nothing may be recorded for such a payout
        MarketSettlement unwiredSettlement = new MarketSettlement(
            address(positionToken),
            address(factory),
            address(resolution)
        );
        unwiredSettlement.initiateSettlement(market, address(pool));

        vm.expectRevert(LiquidityPool.NotSettlement.selector);
        unwiredSettlement.processPayout(market, alice, 100 ether);

        MarketSettlement.Settlement memory s = unwiredSettlement.getSettlement(market);
        assertEq(s.distributedAmount, 0);
        assertEq(s.remainingAmount, 10_000 ether);
        assertEq(collateral.balanceOf(alice), 0);
        assertEq(pool.totalLiquidity(), 10_000 ether);
        assertEq(unwiredSettlement.getPayoutRecords(market).length, 0);
        assertEq(settlement.getPayoutRecords(market).length, 0);
    }

    function test_processPayout_revertsForZeroRecipient() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        vm.expectRevert(MarketSettlement.ZeroAddress.selector);
        settlement.processPayout(market, address(0), 100 ether);
    }

    function test_processPayout_revertsForUnauthorizedCaller() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));
        settlement.initiateSettlement(market, address(pool));

        vm.prank(bob);
        vm.expectRevert(MarketSettlement.NotAuthorized.selector);
        settlement.processPayout(market, alice, 100 ether);
    }

    function test_processPayout_acceptsAuthenticatedAllocation() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));
        settlement.initiateSettlement(market, address(pool));

        settlement.setPayoutAllocation(market, alice, 1000 ether);
        vm.prank(alice);
        settlement.processPayout(market, alice, 1000 ether);

        assertEq(settlement.getClaimedPayout(market, alice), 1000 ether);
        assertEq(collateral.balanceOf(alice), 1000 ether);
    }

    function test_settlementComplete() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        // Distribute all funds
        settlement.processPayout(market, alice, 10_000 ether);

        assertTrue(settlement.isSettlementComplete(market));

        // Collateral fully transferred out of the pool
        assertEq(collateral.balanceOf(alice), 10_000 ether);
        assertEq(pool.totalLiquidity(), 0);
        
        MarketSettlement.SettlementStatus status = settlement.getSettlementStatus(market);
        assertEq(uint256(status), uint256(MarketSettlement.SettlementStatus.COMPLETE));
    }

    function test_processPayout_revertsAlreadySettled() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));
        settlement.processPayout(market, alice, 10_000 ether);

        vm.expectRevert(MarketSettlement.AlreadySettled.selector);
        settlement.processPayout(market, bob, 100 ether);
    }

    function test_initiateSettlement_revertsForUnregisteredPool() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        vm.expectRevert(MarketSettlement.InvalidPool.selector);
        settlement.initiateSettlement(market, address(0xBAD));
    }

    function test_factoryStatus_tracksResolutionLifecycle() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));
        assertEq(
            uint256(factory.getMarketInfo(market).status),
            uint256(MarketFactory.MarketStatus.RESOLVED)
        );

        resolution.dispute(market, "evidence");
        assertEq(
            uint256(factory.getMarketInfo(market).status),
            uint256(MarketFactory.MarketStatus.DISPUTED)
        );

        vm.prank(admin);
        resolution.settleDispute(market, Resolution.Outcome.NO);
        assertEq(
            uint256(factory.getMarketInfo(market).status),
            uint256(MarketFactory.MarketStatus.RESOLVED)
        );

        vm.prank(admin);
        resolution.cancelMarket(market);
        assertEq(
            uint256(factory.getMarketInfo(market).status),
            uint256(MarketFactory.MarketStatus.CANCELLED)
        );
    }

    function test_resolve_revertsForUndefinedOutcome() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        vm.expectRevert(Resolution.InvalidOutcome.selector);
        resolution.resolve(market, Resolution.Outcome.NONE, bytes("data"));
    }

    function test_settleDispute_revertsForUndefinedOutcome() public {
        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));
        resolution.dispute(market, "evidence");

        vm.prank(admin);
        vm.expectRevert(Resolution.InvalidOutcome.selector);
        resolution.settleDispute(market, Resolution.Outcome.NONE);
    }

    function testFuzz_partialSettlement(uint128 amount1, uint128 amount2) public {
        uint256 total = 10_000 ether;
        vm.assume(amount1 > 0 && amount2 > 0);
        vm.assume(uint256(amount1) + uint256(amount2) <= total);

        vm.warp(block.timestamp + 3 hours);
        vm.prank(resolver);
        resolution.resolve(market, Resolution.Outcome.YES, bytes("data"));

        settlement.initiateSettlement(market, address(pool));

        settlement.processPayout(market, alice, amount1);
        settlement.processPayout(market, bob, amount2);

        MarketSettlement.Settlement memory s = settlement.getSettlement(market);
        assertEq(s.distributedAmount, uint256(amount1) + uint256(amount2));
        assertEq(s.remainingAmount, total - uint256(amount1) - uint256(amount2));
    }
}
