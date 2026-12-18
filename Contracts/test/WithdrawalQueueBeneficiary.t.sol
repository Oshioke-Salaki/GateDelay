// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../src/WithdrawalQueue.sol";

contract BeneficiaryToken is ERC20 {
    constructor() ERC20("Collateral", "COL") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Minimal vault acting as the queue's entitlement source.
contract BeneficiaryVault is IWithdrawalEntitlement {
    WithdrawalQueue public immutable queue;
    mapping(address => uint256) public released;
    mapping(address => uint256) public consumed;

    constructor(WithdrawalQueue queue_) {
        queue = queue_;
    }

    function requestFor(address user, IERC20 token, uint256 amount) external returns (uint256) {
        return queue.requestFor(user, token, amount);
    }

    function requestSelf(IERC20 token, uint256 amount) external returns (uint256) {
        return queue.request(token, amount);
    }

    function reserveWithdrawal(address, uint256 amount) external pure returns (uint256) {
        return amount;
    }

    function releaseWithdrawal(address user, uint256 amount) external {
        released[user] += amount;
    }

    function consumeWithdrawal(address user, uint256 amount) external {
        consumed[user] += amount;
    }
}

/// @notice Vault-originated withdrawal requests keep their beneficiary (#1537).
contract WithdrawalQueueBeneficiaryTest is Test {
    WithdrawalQueue internal queue;
    BeneficiaryToken internal token;
    BeneficiaryVault internal vault;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal mallory = makeAddr("mallory");

    function setUp() public {
        queue = new WithdrawalQueue(owner);
        token = new BeneficiaryToken();
        vault = new BeneficiaryVault(queue);

        vm.startPrank(owner);
        queue.addSupportedToken(address(token));
        queue.setEntitlementSource(address(vault));
        vm.stopPrank();

        token.mint(address(queue), 1_000 ether);
    }

    function test_RequestForRecordsAndPaysBeneficiary() public {
        uint256 id = vault.requestFor(alice, token, 100 ether);

        WithdrawalQueue.Request memory r = queue.getRequest(id);
        assertEq(r.user, alice);
        assertEq(queue.userRequests(alice).length, 1);
        assertEq(queue.userRequests(address(vault)).length, 0);

        vm.prank(owner);
        queue.processNext();

        assertEq(token.balanceOf(alice), 100 ether);
        assertEq(token.balanceOf(address(vault)), 0);
        assertEq(vault.consumed(alice), 100 ether);
    }

    function test_BeneficiaryCanCancel() public {
        uint256 id = vault.requestFor(alice, token, 40 ether);

        vm.prank(alice);
        queue.cancel(id);

        assertEq(uint256(queue.statusOf(id)), uint256(WithdrawalQueue.Status.CANCELLED));
        assertEq(vault.released(alice), 40 ether);
    }

    function test_RequestForEmitsBeneficiary() public {
        vm.expectEmit(true, true, true, true, address(queue));
        emit WithdrawalQueue.WithdrawalRequested(1, alice, address(token), 10 ether);
        vault.requestFor(alice, token, 10 ether);
    }

    function test_RequestForRejectsNonVault() public {
        vm.prank(mallory);
        vm.expectRevert(WithdrawalQueue.NotAuthorizedVault.selector);
        queue.requestFor(mallory, token, 10 ether);
    }

    function test_RequestForRejectsWhenVaultNotSet() public {
        WithdrawalQueue fresh = new WithdrawalQueue(owner);
        vm.prank(owner);
        fresh.addSupportedToken(address(token));

        vm.expectRevert(WithdrawalQueue.NotAuthorizedVault.selector);
        fresh.requestFor(alice, token, 10 ether);
    }

    function test_RequestForRejectsZeroBeneficiary() public {
        vm.expectRevert(WithdrawalQueue.ZeroAddress.selector);
        vault.requestFor(address(0), token, 10 ether);
    }

    function test_RequestForValidatesTokenAndAmount() public {
        vm.expectRevert(WithdrawalQueue.ZeroAmount.selector);
        vault.requestFor(alice, token, 0);

        BeneficiaryToken other = new BeneficiaryToken();
        vm.expectRevert(WithdrawalQueue.UnsupportedToken.selector);
        vault.requestFor(alice, other, 1 ether);
    }

    function test_VaultSelfRequestStillPaysVault() public {
        uint256 id = vault.requestSelf(token, 5 ether);
        assertEq(queue.getRequest(id).user, address(vault));

        vm.prank(owner);
        queue.processNext();
        assertEq(token.balanceOf(address(vault)), 5 ether);
    }
}
