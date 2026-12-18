# GateDelay: 122 Additional Issue Drafts

Continues the earlier 225 drafts with backlog items 226–347.

- Frontend: 42
- Backend: 40
- Contracts: 40

These are proposed implementation and validation tasks. Confirm existing coverage during triage before treating an item as a confirmed defect.

## Frontend

### 226. FRONTEND-086: Show a preflight summary for batch trades

**Description:** Display each selected market, outcome, share quantity, and estimated collateral requirement before any batch wallet prompts.

### 227. FRONTEND-087: Report partial success for batch trading

**Description:** Keep confirmed batch items separate from failed or unsubmitted items, and provide a retry action that excludes completed trades.

### 228. FRONTEND-088: Allow cancellation between batch-trade submissions

**Description:** Stop submitting additional batch items when the user cancels while continuing to track transactions already broadcast.

### 229. FRONTEND-089: Validate aggregate batch collateral requirements

**Description:** Calculate combined collateral requirements across selected markets and explain which items exceed the available balance.

### 230. FRONTEND-090: Support per-market quantities in a trade batch

**Description:** Allow different quantities for individual markets and recalculate the batch summary without overwriting other selected quantities.

### 231. FRONTEND-091: Export a batch execution summary

**Description:** Provide a downloadable record of each batch item, its final status, transaction hash, and failure reason.

### 232. FRONTEND-092: Compare bridge routes by net destination amount

**Description:** Present route-specific fees and expected destination amounts using the selected assets and networks.

### 233. FRONTEND-093: Show bridge quote expiry and require refresh

**Description:** Display a quote expiry countdown and prevent submission using an expired bridge route.

### 234. FRONTEND-094: Validate destination address formats by network

**Description:** Apply destination-network address validation rather than accepting one address format across every supported bridge route.

### 235. FRONTEND-095: Warn when the bridge recipient differs from the connected wallet

**Description:** Highlight an alternate recipient and require explicit acknowledgement before bridging funds to that address.

### 236. FRONTEND-096: Add a destination gas funding estimate to bridge previews

**Description:** Explain whether the recipient will have sufficient native gas to use or withdraw the destination asset.

### 237. FRONTEND-097: Distinguish bridge allowance from bridge transfer approval

**Description:** Present token permission and actual bridge submission as separate actions with their own amounts and destinations.

### 238. FRONTEND-098: Add a wallet-scoped withdrawal address book

**Description:** Let users save and label withdrawal destinations by account, network, and asset without sharing them across unrelated wallets.

### 239. FRONTEND-099: Detect withdrawal address changes after paste

**Description:** Keep the reviewed withdrawal address visible and invalidate confirmation if the address changes before submission.

### 240. FRONTEND-100: Warn about missing destination tags or memos

**Description:** For networks requiring a memo or destination tag, make the field explicit and block incomplete transfers.

### 241. FRONTEND-101: Generate deposit QR payloads with network and asset identity

**Description:** Include the supported network and token identity in deposit QR data instead of displaying an ambiguous address alone.

### 242. FRONTEND-102: Provide an accessible manual alternative to QR deposits

**Description:** Expose selectable address, network, token, and memo details alongside every deposit QR code.

### 243. FRONTEND-103: Add alert hysteresis to prevent repeated threshold notifications

**Description:** Let users configure a reset band so prices oscillating around one threshold do not repeatedly fire the same alert.

### 244. FRONTEND-104: Support temporary snoozing of individual alerts

**Description:** Allow alerts to be paused until a selected time while preserving their threshold and delivery preferences.

### 245. FRONTEND-105: Preview alert behavior before saving

**Description:** Explain the trigger direction, threshold, reset behavior, and notification channel using a sample price movement.

### 246. FRONTEND-106: Mark alerts attached to closed or removed markets

**Description:** Identify alerts whose market is no longer eligible and offer explicit archive or reassignment actions.

### 247. FRONTEND-107: Add quiet hours with an explicit alert time zone

**Description:** Let users configure notification quiet hours and preview their behavior when local daylight-saving offsets change.

### 248. FRONTEND-108: Show remaining alert quota before creation

**Description:** Display the account alert limit and current usage, and explain how to free a slot when the limit is reached.

### 249. FRONTEND-109: Explain portfolio cost-basis methodology

**Description:** Label whether displayed cost basis uses weighted average or another supported method, including how fees and transfers are treated.

### 250. FRONTEND-110: Separate realized and unrealized portfolio results

**Description:** Display realized settlement gains separately from current mark-to-market changes with consistent date filters.

### 251. FRONTEND-111: Identify positions that cannot currently be valued

**Description:** Show an explicit unpriced position state and explain its effect on portfolio totals instead of treating unavailable prices as zero.

### 252. FRONTEND-112: Provide transaction fee details in the original fee asset

**Description:** Display native gas, collateral fees, and converted estimates separately so fees in different assets are not conflated.

### 253. FRONTEND-113: Decode multisig calldata into readable operation fields

**Description:** Show the recognized method, arguments, token amounts, and target address while retaining access to the raw calldata.

### 254. FRONTEND-114: Simulate multisig execution before collecting approvals

**Description:** Display a simulation result and likely balance changes, and invalidate the preview if transaction details change.

### 255. FRONTEND-115: Explain stale approvals after a multisig signer-policy change

**Description:** Identify proposals affected by signer or threshold changes and show which approvals still count under the current policy.

### 256. FRONTEND-116: Add a local transaction memo editing history

**Description:** Keep an account-scoped history of memo edits and distinguish user annotations from immutable on-chain transaction information.

### 257. FRONTEND-117: Show dispute deadlines using a server-calibrated clock

**Description:** Calculate remaining submission and appeal time from a measured server-time offset and flag significant local clock drift.

### 258. FRONTEND-118: Calculate evidence file checksums before submission

**Description:** Show a file checksum and size in the evidence preview so users can verify which document will be submitted.

### 259. FRONTEND-119: Preview supported evidence file types safely

**Description:** Render allowed evidence formats in a constrained preview and provide a download-only fallback for unsupported formats.

### 260. FRONTEND-120: Require acknowledgement before publishing personal evidence

**Description:** Explain that uploaded dispute evidence may be publicly retrievable and let users remove personal information before publishing.

### 261. FRONTEND-121: Distinguish IPNS names from their resolved content versions

**Description:** Show both the mutable IPNS reference and the currently resolved immutable CID in decentralized feed views.

### 262. FRONTEND-122: Show verification results for retrieved feed content

**Description:** Display whether retrieved content matches its expected hash and prevent an unverified result from looking verified.

### 263. FRONTEND-123: Add a controlled local-data reset screen

**Description:** Let users select which account-scoped caches, transaction annotations, and preferences to clear, with a preview of the effect.

### 264. FRONTEND-124: Disambiguate wallet labels containing confusable characters

**Description:** Display the canonical address beside wallet nicknames and warn when visually similar Unicode labels could be mistaken for each other.

### 265. FRONTEND-125: Restore focus and reading position after trade detail navigation

**Description:** Preserve the originating list position and focused item when users return from a market or transaction detail route.

### 266. FRONTEND-126: Provide a printable market resolution summary

**Description:** Generate a readable summary containing market identity, resolution criteria, outcome, evidence references, and relevant transaction links.

### 267. FRONTEND-127: Expose keyboard shortcuts with an opt-out setting

**Description:** Document and implement scoped trading navigation shortcuts while preventing shortcuts from firing inside editable form fields.

## Backend

### 268. BACKEND-076: Persist API-key metadata and hashed credentials

**Description:** Move API-key records and hash indexes into durable storage so valid credentials and revocations survive restarts.

### 269. BACKEND-077: Enforce API-key scopes at the endpoint boundary

**Description:** Map each protected endpoint to explicit scopes and reject keys that lack the required operation permission.

### 270. BACKEND-078: Support bounded grace periods during API-key rotation

**Description:** Allow an explicitly configured overlap between old and new keys and retire the old key automatically at the end of that period.

### 271. BACKEND-079: Invalidate cached API-key authorization after revocation

**Description:** Propagate key revocation to every replica and authorization cache within a documented maximum delay.

### 272. BACKEND-080: Harden API-key validation against credential probing

**Description:** Use consistent error responses and appropriately protected credential comparisons, with tests covering malformed and unknown keys.

### 273. BACKEND-081: Apply retention limits to API-key usage analytics

**Description:** Aggregate older usage events and expire raw records so per-key analytics cannot grow indefinitely.

### 274. BACKEND-082: Enforce API-key quotas atomically across replicas

**Description:** Use shared counters so concurrent requests routed to different servers cannot independently consume the same remaining quota.

### 275. BACKEND-083: Add validated network restrictions to API keys

**Description:** Support optional CIDR allowlists using trusted proxy-derived client addresses and reject malformed network policies.

### 276. BACKEND-084: Expire API keys automatically

**Description:** Persist an expiry timestamp, reject expired credentials during validation, and update key listings without requiring manual revocation.

### 277. BACKEND-085: Record API-key lifecycle events without recording secrets

**Description:** Audit key creation, rotation, expiry, scope changes, and revocation while storing only safe key identifiers.

### 278. BACKEND-086: Persist favorites and synchronization versions

**Description:** Replace process-local favorites state with durable records and retain synchronization versions across server restarts.

### 279. BACKEND-087: Resolve concurrent favorites updates through version checks

**Description:** Require an expected version or equivalent conflict policy so one device cannot silently overwrite changes made by another.

### 280. BACKEND-088: Keep deletion tombstones for favorites synchronization

**Description:** Retain bounded deletion records so an offline device cannot restore favorites that were intentionally removed elsewhere.

### 281. BACKEND-089: Make favorites bulk synchronization transactional

**Description:** Validate the complete synchronization request and apply its additions and removals atomically or return explicit per-item outcomes.

### 282. BACKEND-090: Respect user privacy settings in market recommendations

**Description:** Define which user activity may influence recommendations and exclude information the user has opted out of sharing or processing.

### 283. BACKEND-091: Normalize equivalent search requests before caching

**Description:** Canonicalize whitespace, case, omitted defaults, and filter ordering so equivalent searches share one cache entry.

### 284. BACKEND-092: Provide deterministic search ordering for equal sort values

**Description:** Add stable tie-breakers so repeated searches do not reorder equivalent results or duplicate items across pages.

### 285. BACKEND-093: Search beyond the first upstream flight-results page

**Description:** Fetch or index enough upstream pages to support accurate filtering and totals instead of treating one limited batch as the entire result set.

### 286. BACKEND-094: Invalidate search results when a flight is corrected

**Description:** Track changes affecting searchable fields so corrected flight numbers, airports, and statuses do not remain discoverable only under stale values.

### 287. BACKEND-095: Enforce balanced double-entry ledger postings

**Description:** Validate that each completed ledger operation balances debits and credits within each asset and reject incomplete posting groups.

### 288. BACKEND-096: Use exact asset units throughout balance mutations

**Description:** Represent amounts in integer base units or validated decimal strings and reject values exceeding the configured asset precision.

### 289. BACKEND-097: Separate pending, reserved, and spendable balance movements

**Description:** Define explicit transitions for reservations and releases so pending operations cannot spend funds already reserved elsewhere.

### 290. BACKEND-098: Require unique business references on ledger operations

**Description:** Prevent duplicate postings across retries by enforcing a durable uniqueness key for each originating business operation.

### 291. BACKEND-099: Rebuild balance projections from immutable ledger entries

**Description:** Provide a resumable reconciliation command that regenerates balance views and reports differences without modifying historical entries.

### 292. BACKEND-100: Separate external cash flows from investment performance

**Description:** Classify deposits, withdrawals, and transfers independently from trading returns in portfolio performance calculations.

### 293. BACKEND-101: Persist valuation timestamps and price sources in portfolio snapshots

**Description:** Store the pricing source and valuation time for each snapshot so historical results can be traced to the data used.

### 294. BACKEND-102: Mark incomplete portfolio valuations explicitly

**Description:** Return missing-price coverage and unpriced asset lists with totals so downstream clients can distinguish partial valuations.

### 295. BACKEND-103: Backfill missing portfolio snapshots through bounded jobs

**Description:** Create resumable jobs for gaps in scheduled snapshots and label reconstructed values separately from observations captured at the time.

### 296. BACKEND-104: Rate-limit verification-code resends by destination and account

**Description:** Apply a resend cooldown and shared attempt limits that remain effective across replicas and alternate request routes.

### 297. BACKEND-105: Consume verification codes with atomic attempt accounting

**Description:** Update remaining attempts and consume successful codes atomically so simultaneous requests cannot bypass attempt limits.

### 298. BACKEND-106: Bind verification codes to their intended action

**Description:** Separate codes for login, contact changes, withdrawals, and account recovery so a code issued for one purpose cannot authorize another.

### 299. BACKEND-107: Invalidate older verification codes after a replacement is issued

**Description:** Define a single active challenge policy and prevent previously issued codes from remaining valid after resend or contact changes.

### 300. BACKEND-108: Identify flight occurrences by service date and leg

**Description:** Normalize flight identifiers using airline, service date, origin, destination, and operating leg to distinguish repeated flight numbers.

### 301. BACKEND-109: Normalize codeshare flights to the operating service

**Description:** Associate marketing flight numbers with the operating flight while preserving the original user-selected identifier.

### 302. BACKEND-110: Distinguish diverted flights from cancellations and delays

**Description:** Define explicit status mapping and resolution handling for diversions so they are not silently classified as ordinary delays.

### 303. BACKEND-111: Preserve scheduled-flight revisions alongside actual observations

**Description:** Keep the original schedule, revised schedule, and actual event times as separate fields for reproducible resolution decisions.

### 304. BACKEND-112: Record conflicting aviation-provider observations

**Description:** Retain provider-specific values and apply a documented precedence or review policy when flight observations disagree.

### 305. BACKEND-113: Return retry guidance on temporary upstream failures

**Description:** Use appropriate retry headers and bounded retry metadata so clients do not immediately repeat requests during provider outages.

### 306. BACKEND-114: Support conditional reads for stable public market resources

**Description:** Implement ETag or equivalent validators with safe cache headers so unchanged public resources can return lightweight responses.

### 307. BACKEND-115: Publish a machine-readable API compatibility manifest

**Description:** Expose supported API versions, feature capabilities, and relevant schema identifiers so clients can detect incompatible deployments before mutations.

## Contracts

### 308. CONTRACTS-066: Support typed off-chain multisig approvals

**Description:** Add an optional typed approval format binding the wallet, chain, operation nonce, target, value, calldata hash, and expiry.

### 309. CONTRACTS-067: Support contract-wallet signatures for off-chain multisig approvals

**Description:** Validate contract signers through an explicit contract-signature interface when using the off-chain approval extension.

### 310. CONTRACTS-068: Version multisig signer policies on pending operations

**Description:** Associate pending operations with an explicit signer-policy version and document how policy changes affect outstanding approvals.

### 311. CONTRACTS-069: Add explicit cancellation of unexecuted multisig operations

**Description:** Define who may cancel a proposal, distinguish cancellation from rejection, and prevent cancelled operations from becoming executable.

### 312. CONTRACTS-070: Bound multisig readiness updates after signer changes

**Description:** Avoid recomputing readiness across an unlimited transaction history during signer or threshold updates.

### 313. CONTRACTS-071: Add caller-supplied salts to timelock operation identifiers

**Description:** Allow otherwise identical delayed operations to have distinct, auditable identifiers without depending on accidental timestamp differences.

### 314. CONTRACTS-072: Support predecessor dependencies between timelock operations

**Description:** Allow an operation to require successful execution of a specified predecessor and reject execution when that dependency is incomplete.

### 315. CONTRACTS-073: Delay changes that reduce the timelock minimum delay

**Description:** Require reductions of the minimum delay to follow a delayed authorization process rather than taking immediate effect.

### 316. CONTRACTS-074: Expire timelock operations after a defined execution window

**Description:** Introduce an explicit expiry policy so a ready operation cannot remain executable indefinitely without renewed approval.

### 317. CONTRACTS-075: Validate permit domains after chain-ID changes

**Description:** Ensure ERC20 permit signatures are bound to the current chain and cannot reuse a stale deployment-time signing domain after a fork.

### 318. CONTRACTS-076: Reject noncanonical permit signatures

**Description:** Validate signature recovery inputs and reject malformed or noncanonical signatures while preserving correct permit nonce behavior.

### 319. CONTRACTS-077: Freeze quorum denominators at proposal snapshot time

**Description:** Use a proposal-specific supply snapshot so minting or burning during voting cannot silently change the quorum target.

### 320. CONTRACTS-078: Bind governance execution to the approved action hash

**Description:** Verify the complete target, value, and calldata commitment at execution so approved proposals cannot execute substituted actions.

### 321. CONTRACTS-079: Bound returndata copied from proposal execution targets

**Description:** Protect execution and error reporting from targets returning excessively large success or revert payloads.

### 322. CONTRACTS-080: Introduce a minimum delay between proposal creation and voting

**Description:** Define a snapshot and voting-start delay that prevents same-block borrowed balances from immediately determining a proposal outcome.

### 323. CONTRACTS-081: Version fee configurations used by queued operations

**Description:** Bind delayed or signed operations to an explicit fee policy and define how a later fee update affects their execution.

### 324. CONTRACTS-082: Prevent administrative rescue of assets reserved for users

**Description:** Track reserved balances separately from recoverable surplus and reject rescue operations that would consume user obligations.

### 325. CONTRACTS-083: Define deterministic allocation of reward rounding dust

**Description:** Specify how fractional reward remainders accumulate and are distributed so claim order cannot unfairly capture residual balances.

### 326. CONTRACTS-084: Separate staking principal from the funded reward budget

**Description:** Ensure reward payouts cannot consume staked principal when the reward and staking assets are the same token.

### 327. CONTRACTS-085: Require beneficiary acceptance when transferring vesting rights

**Description:** Add a two-step beneficiary change or equivalent opt-in process so vesting rights cannot be accidentally assigned to an unusable destination.

### 328. CONTRACTS-086: Preserve already vested amounts when a schedule is cancelled

**Description:** Define cancellation accounting that separates earned amounts from unvested amounts and prevents recovery of beneficiary entitlements.

### 329. CONTRACTS-087: Cap cumulative bond redemption against remaining entitlement

**Description:** Track partial redemptions and prevent multiple redemption paths from exceeding the bond balance or maturity entitlement.

### 330. CONTRACTS-088: Define unearned-premium refunds for cancelled coverage

**Description:** Specify a consistent cancellation policy and calculate refundable premium from the covered period and policy state.

### 331. CONTRACTS-089: Reserve insurance capacity across all active policies

**Description:** Account for aggregate coverage commitments before issuing new policies so available collateral is not promised repeatedly.

### 332. CONTRACTS-090: Prevent duplicate insurance payouts for the same covered event

**Description:** Bind claims to a policy and normalized event identity, with explicit handling of amendments and rejected submissions.

### 333. CONTRACTS-091: Apply KYC expiry consistently to privileged market actions

**Description:** Define which actions require a currently valid credential and ensure expiry is evaluated at execution rather than only at enrollment.

### 334. CONTRACTS-092: Minimize personal information stored in KYC records

**Description:** Use minimal attestations or commitments for public-chain verification and document which identity information must remain off-chain.

### 335. CONTRACTS-093: Define pending-fund treatment after eligibility revocation

**Description:** Specify how an eligibility change affects existing deposits, unsettled positions, and already-authorized exits without ambiguous fund ownership.

### 336. CONTRACTS-094: Define wrapper dust handling across token decimal conversions

**Description:** Track rounding remainders explicitly when converting between collateral units and outcome-share units, including repeat wrap and unwrap cycles.

### 337. CONTRACTS-095: Enforce native-value acceptance rules on wrapper entry points

**Description:** Define which wrapper methods may receive native currency and reject unexpected value rather than leaving unexplained trapped funds.

### 338. CONTRACTS-096: Refund unused collateral after exact-output swaps

**Description:** Return unspent input assets according to the execution result and ensure allowances and internal balances do not retain user surplus.

### 339. CONTRACTS-097: Add minimum-output protection to liquidity provision

**Description:** Allow liquidity providers to specify minimum LP shares and transaction expiry before deposits are accepted.

### 340. CONTRACTS-098: Test donation-based share inflation across pools and vaults

**Description:** Model first-deposit and direct-donation scenarios and establish protections that prevent later depositors from receiving unfairly rounded shares.

### 341. CONTRACTS-099: Bound staking emissions by configured reward periods

**Description:** Define start and end timestamps for funded reward campaigns and stop accrual outside their authorized periods.

### 342. CONTRACTS-100: Define bad-debt allocation after insolvent liquidations

**Description:** Specify how unrecovered debt is recorded and allocated when collateral cannot cover a position, including partial liquidation sequences.

### 343. CONTRACTS-101: Release only remaining order escrow on partial-fill cancellation

**Description:** Reconcile filled quantities, accrued fees, and reserved assets before returning escrow for a cancelled order.

### 344. CONTRACTS-102: Add an explicit self-trade policy to the order book

**Description:** Define and enforce whether matching orders from the same account are rejected, cancelled, or handled under a documented policy.

### 345. CONTRACTS-103: Define atomicity when emergency actions span several contracts

**Description:** Specify whether a failed downstream pause must revert the entire action or produce an observable partial-emergency state with recovery steps.

### 346. CONTRACTS-104: Reject nonmonotonic oracle update sequences

**Description:** Track provider round or sequence identity and prevent older observations from replacing newer accepted oracle values.

### 347. CONTRACTS-105: Apply a real rolling window to circuit-breaker metrics

**Description:** Define how old successes and failures expire from the health window so stale failures cannot indefinitely dominate current circuit state.

