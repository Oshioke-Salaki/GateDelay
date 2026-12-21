// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MarketCompound} from "./MarketCompound.sol";

/**
 * @title AutoCompounder
 * @notice Implements automatic compounding system that monitors triggers and executes
 *         compounds automatically, tracking performance and handling fees.
 */
contract AutoCompounder is Ownable, ReentrancyGuard {
    // ── Errors ─────────────────────────────────────────────────────────────────
    error ZeroAddress();
    error MarketNotRegistered();
    error NoEligiblePositions();
    error InvalidBatchSize();
    error InvalidCursor();

    // ── Types ──────────────────────────────────────────────────────────────────

    struct AutoCompoundPosition {
        uint256 marketId;
        address user;
        uint256 minYieldThreshold;
        uint256 lastCompound;
        bool isActive;
    }

    struct AutoCompoundRecord {
        uint256 positionId;
        uint256 yieldAmount;
        uint256 feeAmount;
        uint256 netAmount;
        uint256 timestamp;
    }

    struct PerformanceMetrics {
        uint256 totalCompounds;
        uint256 totalYieldCompounded;
        uint256 totalFeesCollected;
    }

    struct CompoundTrigger {
        uint256 positionId;
        uint256 yieldThreshold;
        bool triggerMet;
    }

    // ── Events ─────────────────────────────────────────────────────────────────
    event PositionRegistered(
        uint256 indexed positionId,
        uint256 indexed marketId,
        address indexed user,
        uint256 minYieldThreshold
    );
    event PositionUnregistered(uint256 indexed positionId);
    event AutoCompounded(
        uint256 indexed positionId,
        uint256 yieldAmount,
        uint256 feeAmount,
        uint256 netAmount
    );
    event CompoundBatchProcessed(
        uint256 indexed cursor,
        uint256 scanned,
        uint256 compoundsExecuted,
        uint256 compoundsFailed,
        uint256 nextCursor,
        bool exhausted
    );
    event PerformanceUpdated(uint256 totalCompounds, uint256 totalYield, uint256 totalFees);
    event TriggerUpdated(uint256 indexed positionId, uint256 yieldThreshold);

    // ── Constants ──────────────────────────────────────────────────────────────
    uint256 public constant MIN_YIELD_THRESHOLD = 1e18; // Minimum yield to trigger compound
    uint256 public constant MAX_COMPOUND_BATCH = 50; // Maximum registry positions scanned per batch

    // ── State ──────────────────────────────────────────────────────────────────
    uint256 public positionCount;
    address public marketCompoundAddress;

    // Position data
    mapping(uint256 => AutoCompoundPosition) public positions;
    mapping(uint256 => AutoCompoundRecord[]) private _autoCompoundHistory;

    // User positions: user => positionId[]
    mapping(address => uint256[]) private _userPositionIds;

    // Performance tracking
    PerformanceMetrics public performance;

    // Reference to MarketCompound contract
    MarketCompound public marketCompound;

    // ── Constructor ────────────────────────────────────────────────────────────
    constructor(address _marketCompound) Ownable(msg.sender) {
        if (_marketCompound == address(0)) revert ZeroAddress();
        marketCompoundAddress = _marketCompound;
        marketCompound = MarketCompound(_marketCompound);
    }

    // ── Admin Functions ──────────────────────────────────────────────────────────

    /**
     * @notice Register a position for automatic compounding
     * @param marketId Identifier of the relevant market.
     * @param user User address affected by this operation.
     * @param minYieldThreshold Minimum yield threshold required.
     * @return positionId Identifier of the relevant position.
     * @dev Access: Caller must be the contract owner.
     */
    function registerPosition(
        uint256 marketId,
        address user,
        uint256 minYieldThreshold
    ) external onlyOwner returns (uint256 positionId) {
        positionId = ++positionCount;

        positions[positionId] = AutoCompoundPosition({
            marketId: marketId,
            user: user,
            minYieldThreshold: minYieldThreshold,
            lastCompound: block.timestamp,
            isActive: true
        });

        _userPositionIds[user].push(positionId);

        emit PositionRegistered(positionId, marketId, user, minYieldThreshold);
    }

    /**
     * @notice Unregister a position from automatic compounding
     * @param positionId Identifier of the relevant position.
     * @dev Access: Caller must be the contract owner.
     * @dev Reverts: `MarketNotRegistered` if `pos.positionId == 0` is true.
     */
    function unregisterPosition(uint256 positionId) external onlyOwner {
        AutoCompoundPosition storage pos = positions[positionId];
        if (positionId == 0 || !pos.isActive) revert MarketNotRegistered();

        pos.isActive = false;
        emit PositionUnregistered(positionId);
    }

    /**
     * @notice Update yield threshold for a position
     * @param positionId Identifier of the relevant position.
     * @param minYieldThreshold Minimum yield threshold required.
     * @dev Access: Caller must be the contract owner.
     * @dev Reverts: `MarketNotRegistered` if `pos.positionId == 0` is true.
     */
    function updateYieldThreshold(uint256 positionId, uint256 minYieldThreshold) external onlyOwner {
        AutoCompoundPosition storage pos = positions[positionId];
        if (positionId == 0 || !pos.isActive) revert MarketNotRegistered();

        pos.minYieldThreshold = minYieldThreshold;
        emit TriggerUpdated(positionId, minYieldThreshold);
    }

    // ── Keeper Functions ──────────────────────────────────────────────────────────

    /**
     * @notice Check if a position is eligible for compounding
     * Used by Chainlink Keepers to determine if compound should be executed
     * @param positionId Identifier of the relevant position.
     * @return True when the requested condition is met.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function checkCompoundEligibility(uint256 positionId) public view returns (bool) {
        AutoCompoundPosition memory pos = positions[positionId];
        if (positionId == 0 || !pos.isActive) return false;

        uint256 pendingYield = marketCompound.getPendingYield(pos.marketId, pos.user);
        return pendingYield >= pos.minYieldThreshold;
    }

    /**
     * @notice Perform automatic compounding for a single position
     * Can be called by anyone (including bots/keepers)
     * @param positionId Identifier of the relevant position.
     * @return netAmount Amount in the relevant token units.
     * @dev Access: No caller-specific access restriction is imposed.
     * @dev Reverts: `MarketNotRegistered` if `!pos.isActive || positionId == 0` is true.
     *     `NoEligiblePositions` if `pendingYield < pos.minYieldThreshold` is true.
     */
    function performCompound(uint256 positionId) external nonReentrant returns (uint256 netAmount) {
        AutoCompoundPosition storage pos = positions[positionId];
        if (positionId == 0 || !pos.isActive) revert MarketNotRegistered();

        uint256 pendingYield = marketCompound.getPendingYield(pos.marketId, pos.user);
        if (pendingYield < pos.minYieldThreshold) revert NoEligiblePositions();

        // Execute compound via MarketCompound
        netAmount = marketCompound.compound(pos.marketId, pos.user);

        // Record auto-compound
        AutoCompoundRecord memory record = AutoCompoundRecord({
            positionId: positionId,
            yieldAmount: pendingYield,
            feeAmount: pendingYield - netAmount,
            netAmount: netAmount,
            timestamp: block.timestamp
        });

        _autoCompoundHistory[positionId].push(record);
        pos.lastCompound = block.timestamp;

        // Update performance metrics
        performance.totalCompounds += 1;
        performance.totalYieldCompounded += pendingYield;
        performance.totalFeesCollected += (pendingYield - netAmount);

        emit AutoCompounded(positionId, pendingYield, pendingYield - netAmount, netAmount);
        emit PerformanceUpdated(performance.totalCompounds, performance.totalYieldCompounded, performance.totalFeesCollected);
    }

    /**
     * @notice Perform automatic compounding for all eligible positions
     * This is the main keeper function that can be called periodically
     * @return compoundsExecuted compounds executed produced by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     * @dev Prefer `performEligibleCompoundsBatch` for large registries: this function scans
     *     every registered position in a single unbounded transaction.
     */
    // Each external performCompound call acquires its own reentrancy guard.
    function performAllEligibleCompounds() external returns (uint256 compoundsExecuted) {
        for (uint256 i = 1; i <= positionCount; i++) {
            AutoCompoundPosition memory pos = positions[i];
            if (!pos.isActive) continue;

            try this.performCompound(i) {
                compoundsExecuted++;
            } catch {
                // Continue to next position if this one fails
            }
        }
    }

    /**
     * @notice Perform automatic compounding for eligible positions in a bounded batch
     * Scans at most `limit` registry positions starting at `cursor`, skipping inactive
     * entries and isolating failing positions so one bad compound cannot revert the batch.
     * @param cursor Position id where this batch starts scanning (pass 0 to start at the first position).
     * @param limit Maximum number of registry positions this batch may scan.
     * @return compoundsExecuted compounds executed produced by the operation.
     * @return nextCursor Cursor for the next batch (`== positionCount + 1` when exhausted).
     * @return exhausted True when the sweep reached the end of the registry.
     * @dev Access: No caller-specific access restriction is imposed.
     * @dev Reverts: `InvalidBatchSize` if `limit == 0 || limit > MAX_COMPOUND_BATCH` is true.
     *     `InvalidCursor` if `cursor > positionCount + 1` is true.
     */
    // Each external performCompound call acquires its own reentrancy guard, so this
    // dispatcher must stay unguarded to remain callable.
    function performEligibleCompoundsBatch(
        uint256 cursor,
        uint256 limit
    ) external returns (uint256 compoundsExecuted, uint256 nextCursor, bool exhausted) {
        if (limit == 0 || limit > MAX_COMPOUND_BATCH) revert InvalidBatchSize();
        if (cursor > positionCount + 1) revert InvalidCursor();

        uint256 start = cursor == 0 ? 1 : cursor;
        uint256 scanned = 0;
        uint256 compoundsFailed = 0;
        uint256 positionId = start;

        while (scanned < limit && positionId <= positionCount) {
            scanned++;
            uint256 current = positionId;
            positionId++;

            AutoCompoundPosition memory pos = positions[current];
            if (!pos.isActive) continue;

            try this.performCompound(current) {
                compoundsExecuted++;
            } catch {
                // Isolate the failing position and keep the batch bounded
                compoundsFailed++;
            }
        }

        nextCursor = positionId;
        exhausted = positionId > positionCount;

        emit CompoundBatchProcessed(
            start,
            scanned,
            compoundsExecuted,
            compoundsFailed,
            nextCursor,
            exhausted
        );
    }

    // ── Queries ────────────────────────────────────────────────────────────────

    /**
     * @notice Get all position IDs for a user
     * @param user User address affected by this operation.
     * @return User positions returned by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function getUserPositions(address user) external view returns (uint256[] memory) {
        return _userPositionIds[user];
    }

    /**
     * @notice Get auto-compound history for a position
     * @param positionId Identifier of the relevant position.
     * @return Auto compound history returned by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function getAutoCompoundHistory(uint256 positionId) external view returns (AutoCompoundRecord[] memory) {
        return _autoCompoundHistory[positionId];
    }

    /**
     * @notice Get count of auto-compound records for a position
     * @param positionId Identifier of the relevant position.
     * @return Auto compound history count returned by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function getAutoCompoundHistoryCount(uint256 positionId) external view returns (uint256) {
        return _autoCompoundHistory[positionId].length;
    }

    /**
     * @notice Get a specific auto-compound record
     * @param positionId Identifier of the relevant position.
     * @param index Numeric index used by this operation.
     * @return Auto compound record returned by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function getAutoCompoundRecord(uint256 positionId, uint256 index) external view returns (AutoCompoundRecord memory) {
        return _autoCompoundHistory[positionId][index];
    }

    /**
     * @notice Get performance metrics
     * @return totalCompounds total compounds produced by the operation.
     * @return totalYieldCompounded total yield compounded produced by the operation.
     * @return totalFeesCollected total fees collected produced by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function getPerformanceMetrics() external view returns (
        uint256 totalCompounds,
        uint256 totalYieldCompounded,
        uint256 totalFeesCollected
    ) {
        return (performance.totalCompounds, performance.totalYieldCompounded, performance.totalFeesCollected);
    }

    /**
     * @notice Check triggers for all positions (for keeper monitoring)
     * @return triggers triggers produced by the operation.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function checkAllTriggers() external view returns (CompoundTrigger[] memory triggers) {
        triggers = new CompoundTrigger[](positionCount);
        for (uint256 i = 1; i <= positionCount; i++) {
            AutoCompoundPosition memory pos = positions[i];
            uint256 pendingYield = pos.isActive ? marketCompound.getPendingYield(pos.marketId, pos.user) : 0;

            triggers[i - 1] = CompoundTrigger({
                positionId: i,
                yieldThreshold: pos.minYieldThreshold,
                triggerMet: pendingYield >= pos.minYieldThreshold
            });
        }
    }

    /**
     * @notice Check triggers for a bounded page of positions (for keeper monitoring)
     * Scans at most `limit` registry positions starting at `cursor`, reporting inactive
     * entries with `triggerMet == false` so keepers never act on them.
     * @param cursor Position id where this page starts scanning (pass 0 to start at the first position).
     * @param limit Maximum number of registry positions this page may scan.
     * @return triggers triggers produced by the operation.
     * @return nextCursor Cursor for the next page (`== positionCount + 1` when exhausted).
     * @return exhausted True when the page reached the end of the registry.
     * @dev Access: No caller-specific access restriction is imposed.
     * @dev Reverts: `InvalidBatchSize` if `limit == 0 || limit > MAX_COMPOUND_BATCH` is true.
     *     `InvalidCursor` if `cursor > positionCount + 1` is true.
     */
    function checkTriggersBatch(
        uint256 cursor,
        uint256 limit
    ) external view returns (CompoundTrigger[] memory triggers, uint256 nextCursor, bool exhausted) {
        if (limit == 0 || limit > MAX_COMPOUND_BATCH) revert InvalidBatchSize();
        if (cursor > positionCount + 1) revert InvalidCursor();

        uint256 start = cursor == 0 ? 1 : cursor;
        if (positionCount == 0) {
            triggers = new CompoundTrigger[](0);
            return (triggers, 1, true);
        }

        uint256 remaining = positionCount - start + 1;
        uint256 count = remaining > limit ? limit : remaining;

        triggers = new CompoundTrigger[](count);
        for (uint256 i = 0; i < count; i++) {
            uint256 positionId = start + i;
            AutoCompoundPosition memory pos = positions[positionId];
            uint256 pendingYield = pos.isActive
                ? marketCompound.getPendingYield(pos.marketId, pos.user)
                : 0;

            triggers[i] = CompoundTrigger({
                positionId: positionId,
                yieldThreshold: pos.minYieldThreshold,
                triggerMet: pos.isActive && pendingYield >= pos.minYieldThreshold
            });
        }

        nextCursor = start + count;
        exhausted = nextCursor > positionCount;
    }

    /**
     * @notice Get count of eligible positions for compounding
     * @return count Number of items tracked by the contract.
     * @dev Access: No caller-specific access restriction is imposed.
     */
    function getEligiblePositionsCount() external view returns (uint256 count) {
        for (uint256 i = 1; i <= positionCount; i++) {
            if (checkCompoundEligibility(i)) {
                count++;
            }
        }
    }
}