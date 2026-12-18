// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable.sol";

/// @title RaffleContract
/// @notice Manages raffle entries, sales, winner selection, prize distribution, and queries.
contract RaffleContract is Ownable {
    error InvalidEntryQuantity();
    error InsufficientPayment();
    error RaffleClosed();
    error PrizeAlreadyDistributed();
    error WinnerNotSelected();
    error RaffleNotEnded();
    error CoordinatorNotSet();
    error NotCoordinator();
    error InvalidRequest();
    error RequestAlreadyFulfilled();

    struct RandomnessRequest {
        bool exists;
        bool fulfilled;
        uint256 populationVersion;
        address[] population;
    }

    uint256 public entryPrice;
    uint256 public endTime;
    uint256 public prizeAmount;
    uint256 public totalEntries;
    bool public finalized;
    bool public prizeDistributed;
    address public winner;
    address public coordinator;
    uint256 public populationVersion;
    uint256 public nextRequestId;

    mapping(address => uint256[]) private _entriesByUser;
    mapping(address => uint256) private _entryCountByUser;
    mapping(address => bool) private _participantSet;
    address[] private _participants;
    mapping(uint256 => RandomnessRequest) private _requests;

    event EntriesPurchased(address indexed buyer, uint256 quantity, uint256 totalPaid);
    event WinnerSelected(address indexed winnerAddress, uint256 indexed seed);
    event PrizeDistributed(address indexed winnerAddress, uint256 amount);
    event CoordinatorUpdated(address indexed coordinator);
    event RandomnessRequested(uint256 indexed requestId, uint256 populationVersion, uint256 populationSize);
    event RandomnessFulfilled(uint256 indexed requestId, uint256 randomSeed);

    constructor(uint256 _entryPrice, uint256 duration, uint256 _prizeAmount, address initialOwner) Ownable(initialOwner) {
        entryPrice = _entryPrice;
        endTime = block.timestamp + duration;
        prizeAmount = _prizeAmount;
        finalized = false;
        prizeDistributed = false;
    }

    /// @notice Executes buyEntries.
    /// @param quantity Numeric quantity used by this operation.
    /// @return entryIds entry ids produced by the operation.
    /// @dev Access: Caller permissions are checked against the sender or assigned roles.
    /// @dev Reverts: `RaffleClosed` if `block.timestamp >= endTime` is true. `InvalidEntryQuantity`
    ///     if `quantity == 0` is true. `InsufficientPayment` if `msg.value != totalCost` is true.
    function buyEntries(uint256 quantity) external payable returns (uint256[] memory entryIds) {
        if (block.timestamp >= endTime) revert RaffleClosed();
        if (quantity == 0) revert InvalidEntryQuantity();

        uint256 totalCost = entryPrice * quantity;
        if (msg.value != totalCost) revert InsufficientPayment();

        if (!_participantSet[msg.sender]) {
            _participantSet[msg.sender] = true;
            _participants.push(msg.sender);
            populationVersion++;
        }

        entryIds = new uint256[](quantity);
        for (uint256 i = 0; i < quantity; i++) {
            _entriesByUser[msg.sender].push(totalEntries + i + 1);
            _entryCountByUser[msg.sender]++;
            entryIds[i] = totalEntries + i + 1;
        }

        totalEntries += quantity;
        emit EntriesPurchased(msg.sender, quantity, totalCost);
    }

    /// @notice Sets the randomness coordinator address.
    /// @param newCoordinator Address of the coordinator contract.
    /// @dev Access: Caller must be the contract owner.
    function setCoordinator(address newCoordinator) external onlyOwner {
        coordinator = newCoordinator;
        emit CoordinatorUpdated(newCoordinator);
    }

    /// @notice Requests randomness for winner selection, snapshotting the current population.
    /// @return requestId Identifier of the pending randomness request.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `RaffleNotEnded` if `block.timestamp < endTime` is true. `WinnerNotSelected` if
    ///     `totalEntries == 0` is true. `CoordinatorNotSet` if `coordinator == address(0)` is true.
    function requestRandomness() external onlyOwner returns (uint256 requestId) {
        if (block.timestamp < endTime) revert RaffleNotEnded();
        if (totalEntries == 0) revert WinnerNotSelected();
        if (coordinator == address(0)) revert CoordinatorNotSet();

        requestId = ++nextRequestId;
        RandomnessRequest storage request = _requests[requestId];
        request.exists = true;
        request.fulfilled = false;
        request.populationVersion = populationVersion;
        request.population = _participants;

        emit RandomnessRequested(requestId, populationVersion, request.population.length);
        return requestId;
    }

    /// @notice Fulfills a pending randomness request and selects the winner from its snapshot.
    /// @param requestId Identifier of the pending randomness request.
    /// @param randomSeed Randomness supplied by the coordinator.
    /// @return selectedWinner Winner selected from the snapshotted population.
    /// @dev Access: Caller must be the configured coordinator.
    /// @dev Reverts: `NotCoordinator` if `msg.sender != coordinator` is true. `InvalidRequest` if the
    ///     request does not exist. `RequestAlreadyFulfilled` if the request was already fulfilled.
    function fulfillRandomness(uint256 requestId, uint256 randomSeed) external returns (address selectedWinner) {
        if (msg.sender != coordinator) revert NotCoordinator();
        RandomnessRequest storage request = _requests[requestId];
        if (!request.exists) revert InvalidRequest();
        if (request.fulfilled) revert RequestAlreadyFulfilled();

        request.fulfilled = true;
        finalized = true;

        uint256 participantCount = request.population.length;
        uint256 randomIndex = uint256(keccak256(abi.encodePacked(requestId, randomSeed, request.populationVersion))) % participantCount;
        selectedWinner = request.population[randomIndex];

        winner = selectedWinner;
        emit RandomnessFulfilled(requestId, randomSeed);
        emit WinnerSelected(selectedWinner, randomSeed);
        return selectedWinner;
    }

    /// @notice Executes distributePrize.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `WinnerNotSelected` if `!finalized` is true. `PrizeAlreadyDistributed` if
    ///     `prizeDistributed` is true. `WinnerNotSelected` if `winner == address(0)` is true.
    ///     "Prize transfer failed" if `success` is false.
    function distributePrize() external onlyOwner {
        if (!finalized) revert WinnerNotSelected();
        if (prizeDistributed) revert PrizeAlreadyDistributed();
        if (winner == address(0)) revert WinnerNotSelected();

        (bool success,) = winner.call{value: prizeAmount}("");
        require(success, "Prize transfer failed");
        prizeDistributed = true;
        emit PrizeDistributed(winner, prizeAmount);
    }

    /// @notice Returns entry count.
    /// @param user User address affected by this operation.
    /// @return Entry count returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getEntryCount(address user) external view returns (uint256) {
        return _entryCountByUser[user];
    }

    /// @notice Returns entries by user.
    /// @param user User address affected by this operation.
    /// @return Entries by user returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getEntriesByUser(address user) external view returns (uint256[] memory) {
        return _entriesByUser[user];
    }

    /// @notice Reports whether active is satisfied.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function isActive() external view returns (bool) {
        return block.timestamp < endTime;
    }

    receive() external payable {}
}
