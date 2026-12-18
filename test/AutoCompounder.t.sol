// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../Contracts/src/AutoCompounder.sol";
import "../Contracts/src/MarketCompound.sol";
import { CID } from 'multiformats/cid'
import { sha256 } from 'multiformats/hashes/sha2'
import { equals } from 'multiformats/bytes'
import * as raw from 'multiformats/codecs/raw'
import * as dagPb from '@ipld/dag-pb'
import { CarBlockIterator } from '@ipld/car'

export type VerifyFailure =
  | 'hash_mismatch'      // content does not hash to its CID: CORRUPTION / SUBSTITUTION
  | 'invalid_car'        // root not in CAR or CAR unparsable
  | 'missing_blocks'     // DAG links point to blocks not returned
  | 'unsupported_codec'
  | 'unsupported_hash'
  | 'too_large'
  | 'fetch_failed'       // network/HTTP problem: NOT evidence of corruption

export type VerifyResult =
  | { ok: true; blocks: number; bytes: number }
  | { ok: false; reason: VerifyFailure; detail: string }

class VerifyError extends Error {
  constructor(public reason: VerifyFailure, detail: string) { super(detail) }
}

const HASHERS: Record<number, { digest(b: Uint8Array): Promise<{ digest: Uint8Array }> | { digest: Uint8Array } }> = {
  [sha256.code]: sha256,
}

async function verifyBlock(cid: CID, bytes: Uint8Array): Promise<void> {
  if (cid.multihash.code === 0x00) { // identity CID: bytes are the CID itself
    if (!equals(cid.multihash.digest, bytes)) throw new VerifyError('hash_mismatch', `identity ${cid}`)
    return
  }
  const hasher = HASHERS[cid.multihash.code]
  if (!hasher) throw new VerifyError('unsupported_hash', `multihash 0x${cid.multihash.code.toString(16)} for ${cid}`)
  const { digest } = await hasher.digest(bytes)
  if (!equals(digest, cid.multihash.digest)) {
    throw new VerifyError('hash_mismatch', `block ${cid} content does not match its CID`)
  }
}

function linksOf(cid: CID, bytes: Uint8Array): CID[] {
  if (cid.code === raw.code) return []
  if (cid.code === dagPb.code) return dagPb.decode(bytes).Links.map((l) => l.Hash)
  throw new VerifyError('unsupported_codec', `codec 0x${cid.code.toString(16)} for ${cid}`)
}

export async function verifyCarStream(
  rootCid: CID,
  car: AsyncIterable<Uint8Array>,
  opts: { maxBytes?: number } = {},
): Promise<VerifyResult> {
  const maxBytes = opts.maxBytes ?? 256 * 1024 * 1024
  try {
    let reader: CarBlockIterator
    try {
      reader = await CarBlockIterator.fromIterable(car)
    } catch (e) {
      throw new VerifyError('invalid_car', String(e))
    }
    const roots = await reader.getRoots()
    if (!roots.some((r) => r.equals(rootCid))) {
      throw new VerifyError('invalid_car', `CAR roots do not include ${rootCid}`)
    }

    const graph = new Map<string, CID[]>()
    let total = 0
    for await (const { cid, bytes } of reader) {
      total += bytes.length
      if (total > maxBytes) throw new VerifyError('too_large', `exceeded ${maxBytes} bytes`)
      await verifyBlock(cid, bytes)            // 1. every block matches its own CID
      graph.set(cid.toString(), linksOf(cid, bytes))
    }

    // 2. every block reachable from the root must be present
    const visited = new Set<string>()
    const stack: CID[] = [rootCid]
    while (stack.length) {
      const c = stack.pop()!
      const k = c.toString()
      if (visited.has(k) || c.multihash.code === 0x00) continue
      visited.add(k)
      const links = graph.get(k)
      if (!links) throw new VerifyError('missing_blocks', `block ${k} not returned`)
      stack.push(...links)
    }
    return { ok: true, blocks: graph.size, bytes: total }
  } catch (e) {
    if (e instanceof VerifyError) return { ok: false, reason: e.reason, detail: e.message }
    return { ok: false, reason: 'fetch_failed', detail: String(e) }
  }
}

export async function verifyPinnedCid(
  cidStr: string,
  opts: { gatewayUrl: string; timeoutMs?: number; maxBytes?: number; fetchImpl?: typeof fetch },
): Promise<VerifyResult> {
  const f = opts.fetchImpl ?? fetch
  let cid: CID
  try { cid = CID.parse(cidStr) } catch (e) {
    return { ok: false, reason: 'invalid_car', detail: `bad CID ${cidStr}` }
  }
  try {
    const res = await f(`${opts.gatewayUrl.replace(/\/$/, '')}/ipfs/${cid}?format=car&dag-scope=all`, {
      headers: { Accept: 'application/vnd.ipld.car' },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    })
    if (!res.ok || !res.body) return { ok: false, reason: 'fetch_failed', detail: `HTTP ${res.status}` }
    return await verifyCarStream(cid, res.body as unknown as AsyncIterable<Uint8Array>, { maxBytes: opts.maxBytes })
  } catch (e) {
    return { ok: false, reason: 'fetch_failed', detail: String(e) }
  }
}

contract AutoCompounderTest is Test {
    AutoCompounder public autoCompounder;
    MarketCompound public marketCompound;

    address public owner = address(0x1);
    address public alice = address(0x2);
    address public bob = address(0x3);
    address public treasury = address(0x4);

    function setUp() public {
        // Deploy MarketCompound first
        vm.startPrank(owner);
        marketCompound = new MarketCompound(treasury);

        // Deploy AutoCompounder with MarketCompound address
        autoCompounder = new AutoCompounder(address(marketCompound));
        vm.stopPrank();
    }

    // ── Deployment & Initialization Tests ──────────────────────────────────────
    function test_Initialization() public {
        assertEq(autoCompounder.owner(), owner);
        assertEq(autoCompounder.marketCompoundAddress(), address(marketCompound));

        (uint256 totalCompounds, uint256 totalYield, uint256 totalFees) = autoCompounder.getPerformanceMetrics();
        assertEq(totalCompounds, 0);
        assertEq(totalYield, 0);
        assertEq(totalFees, 0);
    }

    function test_SetFeeTreasury() public {
        address newTreasury = address(0x5);

        vm.prank(owner);
        marketCompound.setFeeTreasury(newTreasury);
        assertEq(marketCompound.feeTreasury(), newTreasury);
    }

    // ── Position Management Tests ──────────────────────────────────────────────
    function test_RegisterPosition() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        uint256 positionId = autoCompounder.registerPosition(marketId, alice, 1e18);
        vm.stopPrank();

        assertEq(positionId, 1);

        (
            uint256 mid,
            address user,
            uint256 threshold,
            ,
            bool isActive
        ) = autoCompounder.positions(positionId);

        assertEq(mid, marketId);
        assertEq(user, alice);
        assertEq(threshold, 1e18);
        assertTrue(isActive);
    }

    function test_UnregisterPosition() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        uint256 positionId = autoCompounder.registerPosition(marketId, alice, 1e18);
        autoCompounder.unregisterPosition(positionId);
        vm.stopPrank();

        (, , , , bool isActive) = autoCompounder.positions(positionId);
        assertFalse(isActive);
    }

    function test_UpdateYieldThreshold() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        uint256 positionId = autoCompounder.registerPosition(marketId, alice, 1e18);
        autoCompounder.updateYieldThreshold(positionId, 5e18);
        vm.stopPrank();

        (, , uint256 minYieldThreshold, , ) = autoCompounder.positions(positionId);
        assertEq(minYieldThreshold, 5e18);
    }

    // ── Auto-Compound Tests ───────────────────────────────────────────────────
    function test_AutoCompound() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        vm.stopPrank();

        // Alice deposits
        vm.startPrank(alice);
        marketCompound.deposit(marketId, 1000e18);
        vm.stopPrank();

        // Register position
        vm.startPrank(owner);
        uint256 positionId = autoCompounder.registerPosition(marketId, alice, 1e18);
        vm.stopPrank();

        // Warp 10 seconds
        vm.warp(block.timestamp + 10);

        // Check eligibility
        assertTrue(autoCompounder.checkCompoundEligibility(positionId));

        // Perform auto-compound
        vm.prank(alice);
        uint256 netAmount = autoCompounder.performCompound(positionId);

        assertGt(netAmount, 0);

        // Check performance updated
        (uint256 compounds, uint256 totalYield, uint256 totalFees) = autoCompounder.getPerformanceMetrics();
        assertEq(compounds, 1);
        assertGt(totalYield, 0);
        assertGt(totalFees, 0);
    }

    function test_PerformMultiplePositions() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        vm.stopPrank();

        // Alice and Bob deposit
        vm.startPrank(alice);
        marketCompound.deposit(marketId, 1000e18);
        vm.stopPrank();

        vm.startPrank(bob);
        marketCompound.deposit(marketId, 1000e18);
        vm.stopPrank();

        // Register positions
        vm.startPrank(owner);
        uint256 posId1 = autoCompounder.registerPosition(marketId, alice, 1e18);
        uint256 posId2 = autoCompounder.registerPosition(marketId, bob, 1e18);
        vm.stopPrank();

        // Warp 10 seconds
        vm.warp(block.timestamp + 10);

        // Perform all eligible compounds
        uint256 executed = autoCompounder.performAllEligibleCompounds();

        assertEq(executed, 2);

        // Check history
        AutoCompounder.AutoCompoundRecord[] memory aliceHistory = autoCompounder.getAutoCompoundHistory(posId1);
        assertEq(aliceHistory.length, 1);

        AutoCompounder.AutoCompoundRecord[] memory bobHistory = autoCompounder.getAutoCompoundHistory(posId2);
        assertEq(bobHistory.length, 1);
    }

    // ── Query Tests ─────────────────────────────────────────────────────────────
    function test_GetEligiblePositionsCount() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        vm.stopPrank();

        // Alice deposits
        vm.startPrank(alice);
        marketCompound.deposit(marketId, 1000e18);
        vm.stopPrank();

        // Register position with low threshold
        vm.startPrank(owner);
        autoCompounder.registerPosition(marketId, alice, 1e18);
        vm.stopPrank();

        // No yield yet
        assertEq(autoCompounder.getEligiblePositionsCount(), 0);

        // Warp to generate yield
        vm.warp(block.timestamp + 10);

        // Now eligible
        assertEq(autoCompounder.getEligiblePositionsCount(), 1);
    }

    function test_CheckAllTriggers() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        vm.stopPrank();

        // Alice and Bob deposit
        vm.startPrank(alice);
        marketCompound.deposit(marketId, 1000e18);
        vm.stopPrank();

        vm.startPrank(bob);
        marketCompound.deposit(marketId, 1000e18);
        vm.stopPrank();

        // Register positions with different thresholds
        vm.startPrank(owner);
        autoCompounder.registerPosition(marketId, alice, 1e18);
        autoCompounder.registerPosition(marketId, bob, 1000e18);
        vm.stopPrank();

        // Warp to generate yield
        vm.warp(block.timestamp + 10);

        // Check triggers
        AutoCompounder.CompoundTrigger[] memory triggers = autoCompounder.checkAllTriggers();
        assertEq(triggers.length, 2);
        assertTrue(triggers[0].triggerMet); // Alice should be triggered (low threshold)
        assertFalse(triggers[1].triggerMet); // Bob should not be triggered (high threshold)
    }

    function test_GetUserPositions() public {
        vm.startPrank(owner);
        uint256 marketId = marketCompound.addMarket("Test Market", 1e18, 500);
        vm.stopPrank();

        // Register multiple positions for Alice
        vm.startPrank(owner);
        uint256 posId1 = autoCompounder.registerPosition(marketId, alice, 1e18);
        uint256 posId2 = autoCompounder.registerPosition(marketId, alice, 2e18);
        vm.stopPrank();

        uint256[] memory positions = autoCompounder.getUserPositions(alice);
        assertEq(positions.length, 2);
        assertEq(positions[0], posId1);
        assertEq(positions[1], posId2);
    }
}
