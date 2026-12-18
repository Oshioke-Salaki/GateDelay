// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../src/WithdrawalQueue.sol";

contract FundingToken is ERC20 {
    constructor(string memory symbol_) ERC20(symbol_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Entitlement source that grants every reservation.
contract OpenEntitlement is IWithdrawalEntitlement {
    function reserveWithdrawal(address, uint256 amount) external pure returns (uint256) {
        return amount;
    }

    function releaseWithdrawal(address, uint256) external {}

    function consumeWithdrawal(address, uint256) external {}
}

/// @notice Per-token liability and funding views (#1538).
contract WithdrawalQueueFundingTest is Test {
    WithdrawalQueue internal queue;
    FundingToken internal usdc;
    FundingToken internal dai;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public {
        queue = new WithdrawalQueue(owner);
        usdc = new FundingToken("USDC");
        dai = new FundingToken("DAI");

        vm.startPrank(owner);
        queue.addSupportedToken(address(usdc));
        queue.addSupportedToken(address(dai));
        queue.setEntitlementSource(address(new OpenEntitlement()));
        vm.stopPrank();
    }

    function test_EmptyQueueReportsZero() public view {
        WithdrawalQueue.FundingStatus memory s = queue.fundingStatus(usdc);
        assertEq(s.pendingLiability, 0);
        assertEq(s.quarantinedLiability, 0);
        assertEq(s.balance, 0);
        assertEq(s.available, 0);
        assertEq(s.deficit, 0);
    }

    function test_UnfundedRequestsShowDeficit() public {
        vm.prank(alice);
        queue.request(usdc, 70 ether);
        vm.prank(bob);
        queue.request(usdc, 30 ether);
        usdc.mint(address(queue), 40 ether);

        assertEq(queue.pendingLiability(usdc), 100 ether);
        assertEq(queue.totalLiability(usdc), 100 ether);
        assertEq(queue.quarantinedLiability(usdc), 0);
        assertEq(queue.fundingDeficit(usdc), 60 ether);

        WithdrawalQueue.FundingStatus memory s = queue.fundingStatus(usdc);
        assertEq(s.balance, 40 ether);
        assertEq(s.available, 0);
        assertEq(s.deficit, 60 ether);
    }

    function test_SurplusShowsAvailable() public {
        vm.prank(alice);
        queue.request(usdc, 25 ether);
        usdc.mint(address(queue), 100 ether);

        WithdrawalQueue.FundingStatus memory s = queue.fundingStatus(usdc);
        assertEq(s.pendingLiability, 25 ether);
        assertEq(s.balance, 100 ether);
        assertEq(s.available, 75 ether);
        assertEq(s.deficit, 0);
        assertEq(queue.fundingDeficit(usdc), 0);
    }

    function test_LiabilitiesAreTrackedPerToken() public {
        vm.prank(alice);
        queue.request(usdc, 10 ether);
        vm.prank(alice);
        queue.request(dai, 3 ether);
        dai.mint(address(queue), 5 ether);

        assertEq(queue.pendingLiability(usdc), 10 ether);
        assertEq(queue.pendingLiability(dai), 3 ether);
        assertEq(queue.fundingDeficit(usdc), 10 ether);
        assertEq(queue.fundingDeficit(dai), 0);
        assertEq(queue.fundingStatus(dai).available, 2 ether);
    }

    function test_ViewsFollowProcessingAndCancellation() public {
        vm.prank(alice);
        queue.request(usdc, 10 ether);
        vm.prank(bob);
        uint256 bobId = queue.request(usdc, 20 ether);
        usdc.mint(address(queue), 50 ether);

        vm.prank(owner);
        queue.processNext(); // pays alice 10

        assertEq(queue.pendingLiability(usdc), 20 ether);
        assertEq(queue.fundingStatus(usdc).balance, 40 ether);
        assertEq(queue.fundingStatus(usdc).available, 20 ether);

        vm.prank(bob);
        queue.cancel(bobId);

        assertEq(queue.pendingLiability(usdc), 0);
        assertEq(queue.fundingStatus(usdc).available, 40 ether);
    }
}
