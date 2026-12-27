import { useState, useEffect, useMemo, useRef, type ComponentType } from "react";
import { useLocation } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { useUserStore } from "../../../shared/stores/userStore";
import { Settings, Aesthetics } from "../../../shared/types";
import { AccountSection } from "./AccountSection";
import { AppearanceSection } from "./AppearanceSection";
import { DesktopSection } from "./DesktopSection";
import { ScheduleSection } from "./ScheduleSection";
import { SleepTubeSection } from "./SleepTubeSection";
import { NotificationsSection } from "./NotificationsSection";
import { DataSection } from "./DataSection";
import { SecuritySection } from "./SecuritySection";
import { GeminiSection } from "./GeminiSection";
import { DisciplineSection } from "./DisciplineSection";
import { UndoHistory } from "./UndoHistory/UndoHistory";
import { WallpaperPicker } from "../../wallpaper/components/WallpaperPicker/WallpaperPicker";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { useToast } from "../../../shared/components/Toast/Toast";
import { useScrollMemory } from "../../../shared/hooks/useScrollMemory";
import { ELASTIC_PILL_TRANSITION, SPRING_MODAL, SPRING_TACTILE } from "../../../shared/constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import { Save, RotateCcw, User, Palette, Monitor, Clock, Bell, HardDrive, LogOut, AlertTriangle, ShieldCheck, Sparkles } from "lucide-react";
import { useDeviceContext } from "../../../shared/hooks/useDeviceContext";

import { useAuthContext } from "../../auth/context";

import "./SettingsPage.css";

type TabId = "account" | "appearance" | "desktop" | "sleep-tube" | "schedule" | "discipline" | "notifications" | "gemini" | "security" | "data";

interface TabConfig {
  id: TabId;
  label: string;
  shortLabel: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}

const TABS: TabConfig[] = [
  { id: "account", label: "ACCOUNT", shortLabel: "ACCOUNT", icon: User },
  { id: "appearance", label: "APPEARANCE", shortLabel: "THEME", icon: Palette },
  { id: "desktop", label: "DESKTOP", shortLabel: "DESK", icon: Monitor },
  { id: "sleep-tube", label: "SLEEP TUBE", shortLabel: "TUBE", icon: Clock },
  { id: "schedule", label: "SCHEDULE & TIME", shortLabel: "TIME", icon: Clock },
  { id: "discipline", label: "DISCIPLINE", shortLabel: "STRIKES", icon: AlertTriangle },
  { id: "notifications", label: "NOTIFICATIONS", shortLabel: "NOTIF", icon: Bell },
  { id: "gemini", label: "GEMINI", shortLabel: "GEMINI", icon: Sparkles },
  { id: "security", label: "SECURITY", shortLabel: "VAULT", icon: ShieldCheck },
  { id: "data", label: "DATA & SYSTEM", shortLabel: "DATA", icon: HardDrive }
];

const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  weekStartsOn: 1,
  dailyResetTime: "04:00",
  weeklyResetDay: 1,
  notifications: true,
  eveningNudge: true,
  strikeWarnings: true,
  lockoutAlert: true,
  weeklySummary: true,
  completionSound: true,
  predictiveWarnings: true,
  lowGraphicsMode: false,
  wakeUpTime: "07:00",
  bedTime: "23:00",
  emptyTubeText: "DEPLETED",
  strikeSystemEnabled: true,
  voiceTranscriptionMode: "local",
  localWhisperModel: "base",
  groqApiKey: "",
  googleTasksInboxEnabled: false,
};

const DEFAULT_AESTHETICS: Aesthetics = {
  widget: { dimIntensity: 0.6, accentColor: "#5B8DEF" },
  mobile: { dimIntensity: 0.6, accentColor: "#5B8DEF" },
  desktop: { dimIntensity: 0.6, accentColor: "#5B8DEF" },
};

export function SettingsPage() {
  const { userDoc, loading } = useUserStore();
  const { signOut } = useAuthContext();
  const { isMobile } = useDeviceContext();
  const { showToast } = useToast();
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<TabId>("account");
  const [draftSettings, setDraftSettings] = useState<Settings | null>(null);
  const [draftAesthetics, setDraftAesthetics] = useState<Aesthetics | null>(null);
  const [saveState, setSaveState] = useState<ProgressActionState>("idle");
  const [pendingTab, setPendingTab] = useState<TabId | null>(null);
  const [confirmingSignOut, setConfirmingSignOut] = useState(false);
  const saveResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollMem = useScrollMemory<HTMLDivElement>(`settings:${activeTab}`);

  const visibleTabs = useMemo(() => {
    if (isMobile) {
      return TABS.filter((t) => t.id !== "desktop");
    }
    return TABS;
  }, [isMobile]);

  // Synchronize activeTab with URL tab query parameter if present
  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const tabParam = searchParams.get("tab") as TabId;
    if (tabParam && ["account", "appearance", "desktop", "sleep-tube", "schedule", "discipline", "notifications", "gemini", "security", "data"].includes(tabParam)) {
      if (isMobile && tabParam === "desktop") {
        setActiveTab("account");
      } else {
        setActiveTab(tabParam);
      }
    }
  }, [location.search, isMobile]);

  // Fallback to account tab if on desktop tab while in mobile mode
  useEffect(() => {
    if (isMobile && activeTab === "desktop") {
      setActiveTab("account");
    }
  }, [isMobile, activeTab]);

  const lastBaseSettings = useRef<Settings | null>(null);
  const lastBaseAesthetics = useRef<Aesthetics | null>(null);
  const draftSettingsRef = useRef<Settings | null>(null);
  const draftAestheticsRef = useRef<Aesthetics | null>(null);
  draftSettingsRef.current = draftSettings;
  draftAestheticsRef.current = draftAesthetics;



  // Construct fully populated fallback states
  const baseSettings = useMemo(() => {
    if (!userDoc) return null;
    return { ...DEFAULT_SETTINGS, ...userDoc.settings };
  }, [userDoc]);

  const baseAesthetics = useMemo(() => {
    if (!userDoc) return null;
    return {
      widget: { ...DEFAULT_AESTHETICS.widget, ...userDoc.aesthetics?.widget },
      mobile: { ...DEFAULT_AESTHETICS.mobile, ...userDoc.aesthetics?.mobile },
      desktop: { ...DEFAULT_AESTHETICS.desktop, ...userDoc.aesthetics?.desktop },
    };
  }, [userDoc]);

  // Initialize or update draft settings when base state changes and user has not modified them
  useEffect(() => {
    if (baseSettings && baseAesthetics) {
      const isFirstLoad = !lastBaseSettings.current;
      
      if (isFirstLoad) {
        setDraftSettings(JSON.parse(JSON.stringify(baseSettings)));
        setDraftAesthetics(JSON.parse(JSON.stringify(baseAesthetics)));
      } else {
        const baseSettingsChanged = JSON.stringify(baseSettings) !== JSON.stringify(lastBaseSettings.current);
        const baseAestheticsChanged = JSON.stringify(baseAesthetics) !== JSON.stringify(lastBaseAesthetics.current);
        
        const settingsClean =
          JSON.stringify(draftSettingsRef.current) === JSON.stringify(lastBaseSettings.current);
        const aestheticsClean =
          JSON.stringify(draftAestheticsRef.current) === JSON.stringify(lastBaseAesthetics.current);

        if (baseSettingsChanged && settingsClean) {
          setDraftSettings(JSON.parse(JSON.stringify(baseSettings)));
        }
        if (baseAestheticsChanged && aestheticsClean) {
          setDraftAesthetics(JSON.parse(JSON.stringify(baseAesthetics)));
        }
      }

      lastBaseSettings.current = baseSettings;
      lastBaseAesthetics.current = baseAesthetics;
    }
  }, [baseSettings, baseAesthetics]);

  // Check for unsaved changes
  const isDirty = useMemo(() => {
    if (!baseSettings || !baseAesthetics || !draftSettings || !draftAesthetics) return false;
    const settingsChanged = JSON.stringify(baseSettings) !== JSON.stringify(draftSettings);
    const aestheticsChanged = JSON.stringify(baseAesthetics) !== JSON.stringify(draftAesthetics);
    return settingsChanged || aestheticsChanged;
  }, [baseSettings, baseAesthetics, draftSettings, draftAesthetics]);

  // Revert previews strictly on unmount (not on every baseSettings/baseAesthetics snapshot tick)
  const revertPreviewToSaved = (savedSettings: Settings, savedAesthetics: Aesthetics) => {
    const savedColor = savedAesthetics.desktop.accentColor;
    document.documentElement.style.setProperty("--accent", savedColor);
    const clean = savedColor.replace("#", "").trim();
    const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
    if (/^[0-9a-fA-F]{6}$/.test(full)) {
      const rgb = `${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)}`;
      document.documentElement.style.setProperty("--accent-rgb", rgb);
    }
    document.documentElement.style.setProperty(
      "--app-wallpaper-dim",
      String(savedAesthetics.desktop.dimIntensity ?? 0.2)
    );
    document.documentElement.style.setProperty(
      "--app-wallpaper-blur",
      `${savedAesthetics.desktop.blurIntensity ?? 0}px`
    );

    if (savedSettings.lowGraphicsMode) {
      document.body.classList.add("low-graphics");
    } else {
      document.body.classList.remove("low-graphics");
    }

    try {
      import("@tauri-apps/api/event").then(({ emit }) => {
        emit("color-preview", savedColor).catch(() => {});
      }).catch(() => {});
    } catch {}

    try {
      const channel = new BroadcastChannel("w_channel");
      channel.postMessage({ type: "CLEAR_AESTHETICS_PREVIEW" });
      channel.close();
    } catch {}
  };

  useEffect(() => {
    return () => {
      if (lastBaseSettings.current && lastBaseAesthetics.current) {
        revertPreviewToSaved(lastBaseSettings.current, lastBaseAesthetics.current);
      } else {
        try {
          const channel = new BroadcastChannel("w_channel");
          channel.postMessage({ type: "CLEAR_AESTHETICS_PREVIEW" });
          channel.close();
        } catch {}
      }
    };
  }, []);

  // Prevent accidental unload if changes are unsaved
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "You have unsaved settings changes. Are you sure you want to leave?";
        return e.returnValue;
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isDirty]);

  const handleUpdateDraft = (patch: Partial<Settings>) => {
    setDraftSettings(prev => prev ? { ...prev, ...patch } : null);
  };

  const handleUpdateAesthetics = (patch: Partial<Aesthetics>) => {
    setDraftAesthetics((prev: Aesthetics | null) => {
      if (!prev) return null;
      return { ...prev, ...patch };
    });
  };

  useEffect(() => {
    return () => {
      if (saveResetTimerRef.current) clearTimeout(saveResetTimerRef.current);
    };
  }, []);

  const handleSave = async () => {
    if (!draftSettings || !draftAesthetics || !userDoc || !baseSettings || !baseAesthetics) return;
    if (saveResetTimerRef.current) clearTimeout(saveResetTimerRef.current);
    setSaveState("busy");
    try {
      const updates: Record<string, unknown> = {};
      
      // Patch settings
      let settingsMutated = false;
      Object.entries(draftSettings).forEach(([key, val]) => {
        if (key === "updatedAt") return;
        if (val !== (baseSettings as unknown as Record<string, unknown>)[key]) {
          updates[`settings.${key}`] = val;
          settingsMutated = true;
        }
      });
      if (settingsMutated) {
        updates["settings.updatedAt"] = Date.now();
      }

      // Patch aesthetics
      Object.entries(draftAesthetics).forEach(([key, val]) => {
        if (JSON.stringify(val) !== JSON.stringify((baseAesthetics as unknown as Record<string, unknown>)[key])) {
          updates[`aesthetics.${key}`] = val;
        }
      });

      if (Object.keys(updates).length > 0) {
        const { updateUserDoc } = await import("../../auth/services/userService");
        await updateUserDoc(userDoc.uid, updates);

        if (draftSettings.strikeSystemEnabled === false && (userDoc.strikes?.current ?? 0) > 0) {
          try {
            const { resetStrikes } = await import("../../strikes/services/strikeService");
            await resetStrikes();
          } catch (strikeErr) {
            console.error("Failed to reset strikes after disabling:", strikeErr);
            showToast("[ WARNING: STRIKE RESET FAILED — RETRY IN DISCIPLINE ]");
          }
        }
      }

      // Notify widget to clear preview and load saved values
      const channel = new BroadcastChannel('w_channel');
      channel.postMessage({ type: 'CLEAR_AESTHETICS_PREVIEW' });
      channel.close();

      setSaveState("success");
      showToast("[ SETTINGS SAVED ]");
      saveResetTimerRef.current = setTimeout(() => setSaveState("idle"), 1400);
    } catch (err) {
      console.error("Failed to save settings:", err);
      setSaveState("error");
      showToast("[ SAVE FAILED — CHECK CONNECTION & RETRY ]");
      saveResetTimerRef.current = setTimeout(() => setSaveState("idle"), 2000);
    }
  };

  const handleDiscard = () => {
    if (baseSettings && baseAesthetics) {
      revertPreviewToSaved(baseSettings, baseAesthetics);
      setDraftSettings(JSON.parse(JSON.stringify(baseSettings)));
      setDraftAesthetics(JSON.parse(JSON.stringify(baseAesthetics)));
      setPendingTab(null);
    }
  };

  const handleSelectTab = (id: TabId) => {
    if (id === activeTab) return;
    if (isDirty) {
      playSubtleThud();
      setPendingTab(id);
      return;
    }
    playMechanicalClick();
    scrollMem.save();
    setConfirmingSignOut(false);
    setActiveTab(id);
  };

  if (loading || !draftSettings || !draftAesthetics) {
    return (
      <div className="settings-page settings-page--loading">
        <div className="settings-page__layout">
          <div className="settings-sidebar">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="settings-tab settings-tab--skeleton" aria-hidden="true" />
            ))}
          </div>
          <div className="settings-content">
            <SkeletonCard rows={3} height={150} />
            <SkeletonCard rows={2} height={130} />
          </div>
        </div>
      </div>
    );
  }

  const renderContent = () => {
    switch (activeTab) {
      case "account":
        return <AccountSection />;
      case "appearance":
        return (
          <>
            <AppearanceSection 
              settings={draftSettings} 
              onUpdate={handleUpdateDraft}
              aesthetics={draftAesthetics}
              onUpdateAesthetics={handleUpdateAesthetics}
            />
            <div className="settings-section" id="settings-wallpapers">
              <h2 className="settings-section__header t-label">[ WALLPAPERS ]</h2>
              <div className="settings-section__content">
                <WallpaperPicker 
                  aesthetics={draftAesthetics} 
                  onUpdateAesthetics={handleUpdateAesthetics} 
                />
              </div>
            </div>
          </>
        );
      case "desktop":
        if (isMobile) return null;
        return <DesktopSection />;
      case "sleep-tube":
        return <SleepTubeSection settings={draftSettings} onUpdate={handleUpdateDraft} />;
      case "schedule":
        return <ScheduleSection settings={draftSettings} onUpdate={handleUpdateDraft} />;
      case "discipline":
        return <DisciplineSection settings={draftSettings} onUpdate={handleUpdateDraft} />;
      case "notifications":
        return <NotificationsSection settings={draftSettings} onUpdate={handleUpdateDraft} />;
      case "gemini":
        return <GeminiSection settings={draftSettings} onUpdate={handleUpdateDraft} />;
      case "security":
        return <SecuritySection />;
      case "data":
        return (
          <>
            <DataSection settings={draftSettings} onUpdate={handleUpdateDraft} />
            <div className="settings-column">
              <UndoHistory />
            </div>
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className="settings-page" ref={scrollMem.ref} onScroll={scrollMem.save}>
      <div className="settings-page__layout">
        <nav className="settings-sidebar scroll-fade-x" aria-label="Settings sections">
          {visibleTabs.map(({ id, label, shortLabel, icon: Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={isActive ? "page" : undefined}
                className={`settings-tab ${isActive ? "active" : ""}`}
                onClick={() => handleSelectTab(id)}
              >
                {isActive && (
                  <motion.span
                    layoutId="settings-tab-pill"
                    className="settings-tab__pill"
                    aria-hidden="true"
                    transition={ELASTIC_PILL_TRANSITION}
                  />
                )}
                <Icon size={16} className="settings-tab__icon" />
                <span className="settings-tab__label settings-tab__label--desktop">{label}</span>
                <span className="settings-tab__label settings-tab__label--mobile">{shortLabel}</span>
              </button>
            );
          })}

          <div className="settings-sidebar__separator" aria-hidden="true" />
          
          <button
            type="button"
            className="settings-tab settings-tab--logout t-label"
            onClick={() => {
              playSubtleThud();
              setPendingTab(null);
              setConfirmingSignOut((prev) => !prev);
            }}
          >
            <LogOut size={16} className="settings-tab__icon" style={{ color: "var(--strike-red)" }} />
            <span className="settings-tab__label settings-tab__label--desktop">[ LOG OUT ]</span>
            <span className="settings-tab__label settings-tab__label--mobile">EXIT</span>
          </button>
        </nav>

        <div className="settings-main">
          <AnimatePresence initial={false}>
            {pendingTab && (
              <motion.div
                key="dirty-confirm"
                className="settings-inline-confirm"
                role="alertdialog"
                aria-label="Unsaved changes confirmation"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={SPRING_MODAL}
              >
                <span className="t-meta settings-inline-confirm__text">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    Unsaved changes will be lost if you switch to{" "}
                    {visibleTabs.find((t) => t.id === pendingTab)?.label ?? "that tab"}.
                  </span>
                </span>
                <div className="settings-inline-confirm__actions">
                  <button
                    type="button"
                    className="btn-action btn-action--secondary"
                    onClick={() => setPendingTab(null)}
                  >
                    KEEP EDITING
                  </button>
                  <button
                    type="button"
                    className="settings-btn settings-btn--danger"
                    onClick={() => {
                      const next = pendingTab;
                      handleDiscard();
                      scrollMem.save();
                      setActiveTab(next);
                      setPendingTab(null);
                    }}
                  >
                    [ DISCARD &amp; SWITCH ]
                  </button>
                </div>
              </motion.div>
            )}

            {confirmingSignOut && (
              <motion.div
                key="signout-confirm"
                className="settings-inline-confirm settings-inline-confirm--danger"
                role="alertdialog"
                aria-label="Sign out confirmation"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={SPRING_MODAL}
              >
                <span className="t-meta settings-inline-confirm__text">
                  <LogOut size={14} aria-hidden="true" />
                  <span>
                    {isDirty
                      ? "Unsaved changes will be discarded. Hold to disconnect Google Drive and sign out."
                      : "Hold to disconnect Google Drive sync, clear local session cache, and sign out."}
                  </span>
                </span>
                <div className="settings-inline-confirm__actions">
                  <button
                    type="button"
                    className="btn-action btn-action--secondary"
                    onClick={() => setConfirmingSignOut(false)}
                  >
                    CANCEL
                  </button>
                  <HoldToConfirmButton
                    variant="danger"
                    holdingLabel="HOLD TO SIGN OUT..."
                    onConfirm={async () => {
                      setConfirmingSignOut(false);
                      await signOut();
                    }}
                  >
                    [ HOLD: LOG OUT ]
                  </HoldToConfirmButton>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={activeTab}
              className="settings-content"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={SPRING_TACTILE}
            >
              {renderContent()}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      {/* Floating Action Bar */}
      <AnimatePresence>
        {(isDirty || saveState === "success") && (
          <motion.div
            key="settings-action-bar"
            className={`settings-action-bar ${saveState === "success" ? "settings-action-bar--saved" : ""}`}
            initial={{ opacity: 0, y: 18, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 18, x: "-50%" }}
            transition={SPRING_MODAL}
          >
            <div className="settings-action-bar__info">
              <span className="t-meta">
                {saveState === "success"
                  ? "[ CHANGES APPLIED ]"
                  : saveState === "error"
                    ? "[ SAVE FAILED — RETRY ]"
                    : "[ UNSAVED CHANGES DETECTED ]"}
              </span>
            </div>
            <div className="settings-action-bar__actions">
              <button
                type="button"
                className="btn-action btn-action--secondary"
                onClick={handleDiscard}
                disabled={saveState === "busy"}
              >
                <RotateCcw size={14} />
                DISCARD
              </button>
              <ProgressActionButton
                className="btn-action btn-action--primary"
                state={saveState}
                busyLabel="SAVING..."
                successLabel="SAVED"
                errorLabel="RETRY SAVE"
                onClick={handleSave}
              >
                <Save size={16} />
                <span>SAVE CHANGES</span>
              </ProgressActionButton>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
