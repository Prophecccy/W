import { useState, useEffect, useRef, useContext, ChangeEvent, MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Mic, Square, Loader2, Sparkles, Cpu } from "lucide-react";
import { saveLocalNote, getLocalNoteRecord } from "../../../logs/services/localLogService";
import { useLogicalToday } from "../../../../shared/hooks/useLogicalToday";
import { useToast } from "../../../../shared/components/Toast/Toast";
import { useAuthContext } from "../../../auth/context";
import { UserStoreContext } from "../../../../shared/stores/userStore";
import { GDriveLockout } from "../../../lockdown/components/GDriveLockout";
import { GoogleDriveIcon } from "../../../../shared/components/GoogleDriveIcon/GoogleDriveIcon";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { useSpotlightBorder } from "../../../../shared/hooks/useSpotlightBorder";
import { ICON_BLUR_SWAP_VARIANTS } from "../../../../shared/constants/motion";
import { TranscriptionMode } from "../../services/transcriptionService";
import { useDictationStore } from "../../stores/dictationStore";
import { getGroqKeyStatus } from "../../../../shared/utils/localSecretStorage";
import "./DailyNote.css";

interface DailyNoteProps {
  initialNote: string;
  dailyResetTime?: string;
  date?: string;
}

const MAX_CHARS = 20000;
const DEBOUNCE_MS = 500;

export function formatDailyNoteDateLabel(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
  const [year, month, day] = parts;
  const parsed = new Date(year, month - 1, day);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleString("en-US", { month: "short", day: "numeric" }).toUpperCase();
}

export function DailyNote({ initialNote, dailyResetTime, date }: DailyNoteProps) {
  const { isDriveLinked } = useAuthContext();
  const logicalToday = useLogicalToday(dailyResetTime, !date);
  const today = date || logicalToday;
  const dateLabel = formatDailyNoteDateLabel(today);
  const activeDateRef = useRef(today);

  const [note, setNote] = useState(initialNote);
  const latestNoteRef = useRef(initialNote);
  const hasUnsavedChangesRef = useRef(false);
  const isLoadedRef = useRef(false);
  const isFocusedRef = useRef(false);
  const lastLocalEditTimeRef = useRef(0);
  
  // Keep latestNoteRef in sync
  latestNoteRef.current = note;
  const [isSaving, setIsSaving] = useState(false);
  const [saveConfirmed, setSaveConfirmed] = useState(false);
  const saveConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [syncStatus, setSyncStatus] = useState<"synced" | "pending" | "offline">("synced");
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { showToast } = useToast();
  const navigate = useNavigate();
  const spotlight = useSpotlightBorder<HTMLDivElement>();

  // Voice dictation state
  const { user } = useAuthContext();
  const userStore = useContext(UserStoreContext);
  const preferredVoiceMode: TranscriptionMode = userStore?.userDoc?.settings?.voiceTranscriptionMode || "local";
  const preferredLocalModel = userStore?.userDoc?.settings?.localWhisperModel || "base";
  const [hasGroqKey, setHasGroqKey] = useState(Boolean(userStore?.userDoc?.settings?.groqApiKey));

  useEffect(() => {
    let active = true;
    const uid = user?.uid || "local_user";
    const refreshStatus = () => {
      getGroqKeyStatus(uid)
        .then((status) => {
          if (active) {
            setHasGroqKey(status.hasKey || Boolean(userStore?.userDoc?.settings?.groqApiKey));
          }
        })
        .catch(() => {});
    };
    refreshStatus();
    window.addEventListener("w:groq-key-updated", refreshStatus);
    return () => {
      active = false;
      window.removeEventListener("w:groq-key-updated", refreshStatus);
    };
  }, [user?.uid, userStore?.userDoc?.settings?.groqApiKey]);

  const [activeVoiceMode, setActiveVoiceMode] = useState<TranscriptionMode>(preferredVoiceMode);

  useEffect(() => {
    if (userStore?.userDoc?.settings?.voiceTranscriptionMode) {
      setActiveVoiceMode(userStore.userDoc.settings.voiceTranscriptionMode);
    }
  }, [userStore?.userDoc?.settings?.voiceTranscriptionMode]);

  const {
    isRecording,
    durationSec,
    isTranscribing,
    transcriptionStatus,
    isSupported: isMicSupported,
    startRecording,
    stopAndTranscribe,
    cancelRecording,
    cancelTranscription,
  } = useDictationStore();

  const handleToggleDictation = async () => {
    if (isTranscribing) return;

    if (isRecording) {
      if (hasUnsavedChangesRef.current) {
        if (debounceTimer.current) {
          clearTimeout(debounceTimer.current);
          debounceTimer.current = null;
        }
        await saveNote(latestNoteRef.current);
      }

      await stopAndTranscribe({
        fallbackDate: today,
        mode: activeVoiceMode,
        uid: user?.uid || "local_user",
        localModelTier: preferredLocalModel,
        maxChars: MAX_CHARS,
      });
    } else {
      if (!isMicSupported) {
        showToast("[ MICROPHONE NOT SUPPORTED ]");
        return;
      }
      if (activeVoiceMode === "groq" && !hasGroqKey) {
        showToast("[ CONFIGURE GROQ API KEY IN SETTINGS ]");
        return;
      }
      await startRecording(today);
    }
  };

  const handleToggleVoiceMode = (e: MouseEvent) => {
    e.stopPropagation();
    if (isRecording || isTranscribing) return;
    const nextMode: TranscriptionMode = activeVoiceMode === "local" ? "groq" : "local";
    setActiveVoiceMode(nextMode);
    if (userStore?.updateSettings) {
      userStore.updateSettings({ voiceTranscriptionMode: nextMode }).catch(() => {});
    }
    showToast(`[ DICTATION MODE: ${nextMode.toUpperCase()} ]`);
  };

  // Unified boot & date-rollover loader so initial load and day rollover never race
  useEffect(() => {
    let active = true;
    const isRollover = activeDateRef.current !== today;
    const oldDate = activeDateRef.current;
    activeDateRef.current = today;

    let pendingRolloverContent: string | null = null;
    if (isRollover) {
      isLoadedRef.current = false;
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
      if (hasUnsavedChangesRef.current) {
        pendingRolloverContent = latestNoteRef.current;
        hasUnsavedChangesRef.current = false;
      }
      setNote("");
      latestNoteRef.current = "";
      setIsSaving(false);
    }

    async function loadOrRollover() {
      if (isRollover && pendingRolloverContent !== null) {
        try {
          await saveLocalNote(oldDate, pendingRolloverContent);
        } catch (err) {
          console.error(`Failed to save note for old date ${oldDate} during rollover:`, err);
        }
      }

      try {
        const record = await getLocalNoteRecord(today);
        if (!active) return;
        isLoadedRef.current = true;

        if (record && typeof record.notes === "string" && !hasUnsavedChangesRef.current) {
          setNote(record.notes);
          latestNoteRef.current = record.notes;
        } else if (!isRollover && initialNote && !hasUnsavedChangesRef.current) {
          setNote(initialNote);
          latestNoteRef.current = initialNote;
        }
      } catch (e) {
        if (!active) return;
        if (!isRollover && initialNote && !isLoadedRef.current && !hasUnsavedChangesRef.current) {
          setNote(initialNote);
          latestNoteRef.current = initialNote;
        }
      }
    }

    loadOrRollover();
    return () => { active = false; };
  }, [today]);

  // Sync initial prop only if user has not typed and local record was empty
  useEffect(() => {
    if (!hasUnsavedChangesRef.current && initialNote && initialNote !== latestNoteRef.current && !isLoadedRef.current) {
      setNote(initialNote);
      latestNoteRef.current = initialNote;
    }
  }, [initialNote]);

  // Determine initial sync status from IndexedDB record on boot
  useEffect(() => {
    let active = true;
    async function checkInitialStatus() {
      try {
        const record = await getLocalNoteRecord(today);
        if (!active) return;
        if (record) {
          if (!navigator.onLine && record.sync_pending) {
            setSyncStatus("offline");
          } else if (record.sync_pending) {
            setSyncStatus("pending");
          } else {
            setSyncStatus("synced");
          }
        } else {
          setSyncStatus("synced");
        }
      } catch (err) {
        console.error("Failed to check note sync status:", err);
      }
    }
    checkInitialStatus();
    return () => { active = false; };
  }, [today]);

  // Event-driven state updates to match IndexedDB / background worker
  useEffect(() => {
    const handleSaved = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (customEvent.detail && customEvent.detail.date === today) {
        if (!navigator.onLine && customEvent.detail.sync_pending) {
          setSyncStatus("offline");
        } else {
          setSyncStatus(customEvent.detail.sync_pending ? "pending" : "synced");
        }
      }
    };

    const handleSynced = async (e: Event) => {
      const customEvent = e as CustomEvent;
      const detail = customEvent.detail;
      const syncedDate = typeof detail === "string" ? detail : detail?.date;
      const source = typeof detail === "object" ? detail?.source : undefined;

      try {
        const record = await getLocalNoteRecord(today);
        if (record) {
          if (!navigator.onLine && record.sync_pending) {
            setSyncStatus("offline");
          } else if (record.sync_pending) {
            setSyncStatus("pending");
          } else {
            setSyncStatus("synced");
          }
        }
      } catch (err) {
        console.error("[DailyNote] Failed to check status in handleSynced:", err);
      }

      // If this was an upload triggered by this device, do not reload editor content
      if (source === "upload") return;

      // Only proceed with remote note reload if the event applies to today
      if (syncedDate && syncedDate !== today) return;

      // Guard: Never overwrite if user is focused, has unsaved edits, active debounce, or recently edited
      if (
        isFocusedRef.current ||
        hasUnsavedChangesRef.current ||
        debounceTimer.current !== null ||
        Date.now() - lastLocalEditTimeRef.current < 5000
      ) {
        return;
      }

      try {
        const record = await getLocalNoteRecord(today);
        // If local record has unsynced changes, never overwrite with remote
        if (record?.sync_pending) return;

        if (record && typeof record.notes === "string" && record.notes !== latestNoteRef.current) {
          setNote(record.notes);
          latestNoteRef.current = record.notes;
        }
      } catch (err) {
        console.error("[DailyNote] Failed to refresh synced note:", err);
      }
    };

    const handleOnlineStatus = () => {
      if (!navigator.onLine) {
        setSyncStatus(prev => prev === "pending" ? "offline" : prev);
      } else {
        setSyncStatus(prev => prev === "offline" ? "pending" : prev);
        // Trigger background sync worker instantly on reconnection
        import("../../../../shared/services/googleDriveService")
          .then(m => m.runBackgroundSync())
          .catch(err => console.error("Reconnection sync failed:", err));
      }
    };

    const handleDictationAppended = (e: Event) => {
      const detail = (e as CustomEvent<{ date?: string; notes?: string }>).detail;
      if (detail?.date === today && typeof detail.notes === "string") {
        lastLocalEditTimeRef.current = Date.now();
        hasUnsavedChangesRef.current = false;
        setNote(detail.notes);
        latestNoteRef.current = detail.notes;
      }
    };

    window.addEventListener("w:note-saved", handleSaved);
    window.addEventListener("w:note-synced", handleSynced);
    window.addEventListener("w:dictation-appended", handleDictationAppended);
    window.addEventListener("online", handleOnlineStatus);
    window.addEventListener("offline", handleOnlineStatus);

    return () => {
      window.removeEventListener("w:note-saved", handleSaved);
      window.removeEventListener("w:note-synced", handleSynced);
      window.removeEventListener("w:dictation-appended", handleDictationAppended);
      window.removeEventListener("online", handleOnlineStatus);
      window.removeEventListener("offline", handleOnlineStatus);
    };
  }, [today]);

  // Flush unsaved notes on component unmount to prevent data loss on page navigation
  useEffect(() => {
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
      if (saveConfirmTimerRef.current) {
        clearTimeout(saveConfirmTimerRef.current);
      }
      if (hasUnsavedChangesRef.current) {
        saveLocalNote(activeDateRef.current, latestNoteRef.current).catch(err => {
          console.error("Failed to flush daily note on unmount:", err);
        });
      }
    };
  }, []);

  // Register beforeunload listener to flush unsaved changes before page/window closes
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (hasUnsavedChangesRef.current) {
        saveLocalNote(activeDateRef.current, latestNoteRef.current).catch(err => {
          console.error("Failed to save note on beforeunload:", err);
        });
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    let newVal = e.target.value;
    if (newVal.length > MAX_CHARS) {
      newVal = newVal.slice(0, MAX_CHARS);
      showToast(`[ TEXT TRUNCATED TO ${MAX_CHARS} CHARS ]`);
    }
    
    lastLocalEditTimeRef.current = Date.now();
    setNote(newVal);
    latestNoteRef.current = newVal;
    hasUnsavedChangesRef.current = true;
    setIsSaving(true);

    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
    }

    debounceTimer.current = setTimeout(() => {
      saveNote(newVal);
      debounceTimer.current = null;
    }, DEBOUNCE_MS);
  };

  const saveNote = async (content: string) => {
    try {
      await saveLocalNote(activeDateRef.current, content);
      // Only clear unsaved flag if user hasn't continued typing while async save was in-flight
      if (latestNoteRef.current === content) {
        hasUnsavedChangesRef.current = false;
      }

      setSaveConfirmed(true);
      if (saveConfirmTimerRef.current) clearTimeout(saveConfirmTimerRef.current);
      saveConfirmTimerRef.current = setTimeout(() => setSaveConfirmed(false), 900);

      // Auto-trigger GDrive background sync worker instantly to back up the note
      import("../../../../shared/services/googleDriveService")
        .then((m) => m.runBackgroundSync())
        .catch((err) => console.error("[DailyNote] Instant background sync failed:", err));
    } catch (err) {
      console.error("Failed to save daily note locally:", err);
      showToast("[ ERROR SAVING NOTE LOCALLY ]");
    } finally {
      setIsSaving(false);
    }
  };

  if (!isDriveLinked) {
    return <GDriveLockout mode="card" />;
  }

  const remaining = MAX_CHARS - note.length;

  return (
    <div 
      className="daily-note-container" 
      style={{ position: "relative" }}
      onPointerEnter={spotlight.onPointerEnter}
      onPointerMove={spotlight.onPointerMove}
      onPointerLeave={spotlight.onPointerLeave}
    >
      <div className="daily-note-header">
        <div className="daily-note-header__title-row">
          <span className="t-label daily-note-title">
            [ DAILY NOTE <span className="daily-note-date">· {dateLabel}</span> ]
          </span>
          <button 
            type="button"
            className="daily-note-archive-btn daily-note-archive-btn--mobile t-meta"
            onClick={() => navigate("/logbook")}
          >
            [ LOGBOOK ]
          </button>
        </div>
        <div className="daily-note-meta">
          {/* Voice Dictation Hub */}
          <div className="daily-note-dictation">
            <button
              type="button"
              className={`daily-note-dictate-btn ${isRecording ? "daily-note-dictate-btn--recording" : ""} ${isTranscribing ? "daily-note-dictate-btn--transcribing" : ""}`}
              onClick={handleToggleDictation}
              disabled={isTranscribing}
              aria-label={
                isRecording
                  ? "Stop recording and transcribe note"
                  : isTranscribing
                    ? "Dictation busy transcribing audio"
                    : "Start voice dictation"
              }
              aria-describedby={isTranscribing ? "daily-note-dictation-hint" : undefined}
              title={
                isRecording
                  ? "Click to stop and transcribe"
                  : isTranscribing
                    ? "Wait for transcription to finish or click cancel"
                    : "Click to dictate note"
              }
            >
              <AnimatePresence mode="wait" initial={false}>
                {isRecording ? (
                  <motion.span
                    key="recording"
                    variants={ICON_BLUR_SWAP_VARIANTS}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="daily-note-btn-inner"
                  >
                    <Square size={10} className="pulse-icon" fill="currentColor" aria-hidden="true" />
                    <span className="t-meta" style={{ color: "var(--strike-red)", fontWeight: 700 }}>
                      [ STOP <OdometerNumber value={Math.floor(durationSec / 60)} />:<OdometerNumber value={String(durationSec % 60).padStart(2, "0")} /> ]
                    </span>
                  </motion.span>
                ) : isTranscribing ? (
                  <motion.span
                    key="transcribing"
                    variants={ICON_BLUR_SWAP_VARIANTS}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="daily-note-btn-inner"
                  >
                    <Loader2 size={11} className="spin-icon" aria-hidden="true" />
                    <span className="t-meta" style={{ color: "var(--accent)" }}>
                      [ {transcriptionStatus || "TRANSCRIBING..."} ]
                    </span>
                  </motion.span>
                ) : (
                  <motion.span
                    key="idle"
                    variants={ICON_BLUR_SWAP_VARIANTS}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="daily-note-btn-inner"
                  >
                    <Mic size={11} aria-hidden="true" />
                    <span className="t-meta">[ DICTATE ]</span>
                  </motion.span>
                )}
              </AnimatePresence>
            </button>

            {isTranscribing && (
              <span id="daily-note-dictation-hint" className="sr-only">
                Dictation is paused while audio is being transcribed. Use Cancel to stop.
              </span>
            )}

            {!isRecording && !isTranscribing && (
              <button
                type="button"
                className="daily-note-mode-btn t-meta"
                onClick={handleToggleVoiceMode}
                aria-label={`Switch dictation mode, current mode ${activeVoiceMode}`}
                title={`Click to switch mode (Current: ${activeVoiceMode.toUpperCase()})`}
              >
                <AnimatePresence mode="wait" initial={false}>
                  {activeVoiceMode === "local" ? (
                    <motion.span
                      key="local"
                      variants={ICON_BLUR_SWAP_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      className="daily-note-btn-inner"
                    >
                      <Cpu size={10} aria-hidden="true" /> [ LOCAL ]
                    </motion.span>
                  ) : (
                    <motion.span
                      key="groq"
                      variants={ICON_BLUR_SWAP_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                      className="daily-note-btn-inner"
                      style={{ color: "var(--accent)" }}
                    >
                      <Sparkles size={10} aria-hidden="true" /> [ GROQ ]
                    </motion.span>
                  )}
                </AnimatePresence>
              </button>
            )}

            {(isRecording || isTranscribing) && (
              <button
                type="button"
                className="daily-note-cancel-btn t-meta"
                onClick={isRecording ? cancelRecording : cancelTranscription}
                title={isRecording ? "Cancel recording" : "Cancel transcription"}
                aria-label={isRecording ? "Cancel recording" : "Cancel transcription"}
              >
                [ ✕ ]
              </button>
            )}
          </div>

          <span
            className={`t-meta daily-note-saving ${saveConfirmed ? "daily-note-saving--pulse" : ""}`}
            style={{ color: isSaving ? "var(--text-primary)" : saveConfirmed ? "#4ade80" : "var(--text-muted)" }}
          >
            {isSaving ? "SAVING..." : "SAVED"}
          </span>
          <div className="daily-note-sync" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <GoogleDriveIcon
              size={12}
              style={{
                color: syncStatus === "synced" ? "var(--accent)" : syncStatus === "offline" ? "var(--strike-red)" : "var(--accent)",
                opacity: syncStatus === "synced" ? 0.6 : 1,
              }}
            />
            <span
              className="t-meta"
              style={{
                color: syncStatus === "synced" ? "var(--text-muted)" : syncStatus === "offline" ? "var(--strike-red)" : "var(--accent)",
                opacity: syncStatus === "synced" ? 0.6 : 1,
                fontWeight: syncStatus !== "synced" ? 600 : "normal",
              }}
            >
              {syncStatus === "synced" ? "[ BACKED UP ]" : syncStatus === "offline" ? "[ OFFLINE ]" : "[ SAVED LOCALLY ]"}
            </span>
          </div>
          <span className="t-meta daily-note-count" style={{ color: remaining <= 50 ? "var(--strike-red)" : "var(--text-muted)" }}>
            <span className="sr-only">{note.length} / {MAX_CHARS}</span>
            <span aria-hidden="true" className="daily-note-count__visual">
              <OdometerNumber value={note.length} instant={note.length > 0 && isSaving} /> / {MAX_CHARS}
            </span>
          </span>
          <button 
            type="button"
            className="daily-note-archive-btn daily-note-archive-btn--desktop t-meta"
            onClick={() => navigate("/logbook")}
          >
            [ LOGBOOK ]
          </button>
        </div>
      </div>
      <textarea
        className="daily-note-input t-body"
        aria-label={`Daily note for ${dateLabel}`}
        placeholder="Thoughts on today..."
        value={note}
        onChange={handleChange}
        onFocus={() => {
          isFocusedRef.current = true;
        }}
        onBlur={() => {
          isFocusedRef.current = false;
          if (debounceTimer.current) {
            clearTimeout(debounceTimer.current);
            debounceTimer.current = null;
            saveNote(latestNoteRef.current);
          }
        }}
      />
    </div>
  );
}

