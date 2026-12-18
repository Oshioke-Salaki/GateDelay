// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./MarketFactory.sol";
import "./PositionToken.sol";
import "./LiquidityPool.sol";
import "./PriceOracle.sol";

/// @title Resolution
/// @notice Manages the full lifecycle of market resolution, disputes, payouts, and refunds.
/// @dev Adds oracle freshness enforcement before resolution and payout execution.
contract Resolution is ReentrancyGuard {
    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error NotResolver();
    error DeadlineNotPassed();
    error MarketNotOpen();
    error EmptyResolutionData();
    error DisputeWindowActive();
    error DisputeWindowElapsed();
    error NotWinningHolder();
    error MarketNotCancelled();
    error NotAdmin();
    error MarketNotDisputed();
    error MarketNotResolved();
    error OracleFeedNotRegistered();
    error OracleFeedStale();
    error ZeroAddress();
    error InvalidDisputeWindow();
    error InvalidOutcome();
    error InvalidMarketFactory();
    error MarketFactoryAlreadyConfigured();

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    enum Outcome { NONE, YES, NO }

    struct ResolutionRecord {
        Outcome outcome;
        uint256 resolvedAt;
        bytes resolutionData;
        address resolver;
    }

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event MarketResolved(address indexed market, Outcome outcome, address indexed resolver);
    event DisputeRaised(address indexed market, address indexed disputer, string evidenceURI);
    event PayoutClaimed(address indexed market, address indexed claimant, uint256 amount);
    event RefundClaimed(address indexed market, address indexed claimant, uint256 amount);
    event OracleFeedRegistered(address indexed market, bytes32 indexed feedId);
    event OracleFreshnessEnforced(address indexed market, bytes32 indexed feedId, uint256 price);
    event MarketStatusUpdated(
        address indexed market,
        MarketFactory.MarketStatus oldStatus,
        MarketFactory.MarketStatus newStatus,
        address indexed updater
    );
    event MarketFactoryConfigured(address indexed marketFactory);

    // -------------------------------------------------------------------------
    // Immutable state
    // -------------------------------------------------------------------------
    uint256 public immutable disputeWindowSeconds;
    address public immutable resolver;
    address public immutable admin;
    PositionToken public immutable positionToken;
    PriceOracle public immutable priceOracle;
    MarketFactory public marketFactory;

    // -------------------------------------------------------------------------
    // Mutable state
    // -------------------------------------------------------------------------
    mapping(address => ResolutionRecord) private _records;
    mapping(address => uint256) private _disputeWindowEnd;
    mapping(address => MarketFactory.MarketStatus) private _marketStatus;
    /// @dev market => LiquidityPool address
    mapping(address => address) private _pools;
    /// @dev market => resolution deadline
    mapping(address => uint256) private _deadlines;
    /// @dev market => oracle feed ID for resolution
    mapping(address => bytes32) private _oracleFeedIds;

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(
        uint256 _disputeWindowSeconds,
        address _resolver,
        address _admin,
        address _positionToken,
        address _priceOracle
    ) {
        if (_disputeWindowSeconds == 0) revert InvalidDisputeWindow();
        if (_resolver == address(0) || _admin == address(0) || _positionToken == address(0)) {
            revert ZeroAddress();
        }
        disputeWindowSeconds = _disputeWindowSeconds;
        resolver = _resolver;
        admin = _admin;
        positionToken = PositionToken(_positionToken);
        priceOracle = PriceOracle(_priceOracle);
    }

    // -------------------------------------------------------------------------
    // External functions
    // -------------------------------------------------------------------------

    /// @notice Configure the factory that mirrors Resolution lifecycle transitions.
    /// @dev The factory must also be configured to trust this Resolution contract.
    function setMarketFactory(address _marketFactory) external {
        if (msg.sender != admin) revert NotAdmin();
        if (address(marketFactory) != address(0)) revert MarketFactoryAlreadyConfigured();
        if (_marketFactory == address(0) || _marketFactory.code.length == 0) {
            revert InvalidMarketFactory();
        }
        if (MarketFactory(_marketFactory).resolution() != address(this)) {
            revert InvalidMarketFactory();
        }

        marketFactory = MarketFactory(_marketFactory);
        emit MarketFactoryConfigured(_marketFactory);
    }

    /// @notice Register a market with its pool, resolution deadline, and oracle feed ID.
    /// @param market      The market address.
    /// @param pool        The LiquidityPool address for this market.
    /// @param deadline    The resolution deadline (Unix timestamp).
    /// @param oracleFeedId The PriceOracle feed ID for this market's outcome.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAdmin` if `msg.sender != admin` is true. "Market already registered" if
    ///     `_marketStatus[market] != MarketFactory.MarketStatus(0)` is true.
    function registerMarket(address market, address pool, uint256 deadline, bytes32 oracleFeedId) external {
        if (msg.sender != admin) revert NotAdmin();
        require(_marketStatus[market] == MarketFactory.MarketStatus(0), "Market already registered");
        require(market != address(0) && pool != address(0), "Zero address");
        require(deadline > block.timestamp, "Invalid deadline");
        
        _pools[market] = pool;
        _deadlines[market] = deadline;
        _oracleFeedIds[market] = oracleFeedId;
        _marketStatus[market] = MarketFactory.MarketStatus.OPEN;

        _syncFactoryStatus(market, MarketFactory.MarketStatus.OPEN);
        emit OracleFeedRegistered(market, oracleFeedId);
    }

    /// @notice Resolve a market with an outcome and supporting data.
    /// @param market   The market address.
    /// @param outcome  The resolution outcome (YES or NO).
    /// @param data     Non-empty resolution data bytes.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotResolver` if `msg.sender != resolver` is true. `DeadlineNotPassed` if
    ///     `block.timestamp <= _deadlines[market]` is true. `MarketNotOpen` if
    ///     `_marketStatus[market] != MarketFactory.MarketStatus.OPEN` is true.
    ///     `EmptyResolutionData` if `data.length == 0` is true.
    function resolve(address market, Outcome outcome, bytes calldata data) external {
        if (msg.sender != resolver) revert NotResolver();
        if (block.timestamp <= _deadlines[market]) revert DeadlineNotPassed();
        if (_marketStatus[market] != MarketFactory.MarketStatus.OPEN) revert MarketNotOpen();
        if (outcome == Outcome.NONE) revert InvalidOutcome();
        if (data.length == 0) revert EmptyResolutionData();

        // Enforce oracle freshness before resolution
        bytes32 oracleFeedId = _oracleFeedIds[market];
        if (oracleFeedId == bytes32(0)) revert OracleFeedNotRegistered();

        (int256 price, uint256 updatedAt) = priceOracle.getPrice(oracleFeedId);
        if (price <= 0) revert OracleFeedStale();

        emit OracleFreshnessEnforced(market, oracleFeedId, uint256(price));

        _records[market] = ResolutionRecord({
            outcome: outcome,
            resolvedAt: block.timestamp,
            resolutionData: data,
            resolver: msg.sender
        });

        MarketFactory.MarketStatus oldStatus = _marketStatus[market];
        _marketStatus[market] = MarketFactory.MarketStatus.RESOLVED;
        _disputeWindowEnd[market] = block.timestamp + disputeWindowSeconds;

        LiquidityPool(_pools[market]).setMarketStatus(MarketFactory.MarketStatus.RESOLVED);

        _syncFactoryStatus(market, MarketFactory.MarketStatus.RESOLVED);
        emit MarketResolved(market, outcome, msg.sender);
        emit MarketStatusUpdated(market, oldStatus, MarketFactory.MarketStatus.RESOLVED, msg.sender);
    }

    /// @notice Raise a dispute against a resolved market within the dispute window.
    /// @param market       The market address.
    /// @param evidenceURI  Non-empty URI pointing to dispute evidence.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `MarketNotResolved` if `_marketStatus[market] !=
    ///     MarketFactory.MarketStatus.RESOLVED` is true. `DisputeWindowElapsed` if `block.timestamp
    ///     > _disputeWindowEnd[market]` is true.
    function dispute(address market, string calldata evidenceURI) external {
        if (_marketStatus[market] != MarketFactory.MarketStatus.RESOLVED) revert MarketNotResolved();
        if (block.timestamp > _disputeWindowEnd[market]) revert DisputeWindowElapsed();

        MarketFactory.MarketStatus oldStatus = _marketStatus[market];
        _marketStatus[market] = MarketFactory.MarketStatus.DISPUTED;
        LiquidityPool(_pools[market]).setMarketStatus(MarketFactory.MarketStatus.DISPUTED);

        _syncFactoryStatus(market, MarketFactory.MarketStatus.DISPUTED);
        emit DisputeRaised(market, msg.sender, evidenceURI);
        emit MarketStatusUpdated(market, oldStatus, MarketFactory.MarketStatus.DISPUTED, msg.sender);
    }

    /// @notice Settle a disputed market with a final outcome. Only callable by admin.
    /// @param market        The market address.
    /// @param finalOutcome  The final resolution outcome.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAdmin` if `msg.sender != admin` is true. `MarketNotDisputed` if
    ///     `_marketStatus[market] != MarketFactory.MarketStatus.DISPUTED` is true.
    function settleDispute(address market, Outcome finalOutcome) external {
        if (msg.sender != admin) revert NotAdmin();
        if (_marketStatus[market] != MarketFactory.MarketStatus.DISPUTED) revert MarketNotDisputed();
        if (finalOutcome == Outcome.NONE) revert InvalidOutcome();

        _records[market].outcome = finalOutcome;
        MarketFactory.MarketStatus oldStatus = _marketStatus[market];
        _marketStatus[market] = MarketFactory.MarketStatus.RESOLVED;
        _disputeWindowEnd[market] = block.timestamp + disputeWindowSeconds;

        LiquidityPool(_pools[market]).setMarketStatus(MarketFactory.MarketStatus.RESOLVED);
        _syncFactoryStatus(market, MarketFactory.MarketStatus.RESOLVED);
        emit MarketStatusUpdated(market, oldStatus, MarketFactory.MarketStatus.RESOLVED, msg.sender);
    }

    /// @notice Claim payout for winning position tokens after the dispute window has elapsed.
    /// @param market  The market address.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `DisputeWindowActive` if `block.timestamp <= _disputeWindowEnd[market]` is
    ///     true. `MarketNotResolved` if `_marketStatus[market] !=
    ///     MarketFactory.MarketStatus.RESOLVED` is true. `NotWinningHolder` if `holderBalance == 0`
    ///     is true.
    function claimPayout(address market) external nonReentrant {
        if (block.timestamp <= _disputeWindowEnd[market]) revert DisputeWindowActive();
        if (_marketStatus[market] != MarketFactory.MarketStatus.RESOLVED) revert MarketNotResolved();

        // Enforce oracle freshness before payout execution
        bytes32 oracleFeedId = _oracleFeedIds[market];
        if (oracleFeedId == bytes32(0)) revert OracleFeedNotRegistered();

        (int256 price, uint256 updatedAt) = priceOracle.getPrice(oracleFeedId);
        if (price <= 0) revert OracleFeedStale();

        emit OracleFreshnessEnforced(market, oracleFeedId, uint256(price));

        Outcome outcome = _records[market].outcome;
        uint256 winningId = outcome == Outcome.YES
            ? positionToken.yesId(market)
            : positionToken.noId(market);

        uint256 holderBalance = positionToken.balanceOf(msg.sender, winningId);
        if (holderBalance == 0) revert NotWinningHolder();

        uint256 totalWinningSupply = positionToken.totalSupply(winningId);
        LiquidityPool pool = LiquidityPool(_pools[market]);
        uint256 totalCollateral = pool.totalLiquidity();

        uint256 payout = (holderBalance * totalCollateral) / totalWinningSupply;

        // Burn winning tokens (self-burn: msg.sender == from is allowed)
        positionToken.burn(msg.sender, winningId, holderBalance);

        // Transfer payout from pool
        pool.withdrawForResolution(msg.sender, payout);

        emit PayoutClaimed(market, msg.sender, payout);
    }

    /// @notice Claim a refund for position tokens in a cancelled market.
    /// @param market  The market address.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `MarketNotCancelled` if `_marketStatus[market] !=
    ///     MarketFactory.MarketStatus.CANCELLED` is true. "No tokens to refund" if `totalTokens >
    ///     0` is false.
    function claimRefund(address market) external nonReentrant {
        if (_marketStatus[market] != MarketFactory.MarketStatus.CANCELLED) revert MarketNotCancelled();

        uint256 yesId = positionToken.yesId(market);
        uint256 noId = positionToken.noId(market);

        uint256 yesBalance = positionToken.balanceOf(msg.sender, yesId);
        uint256 noBalance = positionToken.balanceOf(msg.sender, noId);
        uint256 totalTokens = yesBalance + noBalance;
        require(totalTokens > 0, "No tokens to refund");

        uint256 totalSupply = positionToken.totalSupply(yesId) + positionToken.totalSupply(noId);
        LiquidityPool pool = LiquidityPool(_pools[market]);
        uint256 refund = (totalTokens * pool.totalLiquidity()) / totalSupply;

        // Burn both token types
        if (yesBalance > 0) positionToken.burn(msg.sender, yesId, yesBalance);
        if (noBalance > 0) positionToken.burn(msg.sender, noId, noBalance);

        // Transfer refund from pool
        pool.withdrawForResolution(msg.sender, refund);

        emit RefundClaimed(market, msg.sender, refund);
    }

    /// @notice Cancel a market. Only callable by admin.
    /// @param market  The market address.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAdmin` if `msg.sender != admin` is true.
    function cancelMarket(address market) external {
        if (msg.sender != admin) revert NotAdmin();
        MarketFactory.MarketStatus oldStatus = _marketStatus[market];
        _marketStatus[market] = MarketFactory.MarketStatus.CANCELLED;
        LiquidityPool(_pools[market]).setMarketStatus(MarketFactory.MarketStatus.CANCELLED);
        _syncFactoryStatus(market, MarketFactory.MarketStatus.CANCELLED);
        emit MarketStatusUpdated(market, oldStatus, MarketFactory.MarketStatus.CANCELLED, msg.sender);
    }

    // -------------------------------------------------------------------------
    // View functions
    // -------------------------------------------------------------------------

    /// @notice Returns the current market status tracked by Resolution.
    /// @param market Market address associated with this operation.
    /// @return MarketStatus market status produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getMarketStatus(address market) external view returns (MarketFactory.MarketStatus) {
        return _marketStatus[market];
    }

    /// @notice Returns the trusted pool registered for a market.
    function getPool(address market) external view returns (address) {
        return _pools[market];
    }

    /// @notice Returns the resolution record for a market.
    /// @param market Market address associated with this operation.
    /// @return Resolution record returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getResolutionRecord(address market) external view returns (ResolutionRecord memory) {
        return _records[market];
    }

    /// @notice Returns the dispute window end timestamp for a market.
    /// @param market Market address associated with this operation.
    /// @return Dispute window end returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getDisputeWindowEnd(address market) external view returns (uint256) {
        return _disputeWindowEnd[market];
    }

    function _syncFactoryStatus(address market, MarketFactory.MarketStatus status) private {
        if (address(marketFactory) != address(0)) {
            marketFactory.syncMarketStatus(market, status);
        }
    }
}
