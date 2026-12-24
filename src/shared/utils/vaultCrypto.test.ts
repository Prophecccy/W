import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { memIdb } = vi.hoisted(() => ({
  memIdb: new Map<string, unknown>(),
}));

vi.mock("idb-keyval", () => ({
  get: async (key: string) => memIdb.get(key) ?? null,
  set: async (key: string, val: unknown) => {
    memIdb.set(key, val);
  },
  del: async (key: string) => {
    memIdb.delete(key);
  },
}));

import { DICEWARE_WORDS, DICEWARE_WORD_SET } from "./dicewareWords";
import {
  DUAL_CIPHER_ALG,
  PASSPHRASE_WORD_COUNT,
  VaultError,
  base64ToBytes,
  bytesToBase64,
  createVault,
  decryptDualBytes,
  decryptDualString,
  deriveIntegrityHmacKey,
  encryptDualBytes,
  encryptDualString,
  generateDek,
  generatePassphrase,
  generateRecoveryKey,
  importNonExtractableDekKey,
  isDualEncryptedPayload,
  parseRecoveryKey,
  rotateVaultPassphrase,
  rotateVaultRecoveryKey,
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryKey,
  validatePassphrase,
  validateVaultEnvelope,
  verifyDekMatchesVault,
  zeroBytes,
} from "./vaultCrypto";
import {
  clearPersistedVaultDek,
  decryptAnyNote,
  encryptDualNote,
  encryptNote,
  getActiveVaultDek,
  hasActiveVaultDek,
  isAnyEncryptedRecord,
  isEncryptedRecord,
  loadPersistedVaultDek,
  persistVaultDek,
  resetEncryptionKeyCache,
} from "./noteCrypto";
import {
  computePayloadHmacSha256,
  verifyPayloadHmacSha256,
} from "./integrity";

// Fast safe Argon2id floor parameters for unit tests (16 MiB, t=1, p=1)
const TEST_KDF_PARAMS = { m: 16384, t: 1, p: 1, dkLen: 32 as const };

describe("EFF Diceware Wordlist", () => {
  it("contains 7,772 unique pure lowercase English words with zero numbers or punctuation", () => {
    expect(DICEWARE_WORDS.length).toBe(7772);
    expect(DICEWARE_WORD_SET.size).toBe(7772);
    for (const word of DICEWARE_WORDS) {
      expect(word).toMatch(/^[a-z]+$/);
      expect(word.length).toBeGreaterThanOrEqual(3);
      expect(word.length).toBeLessThanOrEqual(9);
    }
  });
});

describe("Passphrase & Recovery Key Generation", () => {
  it("generates 5 distinct randomized English words with zero numbers", () => {
    const seenPhrases = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const phrase = generatePassphrase();
      const validation = validatePassphrase(phrase, {
        exactWordCount: PASSPHRASE_WORD_COUNT,
        requireDictionary: true,
      });
      expect(validation.valid).toBe(true);
      expect(validation.words).toHaveLength(5);
      expect(new Set(validation.words).size).toBe(5);
      expect(phrase).not.toMatch(/[0-9]/);
      seenPhrases.add(phrase);
    }
    expect(seenPhrases.size).toBe(50);
  });

  it("normalizes whitespace/case and rejects digits, duplicates, and wrong counts", () => {
    const phrase = generatePassphrase();
    const messy = `  ${phrase.toUpperCase().split(" ").join("   \n ")}  `;
    const ok = validatePassphrase(messy, { exactWordCount: 5, requireDictionary: true });
    expect(ok.valid).toBe(true);
    expect(ok.normalized).toBe(phrase);

    expect(validatePassphrase("apple banana cherry date 1234").valid).toBe(false);
    expect(validatePassphrase("apple apple banana cherry date").valid).toBe(false);
    expect(validatePassphrase("apple banana cherry date").valid).toBe(false);
    expect(validatePassphrase("apple-pie banana cherry date elder").valid).toBe(false);
    expect(validatePassphrase("zznotaword banana cherry date elder", { requireDictionary: true }).valid).toBe(false);
  });

  it("generates valid 256-bit Crockford Base32 recovery keys with typo-detecting checksum", () => {
    const key = generateRecoveryKey();
    expect(key).toMatch(/^W1(-[0-9A-HJKMNP-TV-Z]{4}){14}$/);

    const parsed = parseRecoveryKey(key);
    expect(parsed).toBeInstanceOf(Uint8Array);
    expect(parsed?.byteLength).toBe(32);

    // Lowercase, missing prefix, spaces, and O->0 / I,L->1 lookalikes normalize cleanly
    const reformatted = key
      .slice(3)
      .toLowerCase()
      .replace(/-/g, " ")
      .replace(/0/g, "o")
      .replace(/1/g, "l");
    const parsedAlt = parseRecoveryKey(reformatted);
    expect(parsedAlt).toEqual(parsed);

    // Single-character flip must fail checksum
    const chars = key.split("");
    const flipIdx = chars.length - 1;
    chars[flipIdx] = chars[flipIdx] === "A" ? "B" : "A";
    expect(parseRecoveryKey(chars.join(""))).toBeNull();

    // Disallowed 'U' character or wrong length must fail
    expect(parseRecoveryKey(key.slice(0, -1))).toBeNull();
    expect(parseRecoveryKey(`${key.slice(0, -1)}U`)).toBeNull();
  });
});

describe("Dual-Layer Cascade AEAD (AES-256-GCM + XChaCha20-Poly1305)", () => {
  it("encrypts/decrypts UTF-8 strings, empty strings, unicode, and large multi-chunk payloads", async () => {
    const dek = generateDek();
    const cases = [
      "",
      "Private daily note: feeling focused today.",
      "日本語 • emoji 🔒🚀 • line\nbreak",
      "A".repeat(120_000), // exercises chunked base64 encoding > 32KB
    ];

    for (const text of cases) {
      const sealed = await encryptDualString(text, dek, "notes", "note:uid_alice:2026-12-24");
      expect(isDualEncryptedPayload(sealed)).toBe(true);
      expect(sealed.v).toBe(3);
      expect(sealed.alg).toBe(DUAL_CIPHER_ALG);
      expect(sealed.dom).toBe("notes");
      expect(base64ToBytes(sealed.n).byteLength).toBe(24);
      expect(base64ToBytes(sealed.iv).byteLength).toBe(12);

      const opened = await decryptDualString(sealed, dek, "notes", "note:uid_alice:2026-12-24");
      expect(opened).toBe(text);
    }

    // Randomized IV/nonce ensures identical plaintext produces distinct ciphertexts
    const a = await encryptDualString("same text", dek, "notes", "note:uid_alice:2026-12-24");
    const b = await encryptDualString("same text", dek, "notes", "note:uid_alice:2026-12-24");
    expect(a.n).not.toBe(b.n);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ct).not.toBe(b.ct);
  });

  it("achieves bit-for-bit cross-engine HKDF parity between raw DEK and non-extractable HKDF CryptoKey", async () => {
    const rawDek = generateDek();
    const nonExtractableKey = await importNonExtractableDekKey(rawDek);
    expect(nonExtractableKey.extractable).toBe(false);

    const sealedByRaw = await encryptDualString(
      "cross-engine parity",
      rawDek,
      "drive-state",
      "state:uid_alice:v3"
    );
    expect(
      await decryptDualString(sealedByRaw, nonExtractableKey, "drive-state", "state:uid_alice:v3")
    ).toBe("cross-engine parity");

    const sealedByCryptoKey = await encryptDualString(
      "sealed by webcrypto hkdf",
      nonExtractableKey,
      "local-db",
      "users/uid_alice/timetable"
    );
    expect(
      await decryptDualString(
        sealedByCryptoKey,
        rawDek,
        "local-db",
        "users/uid_alice/timetable"
      )
    ).toBe("sealed by webcrypto hkdf");

    // Keyed HMAC-SHA256 parity as well
    const hmacRaw = await deriveIntegrityHmacKey(rawDek);
    const hmacCryptoKey = await deriveIntegrityHmacKey(nonExtractableKey);
    const payload = { b: 2, a: [1, 3] };
    const tag1 = await computePayloadHmacSha256(payload, hmacRaw);
    const tag2 = await computePayloadHmacSha256(payload, hmacCryptoKey);
    expect(tag1).toBe(tag2);
    expect(await verifyPayloadHmacSha256({ a: [1, 3], b: 2 }, tag1, hmacCryptoKey)).toBe(true);
    expect(await verifyPayloadHmacSha256({ a: [1, 4], b: 2 }, tag1, hmacCryptoKey)).toBe(false);
  });

  it("rejects any tampering with ciphertext, nonce, inner IV, domain, AAD context, or key", async () => {
    const dek = generateDek();
    const wrongDek = generateDek();
    const sealed = await encryptDualBytes(
      new TextEncoder().encode("sensitive timetable"),
      dek,
      "local-db",
      "users/uid_alice/timetable/mon"
    );

    // Bit flip in ciphertext
    const ctBytes = base64ToBytes(sealed.ct);
    ctBytes[0] ^= 0x01;
    await expect(
      decryptDualBytes({ ...sealed, ct: bytesToBase64(ctBytes) }, dek, "local-db", "users/uid_alice/timetable/mon")
    ).rejects.toMatchObject({ code: "TAMPERED_PAYLOAD" });

    // Bit flip in outer 24-byte nonce
    const nBytes = base64ToBytes(sealed.n);
    nBytes[5] ^= 0x80;
    await expect(
      decryptDualBytes({ ...sealed, n: bytesToBase64(nBytes) }, dek, "local-db", "users/uid_alice/timetable/mon")
    ).rejects.toMatchObject({ code: "TAMPERED_PAYLOAD" });

    // Bit flip in inner 12-byte IV (bound into outer AAD!)
    const ivBytes = base64ToBytes(sealed.iv);
    ivBytes[3] ^= 0x04;
    await expect(
      decryptDualBytes({ ...sealed, iv: bytesToBase64(ivBytes) }, dek, "local-db", "users/uid_alice/timetable/mon")
    ).rejects.toMatchObject({ code: "TAMPERED_PAYLOAD" });

    // Wrong domain
    await expect(
      decryptDualBytes(sealed, dek, "notes", "users/uid_alice/timetable/mon")
    ).rejects.toMatchObject({ code: "TAMPERED_PAYLOAD" });

    // Wrong AAD context (different UID or document)
    await expect(
      decryptDualBytes(sealed, dek, "local-db", "users/uid_bob/timetable/mon")
    ).rejects.toMatchObject({ code: "TAMPERED_PAYLOAD" });

    // Wrong DEK
    await expect(
      decryptDualBytes(sealed, wrongDek, "local-db", "users/uid_alice/timetable/mon")
    ).rejects.toMatchObject({ code: "TAMPERED_PAYLOAD" });

    // Empty AAD rejected
    await expect(encryptDualString("x", dek, "notes", "  ")).rejects.toBeInstanceOf(VaultError);
  });
});

describe("Dual-Slot Vault Envelope Lifecycle", () => {
  it("creates, unlocks via either 5-word passphrase or recovery key, and supports independent rotation", async () => {
    const existingDek = generateDek();
    const { envelope, dek, passphrase, recoveryKey } = await createVault(existingDek, {
      kdfParams: TEST_KDF_PARAMS,
    });
    expect(dek).toEqual(existingDek);
    expect(validateVaultEnvelope(envelope).vaultId).toBe(envelope.vaultId);
    expect(await verifyDekMatchesVault(envelope, dek)).toBe(true);

    // Unlock Slot A (passphrase)
    const fromPass = await unlockVaultWithPassphrase(envelope, passphrase);
    expect(fromPass).toEqual(existingDek);

    // Unlock Slot B (recovery key)
    const fromRec = await unlockVaultWithRecoveryKey(envelope, recoveryKey);
    expect(fromRec).toEqual(existingDek);

    // Wrong passphrase / wrong recovery key must fail
    const wrongPhrase = generatePassphrase();
    await expect(unlockVaultWithPassphrase(envelope, wrongPhrase)).rejects.toMatchObject({
      code: "WRONG_CREDENTIALS",
    });
    const wrongRecovery = generateRecoveryKey();
    await expect(unlockVaultWithRecoveryKey(envelope, wrongRecovery)).rejects.toMatchObject({
      code: "WRONG_CREDENTIALS",
    });

    // Rotate passphrase only -> old passphrase stops working, recovery key still works!
    const rotatedPass = await rotateVaultPassphrase(envelope, dek, {
      kdfParams: TEST_KDF_PARAMS,
    });
    expect(rotatedPass.envelope.vaultId).toBe(envelope.vaultId);
    await expect(unlockVaultWithPassphrase(rotatedPass.envelope, passphrase)).rejects.toMatchObject({
      code: "WRONG_CREDENTIALS",
    });
    expect(await unlockVaultWithPassphrase(rotatedPass.envelope, rotatedPass.passphrase)).toEqual(dek);
    expect(await unlockVaultWithRecoveryKey(rotatedPass.envelope, recoveryKey)).toEqual(dek);

    // Rotate recovery key only -> old recovery key stops working, new passphrase still works!
    const rotatedRec = await rotateVaultRecoveryKey(rotatedPass.envelope, dek);
    await expect(unlockVaultWithRecoveryKey(rotatedRec.envelope, recoveryKey)).rejects.toMatchObject({
      code: "WRONG_CREDENTIALS",
    });
    expect(await unlockVaultWithRecoveryKey(rotatedRec.envelope, rotatedRec.recoveryKey)).toEqual(dek);
    expect(await unlockVaultWithPassphrase(rotatedRec.envelope, rotatedPass.passphrase)).toEqual(dek);

    zeroBytes(fromPass, fromRec, dek, existingDek);
  });

  it("rejects tampered vault envelopes, parameter downgrade/OOM DoS, and cross-vault slot swaps", async () => {
    const v1 = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });
    const v2 = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });

    // Cross-vault slot swap rejected
    const swapped = {
      ...v1.envelope,
      passphraseSlot: v2.envelope.passphraseSlot,
    };
    await expect(unlockVaultWithPassphrase(swapped, v2.passphrase)).rejects.toMatchObject({
      code: "WRONG_CREDENTIALS",
    });

    // Excessive Argon2 memory (OOM DoS) rejected before derivation
    const oomEnvelope = {
      ...v1.envelope,
      passphraseSlot: {
        ...v1.envelope.passphraseSlot,
        params: { ...v1.envelope.passphraseSlot.params, m: 1024 * 1024 },
      },
    };
    expect(() => validateVaultEnvelope(oomEnvelope)).toThrow(VaultError);

    // Memory downgrade below 16 MiB rejected
    const weakEnvelope = {
      ...v1.envelope,
      passphraseSlot: {
        ...v1.envelope.passphraseSlot,
        params: { ...v1.envelope.passphraseSlot.params, m: 1024 },
      },
    };
    expect(() => validateVaultEnvelope(weakEnvelope)).toThrow(VaultError);

    // Prototype pollution key rejected
    const polluted = JSON.parse(
      `{"__proto__":{"polluted":true}, ${JSON.stringify(v1.envelope).slice(1)}`
    );
    expect(() => validateVaultEnvelope(polluted)).toThrow(VaultError);
  });
});

describe("noteCrypto v3 Dual-Layer Integration & Legacy Compatibility", () => {
  beforeEach(() => {
    memIdb.clear();
    resetEncryptionKeyCache();
    vi.stubGlobal("window", {
      setTimeout: () => 0,
      clearTimeout: () => {},
    });
  });

  afterEach(() => {
    resetEncryptionKeyCache();
    vi.unstubAllGlobals();
  });

  it("persists non-extractable WebCrypto HKDF DEK, fails closed when absent, and reads legacy v2 + v3", async () => {
    // Fails closed when vault DEK is not provisioned
    expect(hasActiveVaultDek()).toBe(false);
    await expect(encryptDualNote("secret", "note:uid_alice:2026-12-24")).rejects.toThrow(
      "Vault DEK is not unlocked"
    );

    // Legacy v2 AES-256-GCM still works completely unchanged
    const legacyV2 = await encryptNote("legacy v2 note", "note:uid_alice:2026-12-23");
    expect(isEncryptedRecord({ encrypted: legacyV2 })).toBe(true);
    expect(isAnyEncryptedRecord({ encrypted: legacyV2 })).toBe(true);
    expect(await decryptAnyNote(legacyV2!, "note:uid_alice:2026-12-23")).toBe("legacy v2 note");

    // Persist vault DEK on Web (stored as non-extractable CryptoKey in IndexedDB)
    const dek = generateDek();
    await persistVaultDek(dek);
    expect(hasActiveVaultDek()).toBe(true);
    const storedKey = memIdb.get("w_vault_dek_key") as CryptoKey;
    expect(storedKey.extractable).toBe(false);

    // Encrypt with v3 dual-layer cascade
    const v3Payload = await encryptDualNote("v3 dual note", "note:uid_alice:2026-12-24");
    expect(isDualEncryptedPayload(v3Payload)).toBe(true);
    expect(isEncryptedRecord({ encrypted: v3Payload })).toBe(false);
    expect(isAnyEncryptedRecord({ encrypted: v3Payload })).toBe(true);

    // Simulate reload: clear RAM cache and reload persisted non-extractable key
    resetEncryptionKeyCache();
    expect(hasActiveVaultDek()).toBe(false);
    expect(await loadPersistedVaultDek()).not.toBeNull();
    expect(await getActiveVaultDek()).not.toBeNull();
    expect(await decryptAnyNote(v3Payload, "note:uid_alice:2026-12-24")).toBe("v3 dual note");
    expect(await decryptAnyNote(legacyV2!, "note:uid_alice:2026-12-23")).toBe("legacy v2 note");
    expect(await decryptAnyNote(v3Payload, "note:uid_bob:2026-12-24")).toBeNull();
    expect(await decryptAnyNote(v3Payload)).toBeNull();

    // Clear persisted vault DEK
    await clearPersistedVaultDek();
    expect(hasActiveVaultDek()).toBe(false);
    expect(memIdb.get("w_vault_dek_key")).toBeUndefined();
    zeroBytes(dek);
  });
});
