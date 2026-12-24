// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/*
    RandomSelection

    Requirement mapping:
    - Generate random numbers: via VRF-style request/fulfill entrypoints.
    - Handle selection processes: supports uniform with-replacement selection.
    - Ensure selection fairness: indices are sampled uniformly from [0, populationSize).
    - Track selection history: append-only per populationRoundId.
    - Provide selection queries: getters for requests/history/selected values.

    Notes:
    - This contract intentionally does not import Chainlink packages to keep
      the repo self-contained. The tests use a VRF-mock style by calling
      fulfillRandomWords directly.
*/

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

contract RandomSelection is Ownable {
    // -------------------- Errors --------------------
    error ZeroPopulation();
    error SelectionCountZero();
    error RequestAlreadyFulfilled();
    error RequestNotFound();
    error InvalidPopulation();
    error NothingToRequest();
    error CoordinatorNotSet();
    error NotCoordinator();
    error SnapshotMissing();
    error SnapshotSuperseded();
    error SelectionCountExceedsPopulation();

    // -------------------- Types --------------------
    struct Population {
        // populationRoundId => members
        address[] members;
        bool exists;
    }

    struct Request {
        uint256 populationRoundId;
        uint256 selectionCount;
        bool withReplacement;
        bool fulfilled;
        uint256 randomSeed;
        uint256 snapshotVersion;
        bool exists;
    }

    struct SelectionHistory {
        uint256 populationRoundId;
        uint256 requestId;
        uint256 selectionCount;
        uint256 randomSeed;
        uint256 snapshotVersion;
        uint256[] selectedIndices;
        address[] selectedValues;
    }

    // -------------------- State --------------------

    // populationRoundId => Population
    mapping(uint256 => Population) private _populations;

    // requestId => Request
    mapping(uint256 => Request) private _requests;

    // populationRoundId => latest history index (we append per request)
    mapping(uint256 => uint256[]) private _historyRequestIds;

    // requestId => history
    mapping(uint256 => SelectionHistory) private _history;

    // populationRoundId => current snapshot version (incremented on each setPopulation)
    mapping(uint256 => uint256) private _populationVersion;

    // populationRoundId => snapshotVersion => members snapshot
    mapping(uint256 => mapping(uint256 => address[])) private _populationSnapshots;

    // requestId => snapshot version bound at request time
    mapping(uint256 => uint256) private _requestSnapshotVersion;

    // configured randomness coordinator
    address public coordinator;

    uint256 public nextRequestId = 1;

    constructor() Ownable(msg.sender) {}

    // -------------------- Events --------------------
    event PopulationSet(uint256 indexed populationRoundId, uint256 size);
    event SelectionRequested(uint256 indexed requestId, uint256 indexed populationRoundId, uint256 selectionCount);
    event SelectionFulfilled(uint256 indexed requestId, uint256 indexed populationRoundId, uint256 randomSeed);
    event CoordinatorSet(address indexed coordinator);

    // -------------------- Admin: Coordinator --------------------

    /// @notice Sets the randomness coordinator authorized to fulfill requests.
    /// @param newCoordinator Address of the coordinator contract.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroPopulation` if `newCoordinator == address(0)` is true.
    function setCoordinator(address newCoordinator) external onlyOwner {
        if (newCoordinator == address(0)) revert ZeroPopulation();
        coordinator = newCoordinator;
        emit CoordinatorSet(newCoordinator);
    }

    // -------------------- Admin: Population --------------------

    /// @notice Defines the population for a given populationRoundId.
    /// @param populationRoundId Identifier of the relevant population round.
    /// @param members Address associated with members.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroPopulation` if `members.length == 0` is true.
    function setPopulation(uint256 populationRoundId, address[] calldata members) external onlyOwner {
        if (members.length == 0) revert ZeroPopulation();
        Population storage p = _populations[populationRoundId];
        delete p.members;
        for (uint256 i = 0; i < members.length; i++) {
            p.members.push(members[i]);
        }
        p.exists = true;
        _populationVersion[populationRoundId] += 1;
        emit PopulationSet(populationRoundId, members.length);
    }

    /// @notice Executes populationSize.
    /// @param populationRoundId Identifier of the relevant population round.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function populationSize(uint256 populationRoundId) external view returns (uint256) {
        Population storage p = _populations[populationRoundId];
        return p.exists ? p.members.length : 0;
    }

    /// @notice Returns population member.
    /// @param populationRoundId Identifier of the relevant population round.
    /// @param index Numeric index used by this operation.
    /// @return Population member returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `InvalidPopulation` if `!p.exists` is true.
    function getPopulationMember(uint256 populationRoundId, uint256 index) external view returns (address) {
        Population storage p = _populations[populationRoundId];
        if (!p.exists) revert InvalidPopulation();
        return p.members[index];
    }

    // -------------------- VRF-style request/fulfill --------------------

    /// @notice Request selection randomness.
    /// @dev Fairness: withReplacement=true selects indices uniformly.
    /// @param populationRoundId Identifier of the relevant population round.
    /// @param selectionCount Numeric selection count used by this operation.
    /// @param withReplacement Whether with replacement is enabled or selected.
    /// @return requestId Identifier of the relevant request.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `InvalidPopulation` if `!p.exists` is true. `ZeroPopulation` if `size == 0` is
    ///     true. `SelectionCountZero` if `selectionCount == 0` is true.
    ///     `SelectionCountExceedsPopulation` if `!withReplacement && selectionCount > size` is true.
    function requestSelection(
        uint256 populationRoundId,
        uint256 selectionCount,
        bool withReplacement
    ) external onlyOwner returns (uint256 requestId) {
        Population storage p = _populations[populationRoundId];
        if (!p.exists) revert InvalidPopulation();
        uint256 size = p.members.length;
        if (size == 0) revert ZeroPopulation();
        if (selectionCount == 0) revert SelectionCountZero();
        if (!withReplacement && selectionCount > size) revert SelectionCountExceedsPopulation();

        requestId = nextRequestId++;

        uint256 snapshotVersion = _populationVersion[populationRoundId];
        delete _populationSnapshots[populationRoundId][snapshotVersion];
        address[] storage snapshot = _populationSnapshots[populationRoundId][snapshotVersion];
        for (uint256 i = 0; i < size; i++) {
            snapshot.push(p.members[i]);
        }
        _requestSnapshotVersion[requestId] = snapshotVersion;

        _requests[requestId] = Request({
            populationRoundId: populationRoundId,
            selectionCount: selectionCount,
            withReplacement: withReplacement,
            fulfilled: false,
            randomSeed: 0,
            snapshotVersion: snapshotVersion,
            exists: true
        });

        emit SelectionRequested(requestId, populationRoundId, selectionCount);
    }

    /// @notice VRF callback entrypoint.
    /// @dev Callable only by the configured coordinator.
    /// @param requestId Identifier of the relevant request.
    /// @param randomSeed Numeric random seed used by this operation.
    /// @dev Access: Caller must be the configured coordinator.
    /// @dev Reverts: `CoordinatorNotSet` if no coordinator is configured. `NotCoordinator` if the
    ///     caller is not the coordinator. `RequestNotFound` if the request does not exist.
    ///     `RequestAlreadyFulfilled` if the request was already fulfilled. `SnapshotMissing` if the
    ///     request snapshot is missing. `SnapshotSuperseded` if the snapshot version no longer
    ///     matches the request binding.
    function fulfillRandomWords(uint256 requestId, uint256 randomSeed) external {
        if (coordinator == address(0)) revert CoordinatorNotSet();
        if (msg.sender != coordinator) revert NotCoordinator();

        Request storage req = _requests[requestId];
        if (!req.exists) revert RequestNotFound();
        if (req.fulfilled) revert RequestAlreadyFulfilled();

        uint256 snapshotVersion = _requestSnapshotVersion[requestId];
        if (snapshotVersion == 0 || snapshotVersion != req.snapshotVersion) revert SnapshotMissing();
        if (snapshotVersion != _populationVersion[req.populationRoundId]) revert SnapshotSuperseded();

        address[] storage snapshot = _populationSnapshots[req.populationRoundId][snapshotVersion];
        uint256 size = snapshot.length;
        if (size == 0) revert ZeroPopulation();

        uint256 count = req.selectionCount;
        uint256[] memory indices = new uint256[](count);
        address[] memory values = new address[](count);

        // Uniform selection over indices [0, size) of the request-time snapshot.
        // With replacement: independent draws.
        // Without replacement: partial Fisher-Yates shuffle for unique indices.
        if (req.withReplacement) {
            for (uint256 i = 0; i < count; i++) {
                uint256 r = uint256(keccak256(abi.encode(randomSeed, req.populationRoundId, requestId, i)));
                uint256 idx = r % size;
                indices[i] = idx;
                values[i] = snapshot[idx];
            }
        } else {
            if (count > size) revert SelectionCountExceedsPopulation();
            uint256[] memory pool = new uint256[](size);
            for (uint256 j = 0; j < size; j++) {
                pool[j] = j;
            }
            for (uint256 i = 0; i < count; i++) {
                uint256 r = uint256(keccak256(abi.encode(randomSeed, req.populationRoundId, requestId, i)));
                uint256 remaining = size - i;
                uint256 swapIndex = i + (r % remaining);
                uint256 chosen = pool[swapIndex];
                pool[swapIndex] = pool[i];
                pool[i] = chosen;
                indices[i] = chosen;
                values[i] = snapshot[chosen];
            }
        }

        req.fulfilled = true;
        req.randomSeed = randomSeed;

        SelectionHistory storage h = _history[requestId];
        h.populationRoundId = req.populationRoundId;
        h.requestId = requestId;
        h.selectionCount = count;
        h.randomSeed = randomSeed;
        h.snapshotVersion = snapshotVersion;
        h.selectedIndices = indices;
        h.selectedValues = values;

        _historyRequestIds[req.populationRoundId].push(requestId);

        emit SelectionFulfilled(requestId, req.populationRoundId, randomSeed);
    }

    // -------------------- Queries --------------------

    /// @notice Returns request.
    /// @param requestId Identifier of the relevant request.
    /// @return populationRoundId Identifier of the relevant population round.
    /// @return selectionCount Number of items tracked by the contract.
    /// @return withReplacement with replacement produced by the operation.
    /// @return fulfilled fulfilled produced by the operation.
    /// @return randomSeed random seed produced by the operation.
    /// @return snapshotVersion Population snapshot version bound at request time.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getRequest(uint256 requestId)
        external
        view
        returns (
            uint256 populationRoundId,
            uint256 selectionCount,
            bool withReplacement,
            bool fulfilled,
            uint256 randomSeed,
            uint256 snapshotVersion
        )
    {
        Request storage req = _requests[requestId];
        return (
            req.populationRoundId,
            req.selectionCount,
            req.withReplacement,
            req.fulfilled,
            req.randomSeed,
            req.snapshotVersion
        );
    }

    /// @notice Executes selectionHistoryCount.
    /// @param populationRoundId Identifier of the relevant population round.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function selectionHistoryCount(uint256 populationRoundId) external view returns (uint256) {
        return _historyRequestIds[populationRoundId].length;
    }

    /// @notice Returns history request id.
    /// @param populationRoundId Identifier of the relevant population round.
    /// @param historyIndex Numeric history index used by this operation.
    /// @return History request id returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getHistoryRequestId(uint256 populationRoundId, uint256 historyIndex) external view returns (uint256) {
        return _historyRequestIds[populationRoundId][historyIndex];
    }

    /// @notice Returns selection history by request id.
    /// @param requestId Identifier of the relevant request.
    /// @return populationRoundId Identifier of the relevant population round.
    /// @return selectionCount Number of items tracked by the contract.
    /// @return randomSeed random seed produced by the operation.
    /// @return snapshotVersion Population snapshot version used for this selection.
    /// @return selectedIndices selected indices produced by the operation.
    /// @return selectedValues selected values produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `NothingToRequest` if `h.requestId == 0 && h.selectionCount == 0` is true.
    function getSelectionHistoryByRequestId(uint256 requestId)
        external
        view
        returns (
            uint256 populationRoundId,
            uint256 selectionCount,
            uint256 randomSeed,
            uint256 snapshotVersion,
            uint256[] memory selectedIndices,
            address[] memory selectedValues
        )
    {
        SelectionHistory storage h = _history[requestId];
        if (h.requestId == 0 && h.selectionCount == 0) revert NothingToRequest();
        return (
            h.populationRoundId,
            h.selectionCount,
            h.randomSeed,
            h.snapshotVersion,
            h.selectedIndices,
            h.selectedValues
        );
    }


    /// @notice Returns selected index.
    /// @param requestId Identifier of the relevant request.
    /// @param selectionIndex Numeric selection index used by this operation.
    /// @return Selected index returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getSelectedIndex(uint256 requestId, uint256 selectionIndex) external view returns (uint256) {
        return _history[requestId].selectedIndices[selectionIndex];
    }

    /// @notice Returns selected value.
    /// @param requestId Identifier of the relevant request.
    /// @param selectionIndex Numeric selection index used by this operation.
    /// @return Selected value returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getSelectedValue(uint256 requestId, uint256 selectionIndex) external view returns (address) {
        return _history[requestId].selectedValues[selectionIndex];
    }
}

