// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LiquidityPool} from "../src/LiquidityPool.sol";

/// @dev ERC20-like token that can be switched to return `false` instead of
///      moving funds (the failure mode of e.g. some legacy tokens).
contract FalseReturningToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public fail;

    function setFail(bool fail_) external {
        fail = fail_;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (fail) return false;
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (fail) return false;
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Liquidity pools reject false-returning collateral transfers (#1539).
contract LiquidityPoolSafeTransferTest is Test {
    LiquidityPool internal pool;
    FalseReturningToken internal token;

    address internal alice = makeAddr("alice");
    address internal resolution = makeAddr("resolution");

    function setUp() public {
        token = new FalseReturningToken();
        pool = new LiquidityPool(address(token), makeAddr("market"));
        pool.setResolution(resolution);

        token.mint(alice, 1_000 ether);
        vm.prank(alice);
        token.approve(address(pool), type(uint256).max);
    }

    function _deposit(uint256 amount) internal {
        vm.prank(alice);
        pool.deposit(amount);
    }

    function test_DepositWorksWithCompliantToken() public {
        _deposit(100 ether);
        assertEq(pool.lpBalanceOf(alice), 100 ether);
        assertEq(token.balanceOf(address(pool)), 100 ether);
    }

    function test_DepositRevertsWhenTransferFromReturnsFalse() public {
        token.setFail(true);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        pool.deposit(100 ether);

        assertEq(pool.lpBalanceOf(alice), 0);
        assertEq(pool.totalLiquidity(), 0);
    }

    function test_WithdrawRevertsWhenTransferReturnsFalse() public {
        _deposit(100 ether);
        token.setFail(true);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        pool.withdraw(100 ether);

        assertEq(pool.lpBalanceOf(alice), 100 ether);
        assertEq(pool.totalLiquidity(), 100 ether);
    }

    function test_ResolutionPayoutRevertsWhenTransferReturnsFalse() public {
        _deposit(100 ether);
        token.setFail(true);

        vm.prank(resolution);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(token)));
        pool.withdrawForResolution(alice, 40 ether);

        assertEq(pool.totalLiquidity(), 100 ether);
    }

    function test_WithdrawAndPayoutSucceedWithCompliantToken() public {
        _deposit(100 ether);

        vm.prank(alice);
        pool.withdraw(30 ether);
        vm.prank(resolution);
        pool.withdrawForResolution(alice, 20 ether);

        assertEq(token.balanceOf(alice), 950 ether);
        assertEq(pool.totalLiquidity(), 50 ether);
    }
}
