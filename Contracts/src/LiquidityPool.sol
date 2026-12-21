// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20 as OZIERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "./MarketFactory.sol";

/// @dev Minimal ERC20 interface for collateral token interactions.
interface IERC20 {
    /// @notice Transfers.
    /// @param to Destination address for the transfer.
    /// @param amount Amount to process, in the relevant token units.
    /// @return True when the requested condition is met.
    /// @dev Access: The interface specifies no caller restriction; implementations may enforce
    ///     access checks.
    function transfer(address to, uint256 amount) external returns (bool);
    /// @notice Executes transferFrom.
    /// @param from Source address for the transfer.
    /// @param to Destination address for the transfer.
    /// @param amount Amount to process, in the relevant token units.
    /// @return True when the requested condition is met.
    /// @dev Access: The interface specifies no caller restriction; implementations may enforce
    ///     access checks.
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    /// @notice Returns the token balance of `account`.
    /// @param account Account address to query.
    /// @return Token balance of `account`.
    function balanceOf(address account) external view returns (uint256);
}

/// @title LiquidityPool
/// @notice Manages collateral deposits and LP token issuance for a single prediction market.
contract LiquidityPool is ReentrancyGuard {
    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error ZeroAddress();
    error ZeroDepositAmount();
    error InsufficientLPBalance();
    error MarketFinalised();
    error NotResolution();
    error NotSettlement();
    error InsufficientPoolBalance();

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    struct PoolMetrics {
        uint256 totalLiquidity;
        uint256 totalLPSupply;
        uint256 utilisationBps;
    }

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event LiquidityChanged(
        address indexed provider,
        bool isDeposit,
        uint256 collateralAmount,
        uint256 lpAmount
    );

    // -------------------------------------------------------------------------
    // Immutable state
    // -------------------------------------------------------------------------
    IERC20 public immutable collateralToken;
    address public immutable market;

    // -------------------------------------------------------------------------
    // Mutable state
    // -------------------------------------------------------------------------
    MarketFactory.MarketStatus public marketStatus;

    uint256 public totalLiquidity;
    uint256 public totalFeesCollected;

    /// @dev Address of the Resolution contract authorised to withdraw for payouts
    address public resolution;

    /// @dev Address of the MarketSettlement contract authorised to withdraw for payouts
    address public settlement;

    // Embedded LP token storage
    mapping(address => uint256) private _lpBalances;
    uint256 private _totalLPSupply;

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(address _collateralToken, address _market) {
        if (_collateralToken == address(0) || _market == address(0)) revert ZeroAddress();
        collateralToken = IERC20(_collateralToken);
        market = _market;
        marketStatus = MarketFactory.MarketStatus.OPEN;
    }

    // -------------------------------------------------------------------------
    // External functions
    // -------------------------------------------------------------------------

    /// @notice Deposit collateral into the pool and receive LP tokens.
    /// @dev Transfer-fee tokens are supported: LP tokens are minted for, and
    ///      `totalLiquidity` is credited with, the collateral the pool actually
    ///      received (its balance change), not the requested `amount`.
    /// @param amount Amount of collateral to deposit (must be > 0).
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `ZeroDepositAmount` if `amount == 0` is true. `MarketFinalised` if
    ///     `marketStatus == MarketFactory.MarketStatus.RESOLVED || marketStatus ==
    ///     MarketFactory.MarketStatus.CANCELLED` is true.
    function deposit(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroDepositAmount();
        if (
            marketStatus == MarketFactory.MarketStatus.RESOLVED ||
            marketStatus == MarketFactory.MarketStatus.CANCELLED
        ) revert MarketFinalised();

        uint256 balanceBefore = collateralToken.balanceOf(address(this));
        // Transfer collateral from caller (requires prior approval)
        _pullCollateral(msg.sender, amount);

        // Calculate LP tokens to mint
        // Credit only the collateral that arrived (fee-on-transfer tokens deliver less).
        uint256 received = collateralToken.balanceOf(address(this)) - balanceBefore;
        if (received == 0) revert ZeroDepositAmount();
        uint256 lpMinted;
        if (totalLiquidity == 0) {
            // First deposit: 1:1 ratio
            lpMinted = received;
        } else {
            // Subsequent deposits: proportional
            lpMinted = (received * _totalLPSupply) / totalLiquidity;
        }

        // Mint LP tokens
        _lpBalances[msg.sender] += lpMinted;
        _totalLPSupply += lpMinted;

        // Update total liquidity
        totalLiquidity += received;

        emit LiquidityChanged(msg.sender, true, received, lpMinted);
    }

    /// @notice Withdraw collateral by burning LP tokens.
    /// @param lpAmount Amount of LP tokens to burn.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `InsufficientLPBalance` if `_lpBalances[msg.sender] < lpAmount` is true.
    function withdraw(uint256 lpAmount) external nonReentrant {
        if (_lpBalances[msg.sender] < lpAmount) revert InsufficientLPBalance();

        // Calculate proportional collateral to return
        uint256 collateralOut = (lpAmount * totalLiquidity) / _totalLPSupply;

        // Burn LP tokens
        _lpBalances[msg.sender] -= lpAmount;
        _totalLPSupply -= lpAmount;

        // Update total liquidity
        totalLiquidity -= collateralOut;

        // Transfer collateral to caller
        _pushCollateral(msg.sender, collateralOut);

        emit LiquidityChanged(msg.sender, false, collateralOut, lpAmount);
    }

    /// @notice Returns current pool metrics.
    /// @return Pool metrics returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getPoolMetrics() external view returns (PoolMetrics memory) {
        // amountInUse = 0 (no trading logic yet)
        uint256 utilisationBps = 0;
        if (totalLiquidity > 0) {
            uint256 amountInUse = 0;
            utilisationBps = (amountInUse * 10000) / totalLiquidity;
        }
        return PoolMetrics({
            totalLiquidity: totalLiquidity,
            totalLPSupply: _totalLPSupply,
            utilisationBps: utilisationBps
        });
    }

    /// @notice Returns the LP token balance of an account.
    /// @param account Account address affected by this operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function lpBalanceOf(address account) external view returns (uint256) {
        return _lpBalances[account];
    }

    /// @notice Update the market status (will be restricted by Resolution contract later).
    /// @param status status used by this operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function setMarketStatus(MarketFactory.MarketStatus status) external {
        marketStatus = status;
    }

    /// @notice Set the Resolution contract address authorised to withdraw collateral for payouts.
    /// @param _resolution Address associated with resolution.
    /// @dev Access: No caller-specific access restriction is imposed.
    function setResolution(address _resolution) external {
        resolution = _resolution;
    }

    /// @notice Set the MarketSettlement contract address authorised to withdraw collateral for payouts.
    /// @param _settlement Address associated with settlement.
    /// @dev Access: No caller-specific access restriction is imposed.
    function setSettlement(address _settlement) external {
        settlement = _settlement;
    }

    /// @notice Withdraw collateral to a recipient for payout/refund. Only callable by the Resolution contract.
    /// @param to Destination address for the transfer.
    /// @param amount Amount to process, in the relevant token units.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotResolution` if `msg.sender != resolution` is true.
    ///     `InsufficientPoolBalance` if `amount > totalLiquidity` is true.
    function withdrawForResolution(address to, uint256 amount) external nonReentrant {
        if (msg.sender != resolution) revert NotResolution();
        if (amount > totalLiquidity) revert InsufficientPoolBalance();
        totalLiquidity -= amount;
        _pushCollateral(to, amount);
    }

    /// @notice Withdraw collateral to a recipient for settlement payouts. Only callable by the MarketSettlement contract.
    /// @param to Destination address for the transfer.
    /// @param amount Amount to process, in the relevant token units.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotSettlement` if `msg.sender != settlement` is true.
    ///     `InsufficientPoolBalance` if `amount > totalLiquidity` is true.
    function withdrawForSettlement(address to, uint256 amount) external nonReentrant {
        if (msg.sender != settlement) revert NotSettlement();
        if (amount > totalLiquidity) revert InsufficientPoolBalance();
        totalLiquidity -= amount;
        _pushCollateral(to, amount);
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    /// @dev Pulls collateral via SafeERC20 so a token that returns `false` (or
    ///      reverts) can never mint LP claims for collateral that never arrived.
    function _pullCollateral(address from, uint256 amount) private {
        SafeERC20.safeTransferFrom(OZIERC20(address(collateralToken)), from, address(this), amount);
    }

    /// @dev Pays collateral via SafeERC20 so a failed transfer reverts instead
    ///      of reporting a completed withdrawal or payout.
    function _pushCollateral(address to, uint256 amount) private {
        SafeERC20.safeTransfer(OZIERC20(address(collateralToken)), to, amount);
    }
}
