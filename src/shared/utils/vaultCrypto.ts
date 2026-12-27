/**
 * ─── W ZERO-KNOWLEDGE DUAL-LAYER CRYPTO VAULT (v3) ───────────────
 *
 * Pure audited standards — zero custom cryptography:
 *   - KDF (passphrase):  Argon2id (64 MiB, t=3, p=1, 32-byte key) via @noble/hashes
 *   - KDF (recovery):    HKDF-SHA256 (256-bit key + 24-bit SHA-256 checksum)
 *   - Subkey derivation: HKDF-SHA256 with strict per-domain salt + info separation
 *   - Inner AEAD:        AES-256-GCM (native WebCrypto, 12-byte random IV, 128-bit tag)
 *   - Outer AEAD:        XChaCha20-Poly1305 (@noble/ciphers, 24-byte random nonce, 128-bit tag)
 *
 * Envelope Encryption (2-Slot Key Wrapping):
 *   - A single random 256-bit Master Data Encryption Key (DEK) protects data.
 *   - Slot A wraps the DEK under Argon2id(5-word EFF Diceware passphrase).
 *   - Slot B wraps the DEK under HKDF-SHA256(256-bit Recovery Key).
 *   - Either credential independently unlocks the exact same DEK.
 *
 * Every v3 ciphertext strictly binds version, cipher suite, domain, inner IV,
 * and caller AAD context into the outer Poly1305 tag (fail-fast on any tamper).
 */

import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { DICEWARE_WORDS, DICEWARE_WORD_SET } from "./dicewareWords";

// ─── Constants & Types ──────────────────────────────────────────

export const DUAL_CIPHER_ALG = "AES-256-GCM+XChaCha20-Poly1305" as const;
export const VAULT_ENVELOPE_VERSION = 1 as const;
export const PASSPHRASE_WORD_COUNT = 5;

const DEK_LENGTH = 32;
const AES_KEY_LENGTH = 32;
const XCHACHA_KEY_LENGTH = 32;
const AES_IV_LENGTH = 12;
const XCHACHA_NONCE_LENGTH = 24;
const AEAD_TAG_LENGTH = 16;
const ARGON2_SALT_LENGTH = 16;
const RECOVERY_SALT_LENGTH = 32;
const RECOVERY_KEY_BYTES = 32;
const RECOVERY_CHECKSUM_BYTES = 3;
const RECOVERY_PREFIX = "W1";
const MAX_PASSPHRASE_INPUT_CHARS = 512;

const HKDF_DOMAIN_SALT = new TextEncoder().encode("w-vault:hkdf-salt:v3");
const RECOVERY_CHECKSUM_DOMAIN = new TextEncoder().encode("w-recovery-v1|");
const RECOVERY_KEK_INFO = new TextEncoder().encode("w-vault:v1:recovery-kek");
const ARGON2_PERSONALIZATION = new TextEncoder().encode("w-vault-v1");

// Crockford Base32 (excludes confusing I, L, O, U)
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CROCKFORD_LOOKUP: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
    map[CROCKFORD_ALPHABET[i]] = i;
  }
  map.O = 0;
  map.I = 1;
  map.L = 1;
  return map;
})();

const SAFE_VAULT_ID_REGEX = /^[A-Za-z0-9_-]{8,128}$/;
const HEX_64_REGEX = /^[a-f0-9]{64}$/;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type VaultCipherDomain =
  | "notes"
  | "local-db"
  | "drive-state"
  | "drive-notes"
  | "backups"
  | "slot-passphrase"
  | "slot-recovery";

const VALID_CIPHER_DOMAINS: ReadonlySet<string> = new Set<VaultCipherDomain>([
  "notes",
  "local-db",
  "drive-state",
  "drive-notes",
  "backups",
  "slot-passphrase",
  "slot-recovery",
]);

export type VaultKeyMaterial = Uint8Array | CryptoKey;

export interface Argon2Params {
  /** Memory cost in kibibytes (65536 = 64 MiB default). */
  m: number;
  /** Iteration count (3 default). */
  t: number;
  /** Parallelism lanes (1 default). */
  p: number;
  /** Derived key length in bytes (must be 32). */
  dkLen: 32;
}

export const DEFAULT_ARGON2_PARAMS: Readonly<Argon2Params> = {
  m: 65536,
  t: 3,
  p: 1,
  dkLen: 32,
};

// Hard bounds prevent OOM DoS and parameter-downgrade attacks on untrusted envelopes
const MIN_ARGON2_MEMORY_KIB = 16384; // 16 MiB floor
const MAX_ARGON2_MEMORY_KIB = 262144; // 256 MiB ceiling
const MIN_ARGON2_TIME = 1;
const MAX_ARGON2_TIME = 10;
const MIN_ARGON2_PARALLELISM = 1;
const MAX_ARGON2_PARALLELISM = 4;

export interface DualEncryptedPayload {
  /** Version 3 dual-layer cascade payload */
  v: 3;
  alg: typeof DUAL_CIPHER_ALG;
  dom: VaultCipherDomain;
  /** Base64-encoded 24-byte XChaCha20-Poly1305 nonce */
  n: string;
  /** Base64-encoded 12-byte AES-256-GCM IV */
  iv: string;
  /** Base64-encoded outer XChaCha20-Poly1305 ciphertext (wrapping inner AES-256-GCM ciphertext + tags) */
  ct: string;
}

export interface PassphraseSlot {
  kdf: "argon2id";
  params: Argon2Params;
  /** Base64-encoded 16-byte Argon2id salt */
  salt: string;
  wrappedDek: DualEncryptedPayload;
}

export interface RecoverySlot {
  kdf: "hkdf-sha256";
  /** Base64-encoded 32-byte HKDF salt */
  salt: string;
  wrappedDek: DualEncryptedPayload;
}

export interface VaultEnvelopeV1 {
  version: typeof VAULT_ENVELOPE_VERSION;
  vaultId: string;
  createdAt: number;
  updatedAt: number;
  /** Lowercase hex HKDF-SHA256 key-check digest bound to vaultId (non-reversible) */
  dekCheck: string;
  passphraseSlot: PassphraseSlot;
  recoverySlot: RecoverySlot;
}

export type VaultErrorCode =
  | "INVALID_ENVELOPE"
  | "INVALID_PASSPHRASE"
  | "INVALID_RECOVERY_KEY"
  | "WRONG_CREDENTIALS"
  | "KEY_MISMATCH"
  | "TAMPERED_PAYLOAD"
  | "INVALID_ARGUMENT"
  | "CRYPTO_UNAVAILABLE";

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

export interface CreatedVaultResult {
  envelope: VaultEnvelopeV1;
  dek: Uint8Array;
  passphrase: string;
  recoveryKey: string;
}

export interface PassphraseValidationResult {
  valid: boolean;
  normalized: string;
  words: string[];
  reason?: string;
}

export interface Argon2Options {
  onProgress?: (progress: number) => void;
  kdfParams?: Partial<Argon2Params>;
}

// ─── Low-Level Hygiene & Encoding Helpers ───────────────────────

function assertWebCrypto(): Crypto {
  if (
    typeof crypto === "undefined" ||
    !crypto.subtle ||
    typeof crypto.getRandomValues !== "function"
  ) {
    throw new VaultError(
      "CRYPTO_UNAVAILABLE",
      "WebCrypto API (subtle / getRandomValues) is unavailable in this environment."
    );
  }
  return crypto;
}

function toOwnedBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function utf8(text: string): Uint8Array<ArrayBuffer> {
  return toOwnedBytes(new TextEncoder().encode(text));
}

function decodeUtf8Strict(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/**
 * Best-effort clearing of sensitive byte arrays in JS memory.
 */
export function zeroBytes(...buffers: (Uint8Array | null | undefined)[]): void {
  for (const buf of buffers) {
    if (buf && buf.byteLength > 0) {
      buf.fill(0);
    }
  }
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const webCrypto = assertWebCrypto();
  const out = new Uint8Array(length);
  webCrypto.getRandomValues(out);
  return out;
}

/**
 * Unbiased CSPRNG integer in [0, max) using rejection sampling (zero modulo bias).
 */
function randomIndex(max: number): number {
  if (!Number.isInteger(max) || max <= 0 || max > 0x100000000) {
    throw new VaultError("INVALID_ARGUMENT", "randomIndex bound out of range.");
  }
  const webCrypto = assertWebCrypto();
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  while (true) {
    webCrypto.getRandomValues(buf);
    const val = buf[0];
    if (val < limit) {
      return val % max;
    }
  }
}

function generateVaultId(): string {
  const webCrypto = assertWebCrypto();
  if (typeof webCrypto.randomUUID === "function") {
    return webCrypto.randomUUID();
  }
  return bytesToHex(randomBytes(16));
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  let diff = 0;
  for (let i = 0; i < la.length; i++) {
    diff |= la.charCodeAt(i) ^ lb.charCodeAt(i);
  }
  return diff === 0;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

const STRICT_BASE64_REGEX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof b64 !== "string" || b64.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(b64)) {
    throw new VaultError("TAMPERED_PAYLOAD", "Invalid base64 encoding in encrypted payload.");
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function hasDangerousOwnKeys(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

function isCryptoKey(val: unknown): val is CryptoKey {
  return (
    typeof val === "object" &&
    val !== null &&
    "type" in val &&
    "algorithm" in val &&
    "usages" in val
  );
}

// ─── Crockford Base32 Helpers (for Recovery Key) ────────────────

function encodeCrockfordBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += CROCKFORD_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeCrockfordBase32(text: string): Uint8Array<ArrayBuffer> | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!Object.prototype.hasOwnProperty.call(CROCKFORD_LOOKUP, ch)) {
      return null;
    }
    value = (value << 5) | CROCKFORD_LOOKUP[ch];
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // Reject non-zero trailing padding bits
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return new Uint8Array(out);
}

function computeRecoveryChecksum(keyBytes: Uint8Array): Uint8Array {
  const input = new Uint8Array(RECOVERY_CHECKSUM_DOMAIN.byteLength + keyBytes.byteLength);
  input.set(RECOVERY_CHECKSUM_DOMAIN, 0);
  input.set(keyBytes, RECOVERY_CHECKSUM_DOMAIN.byteLength);
  const digest = sha256(input);
  const checksum = digest.slice(0, RECOVERY_CHECKSUM_BYTES);
  zeroBytes(input, digest);
  return checksum;
}

// ─── Passphrase Generation & Validation (5 Distinct English Words) ──

/**
 * Generates `wordCount` (default 5) distinct randomized English words from the
 * filtered EFF Large Wordlist (7,772 lowercase [a-z]+ words, zero numbers/hyphens).
 * Sampling is done without replacement via unbiased CSPRNG rejection sampling.
 */
export function generatePassphrase(wordCount: number = PASSPHRASE_WORD_COUNT): string {
  if (!Number.isInteger(wordCount) || wordCount < 5 || wordCount > 12) {
    throw new VaultError(
      "INVALID_ARGUMENT",
      "Passphrase word count must be an integer between 5 and 12."
    );
  }
  const chosen: string[] = [];
  const used = new Set<number>();
  while (chosen.length < wordCount) {
    const idx = randomIndex(DICEWARE_WORDS.length);
    if (used.has(idx)) continue;
    used.add(idx);
    chosen.push(DICEWARE_WORDS[idx]);
  }
  return chosen.join(" ");
}

export function normalizePassphrase(input: string): string {
  if (typeof input !== "string") return "";
  return input.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Validates a 5-word (or 5–12 word) English passphrase with zero digits.
 * When `requireDictionary` is true (during setup), every word must appear in DICEWARE_WORD_SET.
 */
export function validatePassphrase(
  input: string,
  options?: { exactWordCount?: number; requireDictionary?: boolean }
): PassphraseValidationResult {
  if (typeof input !== "string" || input.length > MAX_PASSPHRASE_INPUT_CHARS) {
    return { valid: false, normalized: "", words: [], reason: "Passphrase is invalid or too long." };
  }
  const normalized = normalizePassphrase(input);
  if (!normalized) {
    return { valid: false, normalized: "", words: [], reason: "Passphrase cannot be empty." };
  }
  const words = normalized.split(" ");
  const exact = options?.exactWordCount;
  if (exact !== undefined && words.length !== exact) {
    return {
      valid: false,
      normalized,
      words,
      reason: `Passphrase must contain exactly ${exact} words.`,
    };
  }
  if (words.length < PASSPHRASE_WORD_COUNT || words.length > 12) {
    return {
      valid: false,
      normalized,
      words,
      reason: `Passphrase must contain between ${PASSPHRASE_WORD_COUNT} and 12 words.`,
    };
  }
  const seen = new Set<string>();
  for (const w of words) {
    if (!/^[a-z]+$/.test(w)) {
      return {
        valid: false,
        normalized,
        words,
        reason: "Passphrase words must contain only English letters (no numbers or symbols).",
      };
    }
    if (seen.has(w)) {
      return {
        valid: false,
        normalized,
        words,
        reason: "All passphrase words must be distinct.",
      };
    }
    if (options?.requireDictionary && !DICEWARE_WORD_SET.has(w)) {
      return {
        valid: false,
        normalized,
        words,
        reason: `Word "${w}" is not in the passphrase dictionary.`,
      };
    }
    seen.add(w);
  }
  return { valid: true, normalized, words };
}

// ─── 256-Bit Recovery Key Generation & Validation ───────────────

export function formatRecoveryKey(keyBytes: Uint8Array): string {
  if (keyBytes.byteLength !== RECOVERY_KEY_BYTES) {
    throw new VaultError("INVALID_ARGUMENT", "Recovery key bytes must be 32 bytes.");
  }
  const checksum = computeRecoveryChecksum(keyBytes);
  const combined = new Uint8Array(RECOVERY_KEY_BYTES + RECOVERY_CHECKSUM_BYTES);
  combined.set(keyBytes, 0);
  combined.set(checksum, RECOVERY_KEY_BYTES);
  const encoded = encodeCrockfordBase32(combined);
  zeroBytes(checksum, combined);

  const groups: string[] = [];
  for (let i = 0; i < encoded.length; i += 4) {
    groups.push(encoded.slice(i, i + 4));
  }
  return `${RECOVERY_PREFIX}-${groups.join("-")}`;
}

export function generateRecoveryKey(): string {
  const bytes = randomBytes(RECOVERY_KEY_BYTES);
  try {
    return formatRecoveryKey(bytes);
  } finally {
    zeroBytes(bytes);
  }
}

/**
 * Parses and verifies a Crockford Base32 Recovery Key (normalizing case, spaces,
 * hyphens, and O->0 / I,L->1 lookalikes). Returns the 32-byte key or null on error/typo.
 */
export function parseRecoveryKey(input: string): Uint8Array<ArrayBuffer> | null {
  if (typeof input !== "string" || input.length > 256) return null;
  let cleaned = input.toUpperCase().replace(/[\s-]+/g, "");
  if (cleaned.startsWith(RECOVERY_PREFIX)) {
    cleaned = cleaned.slice(RECOVERY_PREFIX.length);
  }
  // 35 bytes * 8 bits / 5 bits per char = exactly 56 chars (zero padding bits)
  if (cleaned.length !== 56) return null;

  const decoded = decodeCrockfordBase32(cleaned);
  if (!decoded || decoded.byteLength !== RECOVERY_KEY_BYTES + RECOVERY_CHECKSUM_BYTES) {
    if (decoded) zeroBytes(decoded);
    return null;
  }

  const keyBytes = toOwnedBytes(decoded.subarray(0, RECOVERY_KEY_BYTES));
  const providedChecksum = decoded.subarray(RECOVERY_KEY_BYTES);
  const expectedChecksum = computeRecoveryChecksum(keyBytes);
  const ok = constantTimeEqual(providedChecksum, expectedChecksum);
  zeroBytes(decoded, expectedChecksum);

  if (!ok) {
    zeroBytes(keyBytes);
    return null;
  }
  return keyBytes;
}

// ─── Key Generation, Non-Extractable Import & HKDF Derivation ───

export function generateDek(): Uint8Array<ArrayBuffer> {
  return randomBytes(DEK_LENGTH);
}

/**
 * Imports a raw 32-byte DEK as a non-extractable WebCrypto HKDF CryptoKey
 * suitable for structured-clone storage in IndexedDB on Web/Mobile.
 */
export async function importNonExtractableDekKey(dek: Uint8Array): Promise<CryptoKey> {
  assertDekBytes(dek);
  const webCrypto = assertWebCrypto();
  const owned = toOwnedBytes(dek);
  try {
    return await webCrypto.subtle.importKey(
      "raw",
      owned,
      "HKDF",
      false,
      ["deriveBits", "deriveKey"]
    );
  } finally {
    zeroBytes(owned);
  }
}

function assertDekBytes(dek: Uint8Array): void {
  if (!(dek instanceof Uint8Array) || dek.byteLength !== DEK_LENGTH) {
    throw new VaultError("INVALID_ARGUMENT", "DEK must be a 32-byte Uint8Array.");
  }
}

function assertKeyMaterial(keyMaterial: VaultKeyMaterial): void {
  if (keyMaterial instanceof Uint8Array) {
    assertDekBytes(keyMaterial);
    return;
  }
  if (isCryptoKey(keyMaterial) && keyMaterial.algorithm.name === "HKDF") {
    return;
  }
  throw new VaultError(
    "INVALID_ARGUMENT",
    "Key material must be a 32-byte Uint8Array or an HKDF CryptoKey."
  );
}

async function deriveDomainRawKeyBytes(
  keyMaterial: VaultKeyMaterial,
  infoStr: string,
  length: number
): Promise<Uint8Array<ArrayBuffer>> {
  const info = utf8(infoStr);
  if (keyMaterial instanceof Uint8Array) {
    const derived = hkdf(sha256, keyMaterial, HKDF_DOMAIN_SALT, info, length);
    const out = toOwnedBytes(derived);
    zeroBytes(derived);
    return out;
  }
  const webCrypto = assertWebCrypto();
  const bits = await webCrypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: HKDF_DOMAIN_SALT,
      info,
    },
    keyMaterial,
    length * 8
  );
  return new Uint8Array(bits);
}

async function deriveAesCryptoKey(
  keyMaterial: VaultKeyMaterial,
  domain: VaultCipherDomain,
  usage: "encrypt" | "decrypt"
): Promise<CryptoKey> {
  const webCrypto = assertWebCrypto();
  const infoStr = `w-vault:v3:${domain}:aes-256-gcm`;

  if (isCryptoKey(keyMaterial)) {
    return webCrypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: HKDF_DOMAIN_SALT,
        info: utf8(infoStr),
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      [usage]
    );
  }

  const rawAesKey = await deriveDomainRawKeyBytes(keyMaterial, infoStr, AES_KEY_LENGTH);
  try {
    return await webCrypto.subtle.importKey(
      "raw",
      rawAesKey,
      { name: "AES-GCM", length: 256 },
      false,
      [usage]
    );
  } finally {
    zeroBytes(rawAesKey);
  }
}

/**
 * Derives a non-extractable WebCrypto HMAC-SHA256 key strictly for the "integrity" domain.
 */
export async function deriveIntegrityHmacKey(
  keyMaterial: VaultKeyMaterial,
  usages: KeyUsage[] = ["sign", "verify"]
): Promise<CryptoKey> {
  assertKeyMaterial(keyMaterial);
  const webCrypto = assertWebCrypto();
  const infoStr = "w-vault:v3:integrity:hmac-sha256";

  if (isCryptoKey(keyMaterial)) {
    return webCrypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: HKDF_DOMAIN_SALT,
        info: utf8(infoStr),
      },
      keyMaterial,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      usages
    );
  }

  const rawHmacKey = await deriveDomainRawKeyBytes(keyMaterial, infoStr, 32);
  try {
    return await webCrypto.subtle.importKey(
      "raw",
      rawHmacKey,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      usages
    );
  } finally {
    zeroBytes(rawHmacKey);
  }
}

async function computeDekCheckHex(
  keyMaterial: VaultKeyMaterial,
  vaultId: string
): Promise<string> {
  assertKeyMaterial(keyMaterial);
  const digest = await deriveDomainRawKeyBytes(
    keyMaterial,
    `w-vault:v3:dek-check:${vaultId}`,
    32
  );
  try {
    return bytesToHex(digest);
  } finally {
    zeroBytes(digest);
  }
}

// ─── Dual-Layer Cascade AEAD (AES-256-GCM + XChaCha20-Poly1305) ─

export function isDualEncryptedPayload(val: unknown): val is DualEncryptedPayload {
  if (!isPlainObject(val) || hasDangerousOwnKeys(val)) return false;
  return (
    val.v === 3 &&
    val.alg === DUAL_CIPHER_ALG &&
    typeof val.dom === "string" &&
    VALID_CIPHER_DOMAINS.has(val.dom) &&
    typeof val.n === "string" &&
    typeof val.iv === "string" &&
    typeof val.ct === "string"
  );
}

/**
 * Encrypts bytes with:
 *   1. Inner AES-256-GCM (12-byte random IV, 128-bit GCM tag, domain-bound AAD)
 *   2. Outer XChaCha20-Poly1305 (24-byte random nonce, 128-bit Poly1305 tag, header+IV-bound AAD)
 */
export async function encryptDualBytes(
  plaintext: Uint8Array,
  keyMaterial: VaultKeyMaterial,
  domain: VaultCipherDomain,
  aadContext: string
): Promise<DualEncryptedPayload> {
  assertKeyMaterial(keyMaterial);
  if (typeof aadContext !== "string" || aadContext.trim().length === 0) {
    throw new VaultError("INVALID_ARGUMENT", "aadContext must be a non-empty string.");
  }

  const webCrypto = assertWebCrypto();
  const iv = randomBytes(AES_IV_LENGTH);
  const outerNonce = randomBytes(XCHACHA_NONCE_LENGTH);
  const ivB64 = bytesToBase64(iv);

  const innerAad = utf8(`w-v3|${DUAL_CIPHER_ALG}|${domain}|${aadContext}|inner`);
  const outerAad = utf8(`w-v3|${DUAL_CIPHER_ALG}|${domain}|${aadContext}|outer|${ivB64}`);

  const aesKey = await deriveAesCryptoKey(keyMaterial, domain, "encrypt");
  const xchachaKey = await deriveDomainRawKeyBytes(
    keyMaterial,
    `w-vault:v3:${domain}:xchacha20-poly1305`,
    XCHACHA_KEY_LENGTH
  );

  let innerCt: Uint8Array | null = null;
  const plainOwned = toOwnedBytes(plaintext);
  try {
    const innerBuffer = await webCrypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: innerAad,
        tagLength: AEAD_TAG_LENGTH * 8,
      },
      aesKey,
      plainOwned
    );
    innerCt = new Uint8Array(innerBuffer);

    const outerCipher = xchacha20poly1305(xchachaKey, outerNonce, outerAad);
    const outerCt = outerCipher.encrypt(innerCt);

    return {
      v: 3,
      alg: DUAL_CIPHER_ALG,
      dom: domain,
      n: bytesToBase64(outerNonce),
      iv: ivB64,
      ct: bytesToBase64(outerCt),
    };
  } finally {
    zeroBytes(xchachaKey, innerCt, plainOwned);
  }
}

/**
 * Decrypts and authenticates a v3 dual-layer cascade payload.
 * Verifies the outer XChaCha20-Poly1305 tag (and header/IV AAD) first, then inner AES-256-GCM.
 * Throws VaultError("TAMPERED_PAYLOAD") on any modification, wrong domain, wrong AAD, or wrong key.
 */
export async function decryptDualBytes(
  payload: DualEncryptedPayload,
  keyMaterial: VaultKeyMaterial,
  expectedDomain: VaultCipherDomain,
  aadContext: string
): Promise<Uint8Array<ArrayBuffer>> {
  assertKeyMaterial(keyMaterial);
  if (typeof aadContext !== "string" || aadContext.trim().length === 0) {
    throw new VaultError("INVALID_ARGUMENT", "aadContext must be a non-empty string.");
  }
  if (!isDualEncryptedPayload(payload) || payload.dom !== expectedDomain) {
    throw new VaultError("TAMPERED_PAYLOAD", "Invalid or domain-mismatched encrypted payload.");
  }

  const webCrypto = assertWebCrypto();
  const outerNonce = base64ToBytes(payload.n);
  const iv = base64ToBytes(payload.iv);
  const outerCt = base64ToBytes(payload.ct);

  if (
    outerNonce.byteLength !== XCHACHA_NONCE_LENGTH ||
    iv.byteLength !== AES_IV_LENGTH ||
    outerCt.byteLength < AEAD_TAG_LENGTH * 2
  ) {
    throw new VaultError("TAMPERED_PAYLOAD", "Malformed nonce, IV, or ciphertext length.");
  }

  const outerAad = utf8(`w-v3|${DUAL_CIPHER_ALG}|${expectedDomain}|${aadContext}|outer|${payload.iv}`);
  const innerAad = utf8(`w-v3|${DUAL_CIPHER_ALG}|${expectedDomain}|${aadContext}|inner`);

  const xchachaKey = await deriveDomainRawKeyBytes(
    keyMaterial,
    `w-vault:v3:${expectedDomain}:xchacha20-poly1305`,
    XCHACHA_KEY_LENGTH
  );

  let innerCt: Uint8Array | null = null;
  try {
    // Layer 1 (outer): fail fast on any header/IV/nonce/ciphertext tampering
    const outerCipher = xchacha20poly1305(xchachaKey, outerNonce, outerAad);
    let decryptedInner: Uint8Array;
    try {
      decryptedInner = outerCipher.decrypt(outerCt);
    } catch {
      throw new VaultError("TAMPERED_PAYLOAD", "Outer authentication tag verification failed.");
    }
    innerCt = toOwnedBytes(decryptedInner);
    zeroBytes(decryptedInner);

    // Layer 2 (inner): verify AES-256-GCM tag and inner AAD
    const aesKey = await deriveAesCryptoKey(keyMaterial, expectedDomain, "decrypt");
    try {
      const plainBuffer = await webCrypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv,
          additionalData: innerAad,
          tagLength: AEAD_TAG_LENGTH * 8,
        },
        aesKey,
        innerCt as Uint8Array<ArrayBuffer>
      );
      return new Uint8Array(plainBuffer);
    } catch {
      throw new VaultError("TAMPERED_PAYLOAD", "Inner authentication tag verification failed.");
    }
  } finally {
    zeroBytes(xchachaKey, innerCt);
  }
}

export async function encryptDualString(
  plaintext: string,
  keyMaterial: VaultKeyMaterial,
  domain: VaultCipherDomain,
  aadContext: string
): Promise<DualEncryptedPayload> {
  if (typeof plaintext !== "string") {
    throw new VaultError("INVALID_ARGUMENT", "Plaintext must be a string.");
  }
  const encoded = utf8(plaintext);
  try {
    return await encryptDualBytes(encoded, keyMaterial, domain, aadContext);
  } finally {
    zeroBytes(encoded);
  }
}

export async function decryptDualString(
  payload: DualEncryptedPayload,
  keyMaterial: VaultKeyMaterial,
  expectedDomain: VaultCipherDomain,
  aadContext: string
): Promise<string> {
  const bytes = await decryptDualBytes(payload, keyMaterial, expectedDomain, aadContext);
  try {
    return decodeUtf8Strict(bytes);
  } catch {
    throw new VaultError("TAMPERED_PAYLOAD", "Decrypted bytes are not valid UTF-8.");
  } finally {
    zeroBytes(bytes);
  }
}

// ─── KDF Slot Helpers ───────────────────────────────────────────

function resolveArgon2Params(overrides?: Partial<Argon2Params>): Argon2Params {
  const merged: Argon2Params = {
    m: overrides?.m ?? DEFAULT_ARGON2_PARAMS.m,
    t: overrides?.t ?? DEFAULT_ARGON2_PARAMS.t,
    p: overrides?.p ?? DEFAULT_ARGON2_PARAMS.p,
    dkLen: 32,
  };
  if (
    !Number.isInteger(merged.m) ||
    merged.m < MIN_ARGON2_MEMORY_KIB ||
    merged.m > MAX_ARGON2_MEMORY_KIB ||
    !Number.isInteger(merged.t) ||
    merged.t < MIN_ARGON2_TIME ||
    merged.t > MAX_ARGON2_TIME ||
    !Number.isInteger(merged.p) ||
    merged.p < MIN_ARGON2_PARALLELISM ||
    merged.p > MAX_ARGON2_PARALLELISM
  ) {
    throw new VaultError("INVALID_ARGUMENT", "Argon2id parameters are outside safe bounds.");
  }
  return merged;
}

function passphraseSlotAad(vaultId: string, params: Argon2Params, saltB64: string): string {
  return `vault:${vaultId}:slot-passphrase:argon2id:${params.m}:${params.t}:${params.p}:${saltB64}`;
}

function recoverySlotAad(vaultId: string, saltB64: string): string {
  return `vault:${vaultId}:slot-recovery:hkdf-sha256:${saltB64}`;
}

async function derivePassphraseKek(
  normalizedPassphrase: string,
  salt: Uint8Array,
  params: Argon2Params,
  onProgress?: (progress: number) => void
): Promise<Uint8Array<ArrayBuffer>> {
  const passwordBytes = utf8(normalizedPassphrase);
  try {
    const derived = await argon2idAsync(passwordBytes, salt, {
      m: params.m,
      t: params.t,
      p: params.p,
      dkLen: params.dkLen,
      personalization: ARGON2_PERSONALIZATION,
      asyncTick: 10,
      maxmem: params.m * 1024 + 4 * 1024 * 1024,
      onProgress,
    });
    const out = toOwnedBytes(derived);
    zeroBytes(derived);
    return out;
  } finally {
    zeroBytes(passwordBytes);
  }
}

function deriveRecoveryKek(
  recoveryKeyBytes: Uint8Array,
  salt: Uint8Array
): Uint8Array<ArrayBuffer> {
  const derived = hkdf(sha256, recoveryKeyBytes, salt, RECOVERY_KEK_INFO, DEK_LENGTH);
  const out = toOwnedBytes(derived);
  zeroBytes(derived);
  return out;
}

async function buildPassphraseSlot(
  vaultId: string,
  dek: Uint8Array,
  normalizedPassphrase: string,
  opts?: Argon2Options
): Promise<PassphraseSlot> {
  const params = resolveArgon2Params(opts?.kdfParams);
  const salt = randomBytes(ARGON2_SALT_LENGTH);
  const saltB64 = bytesToBase64(salt);
  const kek = await derivePassphraseKek(normalizedPassphrase, salt, params, opts?.onProgress);
  try {
    const wrappedDek = await encryptDualBytes(
      dek,
      kek,
      "slot-passphrase",
      passphraseSlotAad(vaultId, params, saltB64)
    );
    return {
      kdf: "argon2id",
      params,
      salt: saltB64,
      wrappedDek,
    };
  } finally {
    zeroBytes(kek);
  }
}

async function buildRecoverySlot(
  vaultId: string,
  dek: Uint8Array,
  recoveryKeyBytes: Uint8Array
): Promise<RecoverySlot> {
  const salt = randomBytes(RECOVERY_SALT_LENGTH);
  const saltB64 = bytesToBase64(salt);
  const kek = deriveRecoveryKek(recoveryKeyBytes, salt);
  try {
    const wrappedDek = await encryptDualBytes(
      dek,
      kek,
      "slot-recovery",
      recoverySlotAad(vaultId, saltB64)
    );
    return {
      kdf: "hkdf-sha256",
      salt: saltB64,
      wrappedDek,
    };
  } finally {
    zeroBytes(kek);
  }
}

// ─── Strict Runtime Validation for Untrusted Vault Envelopes ────

function hasValidWrappedDekLengths(payload: DualEncryptedPayload): boolean {
  try {
    const nonce = base64ToBytes(payload.n);
    const iv = base64ToBytes(payload.iv);
    const ct = base64ToBytes(payload.ct);
    return (
      nonce.byteLength === XCHACHA_NONCE_LENGTH &&
      iv.byteLength === AES_IV_LENGTH &&
      ct.byteLength >= AEAD_TAG_LENGTH * 2
    );
  } catch {
    return false;
  }
}

export function validateVaultEnvelope(raw: unknown): VaultEnvelopeV1 {
  if (!isPlainObject(raw) || hasDangerousOwnKeys(raw)) {
    throw new VaultError("INVALID_ENVELOPE", "Vault envelope must be a plain object.");
  }
  if (raw.version !== VAULT_ENVELOPE_VERSION) {
    throw new VaultError("INVALID_ENVELOPE", "Unsupported vault envelope version.");
  }
  if (typeof raw.vaultId !== "string" || !SAFE_VAULT_ID_REGEX.test(raw.vaultId)) {
    throw new VaultError("INVALID_ENVELOPE", "Invalid vault identifier.");
  }
  if (
    typeof raw.createdAt !== "number" ||
    !Number.isFinite(raw.createdAt) ||
    raw.createdAt < 0 ||
    typeof raw.updatedAt !== "number" ||
    !Number.isFinite(raw.updatedAt) ||
    raw.updatedAt < 0
  ) {
    throw new VaultError("INVALID_ENVELOPE", "Invalid vault timestamps.");
  }
  if (typeof raw.dekCheck !== "string" || !HEX_64_REGEX.test(raw.dekCheck)) {
    throw new VaultError("INVALID_ENVELOPE", "Invalid vault key check digest.");
  }

  const pSlot = raw.passphraseSlot;
  if (!isPlainObject(pSlot) || hasDangerousOwnKeys(pSlot) || pSlot.kdf !== "argon2id") {
    throw new VaultError("INVALID_ENVELOPE", "Invalid passphrase slot.");
  }
  if (!isPlainObject(pSlot.params) || hasDangerousOwnKeys(pSlot.params)) {
    throw new VaultError("INVALID_ENVELOPE", "Invalid Argon2id parameters object.");
  }
  const { m, t, p, dkLen } = pSlot.params;
  if (
    !Number.isInteger(m) ||
    (m as number) < MIN_ARGON2_MEMORY_KIB ||
    (m as number) > MAX_ARGON2_MEMORY_KIB ||
    !Number.isInteger(t) ||
    (t as number) < MIN_ARGON2_TIME ||
    (t as number) > MAX_ARGON2_TIME ||
    !Number.isInteger(p) ||
    (p as number) < MIN_ARGON2_PARALLELISM ||
    (p as number) > MAX_ARGON2_PARALLELISM ||
    dkLen !== 32
  ) {
    throw new VaultError("INVALID_ENVELOPE", "Argon2id parameters out of safe bounds.");
  }
  if (typeof pSlot.salt !== "string") {
    throw new VaultError("INVALID_ENVELOPE", "Missing passphrase slot salt.");
  }
  let pSaltBytes: Uint8Array;
  try {
    pSaltBytes = base64ToBytes(pSlot.salt);
  } catch {
    throw new VaultError("INVALID_ENVELOPE", "Malformed passphrase slot salt.");
  }
  if (pSaltBytes.byteLength !== ARGON2_SALT_LENGTH) {
    throw new VaultError("INVALID_ENVELOPE", "Passphrase slot salt must be 16 bytes.");
  }
  if (
    !isDualEncryptedPayload(pSlot.wrappedDek) ||
    pSlot.wrappedDek.dom !== "slot-passphrase" ||
    !hasValidWrappedDekLengths(pSlot.wrappedDek)
  ) {
    throw new VaultError("INVALID_ENVELOPE", "Invalid wrapped DEK in passphrase slot.");
  }

  const rSlot = raw.recoverySlot;
  if (!isPlainObject(rSlot) || hasDangerousOwnKeys(rSlot) || rSlot.kdf !== "hkdf-sha256") {
    throw new VaultError("INVALID_ENVELOPE", "Invalid recovery slot.");
  }
  if (typeof rSlot.salt !== "string") {
    throw new VaultError("INVALID_ENVELOPE", "Missing recovery slot salt.");
  }
  let rSaltBytes: Uint8Array;
  try {
    rSaltBytes = base64ToBytes(rSlot.salt);
  } catch {
    throw new VaultError("INVALID_ENVELOPE", "Malformed recovery slot salt.");
  }
  if (rSaltBytes.byteLength !== RECOVERY_SALT_LENGTH) {
    throw new VaultError("INVALID_ENVELOPE", "Recovery slot salt must be 32 bytes.");
  }
  if (
    !isDualEncryptedPayload(rSlot.wrappedDek) ||
    rSlot.wrappedDek.dom !== "slot-recovery" ||
    !hasValidWrappedDekLengths(rSlot.wrappedDek)
  ) {
    throw new VaultError("INVALID_ENVELOPE", "Invalid wrapped DEK in recovery slot.");
  }

  return raw as unknown as VaultEnvelopeV1;
}

// ─── Public Vault Lifecycle API ─────────────────────────────────

/**
 * Creates a new dual-slot vault envelope wrapping either `existingDek`
 * (when upgrading an existing account without rotating keys) or a fresh 256-bit DEK.
 */
export async function createVault(
  existingDek?: Uint8Array,
  opts?: Argon2Options
): Promise<CreatedVaultResult> {
  const dek = existingDek ? toOwnedBytes(existingDek) : generateDek();
  assertDekBytes(dek);

  const vaultId = generateVaultId();
  const passphrase = generatePassphrase(PASSPHRASE_WORD_COUNT);
  const recoveryKey = generateRecoveryKey();
  const recoveryBytes = parseRecoveryKey(recoveryKey);
  if (!recoveryBytes) {
    zeroBytes(dek);
    throw new VaultError("INVALID_RECOVERY_KEY", "Failed to verify generated recovery key.");
  }

  try {
    const [passphraseSlot, recoverySlot, dekCheck] = await Promise.all([
      buildPassphraseSlot(vaultId, dek, passphrase, opts),
      buildRecoverySlot(vaultId, dek, recoveryBytes),
      computeDekCheckHex(dek, vaultId),
    ]);
    const now = Date.now();
    const envelope: VaultEnvelopeV1 = {
      version: VAULT_ENVELOPE_VERSION,
      vaultId,
      createdAt: now,
      updatedAt: now,
      dekCheck,
      passphraseSlot,
      recoverySlot,
    };
    return { envelope, dek, passphrase, recoveryKey };
  } catch (err) {
    zeroBytes(dek);
    throw err;
  } finally {
    zeroBytes(recoveryBytes);
  }
}

export async function verifyDekMatchesVault(
  rawEnvelope: unknown,
  keyMaterial: VaultKeyMaterial
): Promise<boolean> {
  const envelope = validateVaultEnvelope(rawEnvelope);
  const computed = await computeDekCheckHex(keyMaterial, envelope.vaultId);
  return constantTimeEqualHex(computed, envelope.dekCheck);
}

/**
 * Unlocks the vault DEK using the 5-word English passphrase (Slot A).
 */
export async function unlockVaultWithPassphrase(
  rawEnvelope: unknown,
  passphrase: string,
  opts?: { onProgress?: (progress: number) => void }
): Promise<Uint8Array<ArrayBuffer>> {
  const envelope = validateVaultEnvelope(rawEnvelope);
  const check = validatePassphrase(passphrase);
  if (!check.valid) {
    throw new VaultError("INVALID_PASSPHRASE", check.reason || "Invalid passphrase format.");
  }

  const slot = envelope.passphraseSlot;
  const salt = base64ToBytes(slot.salt);
  const kek = await derivePassphraseKek(check.normalized, salt, slot.params, opts?.onProgress);

  let unwrapped: Uint8Array<ArrayBuffer> | null = null;
  try {
    try {
      unwrapped = await decryptDualBytes(
        slot.wrappedDek,
        kek,
        "slot-passphrase",
        passphraseSlotAad(envelope.vaultId, slot.params, slot.salt)
      );
    } catch {
      throw new VaultError("WRONG_CREDENTIALS", "Incorrect passphrase.");
    }
    if (unwrapped.byteLength !== DEK_LENGTH) {
      zeroBytes(unwrapped);
      throw new VaultError("KEY_MISMATCH", "Unwrapped vault key has invalid length.");
    }
    const dekCheck = await computeDekCheckHex(unwrapped, envelope.vaultId);
    if (!constantTimeEqualHex(dekCheck, envelope.dekCheck)) {
      zeroBytes(unwrapped);
      throw new VaultError("KEY_MISMATCH", "Vault key check verification failed.");
    }
    return unwrapped;
  } finally {
    zeroBytes(kek);
  }
}

/**
 * Unlocks the vault DEK using the 256-bit Crockford Base32 Recovery Key (Slot B).
 */
export async function unlockVaultWithRecoveryKey(
  rawEnvelope: unknown,
  recoveryKey: string
): Promise<Uint8Array<ArrayBuffer>> {
  const envelope = validateVaultEnvelope(rawEnvelope);
  const recoveryBytes = parseRecoveryKey(recoveryKey);
  if (!recoveryBytes) {
    throw new VaultError(
      "INVALID_RECOVERY_KEY",
      "Recovery key format or checksum is invalid. Please double-check every group."
    );
  }

  const slot = envelope.recoverySlot;
  const salt = base64ToBytes(slot.salt);
  const kek = deriveRecoveryKek(recoveryBytes, salt);
  zeroBytes(recoveryBytes);

  let unwrapped: Uint8Array<ArrayBuffer> | null = null;
  try {
    try {
      unwrapped = await decryptDualBytes(
        slot.wrappedDek,
        kek,
        "slot-recovery",
        recoverySlotAad(envelope.vaultId, slot.salt)
      );
    } catch {
      throw new VaultError("WRONG_CREDENTIALS", "Recovery key does not match this vault.");
    }
    if (unwrapped.byteLength !== DEK_LENGTH) {
      zeroBytes(unwrapped);
      throw new VaultError("KEY_MISMATCH", "Unwrapped vault key has invalid length.");
    }
    const dekCheck = await computeDekCheckHex(unwrapped, envelope.vaultId);
    if (!constantTimeEqualHex(dekCheck, envelope.dekCheck)) {
      zeroBytes(unwrapped);
      throw new VaultError("KEY_MISMATCH", "Vault key check verification failed.");
    }
    return unwrapped;
  } finally {
    zeroBytes(kek);
  }
}

/**
 * Re-wraps Slot A with a new 5-word Diceware passphrase (and fresh Argon2id salt)
 * while keeping the exact same DEK, vaultId, and Recovery Key slot untouched.
 */
export async function rotateVaultPassphrase(
  rawEnvelope: unknown,
  currentDek: Uint8Array,
  opts?: Argon2Options
): Promise<{ envelope: VaultEnvelopeV1; passphrase: string }> {
  const envelope = validateVaultEnvelope(rawEnvelope);
  assertDekBytes(currentDek);
  const matches = await verifyDekMatchesVault(envelope, currentDek);
  if (!matches) {
    throw new VaultError("KEY_MISMATCH", "Provided DEK does not match this vault.");
  }

  const passphrase = generatePassphrase(PASSPHRASE_WORD_COUNT);
  const passphraseSlot = await buildPassphraseSlot(envelope.vaultId, currentDek, passphrase, opts);
  return {
    envelope: {
      ...envelope,
      updatedAt: Date.now(),
      passphraseSlot,
    },
    passphrase,
  };
}

/**
 * Re-wraps Slot B with a new 256-bit Recovery Key (and fresh HKDF salt)
 * while keeping the exact same DEK, vaultId, and Passphrase slot untouched.
 */
export async function rotateVaultRecoveryKey(
  rawEnvelope: unknown,
  currentDek: Uint8Array
): Promise<{ envelope: VaultEnvelopeV1; recoveryKey: string }> {
  const envelope = validateVaultEnvelope(rawEnvelope);
  assertDekBytes(currentDek);
  const matches = await verifyDekMatchesVault(envelope, currentDek);
  if (!matches) {
    throw new VaultError("KEY_MISMATCH", "Provided DEK does not match this vault.");
  }

  const recoveryKey = generateRecoveryKey();
  const recoveryBytes = parseRecoveryKey(recoveryKey);
  if (!recoveryBytes) {
    throw new VaultError("INVALID_RECOVERY_KEY", "Failed to verify rotated recovery key.");
  }

  try {
    const recoverySlot = await buildRecoverySlot(envelope.vaultId, currentDek, recoveryBytes);
    return {
      envelope: {
        ...envelope,
        updatedAt: Date.now(),
        recoverySlot,
      },
      recoveryKey,
    };
  } finally {
    zeroBytes(recoveryBytes);
  }
}
