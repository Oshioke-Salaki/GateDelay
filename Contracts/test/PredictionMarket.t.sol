// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/ERC20Token.sol";
import "../src/MarketFactory.sol";
import "../src/PositionToken.sol";
import "../src/PredictionMarket.sol";

/// @title PredictionMarketTest
/// @notice Legacy (non-canonical) market coverage for:
///         - #1387: unified position-token id encoding and decoding
///         - #1388: transfer-consistent source of position ownership
///         - #1389: factory-provisioned scoped burn authority across mint/sell/redeem
///         - #1390: liquidity-provider shares and liability-bounded withdrawals
contract PredictionMarketTest is Test {
    uint256 internal constant WHOLE = 1e18;

    ERC20Token internal collateral;
    PositionToken internal positionToken;
    MarketFactory internal factory;

    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    address internal provider1 = address(0x11F1);
    address internal provider2 = address(0x11F2);

    function setUp() public {
        collateral = new ERC20Token(0);

        // Predict the factory deployment address so PositionToken can restrict
        // authorisation calls to the MarketFactory instance.
        uint256 factoryNonce = vm.getNonce(address(this)) + 1;
        address predictedFactory = vm.computeCreateAddress(address(this), factoryNonce);
        positionToken = new PositionToken(predictedFactory);
        factory = new MarketFactory(address(positionToken));

        collateral.mint(alice, 1_000 * WHOLE);
        collateral.mint(bob, 1_000 * WHOLE);
        collateral.mint(provider1, 1_000 * WHOLE);
        collateral.mint(provider2, 1_000 * WHOLE);
    }

    /// @dev Deploys a fresh legacy market (no canonical MarketMaker configured).
    function _createMarket() internal returns (PredictionMarket pm, uint256 deadline) {
        deadline = block.timestamp + 2 days;
        address market = factory.createMarket(address(collateral), deadline, 1, "ipfs://market");
        pm = PredictionMarket(payable(market));
    }

    function _approveAll(address who, address market) internal {
        vm.prank(who);
        collateral.approve(market, type(uint256).max);
    }

    function _seedLiquidity(address market, uint256 amount) internal {
        _approveAll(provider1, market);
        vm.prank(provider1);
        PredictionMarket(payable(market)).addLiquidity(amount);
    }

    // =========================================================================
    // #1387 — unified position-id encoding
    // =========================================================================

    function test_mintPosition_landsOnCanonicalPositionTokenIds() public {
        (PredictionMarket pm,) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);
        _approveAll(alice, address(pm));

        vm.prank(alice);
        pm.mintPosition(1, 1 * WHOLE);
        vm.prank(alice);
        pm.mintPosition(2, 1 * WHOLE);

        uint256 yesId = positionToken.yesId(address(pm));
        uint256 noId = positionToken.noId(address(pm));
        assertEq(positionToken.balanceOf(alice, yesId), 1 * WHOLE, "YES shares live at canonical yesId");
        assertEq(positionToken.balanceOf(alice, noId), 1 * WHOLE, "NO shares live at canonical noId");
        assertEq(positionToken.marketOf(yesId), address(pm));
        assertEq(positionToken.outcomeOf(yesId), 0);
        assertEq(positionToken.outcomeOf(noId), 1);
    }

    // =========================================================================
    // #1388 — transfer-consistent ownership source
    // =========================================================================

    function test_positionBalances_followErc1155Transfers() public {
        (PredictionMarket pm,) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);
        _approveAll(alice, address(pm));

        vm.prank(alice);
        pm.mintPosition(1, 1 * WHOLE);
        assertEq(pm.getPosition(alice, 1), 1 * WHOLE);
        assertEq(pm.positionBalance(alice, 1), 1 * WHOLE);

        uint256 yesId = positionToken.yesId(address(pm));
        vm.prank(alice);
        positionToken.safeTransferFrom(alice, bob, yesId, 4e17, "");

        assertEq(pm.getPosition(alice, 1), 6e17, "seller view must track token balance");
        assertEq(pm.getPosition(bob, 1), 4e17, "transferee view must track token balance");
        assertEq(pm.positionBalance(bob, 2), 0);
    }

    function test_burnPosition_revertsBeyondTokenBalance() public {
        (PredictionMarket pm,) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);
        _approveAll(alice, address(pm));

        vm.prank(alice);
        pm.mintPosition(1, 1 * WHOLE);

        vm.prank(alice);
        vm.expectRevert(PredictionMarket.InsufficientBalance.selector);
        pm.burnPosition(1, 1 * WHOLE + 1);
    }

    function test_fullLifecycle_mintTransferSellRedeemUsingTokenBalances() public {
        (PredictionMarket pm, uint256 deadline) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);
        _approveAll(alice, address(pm));

        vm.prank(alice);
        pm.mintPosition(1, 1 * WHOLE);

        // Transfer part of the position; the transferee, who never minted, can sell it.
        uint256 yesId = positionToken.yesId(address(pm));
        vm.prank(alice);
        positionToken.safeTransferFrom(alice, bob, yesId, 4e17, "");

        vm.prank(bob);
        pm.burnPosition(1, 4e17);
        assertEq(positionToken.balanceOf(bob, yesId), 0);

        vm.prank(alice);
        pm.burnPosition(1, 1e17);
        assertEq(positionToken.balanceOf(alice, yesId), 5e17);

        // Resolve and redeem: payout is based purely on token balances.
        vm.warp(deadline + 1);
        vm.prank(address(factory));
        pm.resolve(1);

        uint256 aliceBefore = collateral.balanceOf(alice);
        vm.prank(alice);
        pm.redeem();
        assertEq(collateral.balanceOf(alice) - aliceBefore, 5e17, "redeem pays remaining token balance");
        assertEq(positionToken.balanceOf(alice, yesId), 0);
        assertEq(pm.positionBalance(alice, 1), 0);

        vm.prank(bob);
        vm.expectRevert(PredictionMarket.ZeroAmount.selector);
        pm.redeem();
    }

    // =========================================================================
    // #1389 — scoped burn authority provisioned during deployment
    // =========================================================================

    function test_deployedMarketBurnsOnlyItsOwnPositionIds() public {
        (PredictionMarket pmA,) = _createMarket();
        (PredictionMarket pmB,) = _createMarket();

        assertTrue(positionToken.isAuthorisedBurnerFor(address(pmA), address(pmA)));
        assertTrue(positionToken.isAuthorisedBurnerFor(address(pmB), address(pmB)));
        assertFalse(positionToken.isAuthorisedBurnerFor(address(pmA), address(pmB)));

        // Unauthorised third parties cannot burn holders' tokens.
        _seedLiquidity(address(pmA), 2 * WHOLE);
        _approveAll(alice, address(pmA));
        vm.prank(alice);
        pmA.mintPosition(1, 1 * WHOLE);

        uint256 yesId = positionToken.yesId(address(pmA));
        vm.prank(bob);
        vm.expectRevert(PositionToken.UnauthorisedBurner.selector);
        positionToken.burn(alice, yesId, 1);
    }

    // =========================================================================
    // #1390 — liquidity-provider ownership and withdrawal
    // =========================================================================

    function test_addLiquidity_mintsProportionalProviderShares() public {
        (PredictionMarket pm,) = _createMarket();

        _approveAll(provider1, address(pm));
        vm.prank(provider1);
        pm.addLiquidity(2 * WHOLE);

        _approveAll(provider2, address(pm));
        vm.prank(provider2);
        pm.addLiquidity(1 * WHOLE);

        assertEq(pm.liquiditySharesOf(provider1), 2 * WHOLE);
        assertEq(pm.liquiditySharesOf(provider2), 1 * WHOLE);
        assertEq(pm.totalLiquidityShares(), 3 * WHOLE);
        assertEq(pm.totalLiquidity(), 3 * WHOLE);
    }

    function test_withdrawLiquidity_paysUnreservedCollateralProRata() public {
        (PredictionMarket pm,) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);

        _approveAll(provider2, address(pm));
        vm.prank(provider2);
        pm.addLiquidity(1 * WHOLE);

        // Alice's mint creates a 1e18 redemption liability.
        _approveAll(alice, address(pm));
        vm.prank(alice);
        pm.mintPosition(1, 1 * WHOLE);
        assertEq(pm.withdrawableLiquidity(), 3 * WHOLE, "payments plus liquidity minus max liability");

        uint256 provider1Before = collateral.balanceOf(provider1);
        vm.prank(provider1);
        pm.withdrawLiquidity(1 * WHOLE); // half of provider1's shares
        assertEq(
            collateral.balanceOf(provider1) - provider1Before, 1 * WHOLE, "half the withdrawable pool"
        );
        assertEq(pm.liquiditySharesOf(provider1), 1 * WHOLE);
        assertEq(pm.totalLiquidityShares(), 2 * WHOLE);
        assertEq(pm.totalLiquidity(), 3 * WHOLE);

        // Alice sells her whole position: liability clears, residual becomes withdrawable.
        vm.prank(alice);
        pm.burnPosition(1, 1 * WHOLE);
        assertEq(pm.withdrawableLiquidity(), 3 * WHOLE);

        uint256 provider1Residual = collateral.balanceOf(provider1);
        vm.prank(provider1);
        pm.withdrawLiquidity(1 * WHOLE);
        assertEq(collateral.balanceOf(provider1) - provider1Residual, 15e17);

        uint256 provider2Residual = collateral.balanceOf(provider2);
        vm.prank(provider2);
        pm.withdrawLiquidity(1 * WHOLE);
        assertEq(collateral.balanceOf(provider2) - provider2Residual, 15e17);

        assertEq(pm.totalLiquidityShares(), 0);
        assertEq(pm.totalLiquidity(), 0);
    }

    function test_withdrawLiquidity_revertsWhenFullyReserved() public {
        (PredictionMarket pm,) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);

        _approveAll(alice, address(pm));
        vm.prank(alice);
        pm.mintPosition(1, 1 * WHOLE);
        assertEq(pm.withdrawableLiquidity(), 2 * WHOLE, "liquidity plus payment minus liability");

        // Defensive guard: unbacked position supply (e.g. from an authorised but
        // unpaid mint) reserves the entire pool, so withdrawals must not drain it.
        assertTrue(positionToken.isAuthorisedMinter(address(pm), address(pm)), "market mints its namespace");
        uint256 unbackedId = positionToken.yesId(address(pm));
        vm.prank(address(pm));
        positionToken.mint(alice, unbackedId, 5 * WHOLE, "");
        assertEq(pm.withdrawableLiquidity(), 0, "unbacked supply must reserve the pool");

        vm.prank(provider1);
        vm.expectRevert(PredictionMarket.NoWithdrawableLiquidity.selector);
        pm.withdrawLiquidity(1 * WHOLE);
    }

    function test_withdrawLiquidity_revertsOnInvalidSharesAndState() public {
        (PredictionMarket pm,) = _createMarket();
        _seedLiquidity(address(pm), 2 * WHOLE);

        vm.prank(provider1);
        vm.expectRevert(PredictionMarket.ZeroAmount.selector);
        pm.withdrawLiquidity(0);

        vm.prank(provider1);
        vm.expectRevert(PredictionMarket.InsufficientShares.selector);
        pm.withdrawLiquidity(2 * WHOLE + 1);

        vm.prank(bob);
        vm.expectRevert(PredictionMarket.InsufficientShares.selector);
        pm.withdrawLiquidity(1);

        factory.pauseMarket(address(pm));
        vm.prank(provider1);
        vm.expectRevert(PredictionMarket.InvalidMarketState.selector);
        pm.withdrawLiquidity(1 * WHOLE);
    }
}
