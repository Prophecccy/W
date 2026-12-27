import { useState, useEffect, useContext, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Copy, KeyRound, RefreshCcw, Sparkles, CheckCircle2, Info, CalendarClock, StickyNote, Repeat } from "lucide-react";
import { Settings } from "../../../shared/types";
import { UserStoreContext } from "../../../shared/stores/userStore";
import { useAuthContext } from "../../auth/context";
import { signInWithGoogle } from "../../auth/services/authService";
import {
  clearGoogleTasksScopeMissing,
  getGoogleTasksLastSync,
  isGoogleTasksScopeMissing,
  syncGoogleTasksInbox,
} from "../../../shared/services/googleTasksInboxService";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { useToast } from "../../../shared/components/Toast/Toast";
import { SPRING_LAYOUT } from "../../../shared/constants/motion";

export const GEMINI_MASTER_PROMPT = [
  'For "W", ALWAYS create a NEW Google Task (default list; never edit old [W] tasks; never prefix normal tasks). No priority. YYYY-MM-DD.',
  "",
  "Prefixes:",
  "- Create: [W:TODO] <title> | [W:HABIT] <title>",
  "- Update: [W:UPDATE:TODO] <title> | [W:UPDATE:HABIT] <title>",
  "- Delete: [W:DELETE:TODO] <title> | [W:DELETE:HABIT] <title>",
  "",
  "Reminders:",
  '- "Remind in X days/on DATE" -> [W:TODO] start=DATE AND deadline=DATE.',
  '- "In X days, due Y days after" -> start=today+X, deadline=today+X+Y.',
  "- Put start: YYYY-MM-DD and deadline: YYYY-MM-DD on separate lines in Notes (+ due=deadline).",
  "",
  "Rules:",
  '- Quick: add now (#5B8DEF, standard, continuing). Custom: ask briefly missing color (any/hex), start/end, days/freq, unit+target, or steps. Skip if "just add it".',
  "- Update: changed fields only (newTitle renames; none clears). Replace: [W:UPDATE:...] or [W:DELETE:...] + [W:TODO].",
  "",
  "Todo (1/line): description, color:#RRGGBB, start, deadline, postDeadline:keep|disappear, type:standard|numbered|goal, target, subtodos:a|b, mode:sequential|random, group.",
  "Habit (1/line): period:daily|weekly|monthly|interval|specific_days, every:<N>, days:mon,wed,fri, frequency:<N>, start, end, duration:continuing|endpoint, type:standard|metric|limiter, unit, target, description, color:#RRGGBB, icon, group.",
  "Reply in 1-2 lines.",
].join("\n");

interface GeminiSectionProps {
  settings?: Settings;
  onUpdate?: (patch: Partial<Settings>) => void;
}

export function GeminiSection({ settings, onUpdate }: GeminiSectionProps = {}) {
  const { showToast } = useToast();
  const { isDriveLinked } = useAuthContext();
  const userStore = useContext(UserStoreContext);
  const activeSettings = settings || userStore?.userDoc?.settings;

  const googleTasksEnabled = Boolean(activeSettings?.googleTasksInboxEnabled);
  const [gTasksScopeMissing, setGTasksScopeMissing] = useState<boolean>(() => isGoogleTasksScopeMissing());
  const [gTasksLastSync, setGTasksLastSync] = useState<number | null>(() => getGoogleTasksLastSync());
  const [gTasksAuthState, setGTasksAuthState] = useState<ProgressActionState>("idle");
  const [gTasksSyncState, setGTasksSyncState] = useState<ProgressActionState>("idle");
  const [gTasksError, setGTasksError] = useState<string | null>(null);
  const [gTasksPromptCopied, setGTasksPromptCopied] = useState(false);
  const timersRef = useRef<number[]>([]);

  const scheduleTimeout = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  };

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const handleSettingsUpdate = (patch: Partial<Settings>) => {
    if (onUpdate) {
      onUpdate(patch);
    } else if (userStore) {
      userStore.updateSettings(patch);
    }
  };

  useEffect(() => {
    const onScopeMissing = () => setGTasksScopeMissing(true);
    const onSynced = () => {
      setGTasksScopeMissing(isGoogleTasksScopeMissing());
      setGTasksLastSync(getGoogleTasksLastSync());
    };
    const onDriveLinked = () => {
      setGTasksScopeMissing(isGoogleTasksScopeMissing());
      setGTasksLastSync(getGoogleTasksLastSync());
    };
    window.addEventListener("w:gtasks-scope-missing", onScopeMissing);
    window.addEventListener("w:gtasks-synced", onSynced);
    window.addEventListener("w:gdrive-linked", onDriveLinked);
    return () => {
      window.removeEventListener("w:gtasks-scope-missing", onScopeMissing);
      window.removeEventListener("w:gtasks-synced", onSynced);
      window.removeEventListener("w:gdrive-linked", onDriveLinked);
    };
  }, []);

  const handleToggle = () => {
    setGTasksError(null);
    handleSettingsUpdate({ googleTasksInboxEnabled: !googleTasksEnabled });
  };

  const handleAuthorize = async () => {
    setGTasksError(null);
    setGTasksAuthState("busy");
    try {
      // Persist enabled flag immediately before OAuth redirect so Web redirects don't lose unsaved Settings state.
      if (!googleTasksEnabled) {
        if (onUpdate) onUpdate({ googleTasksInboxEnabled: true });
      }
      if (userStore) {
        await userStore.updateSettings({ googleTasksInboxEnabled: true }).catch(() => {});
      }
      await signInWithGoogle({ includeTasks: true });
      clearGoogleTasksScopeMissing();
      setGTasksScopeMissing(false);
      setGTasksAuthState("success");
      showToast("[ GOOGLE TASKS AUTHORIZED ]");
      const res = await syncGoogleTasksInbox({ enabled: true, force: true });
      const total =
        res.importedTodos +
        res.importedHabits +
        res.updatedTodos +
        res.updatedHabits +
        res.deletedTodos +
        res.deletedHabits;
      if (res.status === "ok" && total > 0) {
        showToast(`[ SYNCED ${total} ITEM${total === 1 ? "" : "S"} FROM GEMINI ]`);
      } else if (res.status === "error" && res.errors.length > 0) {
        setGTasksError(res.errors[0]);
      } else if (res.status === "skipped" && res.errors.length > 0) {
        setGTasksError(res.errors[0]);
      }
      scheduleTimeout(() => setGTasksAuthState("idle"), 1500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Authorization failed.";
      setGTasksError(msg);
      setGTasksAuthState("error");
      scheduleTimeout(() => setGTasksAuthState("idle"), 2000);
    }
  };

  const handleSyncNow = async () => {
    setGTasksError(null);
    setGTasksSyncState("busy");
    try {
      const res = await syncGoogleTasksInbox({ enabled: true, force: true });
      if (res.status === "skipped") {
        setGTasksError(res.errors[0] || "Sync was skipped. Try again in a moment.");
        setGTasksSyncState("idle");
        return;
      }
      if (res.status === "scope_missing") {
        setGTasksScopeMissing(true);
        setGTasksError("Google Tasks permission has not been granted yet. Click Authorize Google Tasks above.");
        setGTasksSyncState("error");
        scheduleTimeout(() => setGTasksSyncState("idle"), 1800);
        return;
      }
      if (res.status === "unauthenticated") {
        setGTasksError("Google session expired. Re-link your Google account in the Account tab.");
        setGTasksSyncState("error");
        scheduleTimeout(() => setGTasksSyncState("idle"), 1800);
        return;
      }
      if (res.status === "error") {
        setGTasksError(res.errors[0] || "Failed to sync Google Tasks.");
        setGTasksSyncState("error");
        scheduleTimeout(() => setGTasksSyncState("idle"), 2000);
        return;
      }
      setGTasksLastSync(getGoogleTasksLastSync());
      const total =
        res.importedTodos +
        res.importedHabits +
        res.updatedTodos +
        res.updatedHabits +
        res.deletedTodos +
        res.deletedHabits;
      if (total > 0) {
        showToast(`[ SYNCED ${total} ITEM${total === 1 ? "" : "S"} ]`);
      } else if (res.skippedMalformed > 0) {
        setGTasksError(res.errors[0] || `Skipped ${res.skippedMalformed} malformed [W] task(s).`);
      } else {
        showToast("[ GOOGLE TASKS UP TO DATE ]");
      }
      setGTasksSyncState("success");
      scheduleTimeout(() => setGTasksSyncState("idle"), 1400);
    } catch (err) {
      setGTasksError(err instanceof Error ? err.message : "Failed to sync Google Tasks.");
      setGTasksSyncState("error");
      scheduleTimeout(() => setGTasksSyncState("idle"), 2000);
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(GEMINI_MASTER_PROMPT);
      setGTasksPromptCopied(true);
      showToast("[ GEMINI MASTER PROMPT COPIED ]");
      scheduleTimeout(() => setGTasksPromptCopied(false), 1800);
    } catch {
      setGTasksError("Clipboard access failed. Select and copy the prompt text manually.");
    }
  };

  return (
    <>
      <div className="settings-section" id="settings-gemini">
        <h2 className="settings-section__header t-label">[ GEMINI ]</h2>
        <div className="settings-section__content">
          <p className="t-meta prose-measure" style={{ color: "var(--text-secondary)", fontSize: "12px", lineHeight: 1.6 }}>
            Connect consumer Gemini directly to W with zero API keys. When enabled, W automatically listens to your default Google Tasks list during sync, converts any task starting with <code>[W]</code>, <code>[W:TODO]</code>, or <code>[W:HABIT]</code> into a native W protocol, and removes it from Google Tasks so your list stays clean. Regular Google Tasks are never touched.
          </p>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 10,
              marginTop: 4,
            }}
          >
            <div
              style={{
                padding: "10px 12px",
                borderRadius: "6px",
                background: "rgba(255, 255, 255, 0.02)",
                border: "1px solid rgba(255, 255, 255, 0.07)",
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <StickyNote size={14} style={{ color: "var(--accent)", flexShrink: 0, marginTop: 2 }} />
              <div>
                <div className="t-meta" style={{ fontSize: "10px", letterSpacing: "0.8px", color: "var(--text-primary)" }}>
                  [ TODOS &amp; STICKY NOTES ]
                </div>
                <p className="t-meta" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: 2 }}>
                  Auto-pops on desktop Sticky Notes with custom color, start date, deadline, and sub-todos.
                </p>
              </div>
            </div>

            <div
              style={{
                padding: "10px 12px",
                borderRadius: "6px",
                background: "rgba(255, 255, 255, 0.02)",
                border: "1px solid rgba(255, 255, 255, 0.07)",
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <Repeat size={14} style={{ color: "var(--accent)", flexShrink: 0, marginTop: 2 }} />
              <div>
                <div className="t-meta" style={{ fontSize: "10px", letterSpacing: "0.8px", color: "var(--text-primary)" }}>
                  [ HABITS &amp; WIDGET ]
                </div>
                <p className="t-meta" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: 2 }}>
                  Daily, weekly, monthly, interval, or specific-day habits appear in your desktop Widget whenever scheduled.
                </p>
              </div>
            </div>

            <div
              style={{
                padding: "10px 12px",
                borderRadius: "6px",
                background: "rgba(255, 255, 255, 0.02)",
                border: "1px solid rgba(255, 255, 255, 0.07)",
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <CalendarClock size={14} style={{ color: "var(--accent)", flexShrink: 0, marginTop: 2 }} />
              <div>
                <div className="t-meta" style={{ fontSize: "10px", letterSpacing: "0.8px", color: "var(--text-primary)" }}>
                  [ DELETE ON IMPORT ]
                </div>
                <p className="t-meta" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: 2 }}>
                  Imported [W] items are deleted from Google Tasks right after saving locally. Malformed items stay safe.
                </p>
              </div>
            </div>
          </div>

          <hr className="settings-divider" />

          <div className="settings-row">
            <div className="settings-row__label">
              <Sparkles
                size={15}
                strokeWidth={1.6}
                style={{ marginTop: 2, flexShrink: 0, color: googleTasksEnabled ? "var(--accent)" : "var(--text-secondary)" }}
              />
              <div>
                <span className="t-body">Enable Gemini Integration</span>
                <p className="t-meta prose-measure" style={{ marginTop: 2, color: "var(--text-muted)" }}>
                  {googleTasksEnabled
                    ? "Active — W checks Google Tasks automatically every ~30s during sync and on window focus."
                    : "Off — W will not poll Google Tasks or ask for Tasks permissions."}
                </p>
              </div>
            </div>
            <TactileToggle
              checked={googleTasksEnabled}
              onChange={handleToggle}
              ariaLabel="Enable Gemini integration via Google Tasks"
            />
          </div>

          <AnimatePresence initial={false}>
            {googleTasksEnabled && (
              <motion.div
                key="gemini-live-controls"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={SPRING_LAYOUT}
                style={{ overflow: "hidden" }}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 12, borderTop: "1px solid rgba(255, 255, 255, 0.06)" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <span
                        className="t-meta"
                        style={{
                          fontSize: "11px",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          color: !isDriveLinked
                            ? "var(--strike-red)"
                            : gTasksScopeMissing
                              ? "var(--accent)"
                              : "#4ade80",
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        {isDriveLinked && !gTasksScopeMissing && <CheckCircle2 size={12} />}
                        {!isDriveLinked
                          ? "[ STATUS: LINK GOOGLE ACCOUNT FIRST ]"
                          : gTasksScopeMissing
                            ? "[ STATUS: AUTHORIZATION REQUIRED ]"
                            : "[ STATUS: CONNECTED ]"}
                      </span>
                      {gTasksLastSync && (
                        <span className="t-meta" style={{ fontSize: "11px", color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                          LAST SYNC {new Date(gTasksLastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {isDriveLinked && (
                        <ProgressActionButton
                          className="settings-btn"
                          state={gTasksAuthState}
                          busyLabel="[ AUTHORIZING... ]"
                          successLabel="[ AUTHORIZED ]"
                          errorLabel="[ RETRY AUTH ]"
                          onClick={handleAuthorize}
                          title="Grant optional Google Tasks permission without widening Drive access"
                        >
                          <KeyRound size={12} />
                          <span>{gTasksScopeMissing ? "[ AUTHORIZE GOOGLE TASKS ]" : "[ RE-AUTHORIZE ]"}</span>
                        </ProgressActionButton>
                      )}
                      <ProgressActionButton
                        className="settings-btn"
                        state={gTasksSyncState}
                        busyLabel="[ SYNCING... ]"
                        successLabel="[ DONE ]"
                        errorLabel="[ RETRY ]"
                        disabled={!isDriveLinked || gTasksScopeMissing}
                        onClick={handleSyncNow}
                        title={
                          !isDriveLinked
                            ? "Sign in with Google in the Account tab first."
                            : gTasksScopeMissing
                              ? "Click Authorize Google Tasks first to grant Tasks permission."
                              : "Check Google Tasks immediately for [W] items."
                        }
                      >
                        <RefreshCcw size={12} />
                        <span>[ SYNC NOW ]</span>
                      </ProgressActionButton>
                    </div>
                  </div>

                  {!isDriveLinked && (
                    <p className="t-meta prose-measure" style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      Sync Now is disabled until you sign in with Google in the Account tab.
                    </p>
                  )}

                  {gTasksScopeMissing && isDriveLinked && (
                    <div
                      className="t-meta prose-measure"
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        fontSize: "11px",
                        color: "var(--text-secondary)",
                        padding: "8px 10px",
                        borderRadius: "4px",
                        background: "rgba(var(--accent-rgb), 0.08)",
                        border: "1px solid rgba(var(--accent-rgb), 0.25)",
                      }}
                    >
                      <Info size={13} style={{ flexShrink: 0, marginTop: 1, color: "var(--accent)" }} />
                      <span>
                        W keeps default sign-in limited to Drive files. Click [ AUTHORIZE GOOGLE TASKS ] once to grant the optional Tasks scope (and ensure Google Tasks API is enabled in Google Cloud Console).
                      </span>
                    </div>
                  )}

                  {gTasksError && (
                    <div role="alert" className="t-meta prose-measure" style={{ fontSize: "11px", color: "var(--strike-red)" }}>
                      [ ERROR: {gTasksError} ]
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <div className="settings-section" id="settings-gemini-prompt">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 4 }}>
          <h2 className="settings-section__header t-label" style={{ margin: 0 }}>[ MASTER SAVED PROMPT ]</h2>
          <button
            type="button"
            className="settings-btn"
            onClick={handleCopyPrompt}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              borderColor: gTasksPromptCopied ? "var(--accent)" : undefined,
              color: gTasksPromptCopied ? "var(--accent)" : undefined,
            }}
          >
            {gTasksPromptCopied ? <CheckmarkDraw size={12} color="var(--accent)" /> : <Copy size={12} />}
            <span>{gTasksPromptCopied ? "[ COPIED ]" : "[ COPY MASTER PROMPT ]"}</span>
          </button>
        </div>

        <div className="settings-section__content">
          <label htmlFor="gemini-master-prompt" className="t-meta prose-measure" style={{ color: "var(--text-secondary)", fontSize: "11px" }}>
            Paste this once into Gemini → Settings → Saved Info (or a Gem). Gemini handles quick one-liners immediately with safe W defaults and asks smart follow-ups for custom colors (any color, not just presets), start/deadline/end dates, steps, or targets.
          </label>
          <textarea
            id="gemini-master-prompt"
            readOnly
            value={GEMINI_MASTER_PROMPT}
            rows={15}
            aria-label="Master saved prompt for Gemini integration with W"
            style={{
              width: "100%",
              boxSizing: "border-box",
              background: "rgba(255, 255, 255, 0.02)",
              border: "1px solid rgba(255, 255, 255, 0.08)",
              borderRadius: "6px",
              padding: "12px 14px",
              color: "var(--text-secondary)",
              fontFamily: "var(--font-mono, 'Departure Mono', monospace)",
              fontSize: "11px",
              lineHeight: 1.55,
              resize: "vertical",
            }}
          />
          <p className="t-meta prose-measure" style={{ fontSize: "11px", color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
            {GEMINI_MASTER_PROMPT.length} / 1,500 chars (sized to fit a single Gemini instruction card). Remember to delete any older W instruction card first, and click SAVE CHANGES after toggling Gemini ON or OFF.
          </p>
        </div>
      </div>
    </>
  );
}
