# GateDelay: 100 Additional Issue Drafts

This backlog continues [the earlier 125 issues](ISSUES_125.md), with overall numbers 126–225. It includes implementation, hardening, and validation work. Each issue has a title, description, code area, and acceptance criteria.

| Category | Count | Issue IDs |
| --- | ---: | --- |
| Frontend | 35 | FRONTEND-051–FRONTEND-085 |
| Backend | 35 | BACKEND-041–BACKEND-075 |
| Contracts | 30 | CONTRACTS-036–CONTRACTS-065 |

## Frontend

### 126. FRONTEND-051: Separate confirmed-trade success from portfolio-recording failure

**Description:** A confirmed on-chain trade is followed by recordPositionExecution, whose failure currently rejects the same operation. Preserve the successful transaction result when portfolio synchronization fails.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** A recording outage shows the confirmed hash and a synchronization warning; retrying synchronization never sends another trade.

**Label:** `frontend`

### 127. FRONTEND-052: Stop trade continuation after the connected account changes

**Description:** Capture the submitting account and recheck wallet identity after asynchronous approval and signing steps. An account switch must invalidate the prepared execution.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** Switching accounts during approval prevents the old trade from being submitted with the new account.

**Label:** `frontend`

### 128. FRONTEND-053: Coordinate trade submission locks across panels and tabs

**Description:** The submission lock belongs to each hook instance. Introduce an account-and-chain operation coordinator shared by quick trade, the order panel, and other open tabs.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** Concurrent submissions of the same intent produce one wallet request, with a recoverable lock if a tab closes.

**Label:** `frontend`

### 129. FRONTEND-054: Refresh market eligibility immediately before execution

**Description:** Market status is checked when trading context loads. Revalidate lifecycle and deadline before requesting a transaction so cached open status does not authorize a closed market.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** A market closed after page load disables submission and explains the changed status before wallet confirmation.

**Label:** `frontend`

### 130. FRONTEND-055: Resolve numeric catalog identifiers through deployment metadata

**Description:** Numeric catalog IDs are interpreted directly as canonical on-chain IDs. Make that mapping explicit instead of relying on identifier shape.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** A numeric database ID that differs from the canonical ID resolves to the correct deployed market or fails clearly.

**Label:** `frontend`

### 131. FRONTEND-056: Requote trades after collateral approval completes

**Description:** An approval can remain pending while prices change. Fetch a fresh quote after approval and compare it with the original user-approved bound.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** A price movement outside the approved bound stops execution and requires a new review without silently widening slippage.

**Label:** `frontend`

### 132. FRONTEND-057: Support collateral tokens that require resetting allowance to zero

**Description:** Add an allowance update strategy for tokens that reject changing a nonzero allowance directly to another nonzero value.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** A reset-required token completes zero approval followed by the requested approval, with both receipts checked.

**Label:** `frontend`

### 133. FRONTEND-058: Cancel obsolete budget-to-share calculations

**Description:** Budget quoting performs multiple sequential RPC calls. Stop work when the amount, outcome, market, or network changes and discard obsolete results.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** Rapid input changes cannot replace the newest preview with an older quote, and obsolete loops stop making RPC calls.

**Label:** `frontend`

### 134. FRONTEND-059: Require a valid upper bound in the budget quote solver

**Description:** The expansion loop has a fixed iteration limit. Detect whether an unaffordable upper bound was actually found before applying binary search.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** An unbracketed search reports a bounded quote error rather than returning a misleading maximum share amount.

**Label:** `frontend`

### 135. FRONTEND-060: Keep trade balance formatting exact beyond JavaScript safe integers

**Description:** availableBalance converts formatted token units to Number. Preserve exact decimal strings for balances, maximum amounts, and affordability comparisons.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** Very large balances and fractional dust display accurately without rounding a maximum order above the real balance.

**Label:** `frontend`

### 136. FRONTEND-061: Validate outcome-share precision before encoding transactions

**Description:** Treat share precision separately from collateral precision and reject or explicitly round excess fractional digits before parseUnits is called.

**Code area:** [Frontend/app/components/trade/OrderPanel.tsx](../../Frontend/app/components/trade/OrderPanel.tsx)

**Acceptance criteria:** Inputs exceeding share precision receive an inline validation message instead of throwing during submission.

**Label:** `frontend`

### 137. FRONTEND-062: Track speed-up and cancellation replacements in the trade flow

**Description:** Keep the canonical trade workflow aligned with wallet transaction replacements, including updated hashes and cancellations.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** A replacement hash is shown and recorded; a cancelled transaction does not remain in a confirming state.

**Label:** `frontend`

### 138. FRONTEND-063: Configure trade finality by chain

**Description:** Trade receipt waiting currently uses twelve confirmations. Load finality requirements from the supported-chain configuration and explain the confirmation target in the UI.

**Code area:** [Frontend/hooks/useCanonicalTrading.ts](../../Frontend/hooks/useCanonicalTrading.ts)

**Acceptance criteria:** Different configured chains use their own targets and unsupported finality settings prevent ambiguous confirmation handling.

**Label:** `frontend`

### 139. FRONTEND-064: Make maximum collateral amounts account for native gas requirements

**Description:** When selecting the maximum spend, evaluate collateral affordability separately from native gas funding and transaction approval costs.

**Code area:** [Frontend/app/components/trade/OrderPanel.tsx](../../Frontend/app/components/trade/OrderPanel.tsx)

**Acceptance criteria:** A fully funded collateral balance with insufficient native gas cannot produce a misleading executable maximum order.

**Label:** `frontend`

### 140. FRONTEND-065: Add an allowance inspection and revocation view

**Description:** Let users inspect current allowances for known deployment spenders and revoke obsolete permissions through verified transactions.

**Code area:** [Frontend/components/approval/ApprovalFlow.tsx](../../Frontend/components/approval/ApprovalFlow.tsx)

**Acceptance criteria:** The view identifies chain, token, spender, and amount, and refreshes allowance only after a successful revocation receipt.

**Label:** `frontend`

### 141. FRONTEND-066: Normalize and deduplicate historical outcome-price timestamps

**Description:** Define the timestamp unit and deduplication policy for history responses, including duplicate timestamps and out-of-order samples.

**Code area:** [Frontend/hooks/usePriceHistory.ts](../../Frontend/hooks/usePriceHistory.ts)

**Acceptance criteria:** Mixed or unsupported timestamp units are rejected and repeated timestamps follow a documented deterministic policy.

**Label:** `frontend`

### 142. FRONTEND-067: Bound historical chart payloads and downsample long ranges

**Description:** Avoid loading and rendering an unlimited history array for long-lived markets. Introduce range requests and a maximum chart point count.

**Code area:** [Frontend/hooks/usePriceHistory.ts](../../Frontend/hooks/usePriceHistory.ts)

**Acceptance criteria:** A large market history remains responsive while preserving range endpoints and meaningful price extrema.

**Label:** `frontend`

### 143. FRONTEND-068: Display the block provenance of executable trade quotes

**Description:** Extend quote presentation with the chain and block context used to calculate a preview so users can distinguish refreshed quotes from cached estimates.

**Code area:** [Frontend/app/components/trade/OrderPanel.tsx](../../Frontend/app/components/trade/OrderPanel.tsx)

**Acceptance criteria:** Preview provenance updates with each successful quote and is cleared when its chain or market changes.

**Label:** `frontend`

### 144. FRONTEND-069: Apply the hide-balances preference across portfolio surfaces

**Description:** Audit portfolio tables, summaries, tooltips, and exported previews for consistent behavior when display.showBalances is disabled.

**Code area:** [Frontend/components/portfolio/PositionsTable.tsx](../../Frontend/components/portfolio/PositionsTable.tsx)

**Acceptance criteria:** Hidden balances remain hidden in tooltips and responsive variants, while an explicit user action can reveal them temporarily.

**Label:** `frontend`

### 145. FRONTEND-070: Show market deadlines with an explicit time zone

**Description:** Present both local deadline formatting and an unambiguous UTC reference where users decide whether a market is still tradable.

**Code area:** [Frontend/app/markets/[id]/page.tsx](../../Frontend/app/markets/[id]/page.tsx)

**Acceptance criteria:** Changing browser time zone changes local formatting without changing the underlying deadline or countdown.

**Label:** `frontend`

### 146. FRONTEND-071: Preview daylight-saving conversions before market creation

**Description:** Show the selected local date, offset, and resulting UTC deadline before submission, including ambiguous or nonexistent daylight-saving times.

**Code area:** [Frontend/components/market/CreateMarketForm.tsx](../../Frontend/components/market/CreateMarketForm.tsx)

**Acceptance criteria:** DST boundary inputs either resolve through an explicit choice or show a validation error before metadata is uploaded.

**Label:** `frontend`

### 147. FRONTEND-072: Limit encrypted archive size before decoding and decryption

**Description:** Apply envelope, encoded-field, and decoded-payload size limits before allocating large buffers or starting password derivation.

**Code area:** [Frontend/lib/walletEncryption.ts](../../Frontend/lib/walletEncryption.ts)

**Acceptance criteria:** Oversized and expansion-heavy inputs fail with a clear error without freezing the page.

**Label:** `frontend`

### 148. FRONTEND-073: Move large archive encryption into a browser worker

**Description:** Run expensive serialization and encryption away from the main UI thread, with progress and cancellation for large transaction archives.

**Code area:** [Frontend/components/wallet/ExportWallet.tsx](../../Frontend/components/wallet/ExportWallet.tsx)

**Acceptance criteria:** The page stays interactive during a large export and cancellation removes worker state and temporary buffers.

**Label:** `frontend`

### 149. FRONTEND-074: Clear export passwords when the export flow finishes or closes

**Description:** Minimize the lifetime of password and confirmation fields after successful export, cancellation, account change, and component unmount.

**Code area:** [Frontend/components/wallet/ExportWallet.tsx](../../Frontend/components/wallet/ExportWallet.tsx)

**Acceptance criteria:** Reopening the flow requires fresh credentials and previous password values are not restored from component state.

**Label:** `frontend`

### 150. FRONTEND-075: Expose export-history persistence failures

**Description:** The history-saving path catches storage failures silently. Distinguish a successfully downloaded archive from a history record that could not be saved.

**Code area:** [Frontend/components/wallet/ExportWallet.tsx](../../Frontend/components/wallet/ExportWallet.tsx)

**Acceptance criteria:** Blocked or exhausted browser storage produces a nonblocking history warning without misreporting the download as failed.

**Label:** `frontend`

### 151. FRONTEND-076: Add a wallet-scoped preview for decrypted transaction archives

**Description:** Build an import preview for wallet-data archives that validates schema, wallet address, chain, date coverage, and record counts before merging history.

**Code area:** [Frontend/lib/walletEncryption.ts](../../Frontend/lib/walletEncryption.ts)

**Acceptance criteria:** An archive belonging to another account or chain cannot be silently merged into the active wallet history.

**Label:** `frontend`

### 152. FRONTEND-077: Redact wallet secrets from persisted frontend error reports

**Description:** Add structured redaction for provider errors, request bodies, authorization headers, and user-entered wallet material before local persistence.

**Code area:** [Frontend/lib/errorReporting.ts](../../Frontend/lib/errorReporting.ts)

**Acceptance criteria:** Regression fixtures containing tokens, seed phrases, and private keys never appear in stored or exported reports.

**Label:** `frontend`

### 153. FRONTEND-078: Honor reduced-motion preferences in live financial widgets

**Description:** Connect display.animationsEnabled and the operating-system reduced-motion preference to price flashes, chart transitions, and animated counters.

**Code area:** [Frontend/lib/settings.ts](../../Frontend/lib/settings.ts)

**Acceptance criteria:** Motion can be disabled consistently without removing the underlying price or status information.

**Label:** `frontend`

### 154. FRONTEND-079: Build transaction explorer links from the transaction chain

**Description:** Construct explorer URLs from each transaction record rather than the currently selected wallet network.

**Code area:** [Frontend/hooks/useTransactionTracker.ts](../../Frontend/hooks/useTransactionTracker.ts)

**Acceptance criteria:** Switching networks does not change the destination explorer for an existing transaction record.

**Label:** `frontend`

### 155. FRONTEND-080: Provide a tabular alternative to analytics charts

**Description:** Expose the displayed analytics series as an accessible data table using the same filters and units as the chart.

**Code area:** [Frontend/app/analytics/page.tsx](../../Frontend/app/analytics/page.tsx)

**Acceptance criteria:** Keyboard and screen-reader users can inspect every displayed series without relying on color or pointer tooltips.

**Label:** `frontend`

### 156. FRONTEND-081: Keep wallet sessions usable when browser storage is blocked

**Description:** Guard session reads and writes against unavailable storage and provide an explicit memory-only session mode.

**Code area:** [Frontend/hooks/useWalletSession.ts](../../Frontend/hooks/useWalletSession.ts)

**Acceptance criteria:** Storage access failures do not crash wallet-connected pages and the session still expires correctly in memory.

**Label:** `frontend`

### 157. FRONTEND-082: Synchronize wallet-session expiry across browser tabs

**Description:** Propagate session renewal and expiry between tabs, accounting for background timer throttling and resumed visibility.

**Code area:** [Frontend/hooks/useWalletSession.ts](../../Frontend/hooks/useWalletSession.ts)

**Acceptance criteria:** A tab cannot continue displaying an expired session after another tab expires it, and renewal has one consistent expiry.

**Label:** `frontend`

### 158. FRONTEND-083: Offer account-scoped settings profiles

**Description:** Separate optional wallet-specific trading preferences from browser-wide presentation preferences and define migration from the existing storage key.

**Code area:** [Frontend/lib/settings.ts](../../Frontend/lib/settings.ts)

**Acceptance criteria:** Two connected wallets can retain different trading defaults without overwriting shared theme settings.

**Label:** `frontend`

### 159. FRONTEND-084: Restrict rendered metadata links to approved URI schemes

**Description:** Normalize external metadata links and reject executable or ambiguous URI schemes before rendering clickable destinations.

**Code area:** [Frontend/components/market/MarketIPFSPanel.tsx](../../Frontend/components/market/MarketIPFSPanel.tsx)

**Acceptance criteria:** HTTP, HTTPS, and explicitly supported IPFS links work; javascript and malformed links remain noninteractive text.

**Label:** `frontend`

### 160. FRONTEND-085: Implement earned-fee claims with verified settlement results

**Description:** The claim control has an unwired contract-call TODO. Connect it to the appropriate fee-claim contract and reconcile the resulting balances.

**Code area:** [Frontend/components/portfolio/EarnedFees.tsx](../../Frontend/components/portfolio/EarnedFees.tsx)

**Acceptance criteria:** Claims require wallet authorization, show the confirmed transaction, and cannot report success after a reverted receipt.

**Label:** `frontend`

## Backend

### 161. BACKEND-041: Persist registered users outside the authentication process

**Description:** Replace the users and usersByEmail maps with a durable repository, including normalized-email uniqueness and a migration strategy.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** A registered account remains usable after restart and concurrent registrations cannot create duplicate normalized emails.

**Label:** `backend`

### 162. BACKEND-042: Share authentication sessions across API replicas

**Description:** Store session records in shared persistence so login, refresh, listing, and revocation do not depend on the receiving process.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** A session created on replica A can be refreshed and revoked on replica B with consistent results.

**Label:** `backend`

### 163. BACKEND-043: Rotate refresh tokens with an atomic compare-and-set

**Description:** Protect refresh-token replacement against simultaneous requests using the same token across replicas.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** Exactly one concurrent refresh succeeds and replay handling cannot invalidate unrelated user sessions.

**Label:** `backend`

### 164. BACKEND-044: Persist the password-reset delivery outbox

**Description:** Move resetOutbox and password-reset delivery state into durable storage so a restart does not lose pending deliveries.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** Pending deliveries survive restart and completed deliveries are not resent when a worker resumes.

**Label:** `backend`

### 165. BACKEND-045: Consume password-reset tokens atomically

**Description:** Coordinate token validation, password replacement, and token consumption within one durable transaction or equivalent atomic operation.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** Two simultaneous reset attempts using the same token produce one password update and one consumed-token response.

**Label:** `backend`

### 166. BACKEND-046: Require explicit proof before linking Google and password accounts

**Description:** Define provider-subject storage and account-linking rules instead of treating an email match alone as permission to merge login methods.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** Linking requires ownership proof and provider identity changes cannot silently take over an existing password account.

**Label:** `backend`

### 167. BACKEND-047: Bound refresh-token replay history retention

**Description:** Define expiry and cleanup for used refresh-token identifiers so long-lived users do not accumulate an unbounded replay-history set.

**Code area:** [Backend/src/auth/entities/user.entity.ts](../../Backend/src/auth/entities/user.entity.ts)

**Acceptance criteria:** Expired identifiers are removed according to token validity, while still-valid replayed identifiers remain detectable.

**Label:** `backend`

### 168. BACKEND-048: Prevent overlapping password-reset outbox workers

**Description:** The timer invokes asynchronous outbox processing repeatedly. Claim delivery work with a lease so slow processing or multiple replicas cannot send it twice.

**Code area:** [Backend/src/auth/auth.service.ts](../../Backend/src/auth/auth.service.ts)

**Acceptance criteria:** Overlapping processing runs deliver each outbox entry once and abandoned leases can be safely reclaimed.

**Label:** `backend`

### 169. BACKEND-049: Persist transaction receipts and their user indexes

**Description:** Replace receipt maps with durable records and a consistent user lookup index.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Confirmed and pending receipts remain available after restart, with no orphaned user-to-receipt references.

**Label:** `backend`

### 170. BACKEND-050: Enforce legal receipt status transitions

**Description:** Define explicit pending, confirmed, failed, and reorg transitions instead of allowing unconditional status replacement.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Repeated confirmations are idempotent and a terminal receipt cannot be overwritten by an unrelated failure update.

**Label:** `backend`

### 171. BACKEND-051: Calculate receipt confirmations from the canonical chain head

**Description:** getReceiptWithBlockchainData currently substitutes a fixed confirmation count. Derive the count from the receipt block and its chain, including orphaned blocks.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Confirmation counts increase with the correct chain and reset or become orphaned after a simulated reorganization.

**Label:** `backend`

### 172. BACKEND-052: Use exact integer arithmetic for receipt gas costs

**Description:** Replace Number multiplication of gasUsed and gasPrice with bigint or validated decimal-string arithmetic.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Large gas-price fixtures produce the exact wei fee and serialize without precision loss.

**Label:** `backend`

### 173. BACKEND-053: Generate actual PDF receipt documents

**Description:** The PDF export branch returns a placeholder string. Produce a valid PDF containing the same verified transaction fields as JSON exports.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** PDF downloads have a valid document signature, correct content type, and readable transaction details.

**Label:** `backend`

### 174. BACKEND-054: Issue revocable receipt-sharing capabilities

**Description:** Replace the base64 receipt-ID-and-time share token with random or authenticated capabilities backed by enforced expiry and revocation.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Expired, revoked, altered, and unauthorized share tokens cannot retrieve a receipt.

**Label:** `backend`

### 175. BACKEND-055: Escape spreadsheet-sensitive receipt CSV cells

**Description:** The CSV serializer wraps cells in quotes without escaping embedded quotes or defining formula handling. Apply a consistent safe export policy.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Quotes, commas, newlines, and leading spreadsheet formula characters round-trip safely in exported fixtures.

**Label:** `backend`

### 176. BACKEND-056: Bind every receipt read and export to the requesting owner

**Description:** Make ownership or a valid share capability an explicit requirement for receipt lookup, search, export, and sharing operations.

**Code area:** [Backend/src/receipts/receipt.service.ts](../../Backend/src/receipts/receipt.service.ts)

**Acceptance criteria:** Knowing another user receipt ID is insufficient to read, export, or generate a share link for it.

**Label:** `backend`

### 177. BACKEND-057: Persist approval records and batch progress

**Description:** Move approvals and batches out of process-local maps, retaining pending transaction hashes and completed item state.

**Code area:** [Backend/src/approval/approval.service.ts](../../Backend/src/approval/approval.service.ts)

**Acceptance criteria:** An interrupted approval batch resumes after restart without requesting already-confirmed approvals again.

**Label:** `backend`

### 178. BACKEND-058: Verify approval transaction calldata against the requested permission

**Description:** Bind approval confirmation to the expected owner, token, spender, chain, amount, and successful receipt rather than accepting an unrelated transaction hash.

**Code area:** [Backend/src/approval/approval.service.ts](../../Backend/src/approval/approval.service.ts)

**Acceptance criteria:** A successful transaction approving a different spender or amount cannot confirm the requested approval record.

**Label:** `backend`

### 179. BACKEND-059: Select approval RPC providers by the approval chain

**Description:** Replace the single provider field with an explicit supported-chain provider registry and persist the chain on each approval.

**Code area:** [Backend/src/approval/approval.service.ts](../../Backend/src/approval/approval.service.ts)

**Acceptance criteria:** The same transaction hash on another chain cannot satisfy an approval and unsupported chains fail before polling.

**Label:** `backend`

### 180. BACKEND-060: Use a durable notification delivery queue

**Description:** Replace the in-process notification queue with persisted delivery work and recover pending sends after process termination.

**Code area:** [Backend/src/notifications/notification.service.ts](../../Backend/src/notifications/notification.service.ts)

**Acceptance criteria:** Queued notifications survive restart and workers do not drop messages after accepting them from producers.

**Label:** `backend`

### 181. BACKEND-061: Deduplicate notifications by domain event and channel

**Description:** Assign stable event-based delivery keys so retries and repeated event ingestion do not create duplicate email or push sends.

**Code area:** [Backend/src/notifications/notification.service.ts](../../Backend/src/notifications/notification.service.ts)

**Acceptance criteria:** Reprocessing one trade or resolution event produces at most one intended delivery per user and channel.

**Label:** `backend`

### 182. BACKEND-062: Track notification provider acceptance separately from delivery

**Description:** Record provider message IDs and distinguish queued, accepted, delivered, bounced, and permanently failed outcomes where providers support them.

**Code area:** [Backend/src/notifications/notification.service.ts](../../Backend/src/notifications/notification.service.ts)

**Acceptance criteria:** An accepted provider request is not reported as confirmed delivery, and failure callbacks update the correct message.

**Label:** `backend`

### 183. BACKEND-063: Credit confirmed deposits before marking the balance updated

**Description:** updateUserBalance currently marks a deposit as updated without performing the wallet credit. Integrate the balance ledger with an atomic deposit reference.

**Code area:** [Backend/src/deposit/deposit-monitor.service.ts](../../Backend/src/deposit/deposit-monitor.service.ts)

**Acceptance criteria:** A confirmed deposit increases spendable balance once, and a failed credit leaves balanceUpdated false for retry.

**Label:** `backend`

### 184. BACKEND-064: Create deposit notifications before marking them sent

**Description:** sendDepositNotification currently marks the notification as sent without handing work to the notification service. Persist the handoff and its delivery reference.

**Code area:** [Backend/src/deposit/deposit-monitor.service.ts](../../Backend/src/deposit/deposit-monitor.service.ts)

**Acceptance criteria:** An unavailable notification service leaves recoverable work and repeated monitor runs do not create duplicate messages.

**Label:** `backend`

### 185. BACKEND-065: Reverse orphaned deposit credits through compensating ledger entries

**Description:** Define how credited deposits are reconciled if their source block is removed, including withdrawal restrictions while a discrepancy is unresolved.

**Code area:** [Backend/src/deposit/deposit-monitor.service.ts](../../Backend/src/deposit/deposit-monitor.service.ts)

**Acceptance criteria:** A simulated deposit reorganization creates one auditable compensation and never silently edits historic ledger entries.

**Label:** `backend`

### 186. BACKEND-066: Report trades missing from one reconciliation source

**Description:** The reconciliation loop skips trades present in fewer than two sources. Treat a missing expected source as its own discrepancy type.

**Code area:** [Backend/src/trade-reconciliation/trade-reconciliation.service.ts](../../Backend/src/trade-reconciliation/trade-reconciliation.service.ts)

**Acceptance criteria:** A trade present only in the indexer or only in the database appears in the discrepancy report with its missing source.

**Label:** `backend`

### 187. BACKEND-067: Persist reconciliation runs and resolution decisions

**Description:** Store source snapshots, discrepancy history, and operator decisions durably instead of relying on in-memory books.

**Code area:** [Backend/src/trade-reconciliation/trade-reconciliation.service.ts](../../Backend/src/trade-reconciliation/trade-reconciliation.service.ts)

**Acceptance criteria:** A restart preserves open discrepancies and previously resolved decisions remain attributable to a specific run and operator.

**Label:** `backend`

### 188. BACKEND-068: Store block hashes with market-indexer checkpoints

**Description:** Add canonical block-hash verification and a rewind policy to numeric indexing checkpoints.

**Code area:** [Backend/src/markets/market-factory-indexer.service.ts](../../Backend/src/markets/market-factory-indexer.service.ts)

**Acceptance criteria:** A chain reorganization rewinds affected events and projections without duplicating markets after replay.

**Label:** `backend`

### 189. BACKEND-069: Coordinate market-indexer workers with distributed leases

**Description:** The syncing flag only prevents overlap inside one process. Add per-chain-and-factory leases with fencing against stale workers.

**Code area:** [Backend/src/markets/market-factory-indexer.service.ts](../../Backend/src/markets/market-factory-indexer.service.ts)

**Acceptance criteria:** Two replicas cannot advance the same checkpoint concurrently and an expired worker cannot overwrite newer progress.

**Label:** `backend`

### 190. BACKEND-070: Adapt event-log ranges to RPC provider limits

**Description:** Split oversized or timed-out log ranges, apply bounded backoff, and retain the last fully processed checkpoint.

**Code area:** [Backend/src/markets/market-factory-indexer.service.ts](../../Backend/src/markets/market-factory-indexer.service.ts)

**Acceptance criteria:** A provider range-limit response results in smaller successful requests without missing or repeating committed events.

**Label:** `backend`

### 191. BACKEND-071: Index configured factories through chain-specific providers

**Description:** The indexer uses one provider and skips deployments on other chains. Route each configured deployment through its matching provider.

**Code area:** [Backend/src/markets/market-factory-indexer.service.ts](../../Backend/src/markets/market-factory-indexer.service.ts)

**Acceptance criteria:** Two configured chains advance independently and a failure on one chain does not stall the other.

**Label:** `backend`

### 192. BACKEND-072: Expose AI result provenance and disable silent production simulations

**Description:** The service falls back to mock analysis without GROQ_API_KEY. Return explicit provenance and a production policy for unavailable analysis.

**Code area:** [Backend/src/ai/ai.service.ts](../../Backend/src/ai/ai.service.ts)

**Acceptance criteria:** API consumers can distinguish provider-backed, cached, simulated, and unavailable results without treating simulations as live signals.

**Label:** `backend`

### 193. BACKEND-073: Bound raw webhook request bodies before expensive processing

**Description:** Set a defined raw-body size limit before parsing and signature work, with a consistent oversized-payload response.

**Code area:** [Backend/src/webhooks/webhook-raw-body.middleware.ts](../../Backend/src/webhooks/webhook-raw-body.middleware.ts)

**Acceptance criteria:** Requests above the limit return a controlled error and do not reach webhook persistence or resolution handlers.

**Label:** `backend`

### 194. BACKEND-074: Limit IPFS upstream response size and fetch duration

**Description:** Apply timeouts, redirect limits, and streamed response-size limits to IPFS retrieval and gateway operations.

**Code area:** [Backend/services/ipfsService.js](../../Backend/services/ipfsService.js)

**Acceptance criteria:** A slow or oversized upstream response terminates predictably without buffering an unlimited payload.

**Label:** `backend`

### 195. BACKEND-075: Read market quote inputs at one block tag

**Description:** Use a shared block context for the contract reads that make up a quote and return that block reference with the response.

**Code area:** [Backend/src/markets/market-maker-quote.service.ts](../../Backend/src/markets/market-maker-quote.service.ts)

**Acceptance criteria:** A new block arriving between reads cannot produce a quote assembled from inconsistent market states.

**Label:** `backend`

## Contracts

### 196. CONTRACTS-036: Implement the documented withdrawal quarantine transition

**Description:** processNext documents quarantine on failed transfers but currently uses safeTransfer directly. Implement the failure transition so recoverQuarantined is reachable through normal processing.

**Code area:** [Contracts/src/WithdrawalQueue.sol](../../Contracts/src/WithdrawalQueue.sol)

**Acceptance criteria:** A failed token payment becomes quarantined, retains its liability and entitlement, and can later be recovered exactly once.

**Label:** `contracts`

### 197. CONTRACTS-037: Isolate withdrawal progress by collateral token

**Description:** The documented per-asset FIFO policy is backed by one queue and one head. Introduce token-specific processing so an unfunded asset cannot block a funded asset.

**Code area:** [Contracts/src/WithdrawalQueue.sol](../../Contracts/src/WithdrawalQueue.sol)

**Acceptance criteria:** An unpaid token-A request does not prevent token-B settlement, and FIFO order remains intact within each token.

**Label:** `contracts`

### 198. CONTRACTS-038: Bind withdrawal reservations to the source that created them

**Description:** Requests use the current entitlement source during cancellation and settlement. Store the reservation source per request or prevent unsafe source changes while requests remain.

**Code area:** [Contracts/src/WithdrawalQueue.sol](../../Contracts/src/WithdrawalQueue.sol)

**Acceptance criteria:** Changing the configured vault cannot release or consume an old reservation in the wrong entitlement contract.

**Label:** `contracts`

### 199. CONTRACTS-039: Bound traversal over cancelled withdrawal requests

**Description:** Advancing the global head can scan an unlimited prefix of consumed requests. Provide bounded advancement and processing controls.

**Code area:** [Contracts/src/WithdrawalQueue.sol](../../Contracts/src/WithdrawalQueue.sol)

**Acceptance criteria:** A large cancelled prefix can be cleared across multiple transactions without exceeding the block gas limit.

**Label:** `contracts`

### 200. CONTRACTS-040: Preserve the beneficiary of vault-originated withdrawal requests

**Description:** The vault-originated branch proves entitlement but assigns the requester address as the payment user. Add an explicit, authorized beneficiary flow.

**Code area:** [Contracts/src/WithdrawalQueue.sol](../../Contracts/src/WithdrawalQueue.sol)

**Acceptance criteria:** A vault can request payment for a proven user without receiving that user payment itself, and outsiders cannot nominate arbitrary beneficiaries.

**Label:** `contracts`

### 201. CONTRACTS-041: Expose withdrawal liabilities and available funding per token

**Description:** Provide read methods for pending and quarantined liabilities, token balance, and any funding deficit using consistent status accounting.

**Code area:** [Contracts/src/WithdrawalQueue.sol](../../Contracts/src/WithdrawalQueue.sol)

**Acceptance criteria:** Request, cancellation, quarantine, recovery, and settlement update the exposed totals consistently.

**Label:** `contracts`

### 202. CONTRACTS-042: Reject false-returning collateral transfers in liquidity pools

**Description:** Pool deposit, withdrawal, and resolution payout paths call transfer functions without checking their boolean result. Adopt SafeERC20 or equivalent explicit failure handling.

**Code area:** [Contracts/src/LiquidityPool.sol](../../Contracts/src/LiquidityPool.sol)

**Acceptance criteria:** A token returning false cannot mint LP claims, reduce accounting, or report a completed payout.

**Label:** `contracts`

### 203. CONTRACTS-043: Reconcile liquidity-pool deposits with the collateral actually received

**Description:** Define support for transfer-fee collateral and compare token balance changes with nominal deposits before issuing LP claims.

**Code area:** [Contracts/src/LiquidityPool.sol](../../Contracts/src/LiquidityPool.sol)

**Acceptance criteria:** A taxed transfer is either rejected atomically or mints claims based only on the documented net amount.

**Label:** `contracts`

### 204. CONTRACTS-044: Validate the entire position-token identifier encoding

**Description:** Validate reserved outcome bits and upper bits in addition to decoding the market namespace, so malformed IDs cannot alias an authorized market.

**Code area:** [Contracts/src/PositionToken.sol](../../Contracts/src/PositionToken.sol)

**Acceptance criteria:** IDs with unsupported outcome bits or oversized address encodings are rejected while normal YES and NO IDs remain mintable.

**Label:** `contracts`

### 205. CONTRACTS-045: Provide a migration tool for the position-token ID format change

**Description:** The contract documents a breaking move to two reserved outcome bits. Supply an explicit inventory, conversion, and verification process for legacy balances.

**Code area:** [Contracts/src/PositionToken.sol](../../Contracts/src/PositionToken.sol)

**Acceptance criteria:** A migration fixture proves that legacy holdings map to the intended market and outcome without collisions or duplicate claims.

**Label:** `contracts`

### 206. CONTRACTS-046: Return zero voting power before an account first checkpoint

**Description:** getVotingPowerAt should explicitly handle a requested block older than the first checkpoint rather than returning the first recorded value.

**Code area:** [Contracts/src/VoteDelegation.sol](../../Contracts/src/VoteDelegation.sol)

**Acceptance criteria:** Queries before the first checkpoint return zero and exact-checkpoint and between-checkpoint queries retain correct values.

**Label:** `contracts`

### 207. CONTRACTS-047: Checkpoint affected terminal delegates when delegation routes change

**Description:** Route changes affect voting power beyond the immediate delegatee. Update the historical records of all affected terminal accounts under the chosen chain semantics.

**Code area:** [Contracts/src/VoteDelegation.sol](../../Contracts/src/VoteDelegation.sol)

**Acceptance criteria:** Moving a delegated subtree updates both old and new terminal snapshots without changing historical blocks retroactively.

**Label:** `contracts`

### 208. CONTRACTS-048: Define historical voting semantics for governance-token transfers

**Description:** Current voting power reads live balances while checkpoints are written on delegation actions. Integrate a checkpoint-capable token or define a synchronized snapshot mechanism.

**Code area:** [Contracts/src/VoteDelegation.sol](../../Contracts/src/VoteDelegation.sol)

**Acceptance criteria:** A token transfer between delegation actions cannot leave proposal snapshot power inconsistent with the documented voting policy.

**Label:** `contracts`

### 209. CONTRACTS-049: Enforce maximum depth for the whole delegated subtree

**Description:** Checking only the proposed delegatee depth does not account for ancestors already delegating to the moving account. Include subtree depth in route validation.

**Code area:** [Contracts/src/VoteDelegation.sol](../../Contracts/src/VoteDelegation.sol)

**Acceptance criteria:** Attaching an existing long subtree cannot produce a path beyond MAX_CHAIN_DEPTH or truncate otherwise valid voting power.

**Label:** `contracts`

### 210. CONTRACTS-050: Bound voting-power computation for high-fan-in delegates

**Description:** Live recursive power calculation walks delegator arrays. Establish a scalable accounting or bounded query design for delegates with many inbound accounts.

**Code area:** [Contracts/src/VoteDelegation.sol](../../Contracts/src/VoteDelegation.sol)

**Acceptance criteria:** A documented large-delegator benchmark remains callable within supported RPC and transaction gas limits without losing vote conservation.

**Label:** `contracts`

### 211. CONTRACTS-051: Implement unique random selection when replacement is disabled

**Description:** The fulfillment path states that without-replacement selection still performs independent draws. Implement the requested selection policy or reject unsupported requests.

**Code area:** [Contracts/src/RandomSelection.sol](../../Contracts/src/RandomSelection.sol)

**Acceptance criteria:** A unique-selection request returns no duplicate members and rejects counts larger than the eligible population.

**Label:** `contracts`

### 212. CONTRACTS-052: Authenticate randomness fulfillment through the configured coordinator

**Description:** Replace the owner-driven fulfillment placeholder with authenticated coordinator responses bound to the original request.

**Code area:** [Contracts/src/RandomSelection.sol](../../Contracts/src/RandomSelection.sol)

**Acceptance criteria:** An owner or unrelated caller cannot inject a seed, and each coordinator request can be fulfilled only once.

**Label:** `contracts`

### 213. CONTRACTS-053: Snapshot random-selection populations at request time

**Description:** Bind each request to the eligible population version used when it was submitted, rather than relying on a potentially changed members array at fulfillment.

**Code area:** [Contracts/src/RandomSelection.sol](../../Contracts/src/RandomSelection.sol)

**Acceptance criteria:** Changing population membership after requesting randomness cannot alter the eligible set for that pending request.

**Label:** `contracts`

### 214. CONTRACTS-054: Use full-precision multiplication and division in LMSR helpers

**Description:** wadMul and wadDiv multiply before division despite comments describing full precision. Use a suitable mulDiv implementation with explicit rounding behavior.

**Code area:** [Contracts/src/LMSR.sol](../../Contracts/src/LMSR.sol)

**Acceptance criteria:** Cases whose intermediate product overflows but final quotient fits succeed, while genuinely overflowing results still revert.

**Label:** `contracts`

### 215. CONTRACTS-055: Measure LMSR approximation error against a high-precision reference

**Description:** Quantify expWad and lnWad error across their documented domains instead of relying on stated approximation accuracy.

**Code area:** [Contracts/src/LMSR.sol](../../Contracts/src/LMSR.sol)

**Acceptance criteria:** Differential tests publish maximum observed error and enforce an agreed bound around normalization and decomposition boundaries.

**Label:** `contracts`

### 216. CONTRACTS-056: Derive the LMSR subsidy cushion from bounded numerical error

**Description:** Validate the fixed subsidy cushion against supported outcome counts, liquidity parameters, collateral decimals, and adversarial trade paths.

**Code area:** [Contracts/src/LMSR.sol](../../Contracts/src/LMSR.sol)

**Acceptance criteria:** A reference-model suite demonstrates reserve sufficiency at the documented domain limits or the implementation tightens those limits.

**Label:** `contracts`

### 217. CONTRACTS-057: Share one LMSR quote implementation between views and execution

**Description:** Buy and sell view methods repeat cost logic used by internal execution helpers. Consolidate the arithmetic while preserving collateral rounding rules.

**Code area:** [Contracts/src/MarketMaker.sol](../../Contracts/src/MarketMaker.sol)

**Acceptance criteria:** View quotes and executed costs remain identical across outcomes, decimals, and edge-case quantities without parallel formula implementations.

**Label:** `contracts`

### 218. CONTRACTS-058: Add explicit expiry to on-chain trade instructions

**Description:** Slippage limits constrain price but do not express how long an instruction remains valid. Add a deadline-aware trade entry point and integration guidance.

**Code area:** [Contracts/src/PredictionMarket.sol](../../Contracts/src/PredictionMarket.sol)

**Acceptance criteria:** An otherwise valid instruction cannot execute after its user-specified expiry, even when the market itself remains open.

**Label:** `contracts`

### 219. CONTRACTS-059: Reject code-less implementations in the custom proxy

**Description:** The custom proxy rejects zero addresses but does not require implementation bytecode during deployment or upgrade. Validate implementation targets.

**Code area:** [Contracts/src/Proxy.sol](../../Contracts/src/Proxy.sol)

**Acceptance criteria:** EOA and empty-code targets are rejected without changing the active implementation or upgrade history.

**Label:** `contracts`

### 220. CONTRACTS-060: Expose custom-proxy metadata through standard tooling slots

**Description:** Make implementation and admin metadata discoverable by standard ERC1967-aware tooling while preserving isolation from delegated application storage.

**Code area:** [Contracts/src/Proxy.sol](../../Contracts/src/Proxy.sol)

**Acceptance criteria:** Standard slot readers identify the active implementation and admin, and implementation writes cannot corrupt proxy metadata.

**Label:** `contracts`

### 221. CONTRACTS-061: Add a delayed proposal-and-execution flow for UUPS upgrades

**Description:** Introduce an upgrade proposal containing the implementation, calldata hash, and earliest execution time, with cancellation and explicit execution.

**Code area:** [Contracts/src/UpgradeableMarket.sol](../../Contracts/src/UpgradeableMarket.sol)

**Acceptance criteria:** An upgrade cannot execute before its delay or with substituted calldata, and cancellation prevents later execution.

**Label:** `contracts`

### 222. CONTRACTS-062: Define collateral eligibility for rebasing-token behavior

**Description:** Document and enforce whether collateral balances may change independently of transfers, since reserve accounting assumes stable base-unit balances.

**Code area:** [Contracts/src/MarketMaker.sol](../../Contracts/src/MarketMaker.sol)

**Acceptance criteria:** Onboarding rejects unsupported token behavior or a defined reconciliation mechanism keeps reserves and liabilities consistent through a rebase.

**Label:** `contracts`

### 223. CONTRACTS-063: Return an explicit error when factory liquidity scaling overflows

**Description:** Validate the combination of minimum liquidity and token decimals before multiplication instead of relying on an arithmetic panic for oversized values.

**Code area:** [Contracts/src/MarketFactory.sol](../../Contracts/src/MarketFactory.sol)

**Acceptance criteria:** Boundary tests around decimals and maximum input amounts return a stable domain error and preserve deterministic address calculations for valid inputs.

**Label:** `contracts`

### 224. CONTRACTS-064: Process automatic compounding through bounded position batches

**Description:** performAllEligibleCompounds iterates every registered position. Add cursor-based batches and observable progress for growing position registries.

**Code area:** [Contracts/src/AutoCompounder.sol](../../Contracts/src/AutoCompounder.sol)

**Acceptance criteria:** Keepers can process a large registry across bounded transactions, including inactive or failing positions, without skipping eligible entries.

**Label:** `contracts`

### 225. CONTRACTS-065: Replace quadratic on-chain market-cap ranking work

**Description:** getTopMarketsByCap copies and bubble-sorts the full registry even for a small limit. Use bounded selection or a maintained ranking design.

**Code area:** [Contracts/src/MarketCap.sol](../../Contracts/src/MarketCap.sol)

**Acceptance criteria:** A large-registry benchmark demonstrates lower bounded work for small top-N requests and preserves deterministic ordering for equal caps.

**Label:** `contracts`

