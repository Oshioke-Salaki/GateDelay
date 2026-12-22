// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./Resolution.sol";

/// @title AutomatedResolver
/// @notice Implements automated market resolution using Chainlink Automation (formerly Keepers)
/// @dev Monitors resolution conditions and triggers automated resolution when conditions are met
contract AutomatedResolver {
    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error NotAuthorized();
    error MarketAlreadyResolved();
    error ConditionNotMet();
    error InvalidResolutionData();
    error ResolutionFailed();
    error InvalidTimestamp();
    error FutureTimestamp();
    error SourceTimestampNotIncreasing();
    error FeedNotInitialized();
    error FeedStale();
    error InvalidMaxFeedAge();

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    struct ResolutionCondition {
        uint256 targetTimestamp;
        bytes32 dataFeedId;
        int256 threshold;
        bool isGreaterThan;
        bool isActive;
    }

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event ConditionRegistered(address indexed market, bytes32 dataFeedId, int256 threshold);
    event ConditionMet(address indexed market, int256 actualValue);
    event AutomatedResolutionTriggered(address indexed market, Resolution.Outcome outcome);
    event ResolutionFailureHandled(address indexed market, string reason);

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------
    Resolution public immutable resolution;
    address public immutable admin;
    
    mapping(address => ResolutionCondition) public conditions;
    mapping(bytes32 => int256) public latestDataFeeds;
    mapping(bytes32 => uint256) public latestDataFeedUpdatedAt;
    mapping(bytes32 => bool) public dataFeedInitialized;
    uint256 public maxFeedAge;

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(address _resolution, address _admin) {
        resolution = Resolution(_resolution);
        admin = _admin;
        maxFeedAge = 1 days;
    }

    // -------------------------------------------------------------------------
    // External functions
    // -------------------------------------------------------------------------

    /// @notice Register resolution condition for a market
    /// @param market The market address
    /// @param targetTimestamp When the condition should be checked
    /// @param dataFeedId The data feed identifier
    /// @param threshold The threshold value
    /// @param isGreaterThan True if condition is >, false if <
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAuthorized` if `msg.sender != admin` is true.
    function registerCondition(
        address market,
        uint256 targetTimestamp,
        bytes32 dataFeedId,
        int256 threshold,
        bool isGreaterThan
    ) external {
        if (msg.sender != admin) revert NotAuthorized();
        
        conditions[market] = ResolutionCondition({
            targetTimestamp: targetTimestamp,
            dataFeedId: dataFeedId,
            threshold: threshold,
            isGreaterThan: isGreaterThan,
            isActive: true
        });

        emit ConditionRegistered(market, dataFeedId, threshold);
    }

    /// @notice Update data feed value (called by oracle or keeper)
    /// @param dataFeedId The data feed identifier
    /// @param value The latest value
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAuthorized` if `msg.sender != admin` is true.
    function updateDataFeed(bytes32 dataFeedId, int256 value) external {
        if (msg.sender != admin) revert NotAuthorized();
        latestDataFeeds[dataFeedId] = value;
        latestDataFeedUpdatedAt[dataFeedId] = block.timestamp;
        dataFeedInitialized[dataFeedId] = true;
    }

    /// @notice Update a data feed with its source observation timestamp.
    function updateDataFeed(bytes32 dataFeedId, int256 value, uint256 sourceTimestamp) external {
        if (msg.sender != admin) revert NotAuthorized();
        if (sourceTimestamp == 0) revert InvalidTimestamp();
        if (sourceTimestamp > block.timestamp) revert FutureTimestamp();
        if (
            dataFeedInitialized[dataFeedId]
            && sourceTimestamp <= latestDataFeedUpdatedAt[dataFeedId]
        ) revert SourceTimestampNotIncreasing();

        latestDataFeeds[dataFeedId] = value;
        latestDataFeedUpdatedAt[dataFeedId] = sourceTimestamp;
        dataFeedInitialized[dataFeedId] = true;
    }

    /// @notice Configure the maximum accepted source-data age.
    function setMaxFeedAge(uint256 _maxFeedAge) external {
        if (msg.sender != admin) revert NotAuthorized();
        if (_maxFeedAge == 0) revert InvalidMaxFeedAge();
        maxFeedAge = _maxFeedAge;
    }

    /// @notice Check if upkeep is needed (Chainlink Automation compatible)
    /// @param checkData Encoded market address
    /// @return upkeepNeeded True if automated resolution should be triggered
    /// @return performData Encoded data for performUpkeep
    /// @dev Access: No caller-specific access restriction is imposed.
    function checkUpkeep(bytes calldata checkData) 
        external 
        view 
        returns (bool upkeepNeeded, bytes memory performData) 
    {
        address market = abi.decode(checkData, (address));
        ResolutionCondition memory condition = conditions[market];

        if (!condition.isActive) {
            return (false, "");
        }

        if (block.timestamp < condition.targetTimestamp) {
            return (false, "");
        }

        if (!dataFeedInitialized[condition.dataFeedId]) {
            return (false, "");
        }
        if (
            block.timestamp - latestDataFeedUpdatedAt[condition.dataFeedId] > maxFeedAge
        ) {
            return (false, "");
        }

        int256 currentValue = latestDataFeeds[condition.dataFeedId];
        bool conditionMet = condition.isGreaterThan 
            ? currentValue > condition.threshold 
            : currentValue < condition.threshold;

        if (conditionMet) {
            Resolution.Outcome outcome = condition.isGreaterThan 
                ? Resolution.Outcome.YES 
                : Resolution.Outcome.NO;
            
            performData = abi.encode(market, outcome, currentValue);
            upkeepNeeded = true;
        }
    }

    /// @notice Execute automated resolution (Chainlink Automation compatible)
    /// @param performData Encoded market, outcome, and value data
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `MarketAlreadyResolved` if `!condition.isActive` is true. `ConditionNotMet` if
    ///     `!conditionMet` is true. `ResolutionFailed` when its validation condition fails.
    function performUpkeep(bytes calldata performData) external {
        (address market, Resolution.Outcome outcome, int256 actualValue) = 
            abi.decode(performData, (address, Resolution.Outcome, int256));

        ResolutionCondition storage condition = conditions[market];
        
        if (!condition.isActive) revert MarketAlreadyResolved();
        if (block.timestamp < condition.targetTimestamp) revert ConditionNotMet();
        if (!dataFeedInitialized[condition.dataFeedId]) revert FeedNotInitialized();
        if (
            block.timestamp - latestDataFeedUpdatedAt[condition.dataFeedId] > maxFeedAge
        ) revert FeedStale();
        
        // Validate condition is still met
        int256 currentValue = latestDataFeeds[condition.dataFeedId];
        bool conditionMet = condition.isGreaterThan 
            ? currentValue > condition.threshold 
            : currentValue < condition.threshold;
        
        if (!conditionMet) revert ConditionNotMet();
        Resolution.Outcome derivedOutcome = condition.isGreaterThan
            ? Resolution.Outcome.YES
            : Resolution.Outcome.NO;
        if (outcome != derivedOutcome || actualValue != currentValue) {
            revert InvalidResolutionData();
        }

        // Mark as inactive
        condition.isActive = false;

        emit ConditionMet(market, actualValue);

        // Trigger resolution
        try resolution.resolve(
            market, 
            outcome, 
            abi.encode(condition.dataFeedId, actualValue, block.timestamp)
        ) {
            emit AutomatedResolutionTriggered(market, outcome);
        } catch Error(string memory reason) {
            emit ResolutionFailureHandled(market, reason);
            revert ResolutionFailed();
        }
    }

    /// @notice Manually trigger resolution if conditions are met
    /// @param market The market address
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAuthorized` if `msg.sender != admin` is true. `MarketAlreadyResolved` if
    ///     `!condition.isActive` is true. `ConditionNotMet` if `!conditionMet` is true.
    function manualTrigger(address market) external {
        if (msg.sender != admin) revert NotAuthorized();
        
        ResolutionCondition storage condition = conditions[market];
        if (!condition.isActive) revert MarketAlreadyResolved();
        if (block.timestamp < condition.targetTimestamp) revert ConditionNotMet();
        if (!dataFeedInitialized[condition.dataFeedId]) revert FeedNotInitialized();
        if (
            block.timestamp - latestDataFeedUpdatedAt[condition.dataFeedId] > maxFeedAge
        ) revert FeedStale();

        int256 currentValue = latestDataFeeds[condition.dataFeedId];
        bool conditionMet = condition.isGreaterThan 
            ? currentValue > condition.threshold 
            : currentValue < condition.threshold;
        
        if (!conditionMet) revert ConditionNotMet();

        Resolution.Outcome outcome = condition.isGreaterThan 
            ? Resolution.Outcome.YES 
            : Resolution.Outcome.NO;

        condition.isActive = false;

        emit ConditionMet(market, currentValue);

        resolution.resolve(
            market, 
            outcome, 
            abi.encode(condition.dataFeedId, currentValue, block.timestamp)
        );

        emit AutomatedResolutionTriggered(market, outcome);
    }

    /// @notice Deactivate a condition
    /// @param market The market address
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `NotAuthorized` if `msg.sender != admin` is true.
    function deactivateCondition(address market) external {
        if (msg.sender != admin) revert NotAuthorized();
        conditions[market].isActive = false;
    }

    // -------------------------------------------------------------------------
    // View functions
    // -------------------------------------------------------------------------

    /// @notice Get condition details for a market
    /// @param market The market address
    /// @return condition The resolution condition
    /// @dev Access: No caller-specific access restriction is imposed.
    function getCondition(address market) external view returns (ResolutionCondition memory) {
        return conditions[market];
    }

    /// @notice Get latest value for a data feed
    /// @param dataFeedId The data feed identifier
    /// @return value The latest value
    /// @dev Access: No caller-specific access restriction is imposed.
    function getDataFeedValue(bytes32 dataFeedId) external view returns (int256) {
        return latestDataFeeds[dataFeedId];
    }

    function getDataFeedTimestamp(bytes32 dataFeedId) external view returns (uint256) {
        return latestDataFeedUpdatedAt[dataFeedId];
    }

    function isDataFeedInitialized(bytes32 dataFeedId) external view returns (bool) {
        return dataFeedInitialized[dataFeedId];
    }

    function isDataFeedFresh(bytes32 dataFeedId) external view returns (bool) {
        if (!dataFeedInitialized[dataFeedId]) return false;
        return block.timestamp - latestDataFeedUpdatedAt[dataFeedId] <= maxFeedAge;
    }
}
