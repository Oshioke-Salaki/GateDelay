/**
 * walletEncryption.worker.ts
 *
 * Web Worker module that performs archive serialization and encryption off the
 * main UI thread, with progress reporting and cancellation support.
 *
 * The worker receives a message of the shape:
 *   { type: 'encrypt', id: string, data: unknown, password: string, format: string }
 * and posts back:
 *   { type: 'progress', id: string, stage: EncryptionStage, progress: number }
 *   { type: 'success', id: string, result: string }
 *   { type: 'error', id: string, message: string }
 *
 * Cancellation is supported via:
 *   { type: 'cancel', id: string }
 *
 * This file also exports a main-thread helper (`encryptArchiveInWorker`) that
 * spawns the worker, forwards progress to a callback, returns a Promise
 * resolving to the encrypted string, and accepts an AbortSignal for
 * cancellation. A synchronous/async fallback path is included for environments
 * without Worker support.
 */

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

export type EncryptionStage =
  | 'preparing'
  | 'deriving key'
  | 'encrypting'
  | 'encoding';

export interface EncryptRequestMessage {
  type: 'encrypt';
  id: string;
  data: unknown;
  password: string;
  format: string;
}

export interface CancelRequestMessage {
  type: 'cancel';
  id: string;
}

export type WorkerRequestMessage = EncryptRequestMessage | CancelRequestMessage;

export interface ProgressResponseMessage {
  type: 'progress';
  id: string;
  stage: EncryptionStage;
  progress: number;
}

export interface SuccessResponseMessage {
  type: 'success';
  id: string;
  result: string;
}

export interface ErrorResponseMessage {
  type: 'error';
  id: string;
  message: string;
}

export type WorkerResponseMessage =
  | ProgressResponseMessage
  | SuccessResponseMessage
  | ErrorResponseMessage;

export interface EncryptArchiveOptions {
  /** Password used to derive the encryption key. */
  password: string;
  /** Serialization/encryption format identifier (e.g. 'json', 'binary'). */
  format: string;
  /** Optional progress callback invoked as stages advance. */
  onProgress?: (stage: EncryptionStage, progress: number) => void;
  /** Optional AbortSignal to cancel the in-flight operation. */
  signal?: AbortSignal;
}

/* -------------------------------------------------------------------------- */
/* Core encryption logic (shared by worker and fallback)                      */
/* -------------------------------------------------------------------------- */

const STAGE_WEIGHTS: Record<EncryptionStage, [number, number]> = {
  preparing: [0, 0.1],
  'deriving key': [0.1, 0.4],
  encrypting: [0.4, 0.85],
  encoding: [0.85, 1],
};

function stageProgress(stage: EncryptionStage, fraction: number): number {
  const [start, end] = STAGE_WEIGHTS[stage];
  const clamped = Math.max(0, Math.min(1, fraction));
  return start + (end - start) * clamped;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Encryption cancelled');
    err.name = 'AbortError';
    throw err;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  // Node / non-browser fallback
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const Buf = (globalThis as any).Buffer;
  if (Buf) {
    return Buf.from(bytes).toString('base64');
  }
  throw new Error('No base64 encoder available in this environment');
}

function fromBase64(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const Buf = (globalThis as any).Buffer;
  if (Buf) {
    return new Uint8Array(Buf.from(b64, 'base64'));
  }
  throw new Error('No base64 decoder available in this environment');
}

function serializeArchive(data: unknown, format: string): Uint8Array {
  const encoder = new TextEncoder();
  switch (format) {
    case 'json':
    case 'json-encrypted':
    default: {
      const json = JSON.stringify(data);
      return encoder.encode(json);
    }
  }
}

async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number,
  signal?: AbortSignal
): Promise<CryptoKey> {
  throwIfAborted(signal);
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  throwIfAborted(signal);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as unknown as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
}

async function encryptBytes(
  plaintext: Uint8Array,
  key: CryptoKey,
  iv: Uint8Array,
  signal?: AbortSignal
): Promise<Uint8Array> {
  throwIfAborted(signal);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as unknown as BufferSource },
    key,
    plaintext as unknown as BufferSource
  );
  throwIfAborted(signal);
  return new Uint8Array(ciphertext);
}

export interface EncryptedArchivePayload {
  version: number;
  format: string;
  kdf: 'PBKDF2';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

async function runEncryption(
  data: unknown,
  password: string,
  format: string,
  emit: (stage: EncryptionStage, progress: number) => void,
  signal?: AbortSignal
): Promise<string> {
  throwIfAborted(signal);

  // Stage: preparing
  emit('preparing', stageProgress('preparing', 0));
  const plaintext = serializeArchive(data, format);
  await yieldToEventLoop();
  throwIfAborted(signal);
  emit('preparing', stageProgress('preparing', 1));

  // Stage: deriving key
  emit('deriving key', stageProgress('deriving key', 0));
  const iterations = 100_000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt, iterations, signal);
  await yieldToEventLoop();
  throwIfAborted(signal);
  emit('deriving key', stageProgress('deriving key', 1));

  // Stage: encrypting
  emit('encrypting', stageProgress('encrypting', 0));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await encryptBytes(plaintext, key, iv, signal);
  await yieldToEventLoop();
  throwIfAborted(signal);
  emit('encrypting', stageProgress('encrypting', 1));

  // Stage: encoding
  emit('encoding', stageProgress('encoding', 0));
  const payload: EncryptedArchivePayload = {
    version: 1,
    format,
    kdf: 'PBKDF2',
    iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
  };
  const encoded = JSON.stringify(payload);
  await yieldToEventLoop();
  throwIfAborted(signal);
  emit('encoding', stageProgress('encoding', 1));

  return encoded;
}

/* -------------------------------------------------------------------------- */
/* Worker runtime                                                             */
/* -------------------------------------------------------------------------- */

interface ActiveJob {
  controller: AbortController;
}

const activeJobs = new Map<string, ActiveJob>();

function isWorkerScope(): boolean {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const g = globalThis as any;
  return (
    typeof g.WorkerGlobalScope !== 'undefined' &&
    typeof g.importScripts === 'function' &&
    typeof g.postMessage === 'function'
  );
}

function postToMain(message: WorkerResponseMessage): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).postMessage(message);
}

async function handleEncryptMessage(msg: EncryptRequestMessage): Promise<void> {
  const { id, data, password, format } = msg;
  const controller = new AbortController();
  activeJobs.set(id, { controller });

  try {
    const result = await runEncryption(
      data,
      password,
      format,
      (stage, progress) => {
        postToMain({ type: 'progress', id, stage, progress });
      },
      controller.signal
    );
    postToMain({ type: 'success', id, result });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err ?? 'Unknown error');
    postToMain({ type: 'error', id, message });
  } finally {
    activeJobs.delete(id);
  }
}

function handleCancelMessage(msg: CancelRequestMessage): void {
  const job = activeJobs.get(msg.id);
  if (job) {
    job.controller.abort();
    activeJobs.delete(msg.id);
  }
}

if (isWorkerScope()) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'encrypt':
        void handleEncryptMessage(msg);
        break;
      case 'cancel':
        handleCancelMessage(msg);
        break;
      default:
        break;
    }
  };
}

/* -------------------------------------------------------------------------- */
/* Main-thread helper                                                         */
/* -------------------------------------------------------------------------- */

function createAbortError(): Error {
  const err = new Error('Encryption cancelled');
  err.name = 'AbortError';
  return err;
}

function generateJobId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `job-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function supportsWorker(): boolean {
  return typeof Worker !== 'undefined';
}

/**
 * Fallback path used when Web Workers are unavailable. Runs the same
 * encryption logic on the current thread, yielding between stages so the UI
 * can still update progress and respond to cancellation.
 */
async function encryptArchiveFallback(
  data: unknown,
  options: EncryptArchiveOptions
): Promise<string> {
  const { password, format, onProgress, signal } = options;
  return runEncryption(
    data,
    password,
    format,
    (stage, progress) => {
      onProgress?.(stage, progress);
    },
    signal
  );
}

/**
 * Spawns the encryption worker, forwards progress to `onProgress`, and
 * resolves with the encrypted archive string. Supports cancellation through
 * the provided `AbortSignal`.
 *
 * Falls back to in-thread encryption when `Worker` is not available.
 */
export async function encryptArchiveInWorker(
  data: unknown,
  options: EncryptArchiveOptions
): Promise<string> {
  const { password, format, onProgress, signal } = options;

  if (signal?.aborted) {
    throw createAbortError();
  }

  if (!supportsWorker()) {
    return encryptArchiveFallback(data, options);
  }

  const id = generateJobId();

  // Resolve the worker URL relative to this module so bundlers (webpack,
  // Vite, etc.) can pick up the worker file.
  const workerUrl = new URL('./walletEncryption.worker.ts', import.meta.url);

  let worker: Worker;
  try {
    worker = new Worker(workerUrl, { type: 'module' });
  } catch {
    // Some environments reject module workers; fall back gracefully.
    return encryptArchiveFallback(data, options);
  }

  return new Promise<string>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };

    const finishResolve = (value: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      if (settled) return;
      try {
        worker.postMessage({ type: 'cancel', id } satisfies CancelRequestMessage);
      } catch {
        // Ignore postMessage failures; we terminate below regardless.
      }
      finishReject(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      const msg = event.data;
      if (!msg || msg.id !== id) return;

      switch (msg.type) {
        case 'progress':
          onProgress?.(msg.stage, msg.progress);
          break;
        case 'success':
          finishResolve(msg.result);
          break;
        case 'error':
          finishReject(new Error(msg.message));
          break;
        default:
          break;
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      finishReject(new Error(event.message || 'Worker encryption failed'));
    };

    const request: EncryptRequestMessage = {
      type: 'encrypt',
      id,
      data,
      password,
      format,
    };

    try {
      worker.postMessage(request);
    } catch (err) {
      finishReject(
        err instanceof Error ? err : new Error('Failed to start worker')
      );
    }
  });
}

export default encryptArchiveInWorker;