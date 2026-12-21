# Outcome - Flight Prediction Market on Stellar

Outcome is a decentralized flight prediction market built on the Stellar network. It allows users to speculate on flight outcomes (e.g., delays, cancellations) using a transparent and trustless blockchain infrastructure, enhanced by institutional-grade AI analysis..

## ðŸŒŸ Features

- **Prediction Markets**: Participate in decentralized markets for flight arrival status.
- **AI Risk Assessment**: Integrated Llama 3.1 analysis via **Groq** for real-time trading signals and flight risk reports.
- **Real-time Aviation Data**: Automated flight tracking and market initialization powered by the **AviationStack API**.
- **Canonical prediction-market trading**: LMSR pricing and settlement via `MarketMaker` / `LMSR` (`Contracts/src/`); the separate `OrderBook` CLOB is not used for prediction-market trades. See [ADR 0001](docs/adr/0001-lmsr-vs-clob-ambiguity.md) for backend/frontend routing and current integration status.
- **Cross-Chain Relay**: Chainlink CCIP-powered relay for cross-chain market operations — see [Market Relay Delivery Summary](docs/reports/MARKET_RELAY_DELIVERY_SUMMARY.md).
- **Stellar Network**: High-performance, low-fee prediction market trading powered by the Stellar blockchain.
- **Connect with Ease**: Seamless wallet integration via **Particle Network**, supporting both social and traditional EOA logins.

## ðŸ›  Tech Stack

- **Smart Contracts**:
  - Solidity 0.8.20
  - Foundry (Development & Testing)
  - PRBMath (Numerical Stability for AMM)
- **Frontend**:
  - Next.js 16 (Turbopack)
  - TypeScript & TailwindCSS
  - **Groq SDK**: AI analysis engine (Llama 3.1 8B/70B)
  - **Particle Network**: Universal wallet connection
  - **Recharts & Framer Motion**: Dynamic market visualization and premium UI animations
  - Wagmi & Viem: Type-safe Ethereum interactions

## ðŸ“‹ Prerequisites

- [Node.js](https://nodejs.org/) (v20+ required)
- [Foundry](https://getfoundry.sh/) (Forge, Cast, Anvil)
- [Git](https://git-scm.com/)

## ðŸš€ Getting Started

See **[CONTRIBUTING.md](CONTRIBUTING.md)** for install, environment setup, and how to run the Backend, Frontend, and Foundry tests.

### Quick reference

### 1. Clone the Repository

```bash
git clone https://github.com/Oshioke-Salaki/GateDelay.git
cd GateDelay
```

### 2. Smart Contracts

```bash
cd Contracts
forge build
forge test
```

### 3. Backend

```bash
cd Backend
npm install
cp .env.example .env
npm run start:dev
```

With [`Backend/.env.example`](Backend/.env.example) copied as `.env`, NestJS listens on **port 4000** (`PORT=4000`). If `PORT` is unset, `Backend/src/main.ts` falls back to **3000**. Health: `GET http://localhost:4000/api` (global prefix `api`). Related example values: `FRONTEND_URL=http://localhost:3000`, `HEARTBEAT_PORT=4001`, `RPC_URL=http://127.0.0.1:8545`, `MONGODB_URI=mongodb://127.0.0.1:27017/gatedelay`.

### 4. Frontend

```bash
cd Frontend
npm install
# create .env.local — see CONTRIBUTING.md
npm run dev
```

Next.js defaults to **http://localhost:3000**. Point `NEXT_PUBLIC_BACKEND_URL` at the Backend origin (`http://localhost:4000` when using `.env.example`).

## Documentation map

Keep this README short. Details live in:

| Doc | What it covers | Owner |
|-----|----------------|-------|
| [CONTRIBUTING.md](CONTRIBUTING.md) | Install, env templates, how to run each surface | Foundations |
| [STRUCTURE.md](docs/STRUCTURE.md) | Repository layout and package boundaries | Foundations |
| [PHASES.md](docs/reports/PHASES.md) | Phase roadmap and issue index | Roadmap |
| [PHASE_1.md](docs/reports/PHASE_1.md) | Stabilize foundations (`phase-1`) | Phase 1 |
| [PHASE_2.md](docs/reports/PHASE_2.md) | Core market wiring (`phase-2`) | Phase 2 |
| [ADR 0001](docs/adr/0001-lmsr-vs-clob-ambiguity.md) | Accepted LMSR ownership and backend/frontend routing | Phase 2 |

Do not copy the Phase 2 issue list here; start from [PHASE_2.md](docs/reports/PHASE_2.md).

## Project Structure

- `Contracts/`: Solidity contracts, Foundry tests, and deployment scripts.
- `Backend/`: NestJS API (and legacy Express `server.js`).
- `Frontend/`: Next.js application, AI routes, and Web3 components.
- `docs/reports/`: generated implementation reports, verification notes, and phase files.
- `tools/`: repository maintenance scripts.

## License
## Further reading

| Document | Description |
|----------|-------------|
| [CONTRIBUTING.md](CONTRIBUTING.md) | Full contributor setup guide |
| [PHASES.md](docs/reports/PHASES.md) | Phase roadmap and issue index |
| [CHECKLIST.md](docs/reports/CHECKLIST.md) | Local wallet + trade flow runbook |
| [MARKET_RELAY_DELIVERY_SUMMARY.md](docs/reports/MARKET_RELAY_DELIVERY_SUMMARY.md) | Cross-chain relay system (Chainlink CCIP) |
| [MINTING_PAUSABLE_IMPLEMENTATION.md](docs/reports/MINTING_PAUSABLE_IMPLEMENTATION.md) | Pausable minting token with role-based control |

## ðŸ“œ License

MIT
# Coordinator Ethereum Listener — Deterministic Range Splitting & Safe Checkpointing

## Overview

Ethereum RPC providers enforce heterogeneous and often undocumented maximum block-range limits for `eth_getLogs` queries. Some providers limit ranges by block span (for example, 1,000, 2,000, or 10,000 blocks), others by the number of returned log entries (for example, 10,000 logs per response), and others by dynamic query execution timeouts.

Previously, when a log query failed, retrying the exact same block range caused the listener to stall indefinitely or loop against a hard provider limit. This README documents how to replace static range retries with a **deterministic range splitter** featuring bounded retries, strict error classification, explicit handling of empty successful ranges, and atomic checkpoint advancement.

---

## Table of Contents

1. [Problem Statement & Design Goals](#1-problem-statement--design-goals)
2. [Step 1: Inspect Existing Range Selection & Retry Helpers](#2-step-1-inspect-existing-range-selection--retry-helpers)
3. [Step 2: Error Classification Taxonomy](#3-step-2-error-classification-taxonomy)
4. [Step 3: Deterministic Range Splitter Architecture](#4-step-3-deterministic-range-splitter-architecture)
5. [Step 4: Safe Checkpoint Persistence Model](#5-step-4-safe-checkpoint-persistence-model)
6. [Edge Cases & Operational Behavior](#6-edge-cases--operational-behavior)
7. [Testing Strategy & Verification Matrix](#7-testing-strategy--verification-matrix)
8. [Observability & Metrics](#8-observability--metrics)
9. [Acceptance Criteria Checklist](#9-acceptance-criteria-checklist)

---

## 1. Problem Statement & Design Goals

When the Coordinator Ethereum listener polls for contract events between `fromBlock` and `toBlock`, a naive implementation sends a single `eth_getLogs` call and retries it identically on failure. Under heterogeneous RPC providers, this introduces three failure modes:

1. **Non-convergent retry loops:** A query spanning 5,000 blocks rejected for exceeding a 2,000-block limit will fail on every retry until the process crashes or operators intervene.
2. **Conflated error semantics:** Treating a range-limit rejection the same as a transient network drop (or worse, a local ABI decoding bug) leads to wasted backoff time or unnecessary splitting on non-recoverable errors.
3. **Checkpoint corruption:** Advancing the persisted block cursor prematurely—or skipping a subrange that failed—permanently drops on-chain events from the Coordinator's state.

### Design Goals

- **Deterministic forward progress:** Any rejected range that can be split is deterministically bisected (`mid = from + floor((to - from) / 2)`) into bounded subranges until it succeeds or reaches a singleton block (`from == to`).
- **Strict error separation:** Provider range limits, transient transport failures, and contract/log parsing errors follow distinct handling paths.
- **Bounded retries:** Transient transport errors use a capped retry budget with backoff; splitting does not infinitely recurse.
- **Empty range clarity:** A successful RPC response with `logs.length === 0` is a valid terminal state for that subrange and allows checkpoint advancement.
- **Zero skipped blocks:** The persisted checkpoint only advances after **every** block in a contiguous range has been fetched, parsed, and processed successfully.

---

## 2. Step 1: Inspect Existing Range Selection & Retry Helpers

Before introducing the splitter, audit the Coordinator Ethereum listener codebase to locate:

1. **Range selection logic:**
   - How `fromBlock` is read from the checkpoint store (last persisted block + 1, or configured start block).
   - How `toBlock` is capped (head block minus confirmation depth, and any static `maxBlockRange` config).
2. **RPC client and retry helpers:**
   - Where `eth_getLogs` (or library equivalents like `provider.getLogs` / `viem.getLogs`) is called.
   - How existing retry middleware wraps RPC calls (ensure the range splitter sits *outside* or *coordinates with* the transport retry helper so you do not multiply retries exponentially).
3. **Log decoding and event handler pipeline:**
   - Where raw RPC logs are parsed against the contract ABI.
   - Confirm that parsing errors throw a distinct error type rather than being swallowed or wrapped as generic RPC errors.
4. **Checkpoint persistence:**
   - Where the last processed block number is written to storage (DB, file, or KV store).
   - Verify whether checkpoint writes are currently executed per batch, per log, or per poll cycle.

---

## 3. Step 2: Error Classification Taxonomy

The listener must classify every failure into one of three mutually exclusive categories before deciding whether to split, retry, or fail fast.

| Category | Typical Causes / Signals | Required Action |
| :--- | :--- | :--- |
| **1. Range-Limit Error** (`RANGE_LIMIT`) | JSON-RPC error codes (`-32005`, `-32602` with range text), HTTP 413, provider messages matching patterns like `"query returned more than"`, `"block range is too wide"`, `"exceeds max block range"`, `"response size exceeded"`, `"limit exceeded"`. | **Split deterministically.** Do not burn transport retries on the same oversized range. If already a singleton (`from == to`), escalate as fatal/unrecoverable for that block. |
| **2. Transport / Transient Error** (`TRANSPORT`) | Network timeouts (`ETIMEDOUT`, `ECONNRESET`), HTTP `429` (rate limit), HTTP `502`/`503`/`504`, provider node temporarily out of sync. | **Retry same subrange** with bounded exponential backoff + jitter up to `maxTransportRetries`. If retries exhaust, abort the poll cycle without advancing the checkpoint. |
| **3. Parsing / Domain Error** (`PARSING`) | ABI decoding failure, unknown event signature, malformed log topic/data, schema validation error, downstream DB write failure. | **Do not split and do not blindly retry.** Fail immediately and halt checkpoint advancement so the bad log or bug is surfaced and never skipped. |

### Classification Helper (Reference Interface)

```ts
export type ListenerErrorKind = 'RANGE_LIMIT' | 'TRANSPORT' | 'PARSING' | 'UNKNOWN';

export interface ClassifiedError {
  kind: ListenerErrorKind;
  original: unknown;
  message: string;
}

const RANGE_LIMIT_PATTERNS = [
  /query returned more than/i,
  /exceeds? max(imum)? (block )?range/i,
  /block range (is )?too (wide|large)/i,
  /response size exceeded/i,
  /log response size/i,
  /too many results/i,
];

export function classifyRpcError(err: unknown): ClassifiedError {
  const message = extractMessage(err);
  const code = extractCode(err);

  if (code === -32005 || RANGE_LIMIT_PATTERNS.some((re) => re.test(message))) {
    return { kind: 'RANGE_LIMIT', original: err, message };
  }

  if (isTransientTransportError(err, code, message)) {
    return { kind: 'TRANSPORT', original: err, message };
  }

  if (isParsingError(err)) {
    return { kind: 'PARSING', original: err, message };
  }

  return { kind: 'UNKNOWN', original: err, message };
}
# Coordinator Ethereum Listener — Deterministic Range Splitting & Safe Checkpointing

## Overview

Ethereum RPC providers enforce heterogeneous and often undocumented maximum block-range limits for `eth_getLogs` queries. Some providers limit ranges by block span (for example, 1,000, 2,000, or 10,000 blocks), others by the number of returned log entries (for example, 10,000 logs per response), and others by dynamic query execution timeouts.

Previously, when a log query failed, retrying the exact same block range caused the listener to stall indefinitely or loop against a hard provider limit. This README documents how to replace static range retries with a **deterministic range splitter** featuring bounded retries, strict error classification, explicit handling of empty successful ranges, and atomic checkpoint advancement.

---

## Table of Contents

1. [Problem Statement & Design Goals](#1-problem-statement--design-goals)
2. [Step 1: Inspect Existing Range Selection & Retry Helpers](#2-step-1-inspect-existing-range-selection--retry-helpers)
3. [Step 2: Error Classification Taxonomy](#3-step-2-error-classification-taxonomy)
4. [Step 3: Deterministic Range Splitter Architecture](#4-step-3-deterministic-range-splitter-architecture)
5. [Step 4: Safe Checkpoint Persistence Model](#5-step-4-safe-checkpoint-persistence-model)
6. [Edge Cases & Operational Behavior](#6-edge-cases--operational-behavior)
7. [Testing Strategy & Verification Matrix](#7-testing-strategy--verification-matrix)
8. [Observability & Metrics](#8-observability--metrics)
9. [Acceptance Criteria Checklist](#9-acceptance-criteria-checklist)

---

## 1. Problem Statement & Design Goals

When the Coordinator Ethereum listener polls for contract events between `fromBlock` and `toBlock`, a naive implementation sends a single `eth_getLogs` call and retries it identically on failure. Under heterogeneous RPC providers, this introduces three failure modes:

1. **Non-convergent retry loops:** A query spanning 5,000 blocks rejected for exceeding a 2,000-block limit will fail on every retry until the process crashes or operators intervene.
2. **Conflated error semantics:** Treating a range-limit rejection the same as a transient network drop (or worse, a local ABI decoding bug) leads to wasted backoff time or unnecessary splitting on non-recoverable errors.
3. **Checkpoint corruption:** Advancing the persisted block cursor prematurely—or skipping a subrange that failed—permanently drops on-chain events from the Coordinator's state.

### Design Goals

- **Deterministic forward progress:** Any rejected range that can be split is deterministically bisected (`mid = from + floor((to - from) / 2)`) into bounded subranges until it succeeds or reaches a singleton block (`from == to`).
- **Strict error separation:** Provider range limits, transient transport failures, and contract/log parsing errors follow distinct handling paths.
- **Bounded retries:** Transient transport errors use a capped retry budget with backoff; splitting does not infinitely recurse.
- **Empty range clarity:** A successful RPC response with `logs.length === 0` is a valid terminal state for that subrange and allows checkpoint advancement.
- **Zero skipped blocks:** The persisted checkpoint only advances after **every** block in a contiguous range has been fetched, parsed, and processed successfully.

---

## 2. Step 1: Inspect Existing Range Selection & Retry Helpers

Before introducing the splitter, audit the Coordinator Ethereum listener codebase to locate:

1. **Range selection logic:**
   - How `fromBlock` is read from the checkpoint store (last persisted block + 1, or configured start block).
   - How `toBlock` is capped (head block minus confirmation depth, and any static `maxBlockRange` config).
2. **RPC client and retry helpers:**
   - Where `eth_getLogs` (or library equivalents like `provider.getLogs` / `viem.getLogs`) is called.
   - How existing retry middleware wraps RPC calls (ensure the range splitter sits *outside* or *coordinates with* the transport retry helper so you do not multiply retries exponentially).
3. **Log decoding and event handler pipeline:**
   - Where raw RPC logs are parsed against the contract ABI.
   - Confirm that parsing errors throw a distinct error type rather than being swallowed or wrapped as generic RPC errors.
4. **Checkpoint persistence:**
   - Where the last processed block number is written to storage (DB, file, or KV store).
   - Verify whether checkpoint writes are currently executed per batch, per log, or per poll cycle.

---

## 3. Step 2: Error Classification Taxonomy

The listener must classify every failure into one of three mutually exclusive categories before deciding whether to split, retry, or fail fast.

| Category | Typical Causes / Signals | Required Action |
| :--- | :--- | :--- |
| **1. Range-Limit Error** (`RANGE_LIMIT`) | JSON-RPC error codes (`-32005`, `-32602` with range text), HTTP 413, provider messages matching patterns like `"query returned more than"`, `"block range is too wide"`, `"exceeds max block range"`, `"response size exceeded"`, `"limit exceeded"`. | **Split deterministically.** Do not burn transport retries on the same oversized range. If already a singleton (`from == to`), escalate as fatal/unrecoverable for that block. |
| **2. Transport / Transient Error** (`TRANSPORT`) | Network timeouts (`ETIMEDOUT`, `ECONNRESET`), HTTP `429` (rate limit), HTTP `502`/`503`/`504`, provider node temporarily out of sync. | **Retry same subrange** with bounded exponential backoff + jitter up to `maxTransportRetries`. If retries exhaust, abort the poll cycle without advancing the checkpoint. |
| **3. Parsing / Domain Error** (`PARSING`) | ABI decoding failure, unknown event signature, malformed log topic/data, schema validation error, downstream DB write failure. | **Do not split and do not blindly retry.** Fail immediately and halt checkpoint advancement so the bad log or bug is surfaced and never skipped. |

### Classification Helper (Reference Interface)

```ts
export type ListenerErrorKind = 'RANGE_LIMIT' | 'TRANSPORT' | 'PARSING' | 'UNKNOWN';

export interface ClassifiedError {
  kind: ListenerErrorKind;
  original: unknown;
  message: string;
}

const RANGE_LIMIT_PATTERNS = [
  /query returned more than/i,
  /exceeds? max(imum)? (block )?range/i,
  /block range (is )?too (wide|large)/i,
  /response size exceeded/i,
  /log response size/i,
  /too many results/i,
];

export function classifyRpcError(err: unknown): ClassifiedError {
  const message = extractMessage(err);
  const code = extractCode(err);

  if (code === -32005 || RANGE_LIMIT_PATTERNS.some((re) => re.test(message))) {
    return { kind: 'RANGE_LIMIT', original: err, message };
  }

  if (isTransientTransportError(err, code, message)) {
    return { kind: 'TRANSPORT', original: err, message };
  }

  if (isParsingError(err)) {
    return { kind: 'PARSING', original: err, message };
  }

  return { kind: 'UNKNOWN', original: err, message };
}
# Coordinator Ethereum Listener — Deterministic Range Splitting & Safe Checkpointing

## Overview

Ethereum RPC providers enforce heterogeneous and often undocumented maximum block-range limits for `eth_getLogs` queries. Some providers limit ranges by block span (for example, 1,000, 2,000, or 10,000 blocks), others by the number of returned log entries (for example, 10,000 logs per response), and others by dynamic query execution timeouts.

Previously, when a log query failed, retrying the exact same block range caused the listener to stall indefinitely or loop against a hard provider limit. This README documents how to replace static range retries with a **deterministic range splitter** featuring bounded retries, strict error classification, explicit handling of empty successful ranges, and atomic checkpoint advancement.

---

## Table of Contents

1. [Problem Statement & Design Goals](#1-problem-statement--design-goals)
2. [Step 1: Inspect Existing Range Selection & Retry Helpers](#2-step-1-inspect-existing-range-selection--retry-helpers)
3. [Step 2: Error Classification Taxonomy](#3-step-2-error-classification-taxonomy)
4. [Step 3: Deterministic Range Splitter Architecture](#4-step-3-deterministic-range-splitter-architecture)
5. [Step 4: Safe Checkpoint Persistence Model](#5-step-4-safe-checkpoint-persistence-model)
6. [Edge Cases & Operational Behavior](#6-edge-cases--operational-behavior)
7. [Testing Strategy & Verification Matrix](#7-testing-strategy--verification-matrix)
8. [Observability & Metrics](#8-observability--metrics)
9. [Acceptance Criteria Checklist](#9-acceptance-criteria-checklist)

---

## 1. Problem Statement & Design Goals

When the Coordinator Ethereum listener polls for contract events between `fromBlock` and `toBlock`, a naive implementation sends a single `eth_getLogs` call and retries it identically on failure. Under heterogeneous RPC providers, this introduces three failure modes:

1. **Non-convergent retry loops:** A query spanning 5,000 blocks rejected for exceeding a 2,000-block limit will fail on every retry until the process crashes or operators intervene.
2. **Conflated error semantics:** Treating a range-limit rejection the same as a transient network drop (or worse, a local ABI decoding bug) leads to wasted backoff time or unnecessary splitting on non-recoverable errors.
3. **Checkpoint corruption:** Advancing the persisted block cursor prematurely—or skipping a subrange that failed—permanently drops on-chain events from the Coordinator's state.

### Design Goals

- **Deterministic forward progress:** Any rejected range that can be split is deterministically bisected (`mid = from + floor((to - from) / 2)`) into bounded subranges until it succeeds or reaches a singleton block (`from == to`).
- **Strict error separation:** Provider range limits, transient transport failures, and contract/log parsing errors follow distinct handling paths.
- **Bounded retries:** Transient transport errors use a capped retry budget with backoff; splitting does not infinitely recurse.
- **Empty range clarity:** A successful RPC response with `logs.length === 0` is a valid terminal state for that subrange and allows checkpoint advancement.
- **Zero skipped blocks:** The persisted checkpoint only advances after **every** block in a contiguous range has been fetched, parsed, and processed successfully.

---

## 2. Step 1: Inspect Existing Range Selection & Retry Helpers

Before introducing the splitter, audit the Coordinator Ethereum listener codebase to locate:

1. **Range selection logic:**
   - How `fromBlock` is read from the checkpoint store (last persisted block + 1, or configured start block).
   - How `toBlock` is capped (head block minus confirmation depth, and any static `maxBlockRange` config).
2. **RPC client and retry helpers:**
   - Where `eth_getLogs` (or library equivalents like `provider.getLogs` / `viem.getLogs`) is called.
   - How existing retry middleware wraps RPC calls (ensure the range splitter sits *outside* or *coordinates with* the transport retry helper so you do not multiply retries exponentially).
3. **Log decoding and event handler pipeline:**
   - Where raw RPC logs are parsed against the contract ABI.
   - Confirm that parsing errors throw a distinct error type rather than being swallowed or wrapped as generic RPC errors.
4. **Checkpoint persistence:**
   - Where the last processed block number is written to storage (DB, file, or KV store).
   - Verify whether checkpoint writes are currently executed per batch, per log, or per poll cycle.

---

## 3. Step 2: Error Classification Taxonomy

The listener must classify every failure into one of three mutually exclusive categories before deciding whether to split, retry, or fail fast.

| Category | Typical Causes / Signals | Required Action |
| :--- | :--- | :--- |
| **1. Range-Limit Error** (`RANGE_LIMIT`) | JSON-RPC error codes (`-32005`, `-32602` with range text), HTTP 413, provider messages matching patterns like `"query returned more than"`, `"block range is too wide"`, `"exceeds max block range"`, `"response size exceeded"`, `"limit exceeded"`. | **Split deterministically.** Do not burn transport retries on the same oversized range. If already a singleton (`from == to`), escalate as fatal/unrecoverable for that block. |
| **2. Transport / Transient Error** (`TRANSPORT`) | Network timeouts (`ETIMEDOUT`, `ECONNRESET`), HTTP `429` (rate limit), HTTP `502`/`503`/`504`, provider node temporarily out of sync. | **Retry same subrange** with bounded exponential backoff + jitter up to `maxTransportRetries`. If retries exhaust, abort the poll cycle without advancing the checkpoint. |
| **3. Parsing / Domain Error** (`PARSING`) | ABI decoding failure, unknown event signature, malformed log topic/data, schema validation error, downstream DB write failure. | **Do not split and do not blindly retry.** Fail immediately and halt checkpoint advancement so the bad log or bug is surfaced and never skipped. |

### Classification Helper (Reference Interface)

```ts
export type ListenerErrorKind = 'RANGE_LIMIT' | 'TRANSPORT' | 'PARSING' | 'UNKNOWN';

export interface ClassifiedError {
  kind: ListenerErrorKind;
  original: unknown;
  message: string;
}

const RANGE_LIMIT_PATTERNS = [
  /query returned more than/i,
  /exceeds? max(imum)? (block )?range/i,
  /block range (is )?too (wide|large)/i,
  /response size exceeded/i,
  /log response size/i,
  /too many results/i,
];

export function classifyRpcError(err: unknown): ClassifiedError {
  const message = extractMessage(err);
  const code = extractCode(err);

  if (code === -32005 || RANGE_LIMIT_PATTERNS.some((re) => re.test(message))) {
    return { kind: 'RANGE_LIMIT', original: err, message };
  }

  if (isTransientTransportError(err, code, message)) {
    return { kind: 'TRANSPORT', original: err, message };
  }

  if (isParsingError(err)) {
    return { kind: 'PARSING', original: err, message };
  }

  return { kind: 'UNKNOWN', original: err, message };
}
