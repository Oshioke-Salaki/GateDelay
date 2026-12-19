// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../src/WithdrawalQueue.sol";

/// @dev Standard ERC20 with optional per-recipient blacklist for testing failed transfers.
contract ControllableToken is ERC20 {
    error BlacklistedRecipient(address account);

    mapping(address => bool) public blacklisted;

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlacklisted(address account, bool blocked) external {
        blacklisted[account] = blocked;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        if (blacklisted[to]) revert BlacklistedRecipient(to);
        return super.transfer(to, amount);
    }
}

/// @dev ERC20 that returns `false` on transfer failure instead of reverting.
contract FalseReturningToken is IERC20 {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;
    uint256 public override totalSupply;
    bool public forceFalse;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
    }

    function setForceFalse(bool v) external {
        forceFalse = v;
    }

    function transfer(address to, uint256 amount) external override returns (bool) {
        if (forceFalse || balanceOf[msg.sender] < amount) {
            return false;
        }
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        if (forceFalse || balanceOf[from] < amount || allowance[from][msg.sender] < amount) {
            return false;
        }
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
        return true;
    }
}

/// @dev USDT-style ERC20 whose `transfer` returns no data (0 bytes) on success.
contract VoidReturnToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "insufficient");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

/// @dev Strict entitlement vault tracking exact per-user balances, active reservations,
///      released totals, and consumed totals. Reverts on underflow if a reservation is
///      released or consumed in the wrong vault.
contract StrictEntitlementVault is IWithdrawalEntitlement {
    error UnauthorizedQueue();
    error InsufficientActiveReservation();

    WithdrawalQueue public immutable queue;
    mapping(address => uint256) public availableEntitlement;
    mapping(address => uint256) public activeReserved;
    mapping(address => uint256) public totalReserved;
    mapping(address => uint256) public totalReleased;
    mapping(address => uint256) public totalConsumed;

    constructor(WithdrawalQueue queue_) {
        queue = queue_;
    }

    function grantEntitlement(address user, uint256 amount) external {
        availableEntitlement[user] += amount;
    }

    function requestForUser(address beneficiary, IERC20 token, uint256 amount) external returns (uint256 id) {
        require(availableEntitlement[beneficiary] >= amount, "insufficient entitlement");
        availableEntitlement[beneficiary] -= amount;
        activeReserved[beneficiary] += amount;
        totalReserved[beneficiary] += amount;
        return queue.requestFor(beneficiary, token, amount);
    }

    function reserveWithdrawal(address user, uint256 amount) external returns (uint256 reserved) {
        if (msg.sender != address(queue)) revert UnauthorizedQueue();
        if (availableEntitlement[user] < amount) return availableEntitlement[user];
        availableEntitlement[user] -= amount;
        activeReserved[user] += amount;
        totalReserved[user] += amount;
        return amount;
    }

    function releaseWithdrawal(address user, uint256 amount) external {
        if (msg.sender != address(queue)) revert UnauthorizedQueue();
        if (activeReserved[user] < amount) revert InsufficientActiveReservation();
        activeReserved[user] -= amount;
        availableEntitlement[user] += amount;
        totalReleased[user] += amount;
    }

    function consumeWithdrawal(address user, uint256 amount) external {
        if (msg.sender != address(queue)) revert UnauthorizedQueue();
        if (activeReserved[user] < amount) revert InsufficientActiveReservation();
        activeReserved[user] -= amount;
        totalConsumed[user] += amount;
    }
}

/// @dev ERC20 that attempts a reentrant call into `WithdrawalQueue` on `transfer`.
contract ReentrantCallbackToken is ERC20 {
    WithdrawalQueue public immutable queue;
    bool public attackOnTransfer;

    constructor(WithdrawalQueue queue_) ERC20("Reentrant", "REENT") {
        queue = queue_;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setAttackOnTransfer(bool enabled) external {
        attackOnTransfer = enabled;
    }

    function transfer(address to, uint256 amount) public override returns (bool) {
        bool ok = super.transfer(to, amount);
        if (attackOnTransfer) {
            // Re-entering `processNext` hits `nonReentrant` and reverts this token transfer,
            // which `WithdrawalQueue` safely isolates into `Status.QUARANTINED`.
            queue.processNext(IERC20(address(this)));
        }
        return ok;
    }
}

/// @title WithdrawalQueueIsolationQuarantineTest
/// @notice Regression and unit tests for issues #1533, #1534, #1535, and #1536.
contract WithdrawalQueueIsolationQuarantineTest is Test {
    WithdrawalQueue internal queue;
    ControllableToken internal tokenA;
    ControllableToken internal tokenB;
    ControllableToken internal tokenC;
    StrictEntitlementVault internal vaultA;
    StrictEntitlementVault internal vaultB;

    address internal owner = makeAddr("owner");
    address internal processor = makeAddr("processor");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal dave = makeAddr("dave");

    function setUp() public {
        queue = new WithdrawalQueue(owner);
        tokenA = new ControllableToken("Token A", "TKA");
        tokenB = new ControllableToken("Token B", "TKB");
        tokenC = new ControllableToken("Token C", "TKC");

        vaultA = new StrictEntitlementVault(queue);
        vaultB = new StrictEntitlementVault(queue);

        vm.startPrank(owner);
        queue.addProcessor(processor);
        queue.addSupportedToken(address(tokenA));
        queue.addSupportedToken(address(tokenB));
        queue.addSupportedToken(address(tokenC));
        queue.setEntitlementSource(address(vaultA));
        vm.stopPrank();

        vaultA.grantEntitlement(alice, 100_000 ether);
        vaultA.grantEntitlement(bob, 100_000 ether);
        vaultA.grantEntitlement(carol, 100_000 ether);
        vaultA.grantEntitlement(dave, 100_000 ether);

        vaultB.grantEntitlement(alice, 100_000 ether);
        vaultB.grantEntitlement(bob, 100_000 ether);
        vaultB.grantEntitlement(carol, 100_000 ether);
        vaultB.grantEntitlement(dave, 100_000 ether);
    }

    // =========================================================================
    // #1533 — Documented withdrawal quarantine transition
    // =========================================================================

    function test_1533_FailedTransferEntersQuarantinePreservesEntitlementAndRecoversOnce() public {
        // Queue only holds 60 TKA; Alice requests 100 TKA (unfundable), Bob requests 50 TKA (fundable).
        tokenA.mint(address(queue), 60 ether);

        vm.prank(alice);
        uint256 aliceId = queue.request(tokenA, 100 ether);
        vm.prank(bob);
        uint256 bobId = queue.request(tokenA, 50 ether);

        // Attempt head processing: Alice's 100 TKA transfer fails and transitions to QUARANTINED.
        vm.expectEmit(true, true, true, true, address(queue));
        emit WithdrawalQueue.WithdrawalQuarantined(aliceId, alice, address(tokenA), 100 ether);
        vm.prank(processor);
        uint256 handled = queue.processNext(tokenA);
        assertEq(handled, aliceId);

        // Verify Alice's request state, liability retention, and preserved reservation.
        WithdrawalQueue.Request memory rAlice = queue.getRequest(aliceId);
        assertEq(uint8(rAlice.status), uint8(WithdrawalQueue.Status.QUARANTINED));
        assertEq(rAlice.settledAt, 0);
        assertEq(rAlice.reserved, 100 ether);
        assertEq(vaultA.activeReserved(alice), 100 ether);
        assertEq(vaultA.totalConsumed(alice), 0);
        assertEq(vaultA.totalReleased(alice), 0);

        assertEq(queue.pendingLiability(tokenA), 50 ether);
        assertEq(queue.quarantinedLiability(tokenA), 100 ether);
        assertEq(queue.totalLiability(tokenA), 150 ether);
        assertEq(queue.queueLength(tokenA), 1);
        assertEq(queue.head(tokenA), bobId);

        // Quarantined request cannot be user-cancelled directly while in quarantine.
        vm.prank(alice);
        vm.expectRevert(WithdrawalQueue.InvalidStatus.selector);
        queue.cancel(aliceId);

        // Bob's 50 TKA request is NOT blocked and settles cleanly.
        vm.prank(processor);
        uint256 settledBob = queue.processNext(tokenA);
        assertEq(settledBob, bobId);
        assertEq(tokenA.balanceOf(bob), 50 ether);
        assertEq(vaultA.totalConsumed(bob), 50 ether);
        assertEq(queue.pendingLiability(tokenA), 0);
        assertEq(queue.quarantinedLiability(tokenA), 100 ether);
        assertEq(queue.totalLiability(tokenA), 100 ether);

        // Recovery retry while still underfunded (only 10 TKA left) keeps QUARANTINED state.
        vm.prank(processor);
        bool paidEarly = queue.recoverQuarantined(aliceId, false);
        assertFalse(paidEarly);
        assertEq(uint8(queue.statusOf(aliceId)), uint8(WithdrawalQueue.Status.QUARANTINED));
        assertEq(vaultA.activeReserved(alice), 100 ether);
        assertEq(queue.quarantinedLiability(tokenA), 100 ether);

        // Top up queue with 90 TKA (total 100 TKA) and recover Alice's request.
        tokenA.mint(address(queue), 90 ether);
        vm.prank(processor);
        bool paid = queue.recoverQuarantined(aliceId, false);
        assertTrue(paid);

        assertEq(tokenA.balanceOf(alice), 100 ether);
        assertEq(uint8(queue.statusOf(aliceId)), uint8(WithdrawalQueue.Status.PROCESSED));
        assertGt(queue.getRequest(aliceId).settledAt, 0);
        assertEq(queue.getRequest(aliceId).reserved, 0);
        assertEq(vaultA.activeReserved(alice), 0);
        assertEq(vaultA.totalConsumed(alice), 100 ether);
        assertEq(queue.pendingLiability(tokenA), 0);
        assertEq(queue.quarantinedLiability(tokenA), 0);
        assertEq(queue.totalLiability(tokenA), 0);

        // Recovering a second time reverts — single recovery enforced.
        vm.prank(processor);
        vm.expectRevert(WithdrawalQueue.NotQuarantined.selector);
        queue.recoverQuarantined(aliceId, false);
    }

    function test_1533_BlacklistedRecipientQuarantinedAndCancelOnFailedRecoveryReleasesEntitlement() public {
        tokenA.mint(address(queue), 500 ether);
        tokenA.setBlacklisted(alice, true);

        vm.prank(alice);
        uint256 aliceId = queue.request(tokenA, 80 ether);
        vm.prank(bob);
        uint256 bobId = queue.request(tokenA, 40 ether);

        // Alice is blacklisted -> quarantined; Bob settles immediately after.
        vm.startPrank(processor);
        assertEq(queue.processNext(tokenA), aliceId);
        assertEq(uint8(queue.statusOf(aliceId)), uint8(WithdrawalQueue.Status.QUARANTINED));

        assertEq(queue.processNext(tokenA), bobId);
        assertEq(uint8(queue.statusOf(bobId)), uint8(WithdrawalQueue.Status.PROCESSED));
        assertEq(tokenA.balanceOf(bob), 40 ether);

        // Retry with cancelIfFails = true while Alice remains blacklisted cancels & releases entitlement.
        bool paid = queue.recoverQuarantined(aliceId, true);
        vm.stopPrank();

        assertFalse(paid);
        assertEq(uint8(queue.statusOf(aliceId)), uint8(WithdrawalQueue.Status.CANCELLED));
        assertEq(queue.getRequest(aliceId).reserved, 0);
        assertEq(vaultA.activeReserved(alice), 0);
        assertEq(vaultA.totalReleased(alice), 80 ether);
        assertEq(vaultA.totalConsumed(alice), 0);
        assertEq(queue.quarantinedLiability(tokenA), 0);
        assertEq(queue.totalLiability(tokenA), 0);

        // Cannot recover again after cancellation.
        vm.prank(processor);
        vm.expectRevert(WithdrawalQueue.NotQuarantined.selector);
        queue.recoverQuarantined(aliceId, false);
    }

    function test_1533_FalseReturningAndVoidReturningTokensHandledSafely() public {
        FalseReturningToken falseToken = new FalseReturningToken();
        VoidReturnToken voidToken = new VoidReturnToken();

        vm.startPrank(owner);
        queue.addSupportedToken(address(falseToken));
        queue.addSupportedToken(address(voidToken));
        vm.stopPrank();

        // 1. Token returning `false` on transfer enters quarantine instead of silently settling.
        falseToken.mint(address(queue), 100 ether);
        falseToken.setForceFalse(true);

        vm.prank(alice);
        uint256 falseId = queue.request(IERC20(address(falseToken)), 25 ether);

        vm.prank(processor);
        queue.processNext(IERC20(address(falseToken)));
        assertEq(uint8(queue.statusOf(falseId)), uint8(WithdrawalQueue.Status.QUARANTINED));
        assertEq(vaultA.activeReserved(alice), 25 ether);

        falseToken.setForceFalse(false);
        vm.prank(processor);
        assertTrue(queue.recoverQuarantined(falseId, false));
        assertEq(falseToken.balanceOf(alice), 25 ether);
        assertEq(vaultA.totalConsumed(alice), 25 ether);

        // 2. Void-returning token (USDT style) settles when funded and quarantines when underfunded.
        vm.prank(bob);
        uint256 voidId1 = queue.request(IERC20(address(voidToken)), 30 ether);
        vm.prank(bob);
        uint256 voidId2 = queue.request(IERC20(address(voidToken)), 30 ether);

        voidToken.mint(address(queue), 30 ether);

        vm.startPrank(processor);
        queue.processNext(IERC20(address(voidToken)));
        assertEq(uint8(queue.statusOf(voidId1)), uint8(WithdrawalQueue.Status.PROCESSED));
        assertEq(voidToken.balanceOf(bob), 30 ether);

        queue.processNext(IERC20(address(voidToken)));
        assertEq(uint8(queue.statusOf(voidId2)), uint8(WithdrawalQueue.Status.QUARANTINED));
        vm.stopPrank();
    }

    // =========================================================================
    // #1534 — Isolate withdrawal progress by collateral token
    // =========================================================================

    function test_1534_UnfundedTokenADoesNotBlockTokenBOrTokenCAndPreservesPerTokenFifo() public {
        // Leave Token A completely unfunded (0 balance); fund Token B and Token C.
        tokenB.mint(address(queue), 500 ether);
        tokenC.mint(address(queue), 500 ether);

        vm.prank(alice);
        uint256 a1 = queue.request(tokenA, 100 ether);
        vm.prank(bob);
        uint256 b1 = queue.request(tokenB, 40 ether);
        vm.prank(carol);
        uint256 a2 = queue.request(tokenA, 60 ether);
        vm.prank(dave);
        uint256 c1 = queue.request(tokenC, 15 ether);
        vm.prank(alice);
        uint256 b2 = queue.request(tokenB, 70 ether);
        vm.prank(bob);
        uint256 b3 = queue.request(tokenB, 25 ether);

        // Cancel middle Token B entry (b2) to verify FIFO order [b1, b3] is preserved for Token B.
        vm.prank(alice);
        queue.cancel(b2);

        assertEq(queue.queueLength(tokenA), 2);
        assertEq(queue.queueLength(tokenB), 2);
        assertEq(queue.queueLength(tokenC), 1);
        assertEq(queue.queueLength(), 5);

        // Process Token B and Token C independently while Token A sits completely untouched & unfunded.
        vm.startPrank(processor);
        assertEq(queue.processNext(tokenB), b1);
        assertEq(queue.processNext(tokenB), b3);
        assertEq(queue.processNext(tokenC), c1);

        // Token B and Token C queues are now empty.
        vm.expectRevert(WithdrawalQueue.QueueEmpty.selector);
        queue.processNext(tokenB);
        vm.expectRevert(WithdrawalQueue.QueueEmpty.selector);
        queue.processNext(tokenC);
        vm.stopPrank();

        assertEq(tokenB.balanceOf(bob), 65 ether);
        assertEq(tokenC.balanceOf(dave), 15 ether);

        // Token A requests are still PENDING in strict FIFO order [a1, a2].
        assertEq(queue.queueLength(tokenA), 2);
        assertEq(queue.queueLength(), 2);
        assertEq(queue.head(tokenA), a1);
        uint256[] memory pendingA = queue.pendingIds(tokenA);
        assertEq(pendingA.length, 2);
        assertEq(pendingA[0], a1);
        assertEq(pendingA[1], a2);

        // Fund Token A and verify strict FIFO settlement [a1, a2].
        tokenA.mint(address(queue), 160 ether);
        vm.startPrank(processor);
        assertEq(queue.processNext(tokenA), a1);
        assertEq(queue.processNext(tokenA), a2);
        vm.stopPrank();

        assertEq(tokenA.balanceOf(alice), 100 ether);
        assertEq(tokenA.balanceOf(carol), 60 ether);
        assertEq(queue.queueLength(), 0);
    }

    function test_1534_GlobalProcessNextQuarantinesUnfundedAssetAndSettlesNextAsset() public {
        // Token A has 0 balance; Token B is funded.
        tokenB.mint(address(queue), 100 ether);

        vm.prank(alice);
        uint256 a1 = queue.request(tokenA, 50 ether);
        vm.prank(bob);
        uint256 b1 = queue.request(tokenB, 50 ether);

        vm.startPrank(processor);
        // First global processNext quarantines unfunded Token A rather than reverting.
        assertEq(queue.processNext(), a1);
        assertEq(uint8(queue.statusOf(a1)), uint8(WithdrawalQueue.Status.QUARANTINED));

        // Second global processNext settles funded Token B.
        assertEq(queue.processNext(), b1);
        assertEq(uint8(queue.statusOf(b1)), uint8(WithdrawalQueue.Status.PROCESSED));
        vm.stopPrank();

        assertEq(tokenB.balanceOf(bob), 50 ether);
    }

    // =========================================================================
    // #1535 — Bind withdrawal reservations to the source that created them
    // =========================================================================

    function test_1535_RotatingVaultNeverReleasesOrConsumesInWrongEntitlementContract() public {
        tokenA.mint(address(queue), 1_000 ether);

        // Create 4 requests under vaultA:
        // - id1: user request -> cancelled AFTER vault rotation
        // - id2: user request -> settled AFTER vault rotation
        // - id3: vaultA.requestFor -> cancelled AFTER vault rotation
        // - id4: user request -> quarantined BEFORE rotation, recovered AFTER rotation
        // - id5: user request -> quarantined BEFORE rotation, cancelled via recovery AFTER rotation
        vm.prank(alice);
        uint256 id1 = queue.request(tokenA, 10 ether);
        vm.prank(bob);
        uint256 id2 = queue.request(tokenA, 20 ether);
        uint256 id3 = vaultA.requestForUser(carol, tokenA, 30 ether);

        tokenA.setBlacklisted(dave, true);
        vm.startPrank(dave);
        uint256 id4 = queue.request(tokenA, 40 ether);
        uint256 id5 = queue.request(tokenA, 50 ether);
        vm.stopPrank();

        assertEq(queue.requestEntitlementSource(id1), address(vaultA));
        assertEq(queue.getRequest(id3).entitlementSource, address(vaultA));

        // Rotate configured entitlement source from vaultA to vaultB!
        vm.prank(owner);
        queue.setEntitlementSource(address(vaultB));
        assertEq(queue.entitlementSource(), address(vaultB));

        // Old vaultA can no longer submit new requestFor calls.
        vm.expectRevert(WithdrawalQueue.NotAuthorizedVault.selector);
        vaultA.requestForUser(alice, tokenA, 5 ether);

        // Create new requests under vaultB.
        vm.prank(alice);
        uint256 id6 = queue.request(tokenA, 15 ether);
        vm.prank(bob);
        uint256 id7 = queue.request(tokenA, 25 ether);
        assertEq(queue.requestEntitlementSource(id6), address(vaultB));

        // 1. Cancel id1 and id3 (created under vaultA) and id6 (created under vaultB).
        vm.prank(alice);
        queue.cancel(id1);
        vm.prank(carol);
        queue.cancel(id3);
        vm.prank(alice);
        queue.cancel(id6);

        assertEq(vaultA.totalReleased(alice), 10 ether);
        assertEq(vaultA.totalReleased(carol), 30 ether);
        assertEq(vaultB.totalReleased(alice), 15 ether);
        assertEq(vaultB.totalReleased(carol), 0);

        // 2. Process queue: id2 settles (vaultA), id4 & id5 enter quarantine (dave blacklisted), id7 settles (vaultB).
        vm.startPrank(processor);
        assertEq(queue.processNext(tokenA), id2);
        assertEq(queue.processNext(tokenA), id4);
        assertEq(queue.processNext(tokenA), id5);
        assertEq(queue.processNext(tokenA), id7);
        vm.stopPrank();

        assertEq(vaultA.totalConsumed(bob), 20 ether);
        assertEq(vaultB.totalConsumed(bob), 25 ether);
        assertEq(uint8(queue.statusOf(id4)), uint8(WithdrawalQueue.Status.QUARANTINED));
        assertEq(uint8(queue.statusOf(id5)), uint8(WithdrawalQueue.Status.QUARANTINED));
        assertEq(vaultA.activeReserved(dave), 90 ether);
        assertEq(vaultB.activeReserved(dave), 0);

        // 3. Cancel id5 via recoverQuarantined(..., true) while dave is blacklisted -> releases on vaultA!
        vm.prank(processor);
        assertFalse(queue.recoverQuarantined(id5, true));
        assertEq(vaultA.totalReleased(dave), 50 ether);
        assertEq(vaultA.activeReserved(dave), 40 ether);
        assertEq(vaultB.totalReleased(dave), 0);

        // 4. Unblacklist dave and recover id4 -> consumes on vaultA!
        tokenA.setBlacklisted(dave, false);
        vm.prank(processor);
        assertTrue(queue.recoverQuarantined(id4, false));
        assertEq(vaultA.totalConsumed(dave), 40 ether);
        assertEq(vaultA.activeReserved(dave), 0);
        assertEq(vaultB.totalConsumed(dave), 0);
    }

    // =========================================================================
    // #1536 — Bound traversal over cancelled withdrawal requests
    // =========================================================================

    function test_1536_LargeCancelledPrefixClearedAcrossMultipleTransactions_TokenAdvanceHead() public {
        tokenA.mint(address(queue), 1_000 ether);

        uint256 cancelledCount = 650;
        for (uint256 i = 0; i < cancelledCount; i++) {
            vm.startPrank(alice);
            uint256 cid = queue.request(tokenA, 1 ether);
            queue.cancel(cid);
            vm.stopPrank();
        }

        vm.prank(bob);
        uint256 liveId = queue.request(tokenA, 42 ether);

        // O(1) queueLength views even before clearing cancelled prefix.
        assertEq(queue.queueLength(tokenA), 1);
        assertEq(queue.queueLength(), 1);

        // Clear the 650-entry cancelled prefix in bounded steps of 200 across 4 transactions.
        vm.startPrank(processor);
        uint256 g0 = gasleft();
        (uint256 adv1, bool ready1) = queue.advanceHead(tokenA, 200);
        uint256 gasStep1 = g0 - gasleft();
        assertEq(adv1, 200);
        assertFalse(ready1);

        (uint256 adv2, bool ready2) = queue.advanceHead(tokenA, 200);
        assertEq(adv2, 200);
        assertFalse(ready2);

        (uint256 adv3, bool ready3) = queue.advanceHead(tokenA, 200);
        assertEq(adv3, 200);
        assertFalse(ready3);

        (uint256 adv4, bool ready4) = queue.advanceHead(tokenA, 200);
        assertEq(adv4, 50);
        assertTrue(ready4);

        (uint256 headIdx, uint256 totalEntries) = queue.queueCursor(tokenA);
        assertEq(headIdx, 650);
        assertEq(totalEntries, 651);

        // Each bounded step stays far below the block gas limit (< 2M gas).
        assertLt(gasStep1, 2_000_000);

        // Now processNext settles liveId in O(1).
        uint256 settled = queue.processNext(tokenA);
        vm.stopPrank();

        assertEq(settled, liveId);
        assertEq(tokenA.balanceOf(bob), 42 ether);
        assertEq(queue.queueLength(tokenA), 0);
    }

    function test_1536_ProcessNextAutoChunksLargeCancelledPrefixAcrossMultipleTransactions() public {
        tokenA.mint(address(queue), 1_000 ether);

        // Default maxScanSteps == 256; create 600 cancelled entries followed by 1 pending entry.
        uint256 cancelledCount = 600;
        for (uint256 i = 0; i < cancelledCount; i++) {
            vm.startPrank(alice);
            uint256 cid = queue.request(tokenA, 1 ether);
            queue.cancel(cid);
            vm.stopPrank();
        }

        vm.prank(carol);
        uint256 liveId = queue.request(tokenA, 19 ether);

        vm.startPrank(processor);
        // Tx 1: scans 256 cancelled entries, persists cursor = 256, returns 0.
        assertEq(queue.processNext(tokenA), 0);
        (uint256 cursor1,) = queue.queueCursor(tokenA);
        assertEq(cursor1, 256);

        // Tx 2: scans 256 cancelled entries, persists cursor = 512, returns 0.
        assertEq(queue.processNext(tokenA), 0);
        (uint256 cursor2,) = queue.queueCursor(tokenA);
        assertEq(cursor2, 512);

        // Tx 3: scans remaining 88 cancelled entries and settles liveId!
        assertEq(queue.processNext(tokenA), liveId);
        (uint256 cursor3,) = queue.queueCursor(tokenA);
        assertEq(cursor3, 601);
        vm.stopPrank();

        assertEq(tokenA.balanceOf(carol), 19 ether);
    }

    function test_1536_GlobalBoundedAdvanceAndProcessSyncsTokenCursors() public {
        tokenA.mint(address(queue), 100 ether);
        tokenB.mint(address(queue), 100 ether);

        for (uint256 i = 0; i < 300; i++) {
            IERC20 tok = i % 2 == 0 ? IERC20(address(tokenA)) : IERC20(address(tokenB));
            vm.startPrank(alice);
            uint256 cid = queue.request(tok, 1 ether);
            queue.cancel(cid);
            vm.stopPrank();
        }

        vm.prank(bob);
        uint256 liveId = queue.request(tokenB, 33 ether);

        vm.startPrank(processor);
        // Use explicit maxScan = 120 on global processNext across 3 calls.
        assertEq(queue.processNext(120), 0);
        (uint256 gHead1,) = queue.queueCursor();
        assertEq(gHead1, 120);

        assertEq(queue.processNext(120), 0);
        (uint256 gHead2,) = queue.queueCursor();
        assertEq(gHead2, 240);

        // 3rd call scans remaining 60 cancelled items and settles liveId.
        assertEq(queue.processNext(120), liveId);
        vm.stopPrank();

        (uint256 gHead3,) = queue.queueCursor();
        (uint256 aHead,) = queue.queueCursor(tokenA);
        (uint256 bHead,) = queue.queueCursor(tokenB);
        assertEq(gHead3, 301);
        assertEq(aHead, 150);
        assertEq(bHead, 151);
        assertEq(tokenB.balanceOf(bob), 33 ether);
    }

    function test_1536_ScanLimitBoundsAndAccessControl() public {
        uint256 maxLimit = queue.MAX_SCAN_LIMIT();

        vm.prank(alice);
        vm.expectRevert(WithdrawalQueue.NotProcessor.selector);
        queue.advanceHead(10);

        vm.prank(alice);
        vm.expectRevert(WithdrawalQueue.NotProcessor.selector);
        queue.advanceHead(tokenA, 10);

        vm.startPrank(processor);
        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.advanceHead(0);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.advanceHead(maxLimit + 1);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.advanceHead(tokenA, 0);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.advanceHead(tokenA, maxLimit + 1);

        vm.expectRevert(WithdrawalQueue.ZeroAddress.selector);
        queue.advanceHead(IERC20(address(0)), 10);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.processNext(tokenA, 0);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.processNext(0);
        vm.stopPrank();

        vm.prank(alice);
        vm.expectRevert();
        queue.setMaxScanSteps(64);

        vm.startPrank(owner);
        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.setMaxScanSteps(0);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.setMaxScanSteps(maxLimit + 1);

        queue.setMaxScanSteps(64);
        assertEq(queue.maxScanSteps(), 64);
        vm.stopPrank();

        // Check default-step advanceHead() and advanceHead(token) overloads on all-cancelled run.
        for (uint256 i = 0; i < 100; i++) {
            vm.startPrank(alice);
            uint256 cid = queue.request(tokenA, 1 ether);
            queue.cancel(cid);
            vm.stopPrank();
        }

        vm.startPrank(processor);
        (uint256 advToken1, bool hasPendingToken1) = queue.advanceHead(tokenA);
        assertEq(advToken1, 64);
        assertFalse(hasPendingToken1);

        (uint256 advGlobal, bool hasPendingGlobal) = queue.advanceHead();
        assertEq(advGlobal, 36);
        assertFalse(hasPendingGlobal);

        // Once caught up with 0 pending requests, advanceHead is a clean no-op.
        (uint256 advZero, bool hasPendingZero) = queue.advanceHead(tokenA);
        assertEq(advZero, 0);
        assertFalse(hasPendingZero);
        vm.stopPrank();

        // Check paginated token queue view.
        vm.prank(alice);
        uint256 id1 = queue.request(tokenA, 5 ether);
        vm.prank(bob);
        uint256 id2 = queue.request(tokenA, 6 ether);

        vm.expectRevert(WithdrawalQueue.InvalidLimit.selector);
        queue.getTokenQueueRange(tokenA, 0, 0);

        (uint256 cursorStart,) = queue.queueCursor(tokenA);
        (uint256[] memory pageIds, WithdrawalQueue.Status[] memory statuses, uint256 nextCursor) =
            queue.getTokenQueueRange(tokenA, cursorStart, 1);
        assertEq(pageIds.length, 1);
        assertEq(pageIds[0], id1);
        assertEq(uint8(statuses[0]), uint8(WithdrawalQueue.Status.PENDING));
        assertEq(nextCursor, cursorStart + 1);

        (pageIds, statuses, nextCursor) = queue.getTokenQueueRange(tokenA, nextCursor, 5);
        assertEq(pageIds.length, 1);
        assertEq(pageIds[0], id2);
        assertEq(nextCursor, cursorStart + 2);
    }

    function test_1533_RecoverQuarantinedGuardsAndReentrancySafety() public {
        vm.prank(alice);
        vm.expectRevert(WithdrawalQueue.NotProcessor.selector);
        queue.recoverQuarantined(1, false);

        vm.startPrank(processor);
        vm.expectRevert(WithdrawalQueue.UnknownRequest.selector);
        queue.recoverQuarantined(999, false);

        vm.stopPrank();
        vm.prank(alice);
        uint256 pendingId = queue.request(tokenA, 10 ether);

        vm.prank(processor);
        vm.expectRevert(WithdrawalQueue.NotQuarantined.selector);
        queue.recoverQuarantined(pendingId, false);

        // Verify reentrant token transfer cannot re-enter or DoS subsequent settlements.
        ReentrantCallbackToken reentToken = new ReentrantCallbackToken(queue);
        vm.prank(owner);
        queue.addSupportedToken(address(reentToken));
        reentToken.mint(address(queue), 100 ether);
        reentToken.setAttackOnTransfer(true);

        vm.prank(alice);
        uint256 attackId = queue.request(IERC20(address(reentToken)), 30 ether);
        vm.prank(bob);
        uint256 honestId = queue.request(IERC20(address(reentToken)), 20 ether);

        // Reentrant callback reverts inside `transfer`; transfer rolls back & request is quarantined.
        vm.prank(processor);
        assertEq(queue.processNext(IERC20(address(reentToken))), attackId);
        assertEq(uint8(queue.statusOf(attackId)), uint8(WithdrawalQueue.Status.QUARANTINED));
        assertEq(reentToken.balanceOf(alice), 0);
        assertEq(reentToken.balanceOf(address(queue)), 100 ether);
        assertEq(vaultA.activeReserved(alice), 40 ether); // 10 (pendingId) + 30 (attackId)

        // Disable attack: honest request settles and quarantined request recovers cleanly.
        reentToken.setAttackOnTransfer(false);
        vm.startPrank(processor);
        assertEq(queue.processNext(IERC20(address(reentToken))), honestId);
        assertEq(reentToken.balanceOf(bob), 20 ether);

        assertTrue(queue.recoverQuarantined(attackId, false));
        assertEq(reentToken.balanceOf(alice), 30 ether);
        vm.stopPrank();
    }

    // =========================================================================
    // Combined Fuzz Invariant Test (#1533 + #1534 + #1535 + #1536)
    // =========================================================================

    function testFuzz_CombinedAccountingAndVaultBindingConservation(uint256 seed) public {
        tokenA.mint(address(queue), 150 ether);
        tokenB.mint(address(queue), 150 ether);

        vm.prank(owner);
        queue.setMaxScanSteps(4);

        address[3] memory users = [alice, bob, carol];
        uint256[] memory allIds = new uint256[](18);

        for (uint256 i = 0; i < 18; i++) {
            uint256 stepSeed = uint256(keccak256(abi.encode(seed, i)));
            if (i == 9) {
                vm.prank(owner);
                queue.setEntitlementSource(address(vaultB));
            }

            address u = users[stepSeed % 3];
            IERC20 tok = (stepSeed >> 8) % 2 == 0 ? IERC20(address(tokenA)) : IERC20(address(tokenB));
            uint256 amt = (((stepSeed >> 16) % 40) + 1) * 1 ether;

            vm.prank(u);
            uint256 id = queue.request(tok, amt);
            allIds[i] = id;

            // Cancel ~1/3 of newly created requests to build cancelled runs.
            if ((stepSeed >> 24) % 3 == 0) {
                vm.prank(u);
                queue.cancel(id);
            }
        }

        // Drain Token B completely first, then Token A, using small maxScanSteps = 4.
        vm.startPrank(processor);
        while (queue.queueLength(tokenB) > 0) {
            queue.processNext(tokenB);
        }
        while (queue.queueLength(tokenA) > 0) {
            queue.processNext(tokenA);
        }
        vm.stopPrank();

        assertEq(queue.queueLength(), 0);
        assertEq(queue.pendingLiability(tokenA), 0);
        assertEq(queue.pendingLiability(tokenB), 0);

        // Top up and recover or cancel any quarantined requests.
        tokenA.mint(address(queue), 1_000 ether);
        tokenB.mint(address(queue), 1_000 ether);

        vm.startPrank(processor);
        for (uint256 i = 0; i < allIds.length; i++) {
            uint256 id = allIds[i];
            if (queue.statusOf(id) == WithdrawalQueue.Status.QUARANTINED) {
                assertTrue(queue.recoverQuarantined(id, false));
            }
        }
        vm.stopPrank();

        assertEq(queue.quarantinedLiability(tokenA), 0);
        assertEq(queue.quarantinedLiability(tokenB), 0);
        assertEq(queue.totalLiability(tokenA), 0);
        assertEq(queue.totalLiability(tokenB), 0);

        // Conservation check across both vaults for every user.
        for (uint256 uIdx = 0; uIdx < 3; uIdx++) {
            address u = users[uIdx];
            assertEq(vaultA.activeReserved(u), 0);
            assertEq(vaultA.totalReserved(u), vaultA.totalReleased(u) + vaultA.totalConsumed(u));
            assertEq(vaultB.activeReserved(u), 0);
            assertEq(vaultB.totalReserved(u), vaultB.totalReleased(u) + vaultB.totalConsumed(u));
        }
    }
}
