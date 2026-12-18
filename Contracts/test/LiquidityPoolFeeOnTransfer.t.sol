// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LiquidityPool} from "../src/LiquidityPool.sol";

/// @dev ERC20 that burns `feeBps` of every transfer.
contract FeeOnTransferToken is ERC20 {
    uint256 public feeBps;

    constructor(uint256 feeBps_) ERC20("Fee", "FEE") {
        feeBps = feeBps_;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0) && feeBps != 0) {
            uint256 fee = (value * feeBps) / 10_000;
            super._update(from, address(0), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

/// @notice LP claims follow the collateral actually received (#1540).
contract LiquidityPoolFeeOnTransferTest is Test {
    event LiquidityChanged(address indexed provider, bool isDeposit, uint256 collateralAmount, uint256 lpAmount);

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function _pool(uint256 feeBps) internal returns (LiquidityPool pool, FeeOnTransferToken token) {
        token = new FeeOnTransferToken(feeBps);
        pool = new LiquidityPool(address(token), makeAddr("market"));
        for (uint256 i; i < 2; i++) {
            address user = i == 0 ? alice : bob;
            token.mint(user, 1_000 ether);
            vm.prank(user);
            token.approve(address(pool), type(uint256).max);
        }
    }

    function test_MintsForReceivedAmount() public {
        (LiquidityPool pool, FeeOnTransferToken token) = _pool(100); // 1% fee

        vm.expectEmit(true, false, false, true, address(pool));
        emit LiquidityChanged(alice, true, 99 ether, 99 ether);
        vm.prank(alice);
        pool.deposit(100 ether);

        assertEq(token.balanceOf(address(pool)), 99 ether);
        assertEq(pool.totalLiquidity(), 99 ether);
        assertEq(pool.lpBalanceOf(alice), 99 ether);
    }

    function test_LiquidityNeverExceedsBalance() public {
        (LiquidityPool pool, FeeOnTransferToken token) = _pool(250); // 2.5% fee

        vm.prank(alice);
        pool.deposit(100 ether);
        vm.prank(bob);
        pool.deposit(40 ether);

        assertEq(pool.totalLiquidity(), token.balanceOf(address(pool)));
        // Bob receives 39 of 40: LP = 39 * supply(97.5) / liquidity(97.5).
        assertEq(pool.lpBalanceOf(bob), 39 ether);

        // Everyone can exit: the pool is never asked for more than it holds.
        uint256 aliceLp = pool.lpBalanceOf(alice);
        uint256 bobLp = pool.lpBalanceOf(bob);
        vm.prank(alice);
        pool.withdraw(aliceLp);
        vm.prank(bob);
        pool.withdraw(bobLp);
        assertEq(pool.totalLiquidity(), 0);
    }

    function test_StandardTokenUnchanged() public {
        (LiquidityPool pool,) = _pool(0);

        vm.prank(alice);
        pool.deposit(100 ether);
        assertEq(pool.totalLiquidity(), 100 ether);
        assertEq(pool.lpBalanceOf(alice), 100 ether);
    }

    function test_RevertsWhenNothingArrives() public {
        (LiquidityPool pool,) = _pool(10_000); // 100% fee

        vm.prank(alice);
        vm.expectRevert(LiquidityPool.ZeroDepositAmount.selector);
        pool.deposit(100 ether);
    }
}
