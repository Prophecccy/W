import { useState, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Shield, ShieldOff, Check, X, Gamepad2, MessageCircle, MessageSquare, Tv, Globe, Lock, ShoppingBag, Newspaper, Cpu, Plus, Minus, ChevronDown
} from "lucide-react";
import { useLockdown } from "../../lockdown/hooks/useLockdown";
import { getActiveSchedules } from "../../lockdown/services/lockdownService";
import { LOCKDOWN_PRESETS, LOCKDOWN_DURATIONS } from "../../lockdown/types";
import { LockdownLogo } from "./LockdownLogo";
import { TimeInput } from "../../../shared/components/RadialTimePicker/TimeInput";
import { sanitizeText } from "../../../shared/utils/security";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import { DELETE_COLLAPSE_VARIANTS, ELASTIC_PILL_TRANSITION, SPRING_LAYOUT, SPRING_TACTILE } from "../../../shared/constants/motion";
import "./LockdownPage.css";

interface PresetPickerProps {
  selectedItems: string[];
  expandedIds: Set<string>;
  iconMap: Record<string, typeof Gamepad2>;
  onToggleGroup: (preset: (typeof LOCKDOWN_PRESETS)[number]) => void;
  onToggleExpand: (presetId: string) => void;
  onToggleItem: (item: string) => void;
  compact?: boolean;
}

function PresetPicker({
  selectedItems,
  expandedIds,
  iconMap,
  onToggleGroup,
  onToggleExpand,
  onToggleItem,
  compact = false,
}: PresetPickerProps) {
  return (
    <div className={compact ? "lockdown-schedule-presets-container" : "lockdown-presets"}>
      {LOCKDOWN_PRESETS.map((preset) => {
        const IconComponent = iconMap[preset.icon] || Globe;
        const allSelected = preset.items.every((item) => selectedItems.includes(item));
        const someSelected = preset.items.some((item) => selectedItems.includes(item));
        const expanded = expandedIds.has(preset.id);

        return (
          <div
            key={preset.id}
            className={`lockdown-preset-container ${expanded ? "expanded" : ""}`}
          >
            <div className={`lockdown-preset${someSelected ? " lockdown-preset--active" : ""}${allSelected ? " lockdown-preset--full" : ""}`}>
              <button
                type="button"
                className="lockdown-preset__main"
                aria-pressed={someSelected}
                onClick={() => onToggleGroup(preset)}
              >
                <IconComponent size={compact ? 14 : 18} className="lockdown-preset__icon" />
                <div className="lockdown-preset__info">
                  <span className="lockdown-preset__name">{preset.label}</span>
                  <span className="lockdown-preset__count t-meta">
                    {preset.items.length} APPS
                  </span>
                </div>
                <span className="lockdown-preset__check">
                  {allSelected && <Check size={compact ? 12 : 14} />}
                  {!allSelected && someSelected && <Minus size={compact ? 12 : 14} />}
                </span>
              </button>

              <button
                type="button"
                className="lockdown-preset__expand-btn"
                aria-expanded={expanded}
                aria-label={`${expanded ? "Collapse" : "Expand"} ${preset.label} apps`}
                onClick={() => onToggleExpand(preset.id)}
              >
                <ChevronDown size={compact ? 12 : 14} className={`chevron-icon ${expanded ? "rotated" : ""}`} />
              </button>
            </div>

            <AnimatePresence initial={false}>
              {expanded && (
                <motion.div
                  className="lockdown-preset__apps-list"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={SPRING_LAYOUT}
                  style={{ overflow: "hidden" }}
                >
                  {preset.items.map((item) => {
                    const itemActive = selectedItems.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        aria-pressed={itemActive}
                        className={`lockdown-preset__app-pill ${itemActive ? "active" : ""}`}
                        onClick={() => onToggleItem(item)}
                      >
                        {item}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}

function emitLockdownToast(detail: string) {
  window.dispatchEvent(new CustomEvent("w:toast", { detail }));
}

function getAppIcon(appName: string) {
  const name = appName.toLowerCase();
  
  // Gaming targets
  if (
    name.includes("steam") ||
    name.includes("epic") ||
    name.includes("riot") ||
    name.includes("battle.net") ||
    name.includes("battlenet") ||
    name.includes("origin") ||
    name.includes("gog") ||
    name.includes("ubisoft") ||
    name.includes("ea") ||
    name.includes("xbox") ||
    name.includes("minecraft") ||
    name.includes("valorant") ||
    name.includes("league") ||
    name.includes("cs2") ||
    name.includes("dota") ||
    name.includes("overwatch") ||
    name.includes("apex") ||
    name.includes("roblox") ||
    name.includes("fortnite") ||
    name.includes("cod") ||
    name.includes("gta") ||
    name.includes("rainbow") ||
    name.includes("elden") ||
    name.includes("helldiver") ||
    name.includes("genshin") ||
    name.includes("starrail") ||
    name.includes("cyberpunk") ||
    name.includes("palworld") ||
    name.includes("deadlock") ||
    name.includes("marvel") ||
    name.includes("game")
  ) {
    return Gamepad2;
  }
  
  // Chats & Socials
  if (
    name.includes("discord") ||
    name.includes("slack") ||
    name.includes("whatsapp") ||
    name.includes("telegram") ||
    name.includes("messenger") ||
    name.includes("teams") ||
    name.includes("zoom") ||
    name.includes("reddit") ||
    name.includes("twitter") ||
    name.includes("instagram") ||
    name.includes("facebook") ||
    name.includes("tiktok") ||
    name.includes("linkedin") ||
    name.includes("social") ||
    name === "x.exe"
  ) {
    return MessageSquare;
  }
  
  // Browsers
  if (
    name.includes("chrome") ||
    name.includes("firefox") ||
    name.includes("edge") ||
    name.includes("opera") ||
    name.includes("brave") ||
    name.includes("safari") ||
    name.includes("browser") ||
    name.includes("web")
  ) {
    return Globe;
  }
  
  // Entertainment / Media
  if (
    name.includes("youtube") ||
    name.includes("spotify") ||
    name.includes("netflix") ||
    name.includes("twitch") ||
    name.includes("vlc") ||
    name.includes("hulu") ||
    name.includes("prime") ||
    name.includes("disney") ||
    name.includes("tv") ||
    name.includes("music") ||
    name.includes("play")
  ) {
    return Tv;
  }
  
  // Shopping / Trading
  if (
    name.includes("amazon") ||
    name.includes("ebay") ||
    name.includes("shopify") ||
    name.includes("trade") ||
    name.includes("binance") ||
    name.includes("coinbase") ||
    name.includes("robinhood") ||
    name.includes("market")
  ) {
    return ShoppingBag;
  }

  // News / Feeds
  if (
    name.includes("news") ||
    name.includes("feed") ||
    name.includes("paper") ||
    name.includes("read")
  ) {
    return Newspaper;
  }
  
  // General executable / script fallback
  return Cpu;
}

function getComplementaryColor(hex: string) {
  // Strip # if present
  let color = hex.replace("#", "");
  if (color.length === 3) {
    color = color[0] + color[0] + color[1] + color[1] + color[2] + color[2];
  }
  if (color.length !== 6) {
    return {
      hsl: "var(--strike-red)",
      rgb: "232, 115, 108"
    };
  }

  const rVal = parseInt(color.substring(0, 2), 16);
  const gVal = parseInt(color.substring(2, 4), 16);
  const bVal = parseInt(color.substring(4, 6), 16);

  if (Number.isNaN(rVal) || Number.isNaN(gVal) || Number.isNaN(bVal)) {
    return {
      hsl: "var(--strike-red)",
      rgb: "232, 115, 108"
    };
  }

  const r = rVal / 255;
  const g = gVal / 255;
  const b = bVal / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  // Convert to degrees (0 - 360)
  let hue = Math.round(h * 360);
  
  // Rotate hue by 180 degrees for complementary color
  hue = (hue + 180) % 360;

  // Let's keep the saturation and lightness high/balanced for vibrant display
  const sat = Math.round(s * 100);
  const light = Math.round(l * 100);

  // Convert rotated HSL back to RGB coordinates
  const hDecimal = hue / 360;
  const sDecimal = sat / 100;
  const lDecimal = light / 100;
  
  let rResult, gResult, bResult;
  if (sDecimal === 0) {
    rResult = gResult = bResult = lDecimal; // achromatic
  } else {
    const hue2rgb = (p: number, q: number, t: number) => {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1/6) return p + (q - p) * 6 * t;
      if (t < 1/2) return q;
      if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
      return p;
    };
    
    const q = lDecimal < 0.5 ? lDecimal * (1 + sDecimal) : lDecimal + sDecimal - lDecimal * sDecimal;
    const p = 2 * lDecimal - q;
    
    rResult = hue2rgb(p, q, hDecimal + 1/3);
    gResult = hue2rgb(p, q, hDecimal);
    bResult = hue2rgb(p, q, hDecimal - 1/3);
  }

  const redRGB = Math.round(rResult * 255);
  const greenRGB = Math.round(gResult * 255);
  const blueRGB = Math.round(bResult * 255);

  return {
    hsl: `hsl(${hue}, ${sat}%, ${light}%)`,
    rgb: `${redRGB}, ${greenRGB}, ${blueRGB}`
  };
}

export function LockdownPage() {
  const { state, isActive, timeRemaining, activate, deactivate, loading, schedules, saveSchedules } = useLockdown();

  // ── Local UI state (before activation) ─────────────────────────
  const [selectedDuration, setSelectedDuration] = useState<number | null>(null);
  const [selectedApps, setSelectedApps] = useState<Set<string>>(new Set());
  const [expandedPresets, setExpandedPresets] = useState<Set<string>>(new Set());
  const [customEntries, setCustomEntries] = useState<string[]>([]);
  const [customInput, setCustomInput] = useState("");
  const [isInitialized, setIsInitialized] = useState(false);

  // ── Scheduled Lockdown UI state ────────────────────────────────
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [scheduleName, setScheduleName] = useState("");
  const [scheduleStartTime, setScheduleStartTime] = useState("09:00");
  const [scheduleEndTime, setScheduleEndTime] = useState("17:00");
  const [scheduleDays, setScheduleDays] = useState<number[]>([1, 2, 3, 4, 5]); // Mon-Fri default
  const [scheduleApps, setScheduleApps] = useState<string[]>([]);
  const [expandedSchedulePresets, setExpandedSchedulePresets] = useState<Set<string>>(new Set());
  const [scheduleCustoms, setScheduleCustoms] = useState<string[]>([]);
  const [scheduleCustomInput, setScheduleCustomInput] = useState("");
  const [pendingScheduleId, setPendingScheduleId] = useState<string | null>(null);
  const [isSubmittingLockdown, setIsSubmittingLockdown] = useState(false);
  const [isStoppingSchedules, setIsStoppingSchedules] = useState(false);
  const [scheduleClockTick, setScheduleClockTick] = useState(0);
  const [saveScheduleState, setSaveScheduleState] = useState<ProgressActionState>("idle");
  const [activateState, setActivateState] = useState<ProgressActionState>("idle");

  // Refresh active schedule status on minute boundaries without 1Hz global rerenders
  useEffect(() => {
    const interval = setInterval(() => {
      setScheduleClockTick((t) => (t + 1) % 10000);
    }, 15_000);
    return () => clearInterval(interval);
  }, []);

  // Dynamic contrast theme color generator matching or contrasting with user picked --accent color
  useEffect(() => {
    let lastAccent: string | null = null;
    const updateLockdownColor = () => {
      const root = document.documentElement;
      const accent = getComputedStyle(root).getPropertyValue("--accent").trim();
      if (accent === lastAccent) return;
      lastAccent = accent;

      let nextColor = "var(--strike-red)";
      let nextRgb = "232, 115, 108";
      if (accent && accent.startsWith("#")) {
        const comp = getComplementaryColor(accent);
        nextColor = comp.hsl;
        nextRgb = comp.rgb;
      }

      if (root.style.getPropertyValue("--lockdown-color").trim() !== nextColor) {
        root.style.setProperty("--lockdown-color", nextColor);
      }
      if (root.style.getPropertyValue("--lockdown-color-rgb").trim() !== nextRgb) {
        root.style.setProperty("--lockdown-color-rgb", nextRgb);
      }
    };

    updateLockdownColor();

    // Observe style attribute changes on documentElement
    const observer = new MutationObserver(updateLockdownColor);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);

  // Sync blocklist from Firestore on first load
  useEffect(() => {
    if (loading || isInitialized) return;

    if (state.blocklist.length > 0) {
      const allPresetItems = new Set(LOCKDOWN_PRESETS.flatMap((p) => p.items.map((i) => i.toLowerCase())));
      const apps = new Set<string>();
      const customs: string[] = [];

      for (const item of state.blocklist) {
        if (allPresetItems.has(item.toLowerCase())) {
          const matched = LOCKDOWN_PRESETS.flatMap((p) => p.items).find((i) => i.toLowerCase() === item.toLowerCase());
          apps.add(matched || item);
        } else {
          customs.push(item);
        }
      }

      setSelectedApps(apps);
      setCustomEntries(customs);
    }
    setIsInitialized(true);
  }, [loading, state.blocklist, isInitialized]);

  // ── Compute full blocklist ─────────────────────────────────────
  const computeBlocklist = (): string[] => {
    const items = new Set<string>([...selectedApps, ...customEntries]);
    return Array.from(items);
  };

  // ── Preset toggle ──────────────────────────────────────────────
  const togglePreset = (presetId: string) => {
    const preset = LOCKDOWN_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedApps((prev) => {
      const next = new Set(prev);
      const allSelected = preset.items.every((item) => next.has(item));
      if (allSelected) {
        preset.items.forEach((item) => next.delete(item));
      } else {
        preset.items.forEach((item) => next.add(item));
      }
      return next;
    });
  };

  const toggleExpand = (presetId: string) => {
    setExpandedPresets((prev) => {
      const next = new Set(prev);
      if (next.has(presetId)) {
        next.delete(presetId);
      } else {
        next.add(presetId);
      }
      return next;
    });
  };

  const toggleAppSelection = (item: string) => {
    setSelectedApps((prev) => {
      const next = new Set(prev);
      if (next.has(item)) {
        next.delete(item);
      } else {
        next.add(item);
      }
      return next;
    });
  };

  // ── Custom entry add/remove ────────────────────────────────────
  const addCustomEntry = () => {
    const trimmed = customInput.trim();
    if (!trimmed || customEntries.some((e) => e.toLowerCase() === trimmed.toLowerCase())) return;
    setCustomEntries((prev) => [...prev, trimmed]);
    setCustomInput("");
  };

  const removeCustomEntry = (entry: string) => {
    setCustomEntries((prev) => prev.filter((e) => e.toLowerCase() !== entry.toLowerCase()));
  };

  const removeBlocklistItem = (item: string) => {
    if (selectedApps.has(item)) {
      setSelectedApps((prev) => {
        const next = new Set(prev);
        next.delete(item);
        return next;
      });
      return;
    }
    removeCustomEntry(item);
  };

  // ── Icon map ───────────────────────────────────────────────────
  const iconMap: Record<string, typeof Gamepad2> = {
    Gamepad2,
    MessageCircle,
    Tv,
    Globe,
    ShoppingBag,
    Newspaper,
  };

  // ── Format time remaining ──────────────────────────────────────
  const formatTime = (seconds: number): string => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
    return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  };

  // ── Scheduled Lockdown Helpers & State ──────────────────────────
  void scheduleClockTick;
  const activeSchedules = getActiveSchedules(schedules);

  const isScheduleActive = activeSchedules.length > 0;
  const isAnyLockdownActive = isActive || isScheduleActive;

  const activeScheduledBlocklist = activeSchedules.flatMap((s) => s.blocklist);
  const activeManualBlocklist = isActive ? (state.blocklist ?? []) : [];
  const activeCombinedBlocklist = Array.from(new Set([...activeScheduledBlocklist, ...activeManualBlocklist]));

  const toggleScheduleDay = (day: number) => {
    setScheduleDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort()
    );
  };

  const handleAddScheduleCustom = () => {
    const trimmed = scheduleCustomInput.trim();
    if (!trimmed || scheduleCustoms.some((c) => c.toLowerCase() === trimmed.toLowerCase())) return;
    setScheduleCustoms((prev) => [...prev, trimmed]);
    setScheduleCustomInput("");
  };

  const handleRemoveScheduleCustom = (item: string) => {
    setScheduleCustoms((prev) => prev.filter((c) => c !== item));
  };

  const toggleSchedulePresetGroup = (preset: any) => {
    setScheduleApps((prev) => {
      const allSelected = preset.items.every((item: string) => prev.includes(item));
      if (allSelected) {
        return prev.filter((item) => !preset.items.includes(item));
      } else {
        const combined = [...prev, ...preset.items];
        return Array.from(new Set(combined));
      }
    });
  };

  const toggleSchedulePresetExpand = (presetId: string) => {
    setExpandedSchedulePresets((prev) => {
      const next = new Set(prev);
      if (next.has(presetId)) {
        next.delete(presetId);
      } else {
        next.add(presetId);
      }
      return next;
    });
  };

  const toggleScheduleApp = (item: string) => {
    setScheduleApps((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  const saveScheduleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveScheduleTimerRef.current) clearTimeout(saveScheduleTimerRef.current);
      if (activateTimerRef.current) clearTimeout(activateTimerRef.current);
    };
  }, []);

  const handleSaveSchedule = async () => {
    const cleanName = sanitizeText(scheduleName, 100);
    if (!cleanName || scheduleDays.length === 0 || scheduleStartTime === scheduleEndTime) {
      if (scheduleDays.length === 0) emitLockdownToast("[ SELECT AT LEAST ONE DAY ]");
      else if (scheduleStartTime === scheduleEndTime) emitLockdownToast("[ START AND END TIME MUST DIFFER ]");
      return;
    }

    // Combine preset items and custom items, sanitizing each item
    const blocklist = Array.from(new Set([...scheduleApps, ...scheduleCustoms]))
      .map((item) => sanitizeText(item, 100))
      .filter(Boolean);
    if (blocklist.length === 0) {
      emitLockdownToast("[ SELECT AT LEAST ONE APP OR PRESET ]");
      return;
    }

    const newSchedule = {
      id: typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 12)
        : Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join(""),
      name: cleanName,
      enabled: true,
      startTime: scheduleStartTime,
      endTime: scheduleEndTime,
      days: scheduleDays,
      blocklist: blocklist,
    };

    const nextSchedules = [...schedules, newSchedule];
    setSaveScheduleState("busy");
    try {
      await saveSchedules(nextSchedules);
      if (!mountedRef.current) return;
      setSaveScheduleState("success");
      emitLockdownToast(`[ SCHEDULE SAVED: ${cleanName.toUpperCase()} ]`);
      // Reset form
      setShowScheduleForm(false);
      setScheduleName("");
      setScheduleStartTime("09:00");
      setScheduleEndTime("17:00");
      setScheduleDays([1, 2, 3, 4, 5]);
      setScheduleApps([]);
      setScheduleCustoms([]);
      setScheduleCustomInput("");
      setExpandedSchedulePresets(new Set());
      if (saveScheduleTimerRef.current) clearTimeout(saveScheduleTimerRef.current);
      saveScheduleTimerRef.current = setTimeout(() => {
        saveScheduleTimerRef.current = null;
        if (mountedRef.current) setSaveScheduleState("idle");
      }, 1200);
    } catch (err) {
      console.error("[LockdownPage] Failed to save schedule:", err);
      if (!mountedRef.current) return;
      setSaveScheduleState("error");
      emitLockdownToast("[ ERROR: FAILED TO SAVE SCHEDULE ]");
      if (saveScheduleTimerRef.current) clearTimeout(saveScheduleTimerRef.current);
      saveScheduleTimerRef.current = setTimeout(() => {
        saveScheduleTimerRef.current = null;
        if (mountedRef.current) setSaveScheduleState("idle");
      }, 2000);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    if (pendingScheduleId) return;
    setPendingScheduleId(id);
    try {
      const nextSchedules = schedules.filter((s) => s.id !== id);
      await saveSchedules(nextSchedules);
    } catch (err) {
      console.error("[LockdownPage] Failed to delete schedule:", err);
      emitLockdownToast("[ ERROR: FAILED TO DELETE SCHEDULE ]");
    } finally {
      setPendingScheduleId((cur) => (cur === id ? null : cur));
    }
  };

  const handleToggleScheduleEnabled = async (id: string) => {
    if (pendingScheduleId) return;
    const target = schedules.find((s) => s.id === id);
    if (!target) return;
    const nextEnabled = !target.enabled;
    setPendingScheduleId(id);
    try {
      const nextSchedules = schedules.map((s) =>
        s.id === id ? { ...s, enabled: nextEnabled } : s
      );
      await saveSchedules(nextSchedules);
      emitLockdownToast(
        `[ SCHEDULE ${nextEnabled ? "ENABLED" : "DISABLED"}: ${target.name.toUpperCase()} ]`
      );
    } catch (err) {
      console.error("[LockdownPage] Failed to toggle schedule:", err);
      emitLockdownToast("[ ERROR: FAILED TO UPDATE SCHEDULE ]");
    } finally {
      setPendingScheduleId((cur) => (cur === id ? null : cur));
    }
  };

  const handleStopActiveSchedules = async (targetScheduleId?: string) => {
    if (isStoppingSchedules) return;
    const idsToStop = targetScheduleId
      ? [targetScheduleId]
      : activeSchedules.map((s) => s.id);
    if (idsToStop.length === 0) return;

    const stoppedNames = targetScheduleId
      ? schedules.find((s) => s.id === targetScheduleId)?.name.toUpperCase()
      : activeSchedules.map((s) => s.name.toUpperCase()).join(", ");

    setIsStoppingSchedules(true);
    try {
      const nextSchedules = schedules.map((s) =>
        idsToStop.includes(s.id) ? { ...s, enabled: false } : s
      );
      await saveSchedules(nextSchedules);
      emitLockdownToast(`[ SCHEDULE DEACTIVATED: ${stoppedNames || "AUTOPILOT"} ]`);
    } catch (err) {
      console.error("[LockdownPage] Failed to stop active schedules:", err);
      emitLockdownToast("[ ERROR: FAILED TO STOP SCHEDULE ]");
    } finally {
      setIsStoppingSchedules(false);
    }
  };

  // ── Handlers ───────────────────────────────────────────────────
  const handleActivate = async () => {
    if (isSubmittingLockdown || loading) return;
    const blocklist = computeBlocklist();
    if (blocklist.length === 0) return;
    setIsSubmittingLockdown(true);
    setActivateState("busy");
    try {
      await activate(blocklist, selectedDuration);
      if (!mountedRef.current) return;
      setActivateState("success");
      if (activateTimerRef.current) clearTimeout(activateTimerRef.current);
      activateTimerRef.current = setTimeout(() => {
        activateTimerRef.current = null;
        if (mountedRef.current) setActivateState("idle");
      }, 1200);
    } catch (err) {
      console.error("[LockdownPage] Failed to activate lockdown:", err);
      if (!mountedRef.current) return;
      setActivateState("error");
      emitLockdownToast("[ ERROR: FAILED TO ACTIVATE LOCKDOWN ]");
      if (activateTimerRef.current) clearTimeout(activateTimerRef.current);
      activateTimerRef.current = setTimeout(() => {
        activateTimerRef.current = null;
        if (mountedRef.current) setActivateState("idle");
      }, 2000);
    } finally {
      setIsSubmittingLockdown(false);
    }
  };

  const handleDeactivate = async () => {
    if (isSubmittingLockdown || loading) return;
    setIsSubmittingLockdown(true);
    try {
      await deactivate();
    } catch (err) {
      console.error("[LockdownPage] Failed to deactivate lockdown:", err);
      emitLockdownToast("[ ERROR: FAILED TO DEACTIVATE LOCKDOWN ]");
    } finally {
      setIsSubmittingLockdown(false);
    }
  };

  const fullBlocklist = computeBlocklist();

  return (
    <div className="lockdown-page">
      <div className="lockdown-page__header">
        <h1 className="lockdown-page__title t-display">[ SYSTEM LOCKDOWN ]</h1>
        <p className="lockdown-page__subtitle t-meta">ISOLATE DISTRACTIONS • SECURE PRODUCTIVITY GRID</p>
      </div>

      <div className="lockdown-page__content">
        {/* ── Column 1: Control, Manual Activation & Schedules ── */}
        <div className="lockdown-column lockdown-column--control">
          {/* Status & Hero Deck */}
          <div className="lockdown-section" id="lockdown-status">
            <div className="lockdown-section__content">
              <div className="lockdown-hero">
                <LockdownLogo isActive={isAnyLockdownActive} size={160} />
                <div className="lockdown-hero__status">
                  {isActive && isScheduleActive ? (
                    <div style={{ display: "flex", gap: "8px", justifyContent: "center", flexWrap: "wrap" }}>
                      <span className="lockdown-hero__badge lockdown-hero__badge--active">
                        <Shield size={12} />
                        <TextDecode text="MANUAL ACTIVE" triggerKey="manual-active" duration={240} />
                      </span>
                      <span className="lockdown-hero__badge lockdown-hero__badge--schedule">
                        <Shield size={12} />
                        <TextDecode text="SCHEDULE ENFORCED" triggerKey="sched-active" duration={240} />
                      </span>
                    </div>
                  ) : isActive ? (
                    <span className="lockdown-hero__badge lockdown-hero__badge--active">
                      <Shield size={12} />
                      <TextDecode text="LOCKDOWN ACTIVE" triggerKey="active" duration={240} />
                    </span>
                  ) : isScheduleActive ? (
                    <span className="lockdown-hero__badge lockdown-hero__badge--schedule">
                      <Shield size={12} />
                      <TextDecode text="SCHEDULE ENFORCED" triggerKey="schedule" duration={240} />
                    </span>
                  ) : (
                    <span className="lockdown-hero__badge lockdown-hero__badge--inactive">
                      <ShieldOff size={12} />
                      <TextDecode text="LOCKDOWN INACTIVE" triggerKey="inactive" duration={240} />
                    </span>
                  )}
                </div>

                {/* Schedule Active Information */}
                {isScheduleActive && (
                  <div style={{ margin: "12px 0 8px 0" }}>
                    <div className="lockdown-hero__timer t-display" style={{ fontSize: 20, letterSpacing: "1px", margin: "8px 0 4px 0", color: "var(--lockdown-color)" }}>
                      {activeSchedules.map((s) => s.name.toUpperCase()).join(" + ")}
                    </div>
                    <div className="lockdown-hero__timer-label t-meta">
                      ACTIVE TIME: {activeSchedules.map((s) => `${s.startTime} - ${s.endTime}`).join(" | ")}
                    </div>
                  </div>
                )}

                {/* Manual Timer Information */}
                {isActive && (
                  timeRemaining !== null ? (
                    <>
                      <div className="lockdown-hero__timer t-display">
                        <OdometerNumber value={formatTime(timeRemaining)} />
                      </div>
                      <div className="lockdown-hero__timer-label t-meta">
                        {isScheduleActive ? "MANUAL TIME REMAINING" : "TIME REMAINING"}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="lockdown-hero__timer t-display" style={{ fontSize: 18 }}>
                        ∞
                      </div>
                      <div className="lockdown-hero__timer-label t-meta">
                        {isScheduleActive ? "MANUAL SESSION (UNTIL YOU STOP)" : "UNTIL YOU STOP"}
                      </div>
                    </>
                  )
                )}

                {/* Primary Control Buttons */}
                <div style={{ display: "flex", flexDirection: "column", gap: "8px", width: "100%", marginTop: "12px" }}>
                  {isScheduleActive && (
                    <HoldToConfirmButton
                      variant="danger"
                      className="lockdown-activate-btn lockdown-activate-btn--stop-schedule"
                      holdingLabel="HOLD TO STOP SCHEDULE..."
                      disabled={isStoppingSchedules}
                      onConfirm={() => handleStopActiveSchedules()}
                    >
                      <ShieldOff size={14} />
                      <span>
                        {isStoppingSchedules
                          ? "STOPPING SCHEDULE..."
                          : activeSchedules.length > 1
                            ? "HOLD: STOP ACTIVE SCHEDULES"
                            : `HOLD: STOP ${activeSchedules[0]?.name.toUpperCase() || "AUTOPILOT"}`}
                      </span>
                    </HoldToConfirmButton>
                  )}

                  {isActive && (
                    <HoldToConfirmButton
                      variant="danger"
                      className="lockdown-activate-btn lockdown-activate-btn--stop"
                      holdingLabel="HOLD TO DEACTIVATE..."
                      disabled={isSubmittingLockdown}
                      onConfirm={handleDeactivate}
                    >
                      <ShieldOff size={14} />
                      <span>{isSubmittingLockdown ? "DEACTIVATING..." : "HOLD: DEACTIVATE LOCKDOWN"}</span>
                    </HoldToConfirmButton>
                  )}
                </div>

                {/* Manual Activation Area (when manual is not active) */}
                {!isActive && (
                  <div className="lockdown-manual-activation" style={{ width: "100%", marginTop: isScheduleActive ? "16px" : "12px", borderTop: isScheduleActive ? "1px solid rgba(255,255,255,0.06)" : "none", paddingTop: isScheduleActive ? "16px" : "0" }}>
                    <ProgressActionButton
                      className="lockdown-activate-btn lockdown-activate-btn--start"
                      state={activateState}
                      busyLabel="ACTIVATING..."
                      successLabel="LOCKED"
                      errorLabel="RETRY"
                      onClick={handleActivate}
                      disabled={fullBlocklist.length === 0 || isSubmittingLockdown}
                      title={fullBlocklist.length === 0 ? "Select at least one app to block below" : ""}
                    >
                      <Shield size={14} />
                      <span>
                        {isScheduleActive
                          ? "START ADDITIONAL LOCKDOWN"
                          : "ACTIVATE LOCKDOWN"}
                      </span>
                    </ProgressActionButton>
                    {fullBlocklist.length === 0 && (
                      <p className="t-meta lockdown-disabled-hint">
                        Select at least one preset or add a custom app to enable activation.
                      </p>
                    )}

                    <div className="lockdown-duration-section">
                      <div className="lockdown-section-subheading t-meta">SELECT SESSION TIMEOUT</div>
                      <div className="lockdown-duration" role="radiogroup" aria-label="Session timeout duration">
                        {LOCKDOWN_DURATIONS.map((opt) => {
                          const isSelected = selectedDuration === opt.value;
                          return (
                            <button
                              key={opt.label}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              className={`lockdown-duration__chip${
                                isSelected ? " lockdown-duration__chip--selected" : ""
                              }`}
                              onClick={() => setSelectedDuration(opt.value)}
                            >
                              {isSelected && (
                                <motion.span
                                  layoutId="lockdown-duration-pill"
                                  aria-hidden="true"
                                  className="lockdown-chip-pill"
                                  transition={ELASTIC_PILL_TRANSITION}
                                />
                              )}
                              <span style={{ position: "relative", zIndex: 1 }}>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Stats */}
              <div className="lockdown-stats">
                <div className="lockdown-stat">
                  <span className="lockdown-stat__value">
                    <OdometerNumber value={state.totalSessions || 0} />
                  </span>
                  <span className="lockdown-stat__label">SESSIONS</span>
                </div>
                <div className="lockdown-stat">
                  <span className="lockdown-stat__value">
                    <OdometerNumber value={state.totalViolations || 0} />
                  </span>
                  <span className="lockdown-stat__label">VIOLATIONS</span>
                </div>
                <div className="lockdown-stat">
                  <span className="lockdown-stat__value">
                    <OdometerNumber
                      value={isAnyLockdownActive ? activeCombinedBlocklist.length : (state.blocklist?.length || 0)}
                    />
                  </span>
                  <span className="lockdown-stat__label">BLOCKED APPS</span>
                </div>
              </div>
            </div>
          </div>

          {/* Scheduled Lockdowns Section - ALWAYS VISIBLE */}
          <div className="lockdown-section" id="lockdown-schedules">
            <h2 className="lockdown-section__header t-label">[ SCHEDULED LOCKDOWNS ]</h2>
            <div className="lockdown-section__content">
              {/* Create New Schedule Button */}
              {!showScheduleForm && (
                <button
                  className="lockdown-schedule-create-btn"
                  onClick={() => setShowScheduleForm(true)}
                >
                  <Plus size={12} />
                  <span>CREATE NEW SCHEDULE</span>
                </button>
              )}

              {/* Creation Form */}
              <AnimatePresence initial={false}>
                {showScheduleForm && (
                  <motion.div
                    key="schedule-form"
                    className="lockdown-schedule-form"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={SPRING_LAYOUT}
                    style={{ overflow: "hidden", padding: "16px", background: "rgba(255,255,255,0.01)", border: "1px solid rgba(255,255,255,0.05)", borderRadius: "12px", marginBottom: "16px" }}
                  >
                    <label htmlFor="lockdown-schedule-name" className="lockdown-section-subheading t-meta" style={{ marginBottom: "6px", display: "block" }}>
                      SCHEDULE NAME
                    </label>
                    <input
                      id="lockdown-schedule-name"
                      className="lockdown-custom__input"
                      style={{ marginBottom: "12px", width: "100%" }}
                      type="text"
                      placeholder="e.g. Morning Focus, Deep Work"
                      value={scheduleName}
                      onChange={(e) => setScheduleName(e.target.value)}
                    />

                    <div className="lockdown-schedule-form__row" style={{ display: "flex", gap: "16px", marginBottom: "12px" }}>
                      <div style={{ flex: 1 }}>
                        <label htmlFor="lockdown-schedule-start" className="lockdown-section-subheading t-meta" style={{ marginBottom: "6px", display: "block" }}>
                          START TIME
                        </label>
                        <TimeInput
                          id="lockdown-schedule-start"
                          value={scheduleStartTime}
                          onChange={setScheduleStartTime}
                        />
                      </div>
                      <div style={{ flex: 1 }}>
                        <label htmlFor="lockdown-schedule-end" className="lockdown-section-subheading t-meta" style={{ marginBottom: "6px", display: "block" }}>
                          END TIME
                        </label>
                        <TimeInput
                          id="lockdown-schedule-end"
                          value={scheduleEndTime}
                          onChange={setScheduleEndTime}
                        />
                      </div>
                    </div>

                    <div className="lockdown-section-subheading t-meta" style={{ marginBottom: "6px" }}>REPEAT DAYS</div>
                    <div className="lockdown-days-selector" style={{ display: "flex", gap: "6px", marginBottom: "12px" }}>
                      {["S", "M", "T", "W", "T", "F", "S"].map((dayName, idx) => {
                        const active = scheduleDays.includes(idx);
                        return (
                          <motion.button
                            key={idx}
                            type="button"
                            aria-pressed={active}
                            whileTap={{ scale: 0.92 }}
                            animate={{ scale: active ? 1.04 : 1 }}
                            transition={SPRING_TACTILE}
                            className={`lockdown-day-chip${active ? " lockdown-day-chip--active" : ""}`}
                            onClick={() => toggleScheduleDay(idx)}
                          >
                            {dayName}
                          </motion.button>
                        );
                      })}
                    </div>

                    <div className="lockdown-section-subheading t-meta" style={{ marginBottom: "6px" }}>BLOCK PRESETS &amp; APPS</div>
                    <PresetPicker
                      compact
                      selectedItems={scheduleApps}
                      expandedIds={expandedSchedulePresets}
                      iconMap={iconMap}
                      onToggleGroup={toggleSchedulePresetGroup}
                      onToggleExpand={toggleSchedulePresetExpand}
                      onToggleItem={toggleScheduleApp}
                    />

                    <label htmlFor="lockdown-schedule-custom-input" className="lockdown-section-subheading t-meta" style={{ margin: "12px 0 6px", display: "block" }}>
                      CUSTOM APPS TO BLOCK
                    </label>
                    <div className="lockdown-custom__input-row" style={{ marginBottom: "12px" }}>
                      <input
                        id="lockdown-schedule-custom-input"
                        className="lockdown-custom__input"
                        type="text"
                        placeholder="e.g. steam.exe, chrome.exe"
                        value={scheduleCustomInput}
                        onChange={(e) => setScheduleCustomInput(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && handleAddScheduleCustom()}
                      />
                      <button type="button" className="lockdown-custom__add-btn" onClick={handleAddScheduleCustom}>
                        + ADD
                      </button>
                    </div>

                    {scheduleCustoms.length > 0 && (
                      <div className="lockdown-tags" style={{ marginBottom: "16px" }}>
                        <AnimatePresence mode="popLayout" initial={false}>
                          {scheduleCustoms.map((c) => (
                            <motion.span
                              key={c}
                              layout
                              variants={DELETE_COLLAPSE_VARIANTS}
                              initial="initial"
                              animate="animate"
                              exit="exit"
                              className="lockdown-tag"
                            >
                              <span className="lockdown-tag__name">{c}</span>
                              <button
                                type="button"
                                className="lockdown-tag__remove"
                                aria-label={`Remove ${c}`}
                                onClick={() => handleRemoveScheduleCustom(c)}
                              >
                                <X size={10} />
                              </button>
                            </motion.span>
                          ))}
                        </AnimatePresence>
                      </div>
                    )}

                    {(!sanitizeText(scheduleName, 100) || scheduleDays.length === 0 || scheduleStartTime === scheduleEndTime || (scheduleApps.length === 0 && scheduleCustoms.length === 0)) && (
                      <p className="t-meta lockdown-disabled-hint" style={{ marginBottom: "10px" }}>
                        {!sanitizeText(scheduleName, 100)
                          ? "Enter a schedule name to enable saving."
                          : scheduleDays.length === 0
                            ? "Select at least one repeat day."
                            : scheduleStartTime === scheduleEndTime
                              ? "Start and end time must be different."
                              : "Select at least one preset or add a custom app to enable saving."}
                      </p>
                    )}

                    <div className="lockdown-schedule-form-actions" style={{ display: "flex", gap: "12px" }}>
                      <ProgressActionButton
                        className="lockdown-activate-btn lockdown-activate-btn--start"
                        state={saveScheduleState}
                        busyLabel="SAVING..."
                        successLabel="SAVED"
                        errorLabel="RETRY"
                        onClick={handleSaveSchedule}
                        disabled={
                          !sanitizeText(scheduleName, 100) ||
                          scheduleDays.length === 0 ||
                          scheduleStartTime === scheduleEndTime ||
                          (scheduleApps.length === 0 && scheduleCustoms.length === 0)
                        }
                      >
                        SAVE SCHEDULE
                      </ProgressActionButton>
                      <button
                        type="button"
                        className="lockdown-activate-btn lockdown-activate-btn--stop"
                        onClick={() => setShowScheduleForm(false)}
                        style={{ background: "rgba(255, 255, 255, 0.05)", border: "1px solid rgba(255,255,255,0.1)" }}
                      >
                        CANCEL
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Schedules List */}
              <div className="lockdown-schedules-list" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <AnimatePresence mode="popLayout" initial={false}>
                  {schedules.map((s) => {
                    const active = activeSchedules.some((a) => a.id === s.id);
                    return (
                      <motion.div
                        key={s.id}
                        layout
                        variants={DELETE_COLLAPSE_VARIANTS}
                        initial="initial"
                        animate="animate"
                        exit="exit"
                        className={`lockdown-schedule-card ${active ? "lockdown-schedule-card--active" : ""}`}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "8px" }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                              <span style={{ fontWeight: "bold", fontSize: "14px", letterSpacing: "0.5px" }}>{s.name.toUpperCase()}</span>
                              {active && (
                                <span className="lockdown-schedule-active-pill">
                                  ACTIVE
                                </span>
                              )}
                            </div>
                            <span className="t-meta" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", display: "block" }}>
                              {s.startTime} - {s.endTime}
                            </span>
                          </div>

                          <div className="lockdown-schedule-controls">
                            {/* Enable/Disable Toggle */}
                            <button
                              type="button"
                              onClick={() => handleToggleScheduleEnabled(s.id)}
                              disabled={pendingScheduleId === s.id}
                              aria-pressed={s.enabled}
                              className={`lockdown-schedule-toggle ${s.enabled ? "is-enabled" : ""}`}
                            >
                              {pendingScheduleId === s.id ? "SYNCING..." : s.enabled ? "ENABLED" : "DISABLED"}
                            </button>

                            <span className="lockdown-schedule-controls__sep" aria-hidden="true" />

                            {/* Hold-to-delete button separated from toggle */}
                            <HoldToConfirmButton
                              variant="danger"
                              className="lockdown-schedule-delete"
                              holdingLabel="HOLD"
                              ariaLabel={`Hold to delete schedule ${s.name}`}
                              disabled={pendingScheduleId === s.id}
                              onConfirm={() => handleDeleteSchedule(s.id)}
                            >
                              <X size={13} />
                            </HoldToConfirmButton>
                          </div>
                        </div>

                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          {/* Days indicators */}
                          <div style={{ display: "flex", gap: "4px" }}>
                            {["S", "M", "T", "W", "T", "F", "S"].map((d, idx) => {
                              const activeDay = s.days.includes(idx);
                              return (
                                <span
                                  key={idx}
                                  style={{
                                    fontSize: "9px",
                                    fontWeight: "bold",
                                    color: activeDay ? "var(--lockdown-color, var(--strike-red))" : "rgba(255,255,255,0.18)"
                                  }}
                                >
                                  {d}
                                </span>
                              );
                            })}
                          </div>

                          <span className="t-meta" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                            {s.blocklist.length} TARGET APPS
                          </span>
                        </div>

                        {s.blocklist.length > 0 && (
                          <div style={{ marginTop: "8px", fontSize: "9px", color: "rgba(255,255,255,0.38)", fontFamily: "Departure Mono, monospace", borderTop: "1px dashed rgba(255,255,255,0.06)", paddingTop: "6px", wordBreak: "break-all", textAlign: "left" }}>
                            BLOCKED: {s.blocklist.slice(0, 5).join(", ")}{s.blocklist.length > 5 ? `, +${s.blocklist.length - 5} more` : ""}
                          </div>
                        )}
                      </motion.div>
                    );
                  })}
                </AnimatePresence>

                {schedules.length === 0 && !showScheduleForm && (
                  <EmptyState
                    icon={<Shield size={22} strokeWidth={1.2} />}
                    title="NO SCHEDULES YET"
                    description="Create a recurring schedule to automatically block distracting apps during focus hours."
                    actionLabel="CREATE SCHEDULE"
                    onAction={() => setShowScheduleForm(true)}
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ── Column 2: Telemetry, Targets & Presets ── */}
        <div className="lockdown-column lockdown-column--telemetry">
          {/* Actively Blocked Targets Grid (Visible when any lockdown is active) */}
          {isAnyLockdownActive && (
            <>
              <div className="lockdown-section" id="lockdown-blocked-targets">
                <h2 className="lockdown-section__header t-label">[ BLOCKED TARGETS ]</h2>
                <div className="lockdown-section__content">
                  <div className="blocked-targets-grid">
                    {activeCombinedBlocklist.length > 0 ? (
                      activeCombinedBlocklist.map((target) => {
                        const TargetIcon = getAppIcon(target);
                        return (
                          <div key={target} className="blocked-target-cell">
                            <div className="blocked-target-indicator"></div>
                            <TargetIcon size={12} className="blocked-target-icon" />
                            <span className="blocked-target-name">{target}</span>
                          </div>
                        );
                      })
                    ) : (
                      <div className="blocked-targets-empty t-meta">NO TARGETS ACTIVE</div>
                    )}
                  </div>
                </div>
              </div>

              {/* Shield Telemetry */}
              <div className="lockdown-section" id="lockdown-telemetry">
                <h2 className="lockdown-section__header t-label">[ SHIELD TELEMETRY ]</h2>
                <div className="lockdown-section__content">
                  <div className="telemetry-deck">
                    <div className="telemetry-visual">
                      <div className="telemetry-radar">
                        <div className="telemetry-radar__circle"></div>
                        <div className="telemetry-radar__sweep"></div>
                        <div className="telemetry-radar__grid"></div>
                        <div className="telemetry-radar__ping"></div>
                      </div>
                      <div className="telemetry-diagnostics">
                        <div className="telemetry-diagnostic-row">
                          <span className="telemetry-diagnostic-label">DEFENSE GRID</span>
                          <span className="telemetry-diagnostic-value telemetry-diagnostic-value--green">SECURE</span>
                        </div>
                        <div className="telemetry-diagnostic-row">
                          <span className="telemetry-diagnostic-label">CORE REACTOR</span>
                          <span className="telemetry-diagnostic-value telemetry-diagnostic-value--pulse">STABLE</span>
                        </div>
                        <div className="telemetry-diagnostic-row">
                          <span className="telemetry-diagnostic-label">BYPASS HAZARD</span>
                          <span className="telemetry-diagnostic-value">0%</span>
                        </div>
                        <div className="telemetry-diagnostic-row">
                          <span className="telemetry-diagnostic-label">SHIELD STRENGTH</span>
                          <span className="telemetry-diagnostic-value" style={{ color: "var(--accent)" }}>100%</span>
                        </div>
                      </div>
                    </div>

                    <div className="telemetry-terminal">
                      <div className="telemetry-terminal__line">
                        <span className="telemetry-terminal__prompt">$</span> systemctl status lockdown.service
                      </div>
                      <div className="telemetry-terminal__line">
                        <span className="telemetry-terminal__timestamp">[SEC_OK]</span> Core engine running on PID 8490
                      </div>
                      <div className="telemetry-terminal__line">
                        <span className="telemetry-terminal__timestamp">[SEC_OK]</span> Arming defense grids for {activeCombinedBlocklist.length} systems
                      </div>
                      {activeCombinedBlocklist.slice(0, 3).map((app) => (
                        <div key={app} className="telemetry-terminal__line telemetry-terminal__line--dim">
                          <span className="telemetry-terminal__timestamp">[SHIELD]</span> Activating hook block :: {app.toUpperCase()}
                        </div>
                      ))}
                      {activeCombinedBlocklist.length > 3 && (
                        <div className="telemetry-terminal__line telemetry-terminal__line--dim">
                          <span className="telemetry-terminal__timestamp">[SHIELD]</span> ... and {activeCombinedBlocklist.length - 3} other target processes
                        </div>
                      )}
                      <div className="telemetry-terminal__line telemetry-terminal__line--success">
                        <span className="telemetry-terminal__timestamp">[SECURE]</span> Focus lock engaged. External intrusions restricted.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Blocklist Presets & Custom inputs - ALWAYS VISIBLE */}
          <div className="lockdown-section" id="lockdown-blocklist">
            <h2 className="lockdown-section__header t-label">[ BLOCKLIST PRESETS ]</h2>
            <div className="lockdown-section__content">
              <PresetPicker
                selectedItems={Array.from(selectedApps)}
                expandedIds={expandedPresets}
                iconMap={iconMap}
                onToggleGroup={(preset) => togglePreset(preset.id)}
                onToggleExpand={toggleExpand}
                onToggleItem={toggleAppSelection}
              />

              {/* Custom entries */}
              <div className="lockdown-custom">
                <label htmlFor="lockdown-custom-input" className="lockdown-section-subheading t-meta" style={{ display: "block", marginBottom: "6px" }}>
                  ADD CUSTOM EXECUTABLE OR SITE
                </label>
                <div className="lockdown-custom__input-row">
                  <input
                    id="lockdown-custom-input"
                    className="lockdown-custom__input"
                    type="text"
                    placeholder="Add custom app name..."
                    value={customInput}
                    onChange={(e) => setCustomInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addCustomEntry()}
                  />
                  <button type="button" className="lockdown-custom__add-btn" onClick={addCustomEntry}>
                    + ADD
                  </button>
                </div>
              </div>

              {/* Current blocklist as tags */}
              {fullBlocklist.length > 0 && (
                <div className="lockdown-tags-container">
                  <div className="lockdown-section-subheading t-meta">ACTIVE TARGETS TO BLOCK ({fullBlocklist.length})</div>
                  <div className="lockdown-tags">
                    <AnimatePresence mode="popLayout" initial={false}>
                      {fullBlocklist.map((item) => {
                        const AppIcon = getAppIcon(item);
                        return (
                          <motion.span
                            key={item}
                            layout
                            variants={DELETE_COLLAPSE_VARIANTS}
                            initial="initial"
                            animate="animate"
                            exit="exit"
                            className="lockdown-tag"
                          >
                            <AppIcon size={12} className="lockdown-tag__icon" />
                            <span className="lockdown-tag__name">{item}</span>
                            <button
                              type="button"
                              className="lockdown-tag__remove"
                              aria-label={`Remove ${item}`}
                              onClick={() => removeBlocklistItem(item)}
                            >
                              <X size={10} />
                            </button>
                          </motion.span>
                        );
                      })}
                    </AnimatePresence>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Violations History */}
          {state.violations && state.violations.length > 0 && (
            <div className="lockdown-section" id="lockdown-violations">
              <h2 className="lockdown-section__header t-label">[ RECENT VIOLATIONS ]</h2>
              <div className="lockdown-section__content">
                <div className="lockdown-violations-list">
                  {state.violations
                    .slice(-6)
                    .reverse()
                    .map((v, i) => (
                      <div key={i} className="lockdown-row">
                        <div className="lockdown-row__label">
                          <Lock size={12} style={{ color: "var(--lockdown-color)" }} />
                          <span className="t-body">{v.matchedRule || v.appName}</span>
                        </div>
                        <span className="t-meta" style={{ color: "var(--text-muted)", fontSize: 10 }}>
                          {new Date(v.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

