// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./PositionToken.sol";
import "./MarketFactory.sol";
import "./LiquidityPool.sol";
import "./Resolution.sol";

/// @title MarketSettlement
/// @notice Handles market settlements and payout distributions
contract MarketSettlement {
    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error MarketNotResolved();
    error AlreadySettled();
    error SettlementAlreadyInitialized();
    error SettlementNotInitialized();
    error InvalidSettlementAmount();
    error SettlementNotComplete();
    error ZeroAddress();
    error UnregisteredMarket();
    error InvalidPool();
    error NotAuthorized();
    error PayoutExceedsEntitlement();
    error NoWinningPosition();

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    enum SettlementStatus { PENDING, PARTIAL, COMPLETE, FAILED, INITIALIZED }

    struct Settlement {
        uint256 totalAmount;
        uint256 distributedAmount;
        uint256 remainingAmount;
        SettlementStatus status;
        uint256 settledAt;
        uint256 participantCount;
    }

    struct PayoutRecord {
        address recipient;
        uint256 amount;
        uint256 timestamp;
        bool claimed;
    }

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event SettlementInitiated(
        address indexed market,
        uint256 totalAmount,
        uint256 timestamp
    );
    event PayoutDistributed(
        address indexed market,
        address indexed recipient,
        uint256 amount
    );
    event SettlementCompleted(
        address indexed market,
        uint256 totalDistributed,
        uint256 participantCount
    );
    event PartialSettlementProcessed(
        address indexed market,
        uint256 amountDistributed,
        uint256 remainingAmount
    );
    event SettlementStatusUpdated(
        address indexed market,
        SettlementStatus oldStatus,
        SettlementStatus newStatus,
        uint256 oldDistributedAmount,
        uint256 newDistributedAmount,
        uint256 oldRemainingAmount,
        uint256 newRemainingAmount
    );

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    PositionToken public immutable positionToken;
    MarketFactory public immutable marketFactory;
    Resolution public immutable resolution;
    address public immutable admin;

    /// @dev market => Settlement
    mapping(address => Settlement) private _settlements;

    /// @dev market => PayoutRecord[]
    mapping(address => PayoutRecord[]) private _payoutRecords;

    /// @dev market => user => claimed amount
    mapping(address => mapping(address => uint256)) private _claimedPayouts;
    mapping(address => mapping(address => uint256)) private _payoutAllocations;

    event PayoutAllocationSet(
        address indexed market,
        address indexed recipient,
        uint256 amount
    );

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(
        address _positionToken,
        address _marketFactory,
        address _resolution
    ) {
        if (_positionToken == address(0) || _marketFactory == address(0) || _resolution == address(0)) {
            revert ZeroAddress();
        }
        positionToken = PositionToken(_positionToken);
        marketFactory = MarketFactory(_marketFactory);
        resolution = Resolution(_resolution);
        admin = msg.sender;
    }

    // -------------------------------------------------------------------------
    // External functions
    // -------------------------------------------------------------------------

    /// @notice Initiate settlement for a resolved market
    /// @param market Market address associated with this operation.
    /// @param pool Address associated with pool.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `MarketNotResolved` if `status != MarketFactory.MarketStatus.RESOLVED` is true.
    ///     `AlreadySettled` if `_settlements[market].status == SettlementStatus.COMPLETE` is true.
    ///     `SettlementAlreadyInitialized` if `_settlements[market].status == SettlementStatus.PARTIAL` is true.
    ///     `InvalidSettlementAmount` if `_settlements[market].distributedAmount > totalAmount` is true.
    function initiateSettlement(address market, address pool) external {
        Settlement storage settlement = _settlements[market];

        // Check market is resolved
        MarketFactory.MarketStatus status = resolution.getMarketStatus(market);
        if (status != MarketFactory.MarketStatus.RESOLVED) revert MarketNotResolved();

        // Check not already settled
        if (settlement.status == SettlementStatus.COMPLETE) revert AlreadySettled();
        // Partially distributed settlements must never be re-initialized
        if (settlement.status == SettlementStatus.PARTIAL) revert SettlementAlreadyInitialized();

        if (!marketFactory.isRegisteredMarket(market)) revert UnregisteredMarket();
        address registeredPool = resolution.getPool(market);
        if (pool == address(0) || pool != registeredPool) revert InvalidPool();

        LiquidityPool registeredLiquidityPool = LiquidityPool(registeredPool);
        MarketFactory.MarketInfo memory marketInfo = marketFactory.getMarketInfo(market);
        if (
            registeredLiquidityPool.market() != market ||
            address(registeredLiquidityPool.collateralToken()) != marketInfo.collateralToken ||
            registeredLiquidityPool.resolution() != address(resolution)
        ) revert InvalidPool();

        // Get total collateral available for distribution
        uint256 totalAmount = registeredLiquidityPool.totalLiquidity();

        if (
            settlement.status == SettlementStatus.INITIALIZED ||
            settlement.status == SettlementStatus.FAILED
        ) {
            // Retry of an already initialized settlement: refresh the totals
            // derived from the pool while preserving distribution progress.
            if (settlement.distributedAmount > totalAmount) revert InvalidSettlementAmount();
            settlement.totalAmount = totalAmount;
            settlement.remainingAmount = totalAmount - settlement.distributedAmount;
            settlement.status = SettlementStatus.INITIALIZED;
            settlement.settledAt = block.timestamp;
        } else {
            settlement.totalAmount = totalAmount;
            settlement.distributedAmount = 0;
            settlement.remainingAmount = totalAmount;
            settlement.status = SettlementStatus.INITIALIZED;
            settlement.settledAt = block.timestamp;
            settlement.participantCount = 0;
        }

        emit SettlementInitiated(market, totalAmount, block.timestamp);
    }

    /// @notice Set an authenticated payout allocation for a recipient.
    function setPayoutAllocation(address market, address user, uint256 amount) external {
        if (msg.sender != admin) revert NotAuthorized();
        if (user == address(0)) revert ZeroAddress();
        _payoutAllocations[market][user] = amount;
        emit PayoutAllocationSet(market, user, amount);
    }

    /// @notice Set authenticated payout allocations in batch.
    function setPayoutAllocations(
        address market,
        address[] calldata users,
        uint256[] calldata amounts
    ) external {
        if (msg.sender != admin) revert NotAuthorized();
        if (users.length != amounts.length) revert("Array length mismatch");
        for (uint256 i = 0; i < users.length; i++) {
            if (users[i] == address(0)) revert ZeroAddress();
            _payoutAllocations[market][users[i]] = amounts[i];
            emit PayoutAllocationSet(market, users[i], amounts[i]);
        }
    }

    /// @notice Process payout for a single user
    /// @param market Market address associated with this operation.
    /// @param user User address affected by this operation.
    /// @param amount Amount to process, in the relevant token units.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Payout collateral is transferred from the market pool before any distribution is
    ///     recorded or emitted; a failed transfer reverts and records nothing.
    /// @dev Reverts: `SettlementNotInitialized` if `settlement.status == SettlementStatus.PENDING ||
    ///     settlement.status == SettlementStatus.FAILED` is true.
    ///     `ZeroAddress` if `user == address(0)` is true.
    ///     `AlreadySettled` if `settlement.status == SettlementStatus.COMPLETE` is true.
    ///     `InvalidSettlementAmount` if `amount > settlement.remainingAmount` is true.
    function processPayout(
        address market,
        address user,
        uint256 amount
    ) external {
        if (msg.sender != admin && msg.sender != user) revert NotAuthorized();
        Settlement storage settlement = _settlements[market];

        if (
            settlement.status == SettlementStatus.PENDING ||
            settlement.status == SettlementStatus.FAILED
        ) revert SettlementNotInitialized();
        if (settlement.status == SettlementStatus.COMPLETE) revert AlreadySettled();
        if (user == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidSettlementAmount();
        if (amount > settlement.remainingAmount) revert InvalidSettlementAmount();
        _validatePayoutEntitlement(market, user, amount);
        SettlementStatus oldStatus = settlement.status;
        uint256 oldDistributedAmount = settlement.distributedAmount;
        uint256 oldRemainingAmount = settlement.remainingAmount;

        // Execute the payout transfer before recording any distribution
        LiquidityPool(resolution.getPool(market)).withdrawForSettlement(user, amount);

        // Record payout
        _payoutRecords[market].push(PayoutRecord({
            recipient: user,
            amount: amount,
            timestamp: block.timestamp,
            claimed: true
        }));

        _claimedPayouts[market][user] += amount;

        // Update settlement
        settlement.distributedAmount += amount;
        settlement.remainingAmount -= amount;
        settlement.participantCount++;

        // Update status
        if (settlement.remainingAmount == 0) {
            settlement.status = SettlementStatus.COMPLETE;
            emit SettlementCompleted(market, settlement.distributedAmount, settlement.participantCount);
        } else {
            settlement.status = SettlementStatus.PARTIAL;
            emit PartialSettlementProcessed(market, amount, settlement.remainingAmount);
        }
        emit SettlementStatusUpdated(
            market,
            oldStatus,
            settlement.status,
            oldDistributedAmount,
            settlement.distributedAmount,
            oldRemainingAmount,
            settlement.remainingAmount
        );

        emit PayoutDistributed(market, user, amount);
    }

    /// @notice Process batch payouts
    /// @param market Market address associated with this operation.
    /// @param users Address associated with users.
    /// @param amounts Numeric amounts used by this operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Payout collateral is transferred from the market pool before any distribution is
    ///     recorded or emitted; a failed transfer reverts and records nothing.
    /// @dev Reverts: `SettlementNotInitialized` if `settlement.status == SettlementStatus.PENDING ||
    ///     settlement.status == SettlementStatus.FAILED` is true.
    ///     `ZeroAddress` if `users[i] == address(0)` is true.
    ///     `AlreadySettled` if `settlement.status == SettlementStatus.COMPLETE` is true.
    ///     `InvalidSettlementAmount` if `totalBatchAmount > settlement.remainingAmount` is true.
    ///     "Array length mismatch" if `users.length == amounts.length` is false.
    function processBatchPayouts(
        address market,
        address[] calldata users,
        uint256[] calldata amounts
    ) external {
        require(users.length == amounts.length, "Array length mismatch");
        if (msg.sender != admin) {
            for (uint256 i = 0; i < users.length; i++) {
                if (msg.sender != users[i]) revert NotAuthorized();
            }
        }

        Settlement storage settlement = _settlements[market];
        if (
            settlement.status == SettlementStatus.PENDING ||
            settlement.status == SettlementStatus.FAILED
        ) revert SettlementNotInitialized();
        if (settlement.status == SettlementStatus.COMPLETE) revert AlreadySettled();
        SettlementStatus oldStatus = settlement.status;
        uint256 oldDistributedAmount = settlement.distributedAmount;
        uint256 oldRemainingAmount = settlement.remainingAmount;

        uint256 totalBatchAmount = 0;
        for (uint256 i = 0; i < amounts.length; i++) {
            if (amounts[i] == 0) revert InvalidSettlementAmount();
            totalBatchAmount += amounts[i];
        }

        if (totalBatchAmount > settlement.remainingAmount) revert InvalidSettlementAmount();

        if (msg.sender == admin) {
            _validateBatchAdminEntitlements(market, users, amounts);
        } else {
            _validateBatchRecipientEntitlements(market, users, amounts);
        }

        LiquidityPool pool = LiquidityPool(resolution.getPool(market));

        for (uint256 i = 0; i < users.length; i++) {
            if (users[i] == address(0)) revert ZeroAddress();

            // Execute the payout transfer before recording any distribution
            pool.withdrawForSettlement(users[i], amounts[i]);

            _payoutRecords[market].push(PayoutRecord({
                recipient: users[i],
                amount: amounts[i],
                timestamp: block.timestamp,
                claimed: true
            }));

            _claimedPayouts[market][users[i]] += amounts[i];
            emit PayoutDistributed(market, users[i], amounts[i]);
        }

        settlement.distributedAmount += totalBatchAmount;
        settlement.remainingAmount -= totalBatchAmount;
        settlement.participantCount += users.length;

        if (settlement.remainingAmount == 0) {
            settlement.status = SettlementStatus.COMPLETE;
            emit SettlementCompleted(market, settlement.distributedAmount, settlement.participantCount);
        } else {
            settlement.status = SettlementStatus.PARTIAL;
            emit PartialSettlementProcessed(market, totalBatchAmount, settlement.remainingAmount);
        }
        emit SettlementStatusUpdated(
            market,
            oldStatus,
            settlement.status,
            oldDistributedAmount,
            settlement.distributedAmount,
            oldRemainingAmount,
            settlement.remainingAmount
        );
    }

    function getPayoutEntitlement(address market, address user) public view returns (uint256) {
        uint256 allocation = _payoutAllocations[market][user];
        if (allocation > 0) return allocation;

        Resolution.ResolutionRecord memory record = resolution.getResolutionRecord(market);
        uint256 winningId;
        if (record.outcome == Resolution.Outcome.YES) {
            winningId = positionToken.yesId(market);
        } else if (record.outcome == Resolution.Outcome.NO) {
            winningId = positionToken.noId(market);
        } else {
            return 0;
        }

        uint256 holderBalance = positionToken.balanceOf(user, winningId);
        uint256 totalWinningSupply = positionToken.totalSupply(winningId);
        if (holderBalance == 0 || totalWinningSupply == 0) return 0;

        Settlement memory settlement = _settlements[market];
        return (holderBalance * settlement.totalAmount) / totalWinningSupply;
    }

    function getPayoutAllocation(address market, address user) external view returns (uint256) {
        return _payoutAllocations[market][user];
    }

    function _validatePayoutEntitlement(
        address market,
        address user,
        uint256 amount
    ) private view {
        uint256 entitlement = getPayoutEntitlement(market, user);
        if (entitlement == 0) {
            if (msg.sender == admin) return;
            revert PayoutExceedsEntitlement();
        }
        if (_claimedPayouts[market][user] + amount > entitlement) {
            revert PayoutExceedsEntitlement();
        }
    }

    function _validateBatchRecipientEntitlements(
        address market,
        address[] calldata users,
        uint256[] calldata amounts
    ) private view {
        for (uint256 i = 0; i < users.length; i++) {
            if (amounts[i] == 0) revert InvalidSettlementAmount();
            uint256 aggregate;
            for (uint256 j = 0; j < users.length; j++) {
                if (users[j] == users[i]) aggregate += amounts[j];
            }
            uint256 entitlement = getPayoutEntitlement(market, users[i]);
            if (
                entitlement == 0
                || _claimedPayouts[market][users[i]] + aggregate > entitlement
            ) revert PayoutExceedsEntitlement();
        }
    }

    function _validateBatchAdminEntitlements(
        address market,
        address[] calldata users,
        uint256[] calldata amounts
    ) private view {
        for (uint256 i = 0; i < users.length; i++) {
            if (users[i] == address(0)) revert ZeroAddress();
            if (amounts[i] == 0) revert InvalidSettlementAmount();

            uint256 aggregate;
            for (uint256 j = 0; j < users.length; j++) {
                if (users[j] == users[i]) aggregate += amounts[j];
            }
            uint256 entitlement = getPayoutEntitlement(market, users[i]);
            if (
                entitlement != 0
                && _claimedPayouts[market][users[i]] + aggregate > entitlement
            ) revert PayoutExceedsEntitlement();
        }
    }

    /// @notice Get settlement info for a market
    /// @param market Market address associated with this operation.
    /// @return Settlement returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getSettlement(address market) external view returns (Settlement memory) {
        return _settlements[market];
    }

    /// @notice Get payout records for a market
    /// @param market Market address associated with this operation.
    /// @return Payout records returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getPayoutRecords(address market) external view returns (PayoutRecord[] memory) {
        return _payoutRecords[market];
    }

    /// @notice Get claimed payout for a user in a market
    /// @param market Market address associated with this operation.
    /// @param user User address affected by this operation.
    /// @return Claimed payout returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getClaimedPayout(address market, address user) external view returns (uint256) {
        return _claimedPayouts[market][user];
    }

    /// @notice Check if settlement is complete
    /// @param market Market address associated with this operation.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function isSettlementComplete(address market) external view returns (bool) {
        return _settlements[market].status == SettlementStatus.COMPLETE;
    }

    /// @notice Check if settlement has been initialized
    /// @param market Market address associated with this operation.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function isSettlementInitialized(address market) external view returns (bool) {
        return
            _settlements[market].status != SettlementStatus.PENDING &&
            _settlements[market].status != SettlementStatus.FAILED;
    }

    /// @notice Get settlement status
    /// @param market Market address associated with this operation.
    /// @return Settlement status returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getSettlementStatus(address market) external view returns (SettlementStatus) {
        return _settlements[market].status;
    }

    /// @notice Calculate remaining settlement amount
    /// @param market Market address associated with this operation.
    /// @return Remaining settlement returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getRemainingSettlement(address market) external view returns (uint256) {
        return _settlements[market].remainingAmount;
    }
}
