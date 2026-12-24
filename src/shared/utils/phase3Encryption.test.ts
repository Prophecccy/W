import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { memIdb, driveState } = vi.hoisted(() => ({
  memIdb: new Map<string, unknown>(),
  driveState: {
    files: new Map<
      string,
      { id: string; name: string; parents: string[]; mimeType: string; content: string; modifiedTime: string }
    >(),
    nextId: 1,
    deletedIds: [] as string[],
    clock: 1_798_000_000_000,
  },
}));

vi.mock("idb-keyval", () => ({
  get: async (key: string) => memIdb.get(key) ?? null,
  set: async (key: string, val: unknown) => {
    memIdb.set(key, val);
  },
  del: async (key: string) => {
    memIdb.delete(key);
  },
  keys: async () => Array.from(memIdb.keys()),
  getMany: async (ks: string[]) => ks.map((k) => memIdb.get(k) ?? null),
  clear: async () => {
    memIdb.clear();
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: async () => {},
  emitTo: async () => {},
  listen: async () => () => {},
}));

import { createVault, isDualEncryptedPayload, zeroBytes } from "./vaultCrypto";
import {
  clearPersistedVaultDek,
  persistVaultDek,
  resetEncryptionKeyCache,
} from "./noteCrypto";
import {
  getEncryptionPolicy,
  getStoredVaultEnvelope,
  updateEncryptionPolicy,
} from "./encryptionPolicy";
import {
  collection,
  db,
  doc,
  getDoc,
  getDocs,
  migrateLocalDbEncryption,
  pullAndMergeFromGoogleDrive,
  setDoc,
  syncToGoogleDrive,
} from "../services/localDb";
import {
  getLocalNote,
  getLocalNoteRecord,
  migrateLocalNotesEncryption,
  saveLocalNote,
} from "../../features/logs/services/localLogService";
import {
  pullNotesFromDrive,
  setWebMemoryToken,
  syncNoteToDrive,
} from "../services/googleDriveService";
import {
  BackupUnlockRequiredError,
  isEncryptedBackupEnvelope,
  restoreBackup,
  sealBackupPayloadIfEnabled,
} from "../../features/settings/services/backupService";

const TEST_KDF_PARAMS = { m: 16384, t: 1, p: 1, dkLen: 32 as const };

function makeDriveId(): string {
  return `drvfile_${String(driveState.nextId++).padStart(8, "0")}`;
}

function nextModifiedIso(): string {
  driveState.clock += 5000;
  return new Date(driveState.clock).toISOString();
}

function installMockDriveFetch() {
  vi.stubGlobal("fetch", async (urlInput: string | URL, init?: RequestInit) => {
    const urlStr = String(urlInput);
    const method = (init?.method || "GET").toUpperCase();
    const url = new URL(urlStr);

    // Upload media
    if (url.pathname.startsWith("/upload/drive/v3/files/") && method === "PATCH") {
      const fileId = url.pathname.split("/").pop()!;
      const file = driveState.files.get(fileId);
      if (!file) {
        return new Response("Not found", { status: 404 });
      }
      file.content = typeof init?.body === "string" ? init.body : "";
      file.modifiedTime = nextModifiedIso();
      return new Response(JSON.stringify({ modifiedTime: file.modifiedTime }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // List files
    if (url.pathname === "/drive/v3/files" && method === "GET") {
      const q = url.searchParams.get("q") || "";
      const nameMatch = q.match(/name\s*=\s*'([^']+)'/);
      const parentMatch = q.match(/'([^']+)'\s+in\s+parents/);
      const wantFolder = q.includes("mimeType = 'application/vnd.google-apps.folder'");
      const wantMd = q.includes("name contains '.md'");

      const matched = Array.from(driveState.files.values()).filter((f) => {
        if (parentMatch && !f.parents.includes(parentMatch[1])) return false;
        if (nameMatch && f.name !== nameMatch[1]) return false;
        if (wantFolder && f.mimeType !== "application/vnd.google-apps.folder") return false;
        if (wantMd && !f.name.endsWith(".md")) return false;
        return true;
      });
      return new Response(
        JSON.stringify({
          files: matched.map((f) => ({
            id: f.id,
            name: f.name,
            mimeType: f.mimeType,
            modifiedTime: f.modifiedTime,
          })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // Create folder/file
    if (url.pathname === "/drive/v3/files" && method === "POST") {
      const body = JSON.parse(String(init?.body || "{}"));
      const id = makeDriveId();
      const parents = Array.isArray(body.parents) ? body.parents : ["root"];
      const file = {
        id,
        name: body.name,
        parents,
        mimeType: body.mimeType || "application/octet-stream",
        content: "",
        modifiedTime: nextModifiedIso(),
      };
      driveState.files.set(id, file);
      return new Response(JSON.stringify({ id }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Single file metadata / download / delete
    if (url.pathname.startsWith("/drive/v3/files/")) {
      const fileId = url.pathname.split("/").pop()!;
      const file = driveState.files.get(fileId);
      if (method === "DELETE") {
        if (file) {
          driveState.files.delete(fileId);
          driveState.deletedIds.push(fileId);
          return new Response("", { status: 204 });
        }
        return new Response("Not found", { status: 404 });
      }
      if (!file) {
        return new Response("Not found", { status: 404 });
      }
      if (url.searchParams.get("alt") === "media") {
        return new Response(file.content, { status: 200 });
      }
      return new Response(JSON.stringify({ modifiedTime: file.modifiedTime }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    throw new Error(`Unexpected mock fetch: ${method} ${urlStr}`);
  });
}

describe("Phase 3 - End-to-End Optional Dual-Layer Encryption & Reversible Migrations", () => {
  const memLocalStorage = new Map<string, string>();
  let eventTarget: EventTarget;
  const dispatchedEvents: CustomEvent[] = [];

  beforeEach(() => {
    memIdb.clear();
    memLocalStorage.clear();
    driveState.files.clear();
    driveState.deletedIds = [];
    driveState.nextId = 1;
    dispatchedEvents.length = 0;
    eventTarget = new EventTarget();
    resetEncryptionKeyCache();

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

    vi.stubGlobal("navigator", { onLine: true });

    vi.stubGlobal("window", {
      setTimeout: () => 0,
      clearTimeout: () => {},
      dispatchEvent: (e: Event) => {
        if (e instanceof CustomEvent) dispatchedEvents.push(e);
        return eventTarget.dispatchEvent(e);
      },
      addEventListener: (t: string, cb: EventListenerOrEventListenerObject) =>
        eventTarget.addEventListener(t, cb),
      removeEventListener: (t: string, cb: EventListenerOrEventListenerObject) =>
        eventTarget.removeEventListener(t, cb),
    });

    memLocalStorage.set(
      "w_auth_user",
      JSON.stringify({ uid: "uid_alice", email: "alice@example.com" })
    );
    memLocalStorage.set("driveLinked", "true");
    setWebMemoryToken("valid_access_token_1234567890", 3600);
    installMockDriveFetch();
  });

  afterEach(() => {
    resetEncryptionKeyCache();
    vi.unstubAllGlobals();
  });

  it("encrypts and decrypts local IndexedDB collections reversibly and fails closed when locked", async () => {
    // Seed plaintext data (simulating existing account)
    await setDoc(doc(db, "users", "uid_alice"), {
      uid: "uid_alice",
      email: "alice@example.com",
      displayName: "Alice Secret",
      hasOnboarded: true,
    });
    await setDoc(doc(db, "users", "uid_alice", "habits", "h1"), {
      title: "Private Morning Meditation",
    });
    await setDoc(doc(db, "users", "uid_alice", "timetable", "mon"), {
      dayOfWeek: "MON",
      blocks: [{ id: "b1", title: "Confidential Therapy", startMin: 540, endMin: 600 }],
    });

    // Enable vault + migrate local DB to v3 dual-layer
    const { envelope, dek } = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });
    await persistVaultDek(dek);
    updateEncryptionPolicy("uid_alice", { vaultEnabled: true }, { vaultEnvelope: envelope });

    const encRes = await migrateLocalDbEncryption("uid_alice", true);
    expect(encRes.migratedKeys).toBe(3);
    updateEncryptionPolicy("uid_alice", { localDbEncrypted: true });

    // Confirm raw IndexedDB contains zero plaintext secrets
    expect(JSON.stringify(memIdb.get("w_doc_users/uid_alice"))).not.toContain("Alice Secret");
    expect(JSON.stringify(memIdb.get("w_col_users/uid_alice/habits"))).not.toContain("Morning Meditation");
    expect(JSON.stringify(memIdb.get("w_col_users/uid_alice/timetable"))).not.toContain("Confidential Therapy");

    // Normal localDb APIs read & write transparently
    const habitSnap = await getDoc(doc(db, "users", "uid_alice", "habits", "h1"));
    expect(habitSnap.data()?.title).toBe("Private Morning Meditation");

    await setDoc(doc(db, "users", "uid_alice", "todos", "t1"), {
      title: "Buy secret gift",
    });
    expect(JSON.stringify(memIdb.get("w_col_users/uid_alice/todos"))).not.toContain("secret gift");
    const todosSnap = await getDocs(collection(db, "users", "uid_alice", "todos"));
    expect(todosSnap.docs[0].data().title).toBe("Buy secret gift");

    // Fail closed when vault key is locked/missing
    resetEncryptionKeyCache();
    memIdb.delete("w_vault_dek_key");
    await expect(getDoc(doc(db, "users", "uid_alice", "habits", "h1"))).rejects.toThrow(/Vault is locked/);
    await expect(
      setDoc(doc(db, "users", "uid_alice", "habits", "h2"), { title: "Must not leak" })
    ).rejects.toThrow(/Vault is locked/);

    // Unlock and migrate back to standard plaintext cleanly
    await persistVaultDek(dek);
    const decRes = await migrateLocalDbEncryption("uid_alice", false);
    expect(decRes.migratedKeys).toBe(4);
    updateEncryptionPolicy("uid_alice", { localDbEncrypted: false });

    expect(JSON.stringify(memIdb.get("w_col_users/uid_alice/timetable"))).toContain("Confidential Therapy");
    expect((await getDoc(doc(db, "users", "uid_alice", "todos", "t1"))).data()?.title).toBe("Buy secret gift");
    zeroBytes(dek);
  });

  it("upgrades local Daily Notes to v3 dual-layer, fails closed when locked, and downgrades back to v2", async () => {
    // Legacy v2 AES-GCM note
    await saveLocalNote("2026-12-23", "Existing v2 journal entry", 1798000000000);
    const before = await getLocalNoteRecord("2026-12-23");
    expect(before?.notes).toBe("Existing v2 journal entry");
    expect(before?.encrypted?.v).toBe(2);

    const { envelope, dek } = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });
    await persistVaultDek(dek);
    updateEncryptionPolicy(
      "uid_alice",
      { vaultEnabled: true, localNotesDualLayer: true },
      { vaultEnvelope: envelope }
    );

    const up = await migrateLocalNotesEncryption(true);
    expect(up.migratedCount).toBe(1);
    const rawAfterUp = memIdb.get("note_record_uid_alice_2026-12-23") as { encrypted?: unknown };
    expect(isDualEncryptedPayload(rawAfterUp.encrypted)).toBe(true);
    expect(JSON.stringify(rawAfterUp)).not.toContain("Existing v2 journal entry");
    expect(await getLocalNote("2026-12-23")).toBe("Existing v2 journal entry");

    // Fail closed when vault is locked
    await clearPersistedVaultDek();
    await expect(saveLocalNote("2026-12-24", "Should never save plaintext")).rejects.toThrow(
      /Vault DEK is not unlocked/
    );
    expect(memIdb.get("note_record_uid_alice_2026-12-24")).toBeUndefined();

    // Unlock and migrate back to v2 AES-256-GCM
    await persistVaultDek(dek);
    const down = await migrateLocalNotesEncryption(false);
    expect(down.migratedCount).toBe(1);
    updateEncryptionPolicy("uid_alice", { localNotesDualLayer: false });
    const rawAfterDown = memIdb.get("note_record_uid_alice_2026-12-23") as { encrypted?: { v?: number } };
    expect(rawAfterDown.encrypted?.v).toBe(2);
    expect(await getLocalNote("2026-12-23")).toBe("Existing v2 journal entry");
    zeroBytes(dek);
  });

  it("syncs encrypted v3 W_state.json, triggers unlock on new device, rejects tampering and downgrade", async () => {
    const { envelope, dek } = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });
    await persistVaultDek(dek);
    updateEncryptionPolicy(
      "uid_alice",
      { vaultEnabled: true, driveStateEncrypted: true },
      { vaultEnvelope: envelope }
    );

    await setDoc(doc(db, "users", "uid_alice"), {
      uid: "uid_alice",
      email: "alice@example.com",
      hasOnboarded: true,
    });
    await setDoc(doc(db, "users", "uid_alice", "timetable", "tue"), {
      dayOfWeek: "TUE",
      blocks: [{ id: "b1", title: "Top Secret Flight", startMin: 600, endMin: 720 }],
    });

    await syncToGoogleDrive();
    const stateFile = Array.from(driveState.files.values()).find((f) => f.name === "W_state.json");
    expect(stateFile).toBeDefined();
    expect(stateFile!.content).not.toContain("Top Secret Flight");
    const uploadedObj = JSON.parse(stateFile!.content);
    expect(uploadedObj.version).toBe(3);
    expect(uploadedObj.hmacSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(isDualEncryptedPayload(uploadedObj.encrypted)).toBe(true);

    // Simulate brand-new unprovisioned device pulling W_state.json
    memIdb.clear();
    memLocalStorage.clear();
    resetEncryptionKeyCache();
    memLocalStorage.set("w_auth_user", JSON.stringify({ uid: "uid_alice", email: "alice@example.com" }));
    memLocalStorage.set("driveLinked", "true");
    dispatchedEvents.length = 0;

    const pulledLocked = await pullAndMergeFromGoogleDrive(true);
    expect(pulledLocked).toBe(false);
    expect(getStoredVaultEnvelope("uid_alice")?.vaultId).toBe(envelope.vaultId);
    expect(dispatchedEvents.some((e) => e.type === "w:vault-unlock-required")).toBe(true);

    // Unlock new device with DEK -> pulls & decrypts cleanly
    await persistVaultDek(dek);
    const pulledOk = await pullAndMergeFromGoogleDrive(true);
    expect(pulledOk).toBe(true);
    const ttSnap = await getDoc(doc(db, "users", "uid_alice", "timetable", "tue"));
    expect(ttSnap.data()?.blocks?.[0]?.title).toBe("Top Secret Flight");

    // Reject tampered HMAC on Drive state
    const originalContent = stateFile!.content;
    const tamperedObj = { ...JSON.parse(originalContent), hmacSha256: "0".repeat(64) };
    stateFile!.content = JSON.stringify(tamperedObj);
    stateFile!.modifiedTime = nextModifiedIso();
    expect(await pullAndMergeFromGoogleDrive(true)).toBe(false);

    // Anti-downgrade guard: reject unexpected plaintext Drive state when driveStateEncrypted is enabled
    stateFile!.content = JSON.stringify({
      version: 2,
      ownerEmail: "alice@example.com",
      ownerUid: "uid_alice",
      user: { uid: "uid_alice" },
      habits: {},
    });
    stateFile!.modifiedTime = nextModifiedIso();
    dispatchedEvents.length = 0;
    expect(await pullAndMergeFromGoogleDrive(true)).toBe(false);
    expect(dispatchedEvents.some((e) => e.type === "w:vault-sync-conflict")).toBe(true);

    // Restore valid encrypted file & verify policy still encrypted
    stateFile!.content = originalContent;
    expect(getEncryptionPolicy("uid_alice").driveStateEncrypted).toBe(true);
    zeroBytes(dek);
  });

  it("encrypts Drive notes, purges old Drive revisions on replace, and decrypts back cleanly", async () => {
    const { envelope, dek } = await createVault(undefined, { kdfParams: TEST_KDF_PARAMS });
    await persistVaultDek(dek);

    // Start with plaintext note on Drive
    await syncNoteToDrive("valid_access_token_1234567890", "2026-12-24", "Old plaintext diary");
    const oldFile = Array.from(driveState.files.values()).find((f) => f.name === "2026-12-24.md")!;
    expect(oldFile.content).toBe("Old plaintext diary");

    // Enable Drive Note Encryption and replace file to purge plaintext revision history
    updateEncryptionPolicy(
      "uid_alice",
      { vaultEnabled: true, driveNotesEncrypted: true },
      { vaultEnvelope: envelope }
    );
    await syncNoteToDrive("valid_access_token_1234567890", "2026-12-24", "New encrypted diary", {
      purgeRevisions: true,
    });

    const newFile = Array.from(driveState.files.values()).find((f) => f.name === "2026-12-24.md")!;
    expect(newFile.id).not.toBe(oldFile.id);
    expect(driveState.deletedIds).toContain(oldFile.id);
    expect(newFile.content).not.toContain("New encrypted diary");
    expect(newFile.content).toContain("w-encrypted-note-v3");

    // Pull on locked device -> skips & emits w:vault-unlock-required (never saves ciphertext!)
    await clearPersistedVaultDek();
    dispatchedEvents.length = 0;
    await pullNotesFromDrive("valid_access_token_1234567890");
    expect(await getLocalNote("2026-12-24")).toBe("");
    expect(dispatchedEvents.some((e) => e.type === "w:vault-unlock-required")).toBe(true);

    // Unlock and pull -> decrypts seamlessly
    await persistVaultDek(dek);
    await pullNotesFromDrive("valid_access_token_1234567890");
    expect(await getLocalNote("2026-12-24")).toBe("New encrypted diary");
    zeroBytes(dek);
  });

  it("seals portable encrypted backups and restores via either 5-word passphrase or recovery key", async () => {
    const { envelope, dek, passphrase, recoveryKey } = await createVault(undefined, {
      kdfParams: TEST_KDF_PARAMS,
    });
    await persistVaultDek(dek);
    updateEncryptionPolicy(
      "uid_alice",
      { vaultEnabled: true, backupEncrypted: true },
      { vaultEnvelope: envelope }
    );

    const payload = {
      exportedAt: "2026-12-24T12:00:00.000Z",
      user: { uid: "uid_alice", hasOnboarded: true },
      habits: [{ id: "h_bak", title: "Encrypted Backup Habit" }],
      dailyNotes: [{ date: "2026-12-24", notes: "Encrypted backup diary" }],
    };

    const sealed = await sealBackupPayloadIfEnabled("uid_alice", payload, payload.exportedAt);
    expect(isEncryptedBackupEnvelope(sealed)).toBe(true);
    expect(JSON.stringify(sealed)).not.toContain("Encrypted Backup Habit");
    expect(JSON.stringify(sealed)).not.toContain("Encrypted backup diary");

    // Simulate restoring on a fresh device with no cached DEK
    await clearPersistedVaultDek();
    await expect(restoreBackup(sealed)).rejects.toBeInstanceOf(BackupUnlockRequiredError);

    // Restore using 5-word passphrase
    await restoreBackup(sealed, { passphrase });
    expect((await getDoc(doc(db, "users", "uid_alice", "habits", "h_bak"))).data()?.title).toBe(
      "Encrypted Backup Habit"
    );
    expect(await getLocalNote("2026-12-24")).toBe("Encrypted backup diary");

    // Clear and restore using 256-bit Recovery Key
    memIdb.clear();
    await restoreBackup(sealed, { recoveryKey });
    expect((await getDoc(doc(db, "users", "uid_alice", "habits", "h_bak"))).data()?.title).toBe(
      "Encrypted Backup Habit"
    );

    // Tampered HMAC must reject restore
    const tampered = { ...sealed, hmacSha256: "f".repeat(64) };
    await expect(restoreBackup(tampered, { recoveryKey })).rejects.toThrow(
      /Backup integrity verification failed/
    );
    zeroBytes(dek);
  });
});
