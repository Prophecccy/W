import { useState, useEffect, useCallback } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Copy,
  Download,
  RefreshCw,
  HardDrive,
  FileLock2,
  Cloud,
  Archive,
  Trash2,
  Lock,
} from "lucide-react";
import { useAuthContext } from "../../auth/context";
import { useToast } from "../../../shared/components/Toast/Toast";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { useSpotlightBorder } from "../../../shared/hooks/useSpotlightBorder";
import { ELASTIC_PILL_TRANSITION, SPRING_MODAL, SPRING_TACTILE } from "../../../shared/constants/motion";
import { playLockLatch, playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import {
  createVault,
  normalizePassphrase,
  parseRecoveryKey,
  rotateVaultPassphrase,
  rotateVaultRecoveryKey,
  zeroBytes,
  type VaultEnvelopeV1,
} from "../../../shared/utils/vaultCrypto";
import {
  getEncryptionPolicy,
  getStoredVaultEnvelope,
  hasAnyEncryptionEnabled,
  resetEncryptionPolicy,
  saveStoredVaultEnvelope,
  subscribeEncryptionPolicy,
  updateEncryptionPolicy,
  type EncryptionPolicy,
} from "../../../shared/utils/encryptionPolicy";
import {
  clearPersistedVaultDek,
  getActiveVaultDek,
  hasActiveVaultDek,
  persistVaultDek,
} from "../../../shared/utils/noteCrypto";
import {
  migrateLocalDbEncryption,
  reuploadDriveStateNow,
} from "../../../shared/services/localDb";
import { migrateLocalNotesEncryption } from "../../logs/services/localLogService";
import { reuploadAllNotesForDriveMode } from "../../../shared/services/googleDriveService";
import { VaultUnlockModal } from "../../auth/components/VaultUnlockModal";
import "./SecuritySection.css";

interface PendingCredentials {
  envelope: VaultEnvelopeV1;
  dek?: Uint8Array;
  passphrase?: string;
  recoveryKey?: string;
  purpose: "setup" | "rotate-passphrase" | "rotate-recovery";
}

function downloadCredentialsFile(
  email: string | null | undefined,
  passphrase: string | undefined,
  recoveryKey: string | undefined
): void {
  const lines = [
    "================================================================",
    "  W COMMAND CENTER — ENCRYPTED VAULT CREDENTIALS",
    "================================================================",
    `Account: ${email || "local"}`,
    `Created: ${new Date().toISOString()}`,
    "Cipher:  AES-256-GCM + XChaCha20-Poly1305 (Dual-Layer Cascade)",
    "KDF:     Argon2id (64 MiB, t=3, p=1) + HKDF-SHA256",
    "",
  ];
  if (passphrase) {
    lines.push("5-WORD PASSPHRASE (case-insensitive, spaces between words):");
    lines.push(`  ${passphrase}`);
    lines.push("");
  }
  if (recoveryKey) {
    lines.push("256-BIT RECOVERY KEY (either credential unlocks your vault):");
    lines.push(`  ${recoveryKey}`);
    lines.push("");
  }
  lines.push("IMPORTANT: Store this file safely (password manager or printed copy)");
  lines.push("and delete it from Downloads afterward. W never stores your plaintext");
  lines.push("passphrase or Recovery Key on any server.");

  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `W-Vault-Credentials-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SecuritySection() {
  const { user } = useAuthContext();
  const { showToast } = useToast();
  const uid = user?.uid || "local_user";
  const driveLinked =
    typeof localStorage !== "undefined" && localStorage.getItem("driveLinked") === "true";

  const spotlightVault = useSpotlightBorder();
  const spotlightSurfaces = useSpotlightBorder();

  const [policy, setPolicy] = useState<EncryptionPolicy>(() => getEncryptionPolicy(uid));
  const [vaultEnvelope, setVaultEnvelope] = useState<VaultEnvelopeV1 | null>(() =>
    getStoredVaultEnvelope(uid)
  );
  const [isUnlocked, setIsUnlocked] = useState<boolean>(() => hasActiveVaultDek());
  const [setupStep, setSetupStep] = useState<0 | 1 | 2 | 3>(0);
  const [pendingCreds, setPendingCreds] = useState<PendingCredentials | null>(null);
  const [kdfProgress, setKdfProgress] = useState<number>(0);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [verifyInput, setVerifyInput] = useState("");
  const [setupError, setSetupError] = useState<string | null>(null);
  const [surfaceError, setSurfaceError] = useState<string | null>(null);
  const [busyToggle, setBusyToggle] = useState<string | null>(null);
  const [migrationText, setMigrationText] = useState<string | null>(null);
  const [setupBtnState, setSetupBtnState] = useState<ProgressActionState>("idle");
  const [rotateTarget, setRotateTarget] = useState<"passphrase" | "recovery" | null>(null);
  const [showUnlockModal, setShowUnlockModal] = useState(false);

  const syncLocalState = useCallback(async () => {
    setPolicy(getEncryptionPolicy(uid));
    setVaultEnvelope(getStoredVaultEnvelope(uid));
    const key = await getActiveVaultDek();
    setIsUnlocked(Boolean(key));
  }, [uid]);

  useEffect(() => {
    syncLocalState();
    const unsub = subscribeEncryptionPolicy(uid, (next) => {
      setPolicy(next);
      setVaultEnvelope(getStoredVaultEnvelope(uid));
    });
    const onUnlocked = () => {
      syncLocalState();
    };
    window.addEventListener("w:vault-unlocked", onUnlocked);
    return () => {
      unsub();
      window.removeEventListener("w:vault-unlocked", onUnlocked);
    };
  }, [uid, syncLocalState]);

  // Clear any transient raw DEK reference on unmount
  useEffect(() => {
    return () => {
      if (pendingCreds?.dek) {
        zeroBytes(pendingCreds.dek);
      }
    };
  }, [pendingCreds]);

  const anySurfaceOn = hasAnyEncryptionEnabled(policy);
  const canToggleSurfaces = policy.vaultEnabled && isUnlocked && !busyToggle;

  const handleCopy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      playMechanicalClick();
      showToast(`[ ${label} COPIED ]`);
    } catch {
      showToast("[ COPY FAILED — SELECT TEXT MANUALLY ]");
    }
  };

  const handleStartVaultSetup = async () => {
    setSetupError(null);
    setSavedConfirmed(false);
    setVerifyInput("");
    setSetupStep(1);
    setKdfProgress(0.05);
    setSetupBtnState("busy");
    try {
      const created = await createVault(undefined, {
        onProgress: (p) => setKdfProgress(p),
      });
      setPendingCreds({
        envelope: created.envelope,
        dek: created.dek,
        passphrase: created.passphrase,
        recoveryKey: created.recoveryKey,
        purpose: "setup",
      });
      setSetupBtnState("idle");
      setSetupStep(2);
      playMechanicalClick();
    } catch (err) {
      setSetupBtnState("error");
      setSetupStep(0);
      setSetupError(
        err instanceof Error ? err.message : "Failed to generate vault keys. Please try again."
      );
      playSubtleThud();
    }
  };

  const handleCancelPendingCreds = () => {
    if (pendingCreds?.dek) {
      zeroBytes(pendingCreds.dek);
    }
    setPendingCreds(null);
    setSetupStep(0);
    setSetupError(null);
    setSavedConfirmed(false);
    setVerifyInput("");
    setSetupBtnState("idle");
    playSubtleThud();
  };

  const handleConfirmPendingCreds = async () => {
    if (!pendingCreds) return;
    setSetupError(null);

    if (!savedConfirmed) {
      setSetupError("Confirm that you saved your credentials before continuing.");
      playSubtleThud();
      return;
    }

    const trimmed = verifyInput.trim();
    const matchesPassphrase = Boolean(
      pendingCreds.passphrase &&
        normalizePassphrase(trimmed) === normalizePassphrase(pendingCreds.passphrase)
    );
    const parsedInputKey = parseRecoveryKey(trimmed);
    const parsedExpectedKey = pendingCreds.recoveryKey
      ? parseRecoveryKey(pendingCreds.recoveryKey)
      : null;
    const matchesRecovery = Boolean(
      parsedInputKey &&
        parsedExpectedKey &&
        parsedInputKey.length === parsedExpectedKey.length &&
        parsedInputKey.every((b, i) => b === parsedExpectedKey[i])
    );
    if (parsedInputKey) zeroBytes(parsedInputKey);
    if (parsedExpectedKey) zeroBytes(parsedExpectedKey);

    if (!matchesPassphrase && !matchesRecovery) {
      setSetupError(
        pendingCreds.purpose === "rotate-recovery"
          ? "Paste your new W1-... Recovery Key to confirm you saved it."
          : pendingCreds.purpose === "rotate-passphrase"
            ? "Type your new 5-word passphrase (separated by spaces) to confirm you saved it."
            : "Enter either your 5-word passphrase or your W1-... Recovery Key to verify you saved a copy."
      );
      playSubtleThud();
      return;
    }

    setSetupBtnState("busy");
    try {
      if (pendingCreds.purpose === "setup") {
        if (!pendingCreds.dek) {
          throw new Error("Generated vault key is missing. Restart setup.");
        }
        await persistVaultDek(pendingCreds.dek);
        zeroBytes(pendingCreds.dek);
        const nextPolicy = updateEncryptionPolicy(
          uid,
          { vaultEnabled: true },
          { vaultEnvelope: pendingCreds.envelope }
        );
        setPolicy(nextPolicy);
        setVaultEnvelope(pendingCreds.envelope);
        setIsUnlocked(true);
        if (driveLinked) {
          try {
            await reuploadDriveStateNow({ throwOnError: true });
          } catch (syncErr) {
            console.warn("[SecuritySection] Vault envelope upload failed after setup:", syncErr);
            showToast("[ VAULT ENABLED LOCALLY — DRIVE SYNC PENDING ]");
          }
        }
        showToast("[ VAULT PROTECTION ENABLED ]");
      } else {
        saveStoredVaultEnvelope(uid, pendingCreds.envelope);
        setVaultEnvelope(pendingCreds.envelope);
        let syncOk = true;
        if (driveLinked) {
          try {
            await reuploadDriveStateNow({ throwOnError: true });
          } catch (syncErr) {
            syncOk = false;
            console.warn("[SecuritySection] Rotated vault envelope upload failed:", syncErr);
          }
        }
        showToast(
          syncOk
            ? pendingCreds.purpose === "rotate-passphrase"
              ? "[ PASSPHRASE ROTATED ]"
              : "[ RECOVERY KEY ROTATED ]"
            : "[ ROTATED LOCALLY — DRIVE SYNC FAILED, RETRY SYNC ]"
        );
      }

      playLockLatch();
      setPendingCreds(null);
      setSetupStep(0);
      setSavedConfirmed(false);
      setVerifyInput("");
      setSetupBtnState("idle");
    } catch (err) {
      setSetupBtnState("error");
      setSetupError(err instanceof Error ? err.message : "Failed to save vault settings.");
      playSubtleThud();
    }
  };

  const handleRotationUnlock = async (dek: Uint8Array) => {
    const target = rotateTarget;
    setRotateTarget(null);
    if (!target || !vaultEnvelope) return;

    setSetupError(null);
    setSavedConfirmed(false);
    setVerifyInput("");
    setSetupStep(1);
    setKdfProgress(0.05);

    try {
      if (target === "passphrase") {
        const res = await rotateVaultPassphrase(vaultEnvelope, dek, {
          onProgress: (p) => setKdfProgress(p),
        });
        setPendingCreds({
          envelope: res.envelope,
          passphrase: res.passphrase,
          purpose: "rotate-passphrase",
        });
      } else {
        const res = await rotateVaultRecoveryKey(vaultEnvelope, dek);
        setPendingCreds({
          envelope: res.envelope,
          recoveryKey: res.recoveryKey,
          purpose: "rotate-recovery",
        });
      }
      setSetupStep(2);
    } catch (err) {
      setSetupStep(0);
      setSetupError(err instanceof Error ? err.message : "Credential rotation failed.");
    }
  };

  const handleDisableVault = async () => {
    setSurfaceError(null);
    if (anySurfaceOn) {
      setSurfaceError("Turn off all encryption surface toggles below before disabling Vault Protection.");
      playSubtleThud();
      return;
    }
    try {
      await clearPersistedVaultDek();
      resetEncryptionPolicy(uid, true);
      if (driveLinked) {
        try {
          await reuploadDriveStateNow({ throwOnError: true });
        } catch (syncErr) {
          console.warn("[SecuritySection] Failed to sync disabled vault policy to Drive:", syncErr);
          showToast("[ VAULT DISABLED LOCALLY — DRIVE SYNC PENDING ]");
        }
      }
      setPolicy(getEncryptionPolicy(uid));
      setVaultEnvelope(null);
      setIsUnlocked(false);
      playSubtleThud();
      showToast("[ VAULT PROTECTION DISABLED ]");
    } catch (err) {
      setSurfaceError(err instanceof Error ? err.message : "Failed to disable vault protection.");
    }
  };

  const runSurfaceToggle = async (
    key: keyof Pick<
      EncryptionPolicy,
      | "localDbEncrypted"
      | "localNotesDualLayer"
      | "driveStateEncrypted"
      | "driveNotesEncrypted"
      | "backupEncrypted"
    >,
    nextValue: boolean
  ) => {
    setSurfaceError(null);
    setMigrationText(null);
    setBusyToggle(key);

    try {
      if (key === "localDbEncrypted") {
        setMigrationText(
          nextValue ? "Encrypting local database collections..." : "Decrypting local database collections..."
        );
        const res = await migrateLocalDbEncryption(uid, nextValue);
        updateEncryptionPolicy(uid, { localDbEncrypted: nextValue });
        showToast(
          nextValue
            ? `[ LOCAL DB ENCRYPTED (${res.migratedKeys} STORES) ]`
            : `[ LOCAL DB RESTORED TO STANDARD ]`
        );
      } else if (key === "localNotesDualLayer") {
        setMigrationText(
          nextValue
            ? "Upgrading local Daily Notes to dual-layer v3..."
            : "Downgrading local Daily Notes to AES-256-GCM v2..."
        );
        const res = await migrateLocalNotesEncryption(nextValue);
        if (res.skippedCount > 0) {
          setSurfaceError(
            `${res.skippedCount} unreadable note(s) could not be migrated and were left unchanged.`
          );
          showToast(`[ NOTES MIGRATED (${res.migratedCount}), ${res.skippedCount} SKIPPED ]`);
        } else {
          showToast(
            nextValue
              ? `[ LOCAL NOTES UPGRADED (${res.migratedCount}) ]`
              : `[ LOCAL NOTES SET TO V2 (${res.migratedCount}) ]`
          );
        }
        updateEncryptionPolicy(uid, { localNotesDualLayer: nextValue });
      } else if (key === "driveStateEncrypted") {
        if (!driveLinked) {
          throw new Error("Connect Google Drive first before changing Drive State encryption.");
        }
        const prev = policy.driveStateEncrypted;
        setMigrationText(
          nextValue
            ? "Encrypting and uploading W_state.json to Google Drive..."
            : "Decrypting and re-uploading plain W_state.json to Google Drive..."
        );
        updateEncryptionPolicy(uid, { driveStateEncrypted: nextValue });
        try {
          await reuploadDriveStateNow({
            purgeRevisions: nextValue ? policy.purgePlaintextDriveRevisions : false,
            throwOnError: true,
          });
        } catch (err) {
          updateEncryptionPolicy(uid, { driveStateEncrypted: prev });
          throw err;
        }
        showToast(
          nextValue ? "[ DRIVE STATE ENCRYPTED ]" : "[ DRIVE STATE SET TO PLAIN JSON ]"
        );
      } else if (key === "driveNotesEncrypted") {
        if (!driveLinked) {
          throw new Error("Connect Google Drive first before changing Drive Notes encryption.");
        }
        setMigrationText(
          nextValue
            ? "Encrypting Daily Notes for Google Drive..."
            : "Re-uploading readable Markdown Daily Notes to Google Drive..."
        );
        const result = await reuploadAllNotesForDriveMode({
          encrypt: nextValue,
          purgeRevisions: nextValue ? policy.purgePlaintextDriveRevisions : false,
          onProgress: (done, total) => {
            setMigrationText(
              `${nextValue ? "Encrypting" : "Decrypting"} Drive notes: ${done} / ${total}`
            );
          },
        });
        if (result.failed > 0) {
          throw new Error(
            `${result.failed} note(s) failed to upload (${result.uploaded} succeeded). Policy unchanged — check connection and retry.`
          );
        }
        updateEncryptionPolicy(uid, { driveNotesEncrypted: nextValue });
        if (driveLinked) {
          await reuploadDriveStateNow({ throwOnError: true }).catch((syncErr) => {
            console.warn("[SecuritySection] Policy metadata sync after Drive notes toggle failed:", syncErr);
            showToast("[ DRIVE NOTES MIGRATED — STATE SYNC PENDING ]");
          });
        }
        showToast(
          nextValue
            ? `[ DRIVE NOTES ENCRYPTED (${result.uploaded}) ]`
            : `[ DRIVE NOTES SET TO MARKDOWN (${result.uploaded}) ]`
        );
      } else if (key === "backupEncrypted") {
        updateEncryptionPolicy(uid, { backupEncrypted: nextValue });
        showToast(
          nextValue ? "[ BACKUPS SET TO ENCRYPTED ]" : "[ BACKUPS SET TO PLAIN JSON ]"
        );
      }
      playMechanicalClick();
    } catch (err) {
      playSubtleThud();
      setSurfaceError(
        err instanceof Error ? err.message : "Migration failed. Existing data was preserved safely."
      );
    } finally {
      setBusyToggle(null);
      setMigrationText(null);
    }
  };

  const disabledReason = !policy.vaultEnabled
    ? "Enable Vault Protection above first so your data is always recoverable."
    : !isUnlocked
      ? "Unlock your Vault on this device before toggling encryption."
      : undefined;

  const passphraseWords = pendingCreds?.passphrase ? pendingCreds.passphrase.split(" ") : [];

  return (
    <>
      {/* Card 1: Master Vault Protection */}
      <div className="settings-section" id="settings-security-vault">
        <h2 className="settings-section__header t-label">[ VAULT PROTECTION ]</h2>
        <div
          className="settings-section__content security-card"
          {...spotlightVault}
        >
          <div className="security-status-row">
            <div className="security-status-row__info">
              {policy.vaultEnabled ? (
                <ShieldCheck size={18} className="security-icon--accent" aria-hidden="true" />
              ) : (
                <ShieldAlert size={18} className="security-icon--muted" aria-hidden="true" />
              )}
              <div>
                <div className="security-badge-line">
                  <span className="t-body">Zero-Knowledge Dual-Layer Vault</span>
                  <span
                    className={`security-badge t-label ${
                      policy.vaultEnabled ? "security-badge--on" : ""
                    }`}
                  >
                    {policy.vaultEnabled
                      ? isUnlocked
                        ? "[ ACTIVE • UNLOCKED ]"
                        : "[ ACTIVE • LOCKED ]"
                      : "[ STANDARD ]"}
                  </span>
                </div>
                <p className="t-meta prose-measure" style={{ marginTop: 4 }}>
                  {policy.vaultEnabled
                    ? "AES-256-GCM + XChaCha20-Poly1305 cascade with Argon2id (64 MiB). This device stays signed in automatically; new devices unlock with either your 5-word passphrase or Recovery Key."
                    : "Optional upgrade. Your current logins and device keep working unchanged. Turn this on to generate a 5-word passphrase and 256-bit Recovery Key, then choose exactly what to encrypt."}
                </p>
              </div>
            </div>
          </div>

          {/* Setup / Rotation Stepper */}
          <AnimatePresence mode="wait" initial={false}>
            {setupStep === 0 && !policy.vaultEnabled && (
              <motion.div
                key="vault-cta"
                className="security-actions-row"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={SPRING_TACTILE}
              >
                <ProgressActionButton
                  className="btn-action btn-action--primary"
                  state={setupBtnState}
                  busyLabel="GENERATING..."
                  errorLabel="RETRY SETUP"
                  onClick={handleStartVaultSetup}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  <span>[ ENABLE VAULT PROTECTION ]</span>
                </ProgressActionButton>
              </motion.div>
            )}

            {setupStep === 1 && (
              <motion.div
                key="vault-generating"
                className="security-wizard"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={SPRING_MODAL}
              >
                <span className="t-label security-step-label">STEP 1 OF 3 — GENERATING KEYS</span>
                <div className="security-progress-track">
                  <div
                    className="security-progress-fill"
                    style={{ transform: `scaleX(${Math.max(0.06, Math.min(1, kdfProgress))})` }}
                  />
                </div>
                <span className="t-data security-hint-accent">
                  Running Argon2id (64 MiB): {Math.round(kdfProgress * 100)}%
                </span>
              </motion.div>
            )}

            {setupStep === 2 && pendingCreds && (
              <motion.div
                key="vault-reveal"
                className="security-wizard"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={SPRING_MODAL}
              >
                <div className="security-step-bar">
                  <span className="t-label security-step-label">
                    STEP 2 OF 3 — SAVE YOUR CREDENTIALS
                  </span>
                  <div className="security-step-rail" aria-hidden="true">
                    <motion.div
                      className="security-step-rail__fill"
                      initial={false}
                      animate={{ scaleX: 2 / 3 }}
                      transition={ELASTIC_PILL_TRANSITION}
                    />
                  </div>
                </div>

                {pendingCreds.passphrase && (
                  <div className="security-cred-block">
                    <div className="security-cred-header">
                      <span className="t-label">[ 5-WORD PASSPHRASE ]</span>
                      <button
                        type="button"
                        className="settings-btn security-mini-btn"
                        onClick={() => handleCopy(pendingCreds.passphrase!, "PASSPHRASE")}
                      >
                        <Copy size={12} />
                        <span>[ COPY ]</span>
                      </button>
                    </div>
                    <div className="security-word-grid">
                      {passphraseWords.map((word, idx) => (
                        <div key={`${word}-${idx}`} className="security-word-chip">
                          <span className="t-data security-word-index">{idx + 1}</span>
                          <span className="t-data security-word-text">{word}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {pendingCreds.recoveryKey && (
                  <div className="security-cred-block">
                    <div className="security-cred-header">
                      <span className="t-label">[ 256-BIT RECOVERY KEY ]</span>
                      <button
                        type="button"
                        className="settings-btn security-mini-btn"
                        onClick={() => handleCopy(pendingCreds.recoveryKey!, "RECOVERY KEY")}
                      >
                        <Copy size={12} />
                        <span>[ COPY ]</span>
                      </button>
                    </div>
                    <code className="security-recovery-box">{pendingCreds.recoveryKey}</code>
                  </div>
                )}

                <p className="t-meta prose-measure security-warning-note">
                  Save these offline (password manager or printed copy). Downloading creates a
                  plaintext .txt file — move it somewhere safe and delete it from Downloads.
                </p>

                <div className="security-wizard-footer">
                  <button
                    type="button"
                    className="btn-action btn-action--secondary"
                    onClick={handleCancelPendingCreds}
                  >
                    CANCEL
                  </button>
                  <button
                    type="button"
                    className="settings-btn"
                    onClick={() => {
                      downloadCredentialsFile(
                        user?.email,
                        pendingCreds.passphrase,
                        pendingCreds.recoveryKey
                      );
                      playMechanicalClick();
                      showToast("[ CREDENTIALS DOWNLOADED ]");
                    }}
                  >
                    <Download size={12} />
                    <span>[ DOWNLOAD .TXT ]</span>
                  </button>
                  <button
                    type="button"
                    className="btn-action btn-action--primary"
                    onClick={() => {
                      playMechanicalClick();
                      setSetupError(null);
                      setSetupStep(3);
                    }}
                  >
                    [ NEXT: VERIFY → ]
                  </button>
                </div>
              </motion.div>
            )}

            {setupStep === 3 && pendingCreds && (
              <motion.div
                key="vault-verify"
                className="security-wizard"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={SPRING_MODAL}
              >
                <div className="security-step-bar">
                  <span className="t-label security-step-label">
                    STEP 3 OF 3 — CONFIRM BACKUP
                  </span>
                  <div className="security-step-rail" aria-hidden="true">
                    <motion.div
                      className="security-step-rail__fill"
                      initial={false}
                      animate={{ scaleX: 1 }}
                      transition={ELASTIC_PILL_TRANSITION}
                    />
                  </div>
                </div>

                <label
                  className={`security-checkbox-row ${
                    savedConfirmed ? "security-checkbox-row--checked" : ""
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={savedConfirmed}
                    onChange={(e) => {
                      setSavedConfirmed(e.target.checked);
                      if (setupError) setSetupError(null);
                    }}
                    className="sr-only"
                  />
                  <span className="security-checkbox-box" aria-hidden="true">
                    {savedConfirmed && <CheckmarkDraw size={13} />}
                  </span>
                  <span className="t-meta security-checkbox-text">
                    I have saved my {pendingCreds.purpose === "rotate-recovery"
                      ? "new Recovery Key"
                      : pendingCreds.purpose === "rotate-passphrase"
                        ? "new 5-word passphrase"
                        : "5-word passphrase and Recovery Key"}{" "}
                    in a safe place.
                  </span>
                </label>

                <div className="security-verify-field">
                  <label htmlFor="security-verify-input" className="t-label">
                    {pendingCreds.purpose === "rotate-recovery"
                      ? "[ PASTE NEW RECOVERY KEY ]"
                      : pendingCreds.purpose === "rotate-passphrase"
                        ? "[ TYPE NEW 5-WORD PASSPHRASE ]"
                        : "[ TYPE PASSPHRASE OR RECOVERY KEY ]"}
                  </label>
                  <input
                    id="security-verify-input"
                    type="text"
                    className="security-input"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={
                      pendingCreds.purpose === "rotate-recovery"
                        ? "W1-XXXX-XXXX-..."
                        : "wordone wordtwo wordthree wordfour wordfive"
                    }
                    value={verifyInput}
                    onChange={(e) => {
                      setVerifyInput(e.target.value);
                      if (setupError) setSetupError(null);
                    }}
                    aria-invalid={setupError ? true : undefined}
                    aria-describedby={setupError ? "security-setup-error" : undefined}
                  />
                </div>

                <div className="security-wizard-footer">
                  <button
                    type="button"
                    className="btn-action btn-action--secondary"
                    onClick={() => setSetupStep(2)}
                    disabled={setupBtnState === "busy"}
                  >
                    [ ← BACK ]
                  </button>
                  <ProgressActionButton
                    className="btn-action btn-action--primary"
                    state={setupBtnState}
                    busyLabel="ACTIVATING..."
                    successLabel="ACTIVE"
                    errorLabel="RETRY"
                    onClick={handleConfirmPendingCreds}
                  >
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>[ ACTIVATE ]</span>
                  </ProgressActionButton>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {setupError && (
            <div id="security-setup-error" role="alert" className="security-inline-error">
              {setupError}
            </div>
          )}

          {/* Active Vault Management */}
          {policy.vaultEnabled && setupStep === 0 && (
            <div className="security-active-controls">
              <div className="security-actions-row">
                {!isUnlocked && vaultEnvelope && (
                  <button
                    type="button"
                    className="btn-action btn-action--primary"
                    onClick={() => setShowUnlockModal(true)}
                  >
                    <Lock size={14} aria-hidden="true" />
                    <span>[ UNLOCK THIS DEVICE ]</span>
                  </button>
                )}
                <button
                  type="button"
                  className="settings-btn"
                  disabled={!vaultEnvelope}
                  onClick={() => setRotateTarget("passphrase")}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>[ ROTATE PASSPHRASE ]</span>
                </button>
                <button
                  type="button"
                  className="settings-btn"
                  disabled={!vaultEnvelope}
                  onClick={() => setRotateTarget("recovery")}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  <span>[ ROTATE RECOVERY KEY ]</span>
                </button>
              </div>

              <div className="security-danger-divider" aria-hidden="true" />
              <div className="security-danger-row">
                <span className="t-meta prose-measure">
                  {anySurfaceOn
                    ? "Disable and decrypt all toggles in Encryption Surfaces below before turning off Vault Protection."
                    : "All data is currently in standard mode. Hold to remove your vault keys from this device."}
                </span>
                <HoldToConfirmButton
                  variant="danger"
                  disabled={anySurfaceOn || Boolean(busyToggle)}
                  holdingLabel="HOLD TO DISABLE VAULT..."
                  onConfirm={handleDisableVault}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>[ DISABLE VAULT ]</span>
                </HoldToConfirmButton>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Card 2: Independent Reversible Encryption Surfaces */}
      <div className="settings-section" id="settings-security-surfaces">
        <h2 className="settings-section__header t-label">[ ENCRYPTION SURFACES ]</h2>
        <div
          className="settings-section__content security-card"
          {...spotlightSurfaces}
        >
          {disabledReason && (
            <div className="security-disabled-note" role="note">
              <Lock size={13} aria-hidden="true" />
              <span>{disabledReason}</span>
            </div>
          )}

          {migrationText && (
            <div className="security-migration-banner" aria-live="polite">
              <RefreshCw size={13} className="security-spin" aria-hidden="true" />
              <span className="t-data">{migrationText}</span>
            </div>
          )}

          {surfaceError && (
            <div role="alert" className="security-inline-error">
              {surfaceError}
            </div>
          )}

          <div className="settings-row">
            <div className="settings-row__label">
              <HardDrive size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body">Local Database (IndexedDB)</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  Encrypts habits, todos, timetable, logs, groups, sticky notes, and undo history
                  at rest. Desktop widget &amp; sticky notes stay working via the secure main-window proxy.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={policy.localDbEncrypted}
              disabled={!canToggleSurfaces}
              ariaLabel="Encrypt Local Database"
              onChange={() => runSurfaceToggle("localDbEncrypted", !policy.localDbEncrypted)}
            />
          </div>

          <div className="settings-row">
            <div className="settings-row__label">
              <FileLock2 size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body">Local Daily Notes — Dual-Layer v3</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  Upgrades local notes from AES-256-GCM (v2) to dual-layer AES-256-GCM +
                  XChaCha20-Poly1305 (v3). Notes are always encrypted locally either way.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={policy.localNotesDualLayer}
              disabled={!canToggleSurfaces}
              ariaLabel="Upgrade Local Daily Notes to Dual-Layer v3"
              onChange={() => runSurfaceToggle("localNotesDualLayer", !policy.localNotesDualLayer)}
            />
          </div>

          <div className="settings-row">
            <div className="settings-row__label">
              <Cloud size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body">Google Drive State (W_state.json)</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  Encrypts habits, todos, timetable, and settings before upload with keyed
                  HMAC-SHA256 verification. Toggle OFF anytime to restore plain JSON on Drive.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={policy.driveStateEncrypted}
              disabled={!canToggleSurfaces || !driveLinked}
              ariaLabel="Encrypt Google Drive State"
              onChange={() => runSurfaceToggle("driveStateEncrypted", !policy.driveStateEncrypted)}
            />
          </div>

          <div className="settings-row">
            <div className="settings-row__label">
              <Cloud size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body">Google Drive Daily Notes</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  Encrypts W_Logbook/*.md files before upload (unreadable in Drive&apos;s web viewer).
                  Toggle OFF before leaving W to convert them back to plain Markdown.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={policy.driveNotesEncrypted}
              disabled={!canToggleSurfaces || !driveLinked}
              ariaLabel="Encrypt Google Drive Daily Notes"
              onChange={() => runSurfaceToggle("driveNotesEncrypted", !policy.driveNotesEncrypted)}
            />
          </div>

          <div className="settings-row">
            <div className="settings-row__label">
              <Archive size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body">Backups &amp; JSON Exports</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  Wraps local backups and JSON exports in a portable encrypted envelope restorable
                  with either your passphrase or Recovery Key. Manual CSV exports stay readable.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={policy.backupEncrypted}
              disabled={!canToggleSurfaces}
              ariaLabel="Encrypt Backups and JSON Exports"
              onChange={() => runSurfaceToggle("backupEncrypted", !policy.backupEncrypted)}
            />
          </div>

          <div className="security-danger-divider" aria-hidden="true" />

          <div className="settings-row">
            <div className="settings-row__label">
              <Trash2 size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body">Purge Old Plaintext Drive Revisions</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                  When enabling Drive encryption, replaces the file ID (uploads new file first,
                  then deletes old file) so previous plaintext revision history is purged.
                </p>
              </div>
            </div>
            <TactileToggle
              checked={policy.purgePlaintextDriveRevisions}
              disabled={!policy.vaultEnabled || Boolean(busyToggle)}
              ariaLabel="Purge Old Plaintext Drive Revisions"
              onChange={() => {
                const next = updateEncryptionPolicy(uid, {
                  purgePlaintextDriveRevisions: !policy.purgePlaintextDriveRevisions,
                });
                setPolicy(next);
                playMechanicalClick();
              }}
            />
          </div>

          {!driveLinked && policy.vaultEnabled && (
            <p className="t-meta security-drive-hint">
              Google Drive toggles are disabled because Google Drive is not linked on this device.
            </p>
          )}
        </div>
      </div>

      {/* Unlock Modal (for locked device or credential rotation verification) */}
      {vaultEnvelope && (
        <VaultUnlockModal
          open={showUnlockModal || rotateTarget !== null}
          vaultEnvelope={vaultEnvelope}
          title={
            rotateTarget === "passphrase"
              ? "[ VERIFY TO ROTATE PASSPHRASE ]"
              : rotateTarget === "recovery"
                ? "[ VERIFY TO ROTATE RECOVERY KEY ]"
                : "[ VAULT LOCKED ]"
          }
          subtitle={
            rotateTarget
              ? "Enter your current 5-word passphrase or Recovery Key to re-wrap this slot safely."
              : "Enter your 5-word passphrase or Recovery Key to unlock your encrypted data on this device."
          }
          onUnlock={async (dek) => {
            if (rotateTarget) {
              await handleRotationUnlock(dek);
              return;
            }
            await persistVaultDek(dek);
            setIsUnlocked(true);
            setShowUnlockModal(false);
            window.dispatchEvent(new CustomEvent("w:vault-unlocked"));
            showToast("[ VAULT UNLOCKED ]");
          }}
          onClose={() => {
            setShowUnlockModal(false);
            setRotateTarget(null);
          }}
        />
      )}
    </>
  );
}
