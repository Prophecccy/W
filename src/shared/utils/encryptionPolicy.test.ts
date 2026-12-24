import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createVault } from "./vaultCrypto";
import {
  ENCRYPTION_POLICY_EVENT,
  EncryptionPolicyError,
  applyRemoteEncryptionMetadata,
  clearStoredVaultEnvelope,
  createDefaultEncryptionPolicy,
  exportRemoteEncryptionMetadata,
  getEncryptionPolicy,
  getStoredVaultEnvelope,
  hasAnyEncryptionEnabled,
  isEncryptedDriveSyncActive,
  requiresVaultUnlock,
  resetEncryptionPolicy,
  saveStoredVaultEnvelope,
  subscribeEncryptionPolicy,
  updateEncryptionPolicy,
  validatePolicyTransition,
} from "./encryptionPolicy";

const TEST_KDF_PARAMS = { m: 16384, t: 1, p: 1, dkLen: 32 as const };

describe("encryptionPolicy - optional per-user policy store & safety invariants", () => {
  const memLocalStorage = new Map<string, string>();
  let eventTarget: EventTarget;

  beforeEach(() => {
    memLocalStorage.clear();
    eventTarget = new EventTarget();

    vi.stubGlobal("localStorage", {
      getItem: (k: string) => memLocalStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memLocalStorage.set(k, v);
      },
      removeItem: (k: string) => {
        memLocalStorage.delete(k);
      },
      clear: () => memLocalStorage.clear(),
    });

    vi.stubGlobal("window", {
      dispatchEvent: (e: Event) => eventTarget.dispatchEvent(e),
      addEventListener: (t: string, cb: EventListenerOrEventListenerObject) =>
        eventTarget.addEventListener(t, cb),
      removeEventListener: (t: string, cb: EventListenerOrEventListenerObject) =>
        eventTarget.removeEventListener(t, cb),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("defaults to standard mode (all v3 encryption toggles false) with zero disruption", () => {
    const policy = getEncryptionPolicy("uid_alice");
    expect(policy).toEqual(createDefaultEncryptionPolicy());
    expect(policy.vaultEnabled).toBe(false);
    expect(policy.localDbEncrypted).toBe(false);
    expect(policy.localNotesDualLayer).toBe(false);
    expect(policy.driveStateEncrypted).toBe(false);
    expect(policy.driveNotesEncrypted).toBe(false);
    expect(policy.backupEncrypted).toBe(false);
    expect(policy.purgePlaintextDriveRevisions).toBe(true);
    expect(hasAnyEncryptionEnabled(policy)).toBe(false);
    expect(isEncryptedDriveSyncActive(policy)).toBe(false);
    expect(requiresVaultUnlock(policy, false)).toBe(false);
  });

  it("blocks enabling vault or any encryption surface without a valid dual-slot vault envelope", () => {
    const defaults = createDefaultEncryptionPolicy();

    expect(() =>
      validatePolicyTransition(defaults, { vaultEnabled: true }, false)
    ).toThrow(EncryptionPolicyError);

    expect(() =>
      updateEncryptionPolicy("uid_alice", { driveStateEncrypted: true })
    ).toThrowError(/Enable Vault Protection/);

    expect(() =>
      updateEncryptionPolicy("uid_alice", { driveNotesEncrypted: true })
    ).toThrowError(/Enable Vault Protection/);

    expect(() =>
      updateEncryptionPolicy("uid_alice", { localDbEncrypted: true })
    ).toThrowError(/Enable Vault Protection/);

    expect(() =>
      updateEncryptionPolicy("uid_alice", { backupEncrypted: true })
    ).toThrowError(/Enable Vault Protection/);
  });

  it("allows atomic vault + policy enable, independent toggles, and blocks disabling vault while surfaces remain on", async () => {
    const { envelope } = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });

    const seen: boolean[] = [];
    const unsubscribe = subscribeEncryptionPolicy("uid_alice", (p) => {
      seen.push(p.driveNotesEncrypted);
    });

    // Enable vault + Drive + local encryption atomically with verified envelope
    const enabled = updateEncryptionPolicy(
      "uid_alice",
      {
        vaultEnabled: true,
        localDbEncrypted: true,
        localNotesDualLayer: true,
        driveStateEncrypted: true,
        driveNotesEncrypted: true,
        backupEncrypted: true,
      },
      { vaultEnvelope: envelope }
    );

    expect(enabled.vaultEnabled).toBe(true);
    expect(hasAnyEncryptionEnabled(enabled)).toBe(true);
    expect(isEncryptedDriveSyncActive(enabled)).toBe(true);
    expect(requiresVaultUnlock(enabled, false)).toBe(true);
    expect(requiresVaultUnlock(enabled, true)).toBe(false);
    expect(getStoredVaultEnvelope("uid_alice")?.vaultId).toBe(envelope.vaultId);
    expect(seen).toEqual([true]);

    // Turning off vaultEnabled while surfaces are still on must fail closed
    expect(() =>
      updateEncryptionPolicy("uid_alice", { vaultEnabled: false })
    ).toThrowError(/Disable and decrypt all active encryption toggles/);

    // Users can independently disable Drive encryption while keeping local encryption on
    const localOnly = updateEncryptionPolicy("uid_alice", {
      driveStateEncrypted: false,
      driveNotesEncrypted: false,
    });
    expect(localOnly.driveStateEncrypted).toBe(false);
    expect(localOnly.driveNotesEncrypted).toBe(false);
    expect(isEncryptedDriveSyncActive(localOnly)).toBe(false);
    expect(localOnly.localDbEncrypted).toBe(true);
    expect(localOnly.vaultEnabled).toBe(true);
    expect(seen).toEqual([true, false]);

    // Once every surface is disabled, disabling vaultEnabled succeeds cleanly
    updateEncryptionPolicy("uid_alice", {
      localDbEncrypted: false,
      localNotesDualLayer: false,
      backupEncrypted: false,
    });
    const backToStandard = updateEncryptionPolicy("uid_alice", { vaultEnabled: false });
    expect(backToStandard.vaultEnabled).toBe(false);
    expect(hasAnyEncryptionEnabled(backToStandard)).toBe(false);

    unsubscribe();
  });

  it("isolates policies and envelopes strictly per user UID", async () => {
    const { envelope } = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });
    saveStoredVaultEnvelope("uid_alice", envelope);
    updateEncryptionPolicy("uid_alice", {
      vaultEnabled: true,
      driveNotesEncrypted: true,
    });

    expect(getEncryptionPolicy("uid_alice").driveNotesEncrypted).toBe(true);
    expect(getStoredVaultEnvelope("uid_alice")?.vaultId).toBe(envelope.vaultId);

    // Bob remains completely unaffected in standard mode
    expect(getEncryptionPolicy("uid_bob").vaultEnabled).toBe(false);
    expect(getEncryptionPolicy("uid_bob").driveNotesEncrypted).toBe(false);
    expect(getStoredVaultEnvelope("uid_bob")).toBeNull();

    // Clearing Alice's envelope/policy leaves no stale state
    resetEncryptionPolicy("uid_alice", true);
    expect(getEncryptionPolicy("uid_alice").vaultEnabled).toBe(false);
    expect(getStoredVaultEnvelope("uid_alice")).toBeNull();
  });

  it("handles corrupted/polluted localStorage safely and validates remote metadata roundtrips", async () => {
    memLocalStorage.set("w_encryption_policy_uid_alice", "{not valid json");
    expect(getEncryptionPolicy("uid_alice")).toEqual(createDefaultEncryptionPolicy());

    memLocalStorage.set(
      "w_encryption_policy_uid_alice",
      `{"__proto__":{"polluted":true},"version":1,"vaultEnabled":true}`
    );
    expect(getEncryptionPolicy("uid_alice").vaultEnabled).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    memLocalStorage.set("w_vault_envelope_uid_alice", '{"bad":true}');
    expect(getStoredVaultEnvelope("uid_alice")).toBeNull();

    // Valid remote metadata export/import (never contains plaintext passphrase or recovery key)
    const { envelope, passphrase, recoveryKey } = await createVault(undefined, {
      kdfParams: TEST_KDF_PARAMS,
    });
    updateEncryptionPolicy(
      "uid_alice",
      { vaultEnabled: true, driveStateEncrypted: true },
      { vaultEnvelope: envelope }
    );
    const exported = exportRemoteEncryptionMetadata("uid_alice");
    const serializedExport = JSON.stringify(exported);
    expect(serializedExport).not.toContain(passphrase);
    expect(serializedExport).not.toContain(recoveryKey);

    // Apply onto clean device (uid_device2)
    const applied = applyRemoteEncryptionMetadata("uid_device2", exported);
    expect(applied?.policy.driveStateEncrypted).toBe(true);
    expect(applied?.vaultEnvelope?.vaultId).toBe(envelope.vaultId);

    // Reject inconsistent remote metadata (encryption ON without valid envelope)
    expect(
      applyRemoteEncryptionMetadata("uid_device3", {
        policy: { version: 1, vaultEnabled: true, driveStateEncrypted: true },
        vaultEnvelope: null,
      })
    ).toBeNull();
    expect(getEncryptionPolicy("uid_device3").vaultEnabled).toBe(false);

    // Reject clearStoredVaultEnvelope safety behavior + custom event broadcast check
    let eventFired = false;
    eventTarget.addEventListener(ENCRYPTION_POLICY_EVENT, () => {
      eventFired = true;
    });
    clearStoredVaultEnvelope("uid_device2");
    expect(getStoredVaultEnvelope("uid_device2")).toBeNull();
    resetEncryptionPolicy("uid_device2");
    expect(eventFired).toBe(true);
  });
});
