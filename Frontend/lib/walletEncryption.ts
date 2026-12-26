import CryptoJS from "crypto-js";

const encoder = new TextEncoder();
const iterations = 600000;
const failure = "Incorrect password or damaged wallet export.";
export const MAX_ENVELOPE_BYTES = 64 * 1024 * 1024;
export const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
const WORKER_THRESHOLD_BYTES = 512 * 1024;
const sizeFailure = (kind: "export" | "import") =>
  kind === "export"
    ? `Wallet export is too large. Maximum size is ${Math.floor(MAX_PAYLOAD_BYTES / (1024 * 1024))} MB.`
    : `Encrypted wallet file is too large or its payload exceeds the ${Math.floor(MAX_PAYLOAD_BYTES / (1024 * 1024))} MB limit.`;
function assertPayloadSize(data: string) {
  if (encoder.encode(data).length > MAX_PAYLOAD_BYTES) throw new Error(sizeFailure("export"));
}
function assertEnvelopeSize(file: string) {
  if (typeof file !== "string" || encoder.encode(file).length > MAX_ENVELOPE_BYTES) throw new Error(sizeFailure("import"));
}
const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""));
function decode(value: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error(failure);
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}
async function key(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function encryptWalletData(data: string, password: string, format: "json" | "csv"): Promise<string> {
  assertPayloadSize(data);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const header = { application: "GateDelay.wallet-data", version: 2, format, kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: encode(salt) }, cipher: { name: "AES-GCM", nonce: encode(nonce), tagLength: 128 } };
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128, additionalData: encoder.encode(JSON.stringify(header)) }, await key(password, salt), encoder.encode(data));
  return JSON.stringify({ ...header, ciphertext: encode(new Uint8Array(ciphertext)) });
}
/** Legacy files have no authentication. They require explicit opt-in and must be re-exported as v2. */
export async function decryptWalletData(file: string, password: string, allowLegacy = false): Promise<{ data: string; format: "json" | "csv"; legacy: boolean }> {
  assertEnvelopeSize(file);
  if (file.trim().startsWith("U2FsdGVkX1")) {
    if (!allowLegacy) throw new Error("Legacy export is unauthenticated. Enable legacy migration only for a trusted file.");
    try {
      const data = CryptoJS.AES.decrypt(file.trim(), password).toString(CryptoJS.enc.Utf8);
      let format: "json" | "csv" = "csv";
      if (data.trim().startsWith("{")) {
        const parsed = JSON.parse(data);
        if (parsed.metadata?.version !== "1.0" || !Array.isArray(parsed.transactions)) throw new Error(failure);
        format = "json";
      } else if (!data.startsWith('"Hash","Description","Timestamp","WalletAddress"')) throw new Error(failure);
      return { data, format, legacy: true };
    } catch { throw new Error(failure); }
  }
  try {
    const envelope = JSON.parse(file);
    const { ciphertext, ...header } = envelope;
    if (header.application !== "GateDelay.wallet-data" || header.version !== 2 || !["json", "csv"].includes(header.format) || header.kdf?.name !== "PBKDF2" || header.kdf?.hash !== "SHA-256" || header.kdf?.iterations !== iterations || header.cipher?.name !== "AES-GCM" || header.cipher?.tagLength !== 128) throw new Error(failure);
    if (typeof ciphertext !== "string" || ciphertext.length > Math.ceil(MAX_PAYLOAD_BYTES / 3) * 4 + 4) throw new Error(sizeFailure("import"));
    const salt = decode(header.kdf.salt);
    const nonce = decode(header.cipher.nonce);
    const encrypted = decode(ciphertext);
    if (salt.length !== 16 || nonce.length !== 12 || encrypted.length < 16) throw new Error(failure);
    if (encrypted.length - 16 > MAX_PAYLOAD_BYTES) throw new Error(sizeFailure("import"));
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128, additionalData: encoder.encode(JSON.stringify(header)) }, await key(password, salt), encrypted);
    return { data: new TextDecoder("utf-8", { fatal: true }).decode(plaintext), format: header.format, legacy: false };
  } catch { throw new Error(failure); }
}
export async function migrateLegacyWalletData(file: string, oldPassword: string, newPassword: string): Promise<string> {
  const result = await decryptWalletData(file, oldPassword, true);
  return encryptWalletData(result.data, newPassword, result.format);
}

export interface EncryptProgressOptions {
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

function abortError(): Error {
  const error = new Error("Wallet encryption was cancelled.");
  error.name = "AbortError";
  return error;
}

export async function encryptWalletDataWithProgress(
  data: string,
  password: string,
  format: "json" | "csv",
  options: EncryptProgressOptions = {},
): Promise<string> {
  const { onProgress, signal } = options;
  if (signal?.aborted) throw abortError();
  assertPayloadSize(data);
  const size = encoder.encode(data).length;
  const canUseWorker = typeof Worker !== "undefined" && size > WORKER_THRESHOLD_BYTES;
  if (!canUseWorker) {
    onProgress?.(0);
    const result = await encryptWalletData(data, password, format);
    onProgress?.(1);
    return result;
  }
  return new Promise<string>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./walletEncryptionWorker.ts", import.meta.url), { type: "module" });
    } catch {
      onProgress?.(0);
      encryptWalletData(data, password, format).then(
        result => { onProgress?.(1); resolve(result); },
        reject,
      );
      return;
    }
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = (event: MessageEvent) => {
      const message = event.data;
      if (message?.type === "progress") {
        onProgress?.(typeof message.progress === "number" ? message.progress : 0);
      } else if (message?.type === "done") {
        cleanup();
        onProgress?.(1);
        resolve(message.result);
      } else if (message?.type === "error") {
        cleanup();
        reject(new Error(message.message || failure));
      }
    };
    worker.onerror = () => {
      cleanup();
      reject(new Error(failure));
    };
    worker.postMessage({ data, password, format });
  });
}
