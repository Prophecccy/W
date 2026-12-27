import { useState, useEffect, useContext, useRef, type ChangeEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  BackupUnlockRequiredError,
  createBackup,
  getLastBackupDate,
  isEncryptedBackupEnvelope,
  restoreBackup,
} from "../services/backupService";
import { VaultUnlockModal } from "../../auth/components/VaultUnlockModal";
import type { VaultEnvelopeV1 } from "../../../shared/utils/vaultCrypto";
import { exportJSON, exportCSV } from "../services/exportService";
import { useToast } from "../../../shared/components/Toast/Toast";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { ELASTIC_PILL_TRANSITION, SPRING_LAYOUT, SPRING_MODAL } from "../../../shared/constants/motion";
import { Download, Database, FileJson, FileSpreadsheet, Trash2, RefreshCcw, Upload, Mic, Cpu, Sparkles, Lock, AlertTriangle } from "lucide-react";
import { resetUserData, deleteUserAccountAndData } from "../../auth/services/userService";
import { useAuthContext } from "../../auth/context";
import { signOut } from "../../auth/services/authService";
import { Settings, LocalWhisperModelTier } from "../../../shared/types";
import { testGroqApiKey } from "../../habits/services/groqTranscription";
import { LOCAL_WHISPER_MODELS } from "../../habits/services/whisperLocal";
import { UserStoreContext } from "../../../shared/stores/userStore";
import { getGroqKeyStatus, saveLocalGroqKey, type GroqKeyStatus } from "../../../shared/utils/localSecretStorage";

interface DataSectionProps {
  settings?: Settings;
  onUpdate?: (patch: Partial<Settings>) => void;
}

type OpKey = "backup" | "import" | "json" | "csv" | "reset" | "delete";

export function DataSection({ settings, onUpdate }: DataSectionProps = {}) {
  const { showToast } = useToast();
  const { user } = useAuthContext();
  const userStore = useContext(UserStoreContext);
  const activeSettings = settings || userStore?.userDoc?.settings;

  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const [loading, setLoading] = useState<OpKey | null>(null);
  const [opStates, setOpStates] = useState<Record<string, ProgressActionState>>({});
  const [pendingRestore, setPendingRestore] = useState<Record<string, unknown> | null>(null);
  const [pendingRestoreName, setPendingRestoreName] = useState("");
  const [backupUnlockEnvelope, setBackupUnlockEnvelope] = useState<VaultEnvelopeV1 | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stateTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // States for voice settings
  const voiceMode = activeSettings?.voiceTranscriptionMode || "local";
  const localWhisperModel: LocalWhisperModelTier = activeSettings?.localWhisperModel || "base";
  const [groqKeyDraft, setGroqKeyDraft] = useState("");
  const [groqStatus, setGroqStatus] = useState<GroqKeyStatus>({ hasKey: false, maskedHint: "" });
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [keySaveState, setKeySaveState] = useState<ProgressActionState>("idle");
  const [keyTestState, setKeyTestState] = useState<ProgressActionState>("idle");
  const [keyVerified, setKeyVerified] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  const flashOpState = (key: string, next: ProgressActionState, resetMs = 1400) => {
    setOpStates((prev) => ({ ...prev, [key]: next }));
    if (stateTimersRef.current[key]) clearTimeout(stateTimersRef.current[key]);
    if (next === "success" || next === "error") {
      stateTimersRef.current[key] = setTimeout(() => {
        setOpStates((prev) => ({ ...prev, [key]: "idle" }));
      }, resetMs);
    }
  };

  useEffect(() => {
    const timers = stateTimersRef.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const uid = user?.uid || "local_user";

    getGroqKeyStatus(uid).then(async (status) => {
      if (!active) return;
      if (status.hasKey) {
        setGroqStatus(status);
      } else if (activeSettings?.groqApiKey) {
        // Migrate legacy plaintext groqApiKey into write-only local vault and purge from userDoc
        const legacy = activeSettings.groqApiKey;
        const saved = await saveLocalGroqKey(uid, legacy).catch(() => ({ hasKey: false, maskedHint: "" }));
        if (active) setGroqStatus(saved);
        await userStore?.updateSettings({ groqApiKey: "" }).catch(() => {});
        if (onUpdate) onUpdate({ groqApiKey: "" });
        window.dispatchEvent(new CustomEvent("w:groq-key-updated"));
      }
    });
    return () => {
      active = false;
    };
  }, [user?.uid]);

  const handleSettingsUpdate = (patch: Partial<Settings>) => {
    if (onUpdate) {
      onUpdate(patch);
    } else if (userStore) {
      userStore.updateSettings(patch);
    }
  };

  useEffect(() => {
    getLastBackupDate().then(setLastBackup);
  }, []);

  const handleBackup = async () => {
    setActionError(null);
    setLoading("backup");
    flashOpState("backup", "busy");
    try {
      await createBackup();
      showToast("[ BACKUP CREATED ]");
      flashOpState("backup", "success");
      const date = await getLastBackupDate();
      setLastBackup(date);
    } catch (err) {
      flashOpState("backup", "error", 2000);
      setActionError("Backup failed. Check available disk space or Google Drive permissions, then retry.");
      showToast("[ BACKUP FAILED ]");
      console.error(err);
    } finally {
      setLoading(null);
    }
  };

  const handleImportBackup = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setActionError(null);

    try {
      const content = await file.text();
      const parsed = JSON.parse(content);

      if (
        !parsed ||
        typeof parsed !== "object" ||
        (!isEncryptedBackupEnvelope(parsed) && !parsed.habits && !parsed.todos && !parsed.user)
      ) {
        throw new Error("Invalid backup schema — expected habits, todos, user, or an encrypted W backup envelope.");
      }

      setPendingRestore(parsed);
      setPendingRestoreName(file.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid JSON file";
      setActionError(`Restore rejected: ${msg}. Select an unmodified JSON backup exported by W.`);
      showToast("[ IMPORT FAILED: INVALID BACKUP FILE ]");
      flashOpState("import", "error", 2000);
      console.error("Backup import failed:", err);
    }
  };

  const confirmRestoreBackup = async () => {
    if (!pendingRestore) return;
    setActionError(null);
    setLoading("import");
    flashOpState("import", "busy");
    try {
      await restoreBackup(pendingRestore);
      setPendingRestore(null);
      setPendingRestoreName("");
      flashOpState("import", "success");
      showToast("[ BACKUP RESTORED SUCCESSFULLY ]");
      if (stateTimersRef.current["reload"]) clearTimeout(stateTimersRef.current["reload"]);
      stateTimersRef.current["reload"] = setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      if (err instanceof BackupUnlockRequiredError) {
        flashOpState("import", "idle");
        setBackupUnlockEnvelope(err.vaultEnvelope);
        return;
      }
      flashOpState("import", "error", 2000);
      setActionError(
        err instanceof Error
          ? `Restore failed: ${err.message}`
          : "Restore failed while applying backup data. Retry or choose an earlier backup."
      );
      showToast("[ RESTORE FAILED ]");
      console.error("Backup restore failed:", err);
    } finally {
      setLoading(null);
    }
  };

  const handleExportJSON = async () => {
    setActionError(null);
    setLoading("json");
    flashOpState("json", "busy");
    try {
      const success = await exportJSON();
      if (success) {
        flashOpState("json", "success");
        showToast("[ JSON EXPORTED ]");
      } else {
        flashOpState("json", "idle");
      }
    } catch (err) {
      flashOpState("json", "error", 2000);
      setActionError("JSON export failed. Confirm you can write to the target folder and retry.");
      showToast("[ EXPORT FAILED ]");
      console.error(err);
    } finally {
      setLoading(null);
    }
  };

  const handleExportCSV = async () => {
    setActionError(null);
    setLoading("csv");
    flashOpState("csv", "busy");
    try {
      const success = await exportCSV();
      if (success) {
        flashOpState("csv", "success");
        showToast("[ CSV EXPORTED ]");
      } else {
        flashOpState("csv", "idle");
      }
    } catch (err) {
      flashOpState("csv", "error", 2000);
      setActionError("CSV export failed. Close any app locking the file and retry.");
      showToast("[ EXPORT FAILED ]");
      console.error(err);
    } finally {
      setLoading(null);
    }
  };

  const formatBackupDate = (dateStr: string): string => {
    const d = new Date(dateStr + "T12:00:00");
    const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  };

  const handleStartFromScratch = async () => {
    if (!user) return;
    setActionError(null);
    setLoading("reset");
    try {
      await resetUserData(user.uid);
      localStorage.clear();
      try {
        const { clear } = await import("idb-keyval");
        await clear();
      } catch (idbErr) {
        console.warn("Failed to clear IndexedDB wallpapers:", idbErr);
      }
      showToast("[ DATA WIPED - RELOADING ]");
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      console.error(err);
      setActionError("Could not wipe data. Check connection / local storage lock and retry.");
      showToast("[ ERROR WIPING DATA ]");
      setLoading(null);
    }
  };

  const handleDeleteAccount = async () => {
    setActionError(null);
    setLoading("delete");
    try {
      await deleteUserAccountAndData();
      localStorage.clear();
      try {
        const { clear } = await import("idb-keyval");
        await clear();
      } catch (idbErr) {
        console.warn("Failed to clear IndexedDB wallpapers:", idbErr);
      }
      await signOut();
      showToast("[ ACCOUNT DELETED ]");
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      console.error(err);
      setActionError("Account deletion requires a recent login. Sign out and back in under Account, then retry.");
      showToast("[ ERROR DELETING ACCOUNT — REAUTHENTICATE FIRST ]");
      setLoading(null);
    }
  };

  const saveDisabled = isSavingKey || !groqKeyDraft.trim();
  const testDisabled = keyTestState === "busy" || (!groqKeyDraft.trim() && !groqStatus.hasKey);

  return (
    <>
      <div className="settings-section" id="settings-data">
        <h2 className="settings-section__header t-label">[ DATA &amp; VOICE ]</h2>

        <div className="settings-section__content">
          {/* Backup & Restore */}
          <div className="settings-data__group">
            <div className="settings-row">
              <div className="settings-row__label">
                <Database size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
                <div>
                  <span className="t-body">Backup &amp; Restore</span>
                  <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                    {lastBackup
                      ? `LAST: ${formatBackupDate(lastBackup)}`
                      : "NO BACKUPS YET — Create a local snapshot before making major changes."}
                  </p>
                </div>
              </div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <ProgressActionButton
                  className="settings-btn"
                  state={opStates.backup || "idle"}
                  busyLabel="SAVING..."
                  successLabel="BACKED UP"
                  errorLabel="RETRY"
                  onClick={handleBackup}
                  disabled={loading === "backup" || loading === "import"}
                >
                  <Download size={12} strokeWidth={2} />
                  <span>[ BACKUP ]</span>
                </ProgressActionButton>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  onChange={handleImportBackup}
                  style={{ display: "none" }}
                  disabled={loading === "backup" || loading === "import"}
                />
                <ProgressActionButton
                  className="settings-btn"
                  state={opStates.import || "idle"}
                  busyLabel="RESTORING..."
                  successLabel="RESTORED"
                  errorLabel="RETRY"
                  disabled={loading === "backup" || loading === "import"}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={12} strokeWidth={2} />
                  <span>[ RESTORE ]</span>
                </ProgressActionButton>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {pendingRestore && (
                <motion.div
                  key="restore-confirm"
                  role="alertdialog"
                  aria-label="Confirm backup restore"
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={SPRING_MODAL}
                  style={{
                    marginTop: 10,
                    padding: "12px",
                    borderRadius: "6px",
                    border: "1px solid rgba(232, 115, 108, 0.4)",
                    background: "rgba(232, 115, 108, 0.08)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <span className="t-meta prose-measure" style={{ color: "var(--text-primary)", fontSize: "11px" }}>
                    Ready to restore <strong>{pendingRestoreName}</strong>. This overwrites your current local habits, todos, and settings.
                  </span>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <HoldToConfirmButton
                      variant="danger"
                      holdingLabel="HOLD TO RESTORE..."
                      onConfirm={confirmRestoreBackup}
                    >
                      [ HOLD: RESTORE &amp; OVERWRITE ]
                    </HoldToConfirmButton>
                    <button
                      type="button"
                      className="btn-action btn-action--secondary"
                      onClick={() => {
                        setPendingRestore(null);
                        setPendingRestoreName("");
                      }}
                    >
                      CANCEL
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Export */}
          <div className="settings-data__group">
            <div className="settings-data__export-row">
              <ProgressActionButton
                className="settings-btn"
                state={opStates.json || "idle"}
                busyLabel="EXPORTING..."
                successLabel="EXPORTED"
                errorLabel="RETRY"
                onClick={handleExportJSON}
                disabled={loading === "json"}
              >
                <FileJson size={12} strokeWidth={2} />
                <span>[ EXPORT JSON ]</span>
              </ProgressActionButton>

              <ProgressActionButton
                className="settings-btn"
                state={opStates.csv || "idle"}
                busyLabel="EXPORTING..."
                successLabel="EXPORTED"
                errorLabel="RETRY"
                onClick={handleExportCSV}
                disabled={loading === "csv"}
              >
                <FileSpreadsheet size={12} strokeWidth={2} />
                <span>[ EXPORT CSV ]</span>
              </ProgressActionButton>
            </div>
          </div>

      {actionError && (
            <div
              role="alert"
              className="t-meta"
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                color: "var(--strike-red)",
                border: "1px solid rgba(232, 115, 108, 0.4)",
                background: "rgba(232, 115, 108, 0.06)",
                borderRadius: "6px",
                padding: "8px 10px",
              }}
            >
              <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span className="prose-measure">{actionError}</span>
            </div>
          )}

          {/* Speech-to-Text / Voice Dictation */}
          <div className="settings-data__group" style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 14 }}>
            <div className="settings-row" style={{ alignItems: "flex-start" }}>
              <div className="settings-row__label">
                <Mic size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
                <div>
                  <span className="t-body">Daily Note Voice Dictation</span>
                  <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                    Choose between 100% offline on-device transcription or high-speed Groq Whisper.
                  </p>
                </div>
              </div>
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }} role="radiogroup" aria-label="Voice transcription mode">
                {([
                  { id: "local", label: "[ LOCAL (OFFLINE) ]", Icon: Cpu },
                  { id: "groq", label: "[ GROQ CLOUD ]", Icon: Sparkles },
                ] as const).map(({ id, label, Icon }) => {
                  const selected = voiceMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className="settings-btn"
                      style={{
                        position: "relative",
                        overflow: "hidden",
                        borderColor: selected ? "var(--accent)" : "rgba(255, 255, 255, 0.12)",
                        color: selected ? "var(--accent)" : "var(--text-secondary)",
                        backgroundColor: "transparent",
                      }}
                      onClick={() => handleSettingsUpdate({ voiceTranscriptionMode: id })}
                    >
                      {selected && (
                        <motion.span
                          layoutId="data-voice-pill"
                          aria-hidden="true"
                          transition={ELASTIC_PILL_TRANSITION}
                          style={{
                            position: "absolute",
                            inset: 0,
                            background: "rgba(var(--accent-rgb), 0.15)",
                            zIndex: 0,
                          }}
                        />
                      )}
                      <Icon size={12} strokeWidth={1.5} style={{ position: "relative", zIndex: 1 }} />
                      <span style={{ position: "relative", zIndex: 1 }}>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <AnimatePresence mode="wait" initial={false}>
              {voiceMode === "groq" ? (
                <motion.div
                  key="voice-groq"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={SPRING_LAYOUT}
                  style={{ overflow: "hidden" }}
                >
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.05)" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <label htmlFor="data-groq-key" className="t-meta" style={{ color: "var(--text-secondary)" }}>
                          GROQ API KEY (FREE TIER AVAILABLE)
                        </label>
                        <a
                          href="https://console.groq.com/keys"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="t-meta"
                          style={{ color: "var(--accent)", textDecoration: "underline" }}
                        >
                          [ GET FREE KEY ↗ ]
                        </a>
                      </div>
                      {groqStatus.hasKey && (
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            flexWrap: "wrap",
                            padding: "6px 10px",
                            borderRadius: "6px",
                            background: "rgba(var(--accent-rgb), 0.08)",
                            border: "1px solid rgba(var(--accent-rgb), 0.25)",
                          }}
                        >
                          <span className="t-meta" style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text-primary)" }}>
                            {keyVerified ? <CheckmarkDraw size={13} withCircle pulse color="#4ade80" /> : <Lock size={12} />}
                            <span>
                              [ SEALED IN LOCAL VAULT: {groqStatus.maskedHint}
                              {keyVerified ? " · VERIFIED" : ""} ]
                            </span>
                          </span>
                          <HoldToConfirmButton
                            variant="danger"
                            className="settings-btn settings-btn--danger"
                            holdingLabel="HOLD TO CLEAR..."
                            disabled={isSavingKey}
                            onConfirm={async () => {
                              const uid = user?.uid || "local_user";
                              setIsSavingKey(true);
                              setKeyError(null);
                              try {
                                const cleared = await saveLocalGroqKey(uid, "");
                                setGroqStatus(cleared);
                                setGroqKeyDraft("");
                                setKeyVerified(false);
                                window.dispatchEvent(new CustomEvent("w:groq-key-updated"));
                                showToast("[ GROQ KEY REMOVED FROM VAULT ]");
                              } catch {
                                setKeyError("Could not clear key from the local vault. Restart W and retry.");
                                showToast("[ FAILED TO CLEAR KEY ]");
                              } finally {
                                setIsSavingKey(false);
                              }
                            }}
                          >
                            <span>[ CLEAR ]</span>
                          </HoldToConfirmButton>
                        </div>
                      )}
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <input
                          id="data-groq-key"
                          type="password"
                          value={groqKeyDraft}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => {
                            setGroqKeyDraft(e.target.value);
                            setKeyVerified(false);
                            setKeyError(null);
                          }}
                          placeholder={groqStatus.hasKey ? "Paste new key to replace sealed key..." : "gsk_..."}
                          style={{
                            flex: "1 1 200px",
                            fontFamily: "var(--font-mono)",
                            fontSize: "12px",
                            background: "rgba(255, 255, 255, 0.03)",
                            border: "1px solid rgba(255, 255, 255, 0.1)",
                            borderRadius: "6px",
                            padding: "6px 10px",
                            color: "var(--text-primary)",
                          }}
                        />
                        <ProgressActionButton
                          className="settings-btn"
                          state={keySaveState}
                          busyLabel="SEALING..."
                          successLabel="SEALED"
                          errorLabel="RETRY"
                          disabled={saveDisabled}
                          title={saveDisabled ? "Paste a Groq API key above to enable saving" : "Seal key into local DPAPI vault"}
                          onClick={async () => {
                            const uid = user?.uid || "local_user";
                            setIsSavingKey(true);
                            setKeySaveState("busy");
                            setKeyError(null);
                            try {
                              const saved = await saveLocalGroqKey(uid, groqKeyDraft);
                              setGroqStatus(saved);
                              setGroqKeyDraft("");
                              setKeyVerified(false);
                              setKeySaveState("success");
                              window.dispatchEvent(new CustomEvent("w:groq-key-updated"));
                              showToast("[ GROQ KEY SEALED IN VAULT ]");
                              setTimeout(() => setKeySaveState("idle"), 1400);
                            } catch {
                              setKeySaveState("error");
                              setKeyError("Failed to seal key in Windows DPAPI vault. Retry or check OS permissions.");
                              showToast("[ FAILED TO SEAL KEY IN VAULT ]");
                              setTimeout(() => setKeySaveState("idle"), 2000);
                            } finally {
                              setIsSavingKey(false);
                            }
                          }}
                        >
                          <span>[ SAVE ]</span>
                        </ProgressActionButton>
                        <ProgressActionButton
                          className="settings-btn"
                          state={keyTestState}
                          busyLabel="TESTING..."
                          successLabel="VERIFIED"
                          errorLabel="INVALID"
                          disabled={testDisabled}
                          title={testDisabled ? "Save or paste a Groq API key first to test it" : "Verify key against Groq API"}
                          onClick={async () => {
                            setKeyTestState("busy");
                            setKeyError(null);
                            const res = await testGroqApiKey({
                              uid: user?.uid || "local_user",
                              candidateKey: groqKeyDraft.trim() || undefined,
                            });
                            if (res.valid) {
                              setKeyVerified(true);
                              setKeyTestState("success");
                              showToast("[ GROQ API KEY VERIFIED ]");
                              setTimeout(() => setKeyTestState("idle"), 1600);
                            } else {
                              setKeyVerified(false);
                              setKeyTestState("error");
                              setKeyError(
                                `${res.error || "Verification failed"}. Double-check the key starts with gsk_ and your network allows console.groq.com.`
                              );
                              showToast(`[ KEY ERROR: ${res.error || "FAILED"} ]`);
                              setTimeout(() => setKeyTestState("idle"), 2200);
                            }
                          }}
                        >
                          <span>[ TEST KEY ]</span>
                        </ProgressActionButton>
                      </div>
                      {(saveDisabled || testDisabled) && (
                        <p className="t-meta" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                          {!groqKeyDraft.trim() && !groqStatus.hasKey
                            ? "Paste a Groq API key (starting with gsk_) to enable SAVE and TEST KEY."
                            : !groqKeyDraft.trim()
                              ? "SAVE is disabled until you paste a replacement key. Click TEST KEY to re-verify your sealed key."
                              : null}
                        </p>
                      )}
                      {keyError && (
                        <div role="alert" className="t-meta prose-measure" style={{ color: "var(--strike-red)", fontSize: "11px" }}>
                          [ ERROR: {keyError} ]
                        </div>
                      )}
                      <p className="t-meta prose-measure" style={{ color: "var(--text-muted)" }}>
                        Sealed in your local Windows DPAPI vault (write-only). Once saved, the raw key cannot be viewed or exported by the UI, backups, or cloud sync.
                      </p>
                    </div>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="voice-local"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={SPRING_LAYOUT}
                  style={{ overflow: "hidden" }}
                >
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.05)" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <span className="t-meta" style={{ color: "var(--text-secondary)" }}>
                        LOCAL WHISPER MODEL TIER
                      </span>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }} role="radiogroup" aria-label="Local Whisper model tier">
                        {(Object.keys(LOCAL_WHISPER_MODELS) as LocalWhisperModelTier[]).map((tier) => {
                          const meta = LOCAL_WHISPER_MODELS[tier];
                          const isSelected = localWhisperModel === tier;
                          return (
                            <button
                              key={tier}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              className="settings-btn"
                              style={{
                                position: "relative",
                                overflow: "hidden",
                                borderColor: isSelected ? "var(--accent)" : "rgba(255, 255, 255, 0.12)",
                                color: isSelected ? "var(--accent)" : "var(--text-secondary)",
                                backgroundColor: "transparent",
                              }}
                              onClick={() => handleSettingsUpdate({ localWhisperModel: tier })}
                            >
                              {isSelected && (
                                <motion.span
                                  layoutId="data-whisper-pill"
                                  aria-hidden="true"
                                  transition={ELASTIC_PILL_TRANSITION}
                                  style={{
                                    position: "absolute",
                                    inset: 0,
                                    background: "rgba(var(--accent-rgb), 0.15)",
                                    zIndex: 0,
                                  }}
                                />
                              )}
                              <span style={{ position: "relative", zIndex: 1 }}>[ {meta.label} ]</span>
                            </button>
                          );
                        })}
                      </div>
                      <p className="t-meta prose-measure" style={{ color: "var(--text-muted)" }}>
                        [ 100% PRIVATE &amp; OFFLINE ]: {LOCAL_WHISPER_MODELS[localWhisperModel].description} Weights ({LOCAL_WHISPER_MODELS[localWhisperModel].sizeLabel}) are cached locally on first run; audio never leaves your device.
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Danger Zone — separate sibling section card */}
      <div className="settings-section settings-section--danger" id="settings-danger-zone">
        <h2 className="settings-section__header t-label">[ DANGER ZONE ]</h2>
        <div className="settings-section__content">
          <p className="t-meta prose-measure" style={{ color: "var(--text-secondary)", fontSize: "11px" }}>
            Irreversible actions. Hold each button until the bar fills to confirm. Export a JSON backup first if you want a recovery copy.
          </p>

          <div className="settings-row">
            <div className="settings-row__label">
              <RefreshCcw size={14} strokeWidth={1.5} color="var(--strike-red)" style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body" style={{ color: "var(--strike-red)" }}>Start From Scratch</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2, opacity: 0.85 }}>
                  Wipes all habits, todos, logs, and local wallpapers. Keeps your Google account link.
                </p>
              </div>
            </div>
            <HoldToConfirmButton
              variant="danger"
              duration={900}
              holdingLabel="HOLD TO WIPE..."
              disabled={loading === "reset" || loading === "delete" || !user}
              onConfirm={handleStartFromScratch}
            >
              <span>{loading === "reset" ? "WIPING..." : "[ START FROM SCRATCH ]"}</span>
            </HoldToConfirmButton>
          </div>

          <hr className="settings-divider" />

          <div className="settings-row">
            <div className="settings-row__label">
              <Trash2 size={14} strokeWidth={1.5} color="var(--strike-red)" style={{ marginTop: 2, flexShrink: 0 }} />
              <div>
                <span className="t-body" style={{ color: "var(--strike-red)" }}>Delete Account</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2, opacity: 0.85 }}>
                  Permanently removes your account profile, cloud container reference, and all local data.
                </p>
              </div>
            </div>
            <HoldToConfirmButton
              variant="danger"
              duration={1100}
              holdingLabel="HOLD TO DELETE..."
              disabled={loading === "reset" || loading === "delete"}
              onConfirm={handleDeleteAccount}
            >
              <span>{loading === "delete" ? "DELETING..." : "[ DELETE ACCOUNT ]"}</span>
            </HoldToConfirmButton>
          </div>
        </div>
      </div>

      {backupUnlockEnvelope && (
        <VaultUnlockModal
          open={true}
          vaultEnvelope={backupUnlockEnvelope}
          title="[ UNLOCK ENCRYPTED BACKUP ]"
          subtitle="Enter the 5-word passphrase or Recovery Key used to create this backup file."
          onUnlock={async (dek) => {
            if (!pendingRestore) return;
            await restoreBackup(pendingRestore, { dek });
            setBackupUnlockEnvelope(null);
            setPendingRestore(null);
            setPendingRestoreName("");
            flashOpState("import", "success");
            showToast("[ ENCRYPTED BACKUP RESTORED ]");
            if (stateTimersRef.current["reload"]) clearTimeout(stateTimersRef.current["reload"]);
            stateTimersRef.current["reload"] = setTimeout(() => window.location.reload(), 1500);
          }}
          onClose={() => setBackupUnlockEnvelope(null)}
        />
      )}
    </>
  );
}
