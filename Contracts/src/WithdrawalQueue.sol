// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Minimal interface to the vault/shares contract that proves
///         withdrawal entitlement and supports atomic reservation.
interface IWithdrawalEntitlement {
    /// @notice Reserve `amount` of `user`'s proven withdrawal entitlement.
    /// @return reserved Amount actually reserved (must equal `amount` on success).
    function reserveWithdrawal(address user, uint256 amount) external returns (uint256 reserved);

    /// @notice Restore previously reserved entitlement to `user`.
    function releaseWithdrawal(address user, uint256 amount) external;

    /// @notice Consume (burn) previously reserved entitlement on settlement.
    function consumeWithdrawal(address user, uint256 amount) external;
}

/// @title WithdrawalQueue
/// @notice Per-token FIFO withdrawal request queue with quarantine recovery,
///         source-bound reservations, and bounded cancellation traversal.
contract WithdrawalQueue is Ownable, ReentrancyGuard {
    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------
    /// @notice Default maximum number of consumed entries scanned per call.
    uint256 public constant DEFAULT_MAX_SCAN = 256;

    /// @notice Upper bound on `maxScan` to guarantee bounded per-transaction gas.
    uint256 public constant MAX_SCAN_LIMIT = 5_000;

    // -------------------------------------------------------------------------
    // Custom errors
    // -------------------------------------------------------------------------
    error NotQuarantined();
    error InvalidLimit();
    error ZeroAddress();
    error ZeroAmount();
    error UnknownRequest();
    error NotRequestOwner();
    error InvalidStatus();
    error QueueEmpty();
    error NotProcessor();
    error AlreadyProcessor();
    error UnsupportedToken();
    error InsufficientEntitlement();
    error NotAuthorizedVault();
    error VaultNotSet();
    error TokenAlreadySupported();
    error TokenNotSupported();
    error EntitlementSourceNotSet();

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    enum Status {
        NONE,
        PENDING,
        PROCESSED,
        CANCELLED,
        QUARANTINED
    }

    struct Request {
        uint256 id;
        address user;
        IERC20 token;
        uint256 amount;
        uint64 requestedAt;
        uint64 settledAt;
        Status status;
        /// @dev Amount of proven withdrawal entitlement reserved for this request.
        uint256 reserved;
        /// @dev Entitlement source contract against which `reserved` was recorded.
        address entitlementSource;
    }

    /// @dev Per-token append-only FIFO log and advancement state.
    struct TokenQueue {
        uint256[] ids;
        uint256 head;
        uint256 pendingCount;
    }

    /// @notice Per-token snapshot of liabilities against the queue's balance.
    struct FundingStatus {
        /// @dev Amount owed to PENDING requests.
        uint256 pendingLiability;
        /// @dev Amount owed to QUARANTINED requests (still payable).
        uint256 quarantinedLiability;
        /// @dev Token balance currently held by the queue.
        uint256 balance;
        /// @dev Balance in excess of total liabilities (0 when underfunded).
        uint256 available;
        /// @dev Total liabilities not covered by the balance (0 when funded).
        uint256 deficit;
    }

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    /// @dev Outstanding liability per token: PENDING plus QUARANTINED requests.
    mapping(IERC20 => uint256) private _pendingLiability;
    /// @dev Portion of `_pendingLiability` owed to QUARANTINED requests.
    mapping(IERC20 => uint256) private _quarantinedLiability;
    uint256 private _nextId = 1;

    /// @dev id => request
    mapping(uint256 => Request) private _requests;

    /// @dev Append-only global FIFO log of request ids across all tokens.
    uint256[] private _queue;
    /// @dev Index of the first not-yet-advanced entry in `_queue`.
    uint256 private _head;
    /// @dev Total number of PENDING requests across all supported tokens.
    uint256 private _totalPendingCount;

    /// @dev Per-token independent FIFO queues so an unfunded token never blocks others.
    mapping(IERC20 => TokenQueue) private _tokenQueues;
    /// @dev Request id => index within `_tokenQueues[request.token].ids`.
    mapping(uint256 => uint256) private _tokenQueueIndex;

    /// @notice Default maximum number of consumed entries scanned in one call.
    uint256 public maxScanSteps = DEFAULT_MAX_SCAN;

    /// @dev user => list of their request ids
    mapping(address => uint256[]) private _userRequests;

    /// @dev addresses authorised to call processor operations
    mapping(address => bool) private _processors;
    address[] private _processorList;

    /// @dev Supported asset registry.
    mapping(address => bool) private _supportedTokens;

    /// @dev Currently configured vault/shares contract proving withdrawal entitlement.
    address private _entitlementSource;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event WithdrawalQuarantined(uint256 indexed id, address indexed user, address indexed token, uint256 amount);
    event WithdrawalRecovered(uint256 indexed id, address indexed user, address indexed token, uint256 amount);
    event ProcessorAdded(address indexed processor);
    event ProcessorRemoved(address indexed processor);
    event WithdrawalRequested(uint256 indexed id, address indexed user, address indexed token, uint256 amount);
    event WithdrawalProcessed(uint256 indexed id, address indexed user, uint256 amount);
    event WithdrawalCancelled(uint256 indexed id, address indexed user);
    event TokenSupported(address indexed token);
    event TokenUnsupported(address indexed token);
    event EntitlementSourceUpdated(address indexed source);
    event QueueHeadAdvanced(address indexed token, uint256 newHead, uint256 scanned);
    event MaxScanStepsUpdated(uint256 maxScanSteps);

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    constructor(address initialOwner) Ownable(initialOwner) {}

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------
    modifier onlyProcessor() {
        if (!_processors[msg.sender] && msg.sender != owner()) revert NotProcessor();
        _;
    }

    // -------------------------------------------------------------------------
    // Processor registry & scan configuration
    // -------------------------------------------------------------------------
    /// @notice Executes addProcessor.
    /// @param processor Address associated with processor.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroAddress` if `processor == address(0)` is true. `AlreadyProcessor` if
    ///     `_processors[processor]` is true.
    function addProcessor(address processor) external onlyOwner {
        if (processor == address(0)) revert ZeroAddress();
        if (_processors[processor]) revert AlreadyProcessor();
        _processors[processor] = true;
        _processorList.push(processor);
        emit ProcessorAdded(processor);
    }

    /// @notice Executes removeProcessor.
    /// @param processor Address associated with processor.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `NotProcessor` if `!_processors[processor]` is true.
    function removeProcessor(address processor) external onlyOwner {
        if (!_processors[processor]) revert NotProcessor();
        _processors[processor] = false;

        uint256 len = _processorList.length;
        for (uint256 i = 0; i < len; i++) {
            if (_processorList[i] == processor) {
                _processorList[i] = _processorList[len - 1];
                _processorList.pop();
                break;
            }
        }
        emit ProcessorRemoved(processor);
    }

    /// @notice Reports whether processor is satisfied.
    /// @param account Account address affected by this operation.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function isProcessor(address account) external view returns (bool) {
        return _processors[account];
    }

    /// @notice Configure the default maximum number of consumed entries scanned per call.
    /// @param newMaxScan Maximum consumed entries to scan (`1 .. MAX_SCAN_LIMIT`).
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `InvalidLimit` if `newMaxScan == 0 || newMaxScan > MAX_SCAN_LIMIT`.
    function setMaxScanSteps(uint256 newMaxScan) external onlyOwner {
        if (newMaxScan == 0 || newMaxScan > MAX_SCAN_LIMIT) revert InvalidLimit();
        maxScanSteps = newMaxScan;
        emit MaxScanStepsUpdated(newMaxScan);
    }

    // -------------------------------------------------------------------------
    // Supported asset registry
    // -------------------------------------------------------------------------

    /// @notice Add `token` to the supported-asset registry.
    /// @param token Token contract address used by the operation.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroAddress` if `token == address(0)` is true. `TokenAlreadySupported` if
    ///     `_supportedTokens[token]` is true.
    function addSupportedToken(address token) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        if (_supportedTokens[token]) revert TokenAlreadySupported();
        _supportedTokens[token] = true;
        emit TokenSupported(token);
    }

    /// @notice Remove `token` from the supported-asset registry.
    /// @param token Token contract address used by the operation.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `TokenNotSupported` if `!_supportedTokens[token]` is true.
    function removeSupportedToken(address token) external onlyOwner {
        if (!_supportedTokens[token]) revert TokenNotSupported();
        _supportedTokens[token] = false;
        emit TokenUnsupported(token);
    }

    /// @notice Reports whether `token` is a supported asset.
    /// @param token Token contract address used by the operation.
    /// @return True when the requested condition is met.
    /// @dev Access: No caller-specific access restriction is imposed.
    function isSupportedToken(address token) external view returns (bool) {
        return _supportedTokens[token];
    }

    // -------------------------------------------------------------------------
    // Entitlement source
    // -------------------------------------------------------------------------

    /// @notice Set the authorized vault/shares contract proving entitlement for new requests.
    /// @dev Existing requests remain bound to the entitlement source recorded when they were
    ///      created, so rotating the configured vault never releases or consumes an existing
    ///      reservation against the wrong entitlement contract.
    /// @param source Address of the entitlement source contract.
    /// @dev Access: Caller must be the contract owner.
    /// @dev Reverts: `ZeroAddress` if `source == address(0)` is true.
    function setEntitlementSource(address source) external onlyOwner {
        if (source == address(0)) revert ZeroAddress();
        _entitlementSource = source;
        emit EntitlementSourceUpdated(source);
    }

    /// @notice Returns the configured entitlement source for new requests.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function entitlementSource() external view returns (address) {
        return _entitlementSource;
    }

    /// @notice Returns the entitlement source bound to request `id`.
    /// @param id Request identifier.
    /// @return Entitlement source contract recorded when request `id` was created.
    function requestEntitlementSource(uint256 id) external view returns (address) {
        return _requests[id].entitlementSource;
    }

    // -------------------------------------------------------------------------
    // User actions
    // -------------------------------------------------------------------------

    /// @notice Submit a withdrawal request for the caller. The caller must
    ///         hold proven withdrawal entitlement, which is atomically reserved
    ///         via the entitlement source. The authorized vault itself may also
    ///         call this, in which case the vault is the recipient; vault-
    ///         originated requests on behalf of a user should use `requestFor`.
    /// @param token Token contract address used by the operation.
    /// @param amount Amount to process, in the relevant token units.
    /// @return id Identifier of the created request.
    /// @dev Access: Caller must be the authorized vault or hold proven entitlement.
    /// @dev Reverts: `ZeroAddress` if `address(token) == address(0)` is true. `ZeroAmount` if
    ///     `amount == 0` is true. `UnsupportedToken` if `!_supportedTokens[address(token)]` is
    ///     true. `InsufficientEntitlement` if the reservation is short. `VaultNotSet` if no
    ///     entitlement source is configured for a non-vault caller.
    function request(IERC20 token, uint256 amount) external nonReentrant returns (uint256 id) {
        _validateRequest(token, amount);

        address source = _entitlementSource;
        uint256 reserved;
        if (msg.sender == source && source != address(0)) {
            // Authorized vault-originated request: entitlement already proven.
            reserved = amount;
        } else {
            if (source == address(0)) revert VaultNotSet();
            reserved = IWithdrawalEntitlement(source).reserveWithdrawal(msg.sender, amount);
            if (reserved < amount) revert InsufficientEntitlement();
        }

        id = _enqueue(msg.sender, token, amount, reserved, source);
    }

    /// @notice Submit a withdrawal request on behalf of `beneficiary`. Only the
    ///         authorized vault (entitlement source) may call; it has already
    ///         proven the beneficiary's entitlement. The request is recorded,
    ///         cancellable and paid out to `beneficiary`, not to the vault.
    /// @param beneficiary User who owns the request and receives the payout.
    /// @param token Token contract address used by the operation.
    /// @param amount Amount to process, in the relevant token units.
    /// @return id Identifier of the created request.
    /// @dev Access: Caller must be the authorized vault.
    /// @dev Reverts: `NotAuthorizedVault` if the caller is not the entitlement source.
    ///     `ZeroAddress` if `beneficiary` or `token` is zero. `ZeroAmount` if `amount == 0`.
    ///     `UnsupportedToken` if `token` is not supported.
    function requestFor(address beneficiary, IERC20 token, uint256 amount) external nonReentrant returns (uint256 id) {
        address source = _entitlementSource;
        if (source == address(0) || msg.sender != source) {
            revert NotAuthorizedVault();
        }
        if (beneficiary == address(0)) revert ZeroAddress();
        _validateRequest(token, amount);

        id = _enqueue(beneficiary, token, amount, amount, source);
    }

    /// @notice Cancel a pending request. Only the request owner may call.
    /// @param id Numeric id used by this operation.
    /// @dev Access: Caller must be `r.user`.
    /// @dev Reverts: `UnknownRequest` if `r.status == Status.NONE` is true. `NotRequestOwner` if
    ///     `r.user != msg.sender` is true. `InvalidStatus` if `r.status != Status.PENDING` is true.
    function cancel(uint256 id) external nonReentrant {
        Request storage r = _requests[id];
        if (r.status == Status.NONE) revert UnknownRequest();
        if (r.user != msg.sender) revert NotRequestOwner();
        if (r.status != Status.PENDING) revert InvalidStatus();

        r.status = Status.CANCELLED;
        _pendingLiability[r.token] -= r.amount;
        _tokenQueues[r.token].pendingCount--;
        _totalPendingCount--;
        r.settledAt = uint64(block.timestamp);

        _releaseReservation(r);

        emit WithdrawalCancelled(id, msg.sender);
    }

    // -------------------------------------------------------------------------
    // Processor actions — bounded queue advancement & per-token processing
    // -------------------------------------------------------------------------

    /// @notice Advance `token`'s queue head past at most `maxScan` consumed entries.
    /// @param token Collateral token whose queue head should advance.
    /// @param maxScan Maximum number of consumed entries to scan (`1 .. MAX_SCAN_LIMIT`).
    /// @return advanced Number of consumed entries skipped in this call.
    /// @return hasPending True when `token`'s head now points to a PENDING request.
    function advanceHead(IERC20 token, uint256 maxScan)
        external
        nonReentrant
        onlyProcessor
        returns (uint256 advanced, bool hasPending)
    {
        return _advanceTokenHead(token, maxScan);
    }

    /// @notice Advance `token`'s queue head past at most `maxScanSteps` consumed entries.
    /// @param token Collateral token whose queue head should advance.
    /// @return advanced Number of consumed entries skipped in this call.
    /// @return hasPending True when `token`'s head now points to a PENDING request.
    function advanceHead(IERC20 token) external nonReentrant onlyProcessor returns (uint256 advanced, bool hasPending) {
        return _advanceTokenHead(token, maxScanSteps);
    }

    /// @notice Advance the global queue head past at most `maxScan` consumed entries.
    /// @param maxScan Maximum number of consumed entries to scan (`1 .. MAX_SCAN_LIMIT`).
    /// @return advanced Number of consumed entries skipped in this call.
    /// @return hasPending True when the global head now points to a PENDING request.
    function advanceHead(uint256 maxScan)
        external
        nonReentrant
        onlyProcessor
        returns (uint256 advanced, bool hasPending)
    {
        return _advanceGlobalHead(maxScan);
    }

    /// @notice Advance the global queue head past at most `maxScanSteps` consumed entries.
    /// @return advanced Number of consumed entries skipped in this call.
    /// @return hasPending True when the global head now points to a PENDING request.
    function advanceHead() external nonReentrant onlyProcessor returns (uint256 advanced, bool hasPending) {
        return _advanceGlobalHead(maxScanSteps);
    }

    /// @notice Attempt to settle the next pending request in FIFO order for `token`,
    ///         scanning at most `maxScan` leading consumed entries.
    /// @dev Each asset has an independent FIFO queue, so an unfunded or failing asset
    ///      never blocks settlement of other funded assets. If the payment transfer
    ///      fails, the request transitions to `Status.QUARANTINED` while preserving its
    ///      liability and reserved entitlement so subsequent requests can proceed and the
    ///      quarantined request can later be handled via `recoverQuarantined`. If
    ///      `maxScan` consumed entries are skipped before reaching a pending request,
    ///      head progress is persisted and `0` is returned so callers can continue in a
    ///      subsequent transaction.
    /// @param token Collateral token queue to process.
    /// @param maxScan Maximum number of consumed entries to scan (`1 .. MAX_SCAN_LIMIT`).
    /// @return id Request id processed or quarantined, or `0` if only head advancement occurred.
    function processNext(IERC20 token, uint256 maxScan) external nonReentrant onlyProcessor returns (uint256 id) {
        return _processTokenNext(token, maxScan);
    }

    /// @notice Attempt to settle the next pending request in FIFO order for `token`,
    ///         scanning at most `maxScanSteps` leading consumed entries.
    /// @param token Collateral token queue to process.
    /// @return id Request id processed or quarantined, or `0` if only head advancement occurred.
    function processNext(IERC20 token) external nonReentrant onlyProcessor returns (uint256 id) {
        return _processTokenNext(token, maxScanSteps);
    }

    /// @notice Attempt to settle the next pending request across the global submission log,
    ///         scanning at most `maxScan` leading consumed entries.
    /// @param maxScan Maximum number of consumed entries to scan (`1 .. MAX_SCAN_LIMIT`).
    /// @return id Request id processed or quarantined, or `0` if only head advancement occurred.
    function processNext(uint256 maxScan) external nonReentrant onlyProcessor returns (uint256 id) {
        return _processGlobalNext(maxScan);
    }

    /// @notice Attempt to settle the next pending request across the global submission log,
    ///         scanning at most `maxScanSteps` leading consumed entries.
    /// @return id Request id processed or quarantined, or `0` if only head advancement occurred.
    function processNext() external nonReentrant onlyProcessor returns (uint256 id) {
        return _processGlobalNext(maxScanSteps);
    }

    /// @notice Recover a quarantined request: retry payment, or cancel it if
    ///         `cancelIfFails` is true and the retry fails.
    /// @dev Entitlement is preserved while quarantined; liability and reserved entitlement
    ///      are only consumed on successful settlement or released on explicit cancellation,
    ///      against the entitlement source that originally created the reservation.
    /// @param id Numeric id used by this operation.
    /// @param cancelIfFails Whether to cancel the request if payment fails.
    /// @return paid True if the request was settled.
    /// @dev Access: Caller must satisfy `onlyProcessor` access checks.
    /// @dev Reverts: `UnknownRequest` if `r.status == Status.NONE` is true. `NotQuarantined` if
    ///     `r.status != Status.QUARANTINED` is true.
    function recoverQuarantined(uint256 id, bool cancelIfFails)
        external
        nonReentrant
        onlyProcessor
        returns (bool paid)
    {
        Request storage r = _requests[id];
        if (r.status == Status.NONE) revert UnknownRequest();
        if (r.status != Status.QUARANTINED) revert NotQuarantined();

        IERC20 token = r.token;
        uint256 amount = r.amount;

        // Optimistically update state before external token call (CEI).
        r.status = Status.PROCESSED;
        r.settledAt = uint64(block.timestamp);
        _pendingLiability[token] -= amount;
        _quarantinedLiability[token] -= amount;

        if (_tryPay(token, r.user, amount)) {
            _consumeReservation(r);
            emit WithdrawalRecovered(id, r.user, address(token), amount);
            emit WithdrawalProcessed(id, r.user, amount);
            return true;
        }

        if (cancelIfFails) {
            r.status = Status.CANCELLED;
            _releaseReservation(r);
            emit WithdrawalCancelled(id, r.user);
            return false;
        }

        // Restore quarantined state and liabilities when retry fails without cancellation.
        r.status = Status.QUARANTINED;
        r.settledAt = 0;
        _pendingLiability[token] += amount;
        _quarantinedLiability[token] += amount;
        return false;
    }

    // -------------------------------------------------------------------------
    // Internal helpers
    // -------------------------------------------------------------------------

    /// @dev Shared input checks for `request` and `requestFor`.
    function _validateRequest(IERC20 token, uint256 amount) internal view {
        if (address(token) == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (!_supportedTokens[address(token)]) revert UnsupportedToken();
        _probeToken(address(token));
    }

    /// @dev Records a pending request owned by (and payable to) `user` and bound to `source`.
    function _enqueue(address user, IERC20 token, uint256 amount, uint256 reserved, address source)
        internal
        returns (uint256 id)
    {
        id = _nextId++;
        _requests[id] = Request({
            id: id,
            user: user,
            token: token,
            amount: amount,
            requestedAt: uint64(block.timestamp),
            settledAt: 0,
            status: Status.PENDING,
            reserved: reserved,
            entitlementSource: source
        });

        _queue.push(id);
        TokenQueue storage tq = _tokenQueues[token];
        _tokenQueueIndex[id] = tq.ids.length;
        tq.ids.push(id);
        tq.pendingCount++;
        _totalPendingCount++;

        _userRequests[user].push(id);
        _pendingLiability[token] += amount;

        emit WithdrawalRequested(id, user, address(token), amount);
    }

    /// @dev Bounded head advancement for `token`'s independent queue.
    function _advanceTokenHead(IERC20 token, uint256 maxScan) internal returns (uint256 advanced, bool hasPending) {
        if (address(token) == address(0)) revert ZeroAddress();
        if (maxScan == 0 || maxScan > MAX_SCAN_LIMIT) revert InvalidLimit();

        TokenQueue storage tq = _tokenQueues[token];
        uint256 len = tq.ids.length;
        uint256 head_ = tq.head;

        while (head_ < len && _requests[tq.ids[head_]].status != Status.PENDING) {
            if (advanced >= maxScan) break;
            uint256 rid = tq.ids[head_];
            if (_head == rid - 1) {
                _head = rid;
            }
            unchecked {
                head_++;
                advanced++;
            }
        }

        if (head_ != tq.head) {
            tq.head = head_;
            emit QueueHeadAdvanced(address(token), head_, advanced);
        }
        hasPending = head_ < len && _requests[tq.ids[head_]].status == Status.PENDING;
    }

    /// @dev Bounded head advancement for the global submission log.
    function _advanceGlobalHead(uint256 maxScan) internal returns (uint256 advanced, bool hasPending) {
        if (maxScan == 0 || maxScan > MAX_SCAN_LIMIT) revert InvalidLimit();

        uint256 len = _queue.length;
        uint256 head_ = _head;

        while (head_ < len && _requests[_queue[head_]].status != Status.PENDING) {
            if (advanced >= maxScan) break;
            uint256 rid = _queue[head_];
            Request storage r = _requests[rid];
            TokenQueue storage tq = _tokenQueues[r.token];
            uint256 tIdx = _tokenQueueIndex[rid];
            if (tq.head <= tIdx) {
                tq.head = tIdx + 1;
            }
            unchecked {
                head_++;
                advanced++;
            }
        }

        if (head_ != _head) {
            _head = head_;
            emit QueueHeadAdvanced(address(0), head_, advanced);
        }
        hasPending = head_ < len && _requests[_queue[head_]].status == Status.PENDING;
    }

    /// @dev Bounded processing of the next pending request for `token`.
    function _processTokenNext(IERC20 token, uint256 maxScan) internal returns (uint256 id) {
        (, bool hasPending) = _advanceTokenHead(token, maxScan);
        TokenQueue storage tq = _tokenQueues[token];
        if (!hasPending) {
            if (tq.head >= tq.ids.length) revert QueueEmpty();
            return 0;
        }

        uint256 head_ = tq.head;
        id = tq.ids[head_];
        tq.head = head_ + 1;
        if (_head == id - 1) {
            _head = id;
        }

        _settleOrQuarantine(id);
    }

    /// @dev Bounded processing of the next pending request in global submission order.
    function _processGlobalNext(uint256 maxScan) internal returns (uint256 id) {
        (, bool hasPending) = _advanceGlobalHead(maxScan);
        if (!hasPending) {
            if (_head >= _queue.length) revert QueueEmpty();
            return 0;
        }

        uint256 head_ = _head;
        id = _queue[head_];
        _head = head_ + 1;

        Request storage r = _requests[id];
        TokenQueue storage tq = _tokenQueues[r.token];
        uint256 tIdx = _tokenQueueIndex[id];
        if (tq.head <= tIdx) {
            tq.head = tIdx + 1;
        }

        _settleOrQuarantine(id);
    }

    /// @dev Attempt payment for `id`; settle on success or quarantine on failure while
    ///      preserving liability and source-bound entitlement reservation.
    function _settleOrQuarantine(uint256 id) internal {
        Request storage r = _requests[id];
        IERC20 token = r.token;
        uint256 amount = r.amount;

        _tokenQueues[token].pendingCount--;
        _totalPendingCount--;

        // Optimistically update state before external token interaction (CEI).
        r.status = Status.PROCESSED;
        r.settledAt = uint64(block.timestamp);
        _pendingLiability[token] -= amount;

        if (_tryPay(token, r.user, amount)) {
            _consumeReservation(r);
            emit WithdrawalProcessed(id, r.user, amount);
        } else {
            r.status = Status.QUARANTINED;
            r.settledAt = 0;
            _pendingLiability[token] += amount;
            _quarantinedLiability[token] += amount;
            emit WithdrawalQuarantined(id, r.user, address(token), amount);
        }
    }

    /// @dev Release reserved entitlement back to `r.user` on the original source contract.
    function _releaseReservation(Request storage r) internal {
        uint256 reserved = r.reserved;
        if (reserved != 0) {
            address source = r.entitlementSource;
            r.reserved = 0;
            if (source != address(0)) {
                IWithdrawalEntitlement(source).releaseWithdrawal(r.user, reserved);
            }
        }
    }

    /// @dev Consume reserved entitlement for `r.user` on the original source contract.
    function _consumeReservation(Request storage r) internal {
        uint256 reserved = r.reserved;
        if (reserved != 0) {
            address source = r.entitlementSource;
            r.reserved = 0;
            if (source != address(0)) {
                IWithdrawalEntitlement(source).consumeWithdrawal(r.user, reserved);
            }
        }
    }

    /// @dev Attempts to transfer `amount` of `token` to `to`, handling reverting,
    ///      false-returning, void-returning, and malformed ERC20 implementations
    ///      without reverting.
    function _tryPay(IERC20 token, address to, uint256 amount) internal returns (bool) {
        address tokenAddr = address(token);
        if (tokenAddr.code.length == 0) return false;
        (bool ok, bytes memory data) = tokenAddr.call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok) return false;
        if (data.length == 0) return true;
        if (data.length >= 32) {
            uint256 word;
            assembly {
                word := mload(add(data, 0x20))
            }
            return word == 1;
        }
        return false;
    }

    /// @dev Reject tokens that do not behave like ERC20 (EOAs, reverting tokens).
    function _probeToken(address token) internal view {
        (bool ok, bytes memory data) =
            token.staticcall(abi.encodeWithSelector(IERC20.balanceOf.selector, address(this)));
        if (!ok || data.length < 32) revert UnsupportedToken();
    }

    // -------------------------------------------------------------------------
    // Queries
    // -------------------------------------------------------------------------

    /// @notice Returns request.
    /// @param id Numeric id used by this operation.
    /// @return Request returned by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function getRequest(uint256 id) external view returns (Request memory) {
        return _requests[id];
    }

    /// @notice Executes statusOf.
    /// @param id Numeric id used by this operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function statusOf(uint256 id) external view returns (Status) {
        return _requests[id].status;
    }

    /// @notice Length of the active pending queue for `token`.
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function queueLength(IERC20 token) external view returns (uint256) {
        return _tokenQueues[token].pendingCount;
    }

    /// @notice Count all pending requests across supported tokens.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function queueLength() external view returns (uint256) {
        return _totalPendingCount;
    }

    /// @notice Returns the raw head cursor and total appended entries for `token`.
    /// @param token Collateral token address.
    /// @return headIndex Current head index in `token`'s queue.
    /// @return totalEntries Total entries ever appended to `token`'s queue.
    function queueCursor(IERC20 token) external view returns (uint256 headIndex, uint256 totalEntries) {
        TokenQueue storage tq = _tokenQueues[token];
        return (tq.head, tq.ids.length);
    }

    /// @notice Returns the raw head cursor and total appended entries for the global log.
    /// @return headIndex Current global head index.
    /// @return totalEntries Total entries ever appended across all tokens.
    function queueCursor() external view returns (uint256 headIndex, uint256 totalEntries) {
        return (_head, _queue.length);
    }

    /// @notice Read the next pending request id for `token` without removing it.
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `QueueEmpty` if no pending entries remain for `token`.
    function head(IERC20 token) external view returns (uint256) {
        TokenQueue storage tq = _tokenQueues[token];
        if (tq.pendingCount == 0) revert QueueEmpty();
        uint256 len = tq.ids.length;
        for (uint256 i = tq.head; i < len; i++) {
            uint256 id = tq.ids[i];
            if (_requests[id].status == Status.PENDING) return id;
        }
        revert QueueEmpty();
    }

    /// @notice Read the next pending request id across all tokens without removing it.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `QueueEmpty` if no pending entries remain.
    function head() external view returns (uint256) {
        if (_totalPendingCount == 0) revert QueueEmpty();
        uint256 len = _queue.length;
        for (uint256 i = _head; i < len; i++) {
            uint256 id = _queue[i];
            if (_requests[id].status == Status.PENDING) return id;
        }
        revert QueueEmpty();
    }

    /// @notice Return all pending request ids for `token` in FIFO order.
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function pendingIds(IERC20 token) external view returns (uint256[] memory) {
        TokenQueue storage tq = _tokenQueues[token];
        uint256 count = tq.pendingCount;
        if (count == 0) return new uint256[](0);
        uint256[] memory ids = new uint256[](count);
        uint256 len = tq.ids.length;
        uint256 j;
        for (uint256 i = tq.head; i < len && j < count; i++) {
            uint256 id = tq.ids[i];
            if (_requests[id].status == Status.PENDING) {
                ids[j++] = id;
            }
        }
        return ids;
    }

    /// @notice Return all pending request ids across all tokens in global queue order.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function pendingIds() external view returns (uint256[] memory) {
        uint256 count = _totalPendingCount;
        if (count == 0) return new uint256[](0);
        uint256[] memory ids = new uint256[](count);
        uint256 len = _queue.length;
        uint256 j;
        for (uint256 i = _head; i < len && j < count; i++) {
            uint256 id = _queue[i];
            if (_requests[id].status == Status.PENDING) {
                ids[j++] = id;
            }
        }
        return ids;
    }

    /// @notice Bounded page of entries in `token`'s queue log starting at `cursor`.
    /// @param token Collateral token address.
    /// @param cursor Start index into `token`'s queue log (pass `tq.head` from `queueCursor(token)` to skip cleared entries).
    /// @param limit Maximum number of entries to inspect (`limit > 0`).
    /// @return ids Request ids in FIFO order within the inspected window.
    /// @return statuses Current status of each returned request id.
    /// @return nextCursor Cursor for the next page (`== totalEntries` when exhausted).
    function getTokenQueueRange(IERC20 token, uint256 cursor, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Status[] memory statuses, uint256 nextCursor)
    {
        if (limit == 0) revert InvalidLimit();
        uint256[] storage q = _tokenQueues[token].ids;
        uint256 len = q.length;
        if (cursor >= len) {
            return (new uint256[](0), new Status[](0), len);
        }
        uint256 end = cursor + limit;
        if (end > len) end = len;
        uint256 count = end - cursor;
        ids = new uint256[](count);
        statuses = new Status[](count);
        for (uint256 i = 0; i < count; i++) {
            uint256 rid = q[cursor + i];
            ids[i] = rid;
            statuses[i] = _requests[rid].status;
        }
        nextCursor = end;
    }

    /// @notice All request ids submitted by `user` (any status).
    /// @param user User address affected by this operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function userRequests(address user) external view returns (uint256[] memory) {
        return _userRequests[user];
    }

    /// @notice Bounded page of request ids submitted by `user`, in submission order.
    /// @param user User address affected by this operation.
    /// @param cursor Start index into the user's history (0-based).
    /// @param limit Maximum number of ids to return.
    /// @return ids Request ids in stable submission order.
    /// @return statuses Status of each returned id.
    /// @return nextCursor Cursor to pass for the next page (== history length when exhausted).
    /// @dev Access: No caller-specific access restriction is imposed.
    /// @dev Reverts: `InvalidLimit` if `limit == 0` is true.
    function getUserRequestsRange(address user, uint256 cursor, uint256 limit)
        external
        view
        returns (uint256[] memory ids, Status[] memory statuses, uint256 nextCursor)
    {
        if (limit == 0) revert InvalidLimit();
        uint256[] storage hist = _userRequests[user];
        uint256 len = hist.length;
        if (cursor >= len) {
            return (new uint256[](0), new Status[](0), len);
        }
        uint256 end = cursor + limit;
        if (end > len) end = len;
        uint256 count = end - cursor;
        ids = new uint256[](count);
        statuses = new Status[](count);
        for (uint256 i = 0; i < count; i++) {
            uint256 rid = hist[cursor + i];
            ids[i] = rid;
            statuses[i] = _requests[rid].status;
        }
        nextCursor = end;
    }

    // -------------------------------------------------------------------------
    // Liability & funding views
    // -------------------------------------------------------------------------

    /// @notice Amount owed to PENDING requests for `token`.
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function pendingLiability(IERC20 token) public view returns (uint256) {
        return _pendingLiability[token] - _quarantinedLiability[token];
    }

    /// @notice Amount owed to QUARANTINED requests for `token`.
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function quarantinedLiability(IERC20 token) public view returns (uint256) {
        return _quarantinedLiability[token];
    }

    /// @notice Total amount owed for `token` (pending + quarantined).
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function totalLiability(IERC20 token) public view returns (uint256) {
        return _pendingLiability[token];
    }

    /// @notice Liabilities, balance, available surplus and funding deficit for `token`.
    /// @dev `available` and `deficit` compare the queue's token balance against
    ///      `totalLiability(token)`; at most one of them is non-zero.
    /// @param token Token contract address used by the operation.
    /// @return status Funding snapshot for `token`.
    /// @dev Access: No caller-specific access restriction is imposed.
    function fundingStatus(IERC20 token) external view returns (FundingStatus memory status) {
        uint256 total = _pendingLiability[token];
        uint256 bal = token.balanceOf(address(this));

        status.pendingLiability = total - _quarantinedLiability[token];
        status.quarantinedLiability = _quarantinedLiability[token];
        status.balance = bal;
        if (bal >= total) {
            status.available = bal - total;
        } else {
            status.deficit = total - bal;
        }
    }

    /// @notice Total liabilities for `token` not covered by the queue's balance.
    /// @param token Token contract address used by the operation.
    /// @return Value produced by the operation.
    /// @dev Access: No caller-specific access restriction is imposed.
    function fundingDeficit(IERC20 token) external view returns (uint256) {
        uint256 total = _pendingLiability[token];
        uint256 bal = token.balanceOf(address(this));
        return total > bal ? total - bal : 0;
    }
}
