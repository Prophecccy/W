import { useState, useEffect, useRef, useMemo, useCallback, type ElementType } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { motion } from "framer-motion";
import { TRANSITION_HOT_PATH } from "../../constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../services/tactileAudioService";
import {
  LayoutDashboard,
  ListChecks,
  BarChart3,
  Settings,
  Search,
  Plus,
  Target,
  User,
  Palette,
  Monitor,
  Clock,
  Bell,
  HardDrive,
  HelpCircle,
  Trash2,
  AlertTriangle,
  Snowflake,
  Mic,
  Volume2,
  Image,
  Download,
  Cloud,
  Loader2,
  BookOpen,
  Shield,
  Lock,
  Sparkles,
  type LucideIcon as LucideIconType,
} from "lucide-react";
import { LucideIcon } from "../IconPicker/LucideIcon";
import type { Habit } from "../../../features/habits/types";
import type { Todo } from "../../../features/todos/types";
import { parseNaturalCommand, type ParsedCommand } from "../../utils/naturalLanguageParser";
import "./CommandPalette.css";

// ─── Types ──────────────────────────────────────────────────────
type CommandCategory = "pages" | "settings" | "actions" | "habits" | "todos";

interface CommandItem {
  id: string;
  label: string;
  icon: ElementType | string;
  iconIsDynamic?: boolean;
  category: CommandCategory;
  action: () => void;
  keywords: string[];
  accent?: string;
}

interface IndexedCommandItem {
  item: CommandItem;
  flatIndex: number;
}

interface CommandPaletteProps {
  onClose: () => void;
  habits?: Habit[];
  todos?: Todo[];
  onCompleteHabit?: (habitId: string) => void;
  onOpenNewHabit?: () => void;
  onOpenNewTodo?: () => void;
  dailyResetTime?: string;
}

// ─── Category Labels ────────────────────────────────────────────
const CATEGORY_LABELS: Record<CommandCategory, string> = {
  pages: "PAGES",
  settings: "SETTINGS",
  actions: "ACTIONS",
  habits: "HABITS",
  todos: "TODOS",
};

const CATEGORY_ORDER: CommandCategory[] = ["pages", "settings", "actions", "habits", "todos"];

// ─── Component ──────────────────────────────────────────────────
export function CommandPalette({
  onClose,
  habits = [],
  todos = [],
  onOpenNewHabit,
  onOpenNewTodo,
  dailyResetTime,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [executing, setExecuting] = useState(false);
  const [armedDeleteKey, setArmedDeleteKey] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  const navigate = useNavigate();
  const location = useLocation();

  // Restore focus to invoking element when closing
  useEffect(() => {
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => {
      const prev = prevFocusRef.current;
      if (prev && typeof prev.focus === "function" && document.contains(prev)) {
        requestAnimationFrame(() => prev.focus());
      }
    };
  }, []);

  // ── Direct Natural Language Action Execution ─────────────────
  const handleExecuteDirectAction = useCallback(
    async (action: ParsedCommand) => {
      if (executing) return;

      const isDelete = action.type.startsWith("DELETE");
      const deleteKey = isDelete
        ? `${action.type}:${action.targetTodo?.id ?? action.targetHabit?.id ?? action.title}`
        : null;

      // Two-step confirm for destructive natural-language deletions
      if (isDelete && deleteKey && armedDeleteKey !== deleteKey) {
        playSubtleThud();
        setArmedDeleteKey(deleteKey);
        return;
      }

      setExecuting(true);
      setArmedDeleteKey(null);

      try {
        if (isDelete) {
          playSubtleThud();
        } else {
          playMechanicalClick();
        }

        switch (action.type) {
          case "CREATE_TODO": {
            const { createTodo } = await import("../../../features/todos/services/todoService");
            const stagger = Math.floor(Math.random() * 8) * 20;
            await createTodo({
              title: action.title,
              description: "",
              type: "standard",
              color: "#5B8DEF",
              deadline: action.dueDate || null,
              future: null,
              group: null,
              order: todos.length,
              stickyPosition: { x: 100 + stagger, y: 100 + stagger },
            });
            if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
              import("@tauri-apps/api/event")
                .then(({ emit }) => emit("w:launch-sticky"))
                .catch(() => {});
            } else {
              window.dispatchEvent(new CustomEvent("w:launch-sticky"));
            }
            window.dispatchEvent(
              new CustomEvent("w:toast", {
                detail: `[ TODO CREATED ] - ${action.title}${action.dueDateLabel ? ` (${action.dueDateLabel})` : ""}`,
              })
            );
            onClose();
            break;
          }

          case "DELETE_TODO": {
            if (!action.targetTodo) return;
            const { deleteTodo } = await import("../../../features/todos/services/todoService");
            await deleteTodo(action.targetTodo.id);
            window.dispatchEvent(
              new CustomEvent("w:toast", {
                detail: `[ TODO DELETED ] - ${action.targetTodo.title}`,
              })
            );
            onClose();
            break;
          }

          case "CREATE_HABIT": {
            const { createHabit } = await import("../../../features/habits/services/habitService");
            const { getToday } = await import("../../utils/dateUtils");
            await createHabit({
              title: action.title,
              description: "",
              period: action.period || "daily",
              type: "standard",
              frequency: 1,
              daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
              intervalDays: 2,
              lastCompletedDate: null,
              startDate: getToday(undefined, dailyResetTime),
              metric: null,
              duration: { type: "continuing" },
              level: 0,
              totalCompletions: 0,
              levelProgress: 0,
              currentStreak: 0,
              longestStreak: 0,
              order: habits.length,
              group: null,
              icon: "Target",
              color: "#5B8DEF",
              isActive: true,
              archivedAt: null,
              createdAt: Date.now(),
            });
            window.dispatchEvent(
              new CustomEvent("w:toast", {
                detail: `[ HABIT CREATED ] - ${action.title} (${(action.period || "daily").toUpperCase()})`,
              })
            );
            onClose();
            break;
          }

          case "DELETE_HABIT": {
            if (!action.targetHabit) return;
            const { deleteHabit } = await import("../../../features/habits/services/habitService");
            await deleteHabit(action.targetHabit.id);
            window.dispatchEvent(
              new CustomEvent("w:toast", {
                detail: `[ HABIT DELETED ] - ${action.targetHabit.title}`,
              })
            );
            onClose();
            break;
          }
        }
      } catch (err: any) {
        console.error("[CommandPalette] Direct action error:", err);
        window.dispatchEvent(
          new CustomEvent("w:toast", {
            detail: `[ ACTION FAILED ] - ${err?.message || "Unknown error"}`,
          })
        );
      } finally {
        setExecuting(false);
      }
    },
    [executing, armedDeleteKey, habits.length, todos.length, dailyResetTime, onClose]
  );

  // ── Build item list ──────────────────────────────────────────
  const items: CommandItem[] = useMemo(() => {
    const list: CommandItem[] = [];

    // Pages
    list.push(
      {
        id: "page-dashboard",
        label: "Dashboard",
        icon: LayoutDashboard,
        category: "pages",
        action: () => { navigate("/"); onClose(); },
        keywords: ["home", "dashboard", "main"],
      },
      {
        id: "page-habits",
        label: "Habits",
        icon: Target,
        category: "pages",
        action: () => { navigate("/habits"); onClose(); },
        keywords: ["habits", "routines"],
      },
      {
        id: "page-todos",
        label: "Todos",
        icon: ListChecks,
        category: "pages",
        action: () => { navigate("/todos"); onClose(); },
        keywords: ["tasks", "todos", "list", "todo"],
      },
      {
        id: "page-timetable",
        label: "Timetable",
        icon: Clock,
        category: "pages",
        action: () => { navigate("/timetable"); onClose(); },
        keywords: ["timetable", "schedule", "calendar", "time blocks", "planner"],
      },
      {
        id: "page-logbook",
        label: "Logbook",
        icon: BookOpen,
        category: "pages",
        action: () => { navigate("/logbook"); onClose(); },
        keywords: ["logbook", "diary", "notes", "journal", "history"],
      },
      ...((typeof window !== "undefined" && "__TAURI_INTERNALS__" in window)
        ? [{
            id: "page-lockdown",
            label: "Lockdown",
            icon: Shield,
            category: "pages" as CommandCategory,
            action: () => { navigate("/lockdown"); onClose(); },
            keywords: ["lockdown", "block", "focus", "apps", "websites", "blocker"],
          }]
        : []),
      {
        id: "page-analytics",
        label: "Analytics",
        icon: BarChart3,
        category: "pages",
        action: () => { navigate("/analytics"); onClose(); },
        keywords: ["analytics", "stats", "charts", "insights", "data"],
      },
      {
        id: "page-manual",
        label: "Field Manual",
        icon: HelpCircle,
        category: "pages",
        action: () => { navigate("/manual"); onClose(); },
        keywords: ["manual", "help", "guide", "instructions", "docs", "features", "rules", "shortcuts", "info"],
      },
      {
        id: "page-settings",
        label: "Settings",
        icon: Settings,
        category: "pages",
        action: () => { navigate("/settings"); onClose(); },
        keywords: ["settings", "config", "preferences", "options"],
      },
      {
        id: "page-settings-account",
        label: "Settings: Account",
        icon: User,
        category: "pages",
        action: () => { navigate("/settings?tab=account"); onClose(); },
        keywords: ["settings", "account", "profile", "user"],
      },
      {
        id: "page-settings-appearance",
        label: "Settings: Appearance",
        icon: Palette,
        category: "pages",
        action: () => { navigate("/settings?tab=appearance"); onClose(); },
        keywords: ["settings", "appearance", "theme", "accent", "colors", "wallpapers", "wallpaper"],
      },
      {
        id: "page-settings-desktop",
        label: "Settings: Desktop",
        icon: Monitor,
        category: "pages",
        action: () => { navigate("/settings?tab=desktop"); onClose(); },
        keywords: ["settings", "desktop", "widget", "layout", "align"],
      },
      {
        id: "page-settings-sleep-tube",
        label: "Settings: Sleep Tube",
        icon: Clock,
        category: "pages",
        action: () => { navigate("/settings?tab=sleep-tube"); onClose(); },
        keywords: ["settings", "sleep", "tube", "bedtime", "wakeup"],
      },
      {
        id: "page-settings-schedule",
        label: "Settings: Schedule & Time",
        icon: Clock,
        category: "pages",
        action: () => { navigate("/settings?tab=schedule"); onClose(); },
        keywords: ["settings", "schedule", "time", "reset"],
      },
      {
        id: "page-settings-discipline",
        label: "Settings: Discipline",
        icon: AlertTriangle,
        category: "pages",
        action: () => { navigate("/settings?tab=discipline"); onClose(); },
        keywords: ["settings", "discipline", "strikes", "freeze", "lockout"],
      },
      {
        id: "page-settings-notifications",
        label: "Settings: Notifications",
        icon: Bell,
        category: "pages",
        action: () => { navigate("/settings?tab=notifications"); onClose(); },
        keywords: ["settings", "notifications", "alerts", "nudges"],
      },
      {
        id: "page-settings-data",
        label: "Settings: Data & System",
        icon: HardDrive,
        category: "pages",
        action: () => { navigate("/settings?tab=data"); onClose(); },
        keywords: ["settings", "data", "system", "backup", "restore", "export", "groq"],
      },
      {
        id: "page-settings-security",
        label: "Settings: Security & Vault",
        icon: Lock,
        category: "pages",
        action: () => { navigate("/settings?tab=security"); onClose(); },
        keywords: ["settings", "security", "vault", "encryption", "passphrase", "recovery"],
      },
      {
        id: "page-settings-gemini",
        label: "Settings: Gemini & Tasks Inbox",
        icon: Sparkles,
        category: "pages",
        action: () => { navigate("/settings?tab=gemini"); onClose(); },
        keywords: ["settings", "gemini", "ai", "google tasks", "inbox", "whatsapp"],
      }
    );

    // Searchable individual settings
    list.push(
      {
        id: "setting-freeze-protocol",
        label: "Freeze Protocol (Habit Freeze)",
        icon: Snowflake,
        category: "settings",
        action: () => { navigate("/settings?tab=discipline"); onClose(); },
        keywords: ["freeze", "habit freeze", "pause", "vacation", "break", "discipline", "settings"],
      },
      {
        id: "setting-strike-system",
        label: "Strike System Discipline",
        icon: AlertTriangle,
        category: "settings",
        action: () => { navigate("/settings?tab=discipline"); onClose(); },
        keywords: ["strike", "strikes", "penalty", "lockout", "discipline", "settings"],
      },
      {
        id: "setting-voice-groq",
        label: "Voice Dictation & Groq API Key",
        icon: Mic,
        category: "settings",
        action: () => { navigate("/settings?tab=data"); onClose(); },
        keywords: ["groq", "voice", "dictation", "whisper", "mic", "api key", "transcription", "local", "settings"],
      },
      {
        id: "setting-backup-export",
        label: "Backup, Restore, Export & Undo History",
        icon: Download,
        category: "settings",
        action: () => { navigate("/settings?tab=data"); onClose(); },
        keywords: ["backup", "restore", "export", "json", "csv", "undo", "wipe", "delete account", "settings"],
      },
      {
        id: "setting-accent-theme",
        label: "Accent Color & Theme",
        icon: Palette,
        category: "settings",
        action: () => { navigate("/settings?tab=appearance"); onClose(); },
        keywords: ["accent", "color", "theme", "appearance", "white", "dark", "settings"],
      },
      {
        id: "setting-wallpapers",
        label: "Wallpapers, Dim & Blur",
        icon: Image,
        category: "settings",
        action: () => { navigate("/settings?tab=appearance"); onClose(); },
        keywords: ["wallpaper", "wallpapers", "background", "dim", "blur", "image", "crop", "settings"],
      },
      {
        id: "setting-sound-graphics",
        label: "Completion Sound & Low Graphics Mode",
        icon: Volume2,
        category: "settings",
        action: () => { navigate("/settings?tab=appearance"); onClose(); },
        keywords: ["sound", "audio", "mute", "completion sound", "low graphics", "performance", "settings"],
      },
      {
        id: "setting-desktop-widget",
        label: "Desktop Widget & Launch on Startup",
        icon: Monitor,
        category: "settings",
        action: () => { navigate("/settings?tab=desktop"); onClose(); },
        keywords: ["widget", "startup", "autostart", "relaunch", "reset widget", "update", "desktop", "settings"],
      },
      {
        id: "setting-sleep-tube",
        label: "Sleep Tube (Wake-Up & Bedtime)",
        icon: Clock,
        category: "settings",
        action: () => { navigate("/settings?tab=sleep-tube"); onClose(); },
        keywords: ["sleep", "sleep tube", "wake", "wakeup", "bedtime", "fuel", "depleted", "settings"],
      },
      {
        id: "setting-schedule-reset",
        label: "Daily Reset Time & Week Start",
        icon: Clock,
        category: "settings",
        action: () => { navigate("/settings?tab=schedule"); onClose(); },
        keywords: ["reset", "daily reset", "4am", "timezone", "week start", "schedule", "settings"],
      },
      {
        id: "setting-notifications",
        label: "Notifications, Evening Nudge & Alerts",
        icon: Bell,
        category: "settings",
        action: () => { navigate("/settings?tab=notifications"); onClose(); },
        keywords: ["notifications", "nudge", "evening nudge", "strike warnings", "alerts", "settings"],
      },
      {
        id: "setting-account-drive",
        label: "Google Drive Sync & Account",
        icon: Cloud,
        category: "settings",
        action: () => { navigate("/settings?tab=account"); onClose(); },
        keywords: ["google drive", "drive", "sync", "account", "sign out", "login", "settings"],
      }
    );

    if (onOpenNewHabit) {
      list.push({
        id: "action-new-habit",
        label: "Create New Habit",
        icon: Plus,
        category: "actions",
        action: () => { onOpenNewHabit(); onClose(); },
        keywords: ["create", "new", "habit", "add"],
      });
    }

    if (onOpenNewTodo) {
      list.push({
        id: "action-new-todo",
        label: "Create New Todo",
        icon: Plus,
        category: "actions",
        action: () => { onOpenNewTodo(); onClose(); },
        keywords: ["create", "new", "todo", "task", "add"],
      });
    }

    habits.forEach((h) => {
      list.push({
        id: `habit-${h.id}`,
        label: h.title,
        icon: h.icon,
        iconIsDynamic: true,
        category: "habits",
        accent: h.color,
        action: () => {
          if (location.pathname !== "/") navigate("/");
          window.dispatchEvent(new CustomEvent("w:select-habit", { detail: h.id }));
          onClose();
        },
        keywords: [h.title.toLowerCase(), h.description?.toLowerCase() || "", h.type, h.period],
      });

      list.push({
        id: `detailed-habit-${h.id}`,
        label: `Detailed: ${h.title}`,
        icon: BarChart3,
        category: "actions",
        accent: h.color,
        action: () => {
          navigate(`/analytics?habit=${h.id}`);
          onClose();
        },
        keywords: ["detailed", h.title.toLowerCase()],
      });
    });

    todos.forEach((t) => {
      list.push({
        id: `todo-${t.id}`,
        label: t.title,
        icon: ListChecks,
        category: "todos",
        accent: t.color,
        action: () => {
          if (location.pathname !== "/todos") navigate("/todos");
          onClose();
        },
        keywords: [t.title.toLowerCase(), t.description?.toLowerCase() || "", t.type],
      });
    });

    return list;
  }, [navigate, onClose, habits, todos, onOpenNewHabit, onOpenNewTodo, location.pathname]);

  // ── Filter ───────────────────────────────────────────────────
  const filtered = useMemo(() => {
    if (!query.trim()) {
      return items.filter((i) => i.category === "pages" || i.category === "actions");
    }
    const q = query.toLowerCase().trim();

    if (q.startsWith("detailed")) {
      const rest = q.substring(8).trim();
      return items.filter(
        (item) =>
          item.id.startsWith("detailed-habit-") &&
          (rest === "" || item.keywords.some((kw) => kw.includes(rest)))
      );
    }

    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.includes(q))
    );
  }, [query, items]);

  // ── Natural Language Direct Action ────────────────────────────
  const parsedAction = useMemo(() => {
    return parseNaturalCommand(query, habits, todos);
  }, [query, habits, todos]);

  const directActionItem: CommandItem | null = useMemo(() => {
    if (!parsedAction) return null;
    const isDelete = parsedAction.type.startsWith("DELETE");
    return {
      id: "direct-action-item",
      label: parsedAction.badgeText,
      icon: isDelete ? Trash2 : Plus,
      category: "actions",
      accent: isDelete ? "#ff4d4d" : "var(--accent)",
      action: () => handleExecuteDirectAction(parsedAction),
      keywords: [],
    };
  }, [parsedAction, handleExecuteDirectAction]);

  // ── Precompute grouped items & flat indices without render mutation ──
  const groupedWithIndices = useMemo(() => {
    let cursor = directActionItem ? 1 : 0;
    const groups: { category: CommandCategory; items: IndexedCommandItem[] }[] = [];
    for (const cat of CATEGORY_ORDER) {
      const catItems = filtered.filter((i) => i.category === cat);
      if (catItems.length > 0) {
        const indexed = catItems.map((item) => ({ item, flatIndex: cursor++ }));
        groups.push({ category: cat, items: indexed });
      }
    }
    return groups;
  }, [filtered, directActionItem]);

  const flatFiltered = useMemo(() => {
    const regular = groupedWithIndices.flatMap((g) => g.items.map((x) => x.item));
    return directActionItem ? [directActionItem, ...regular] : regular;
  }, [groupedWithIndices, directActionItem]);

  // Reset selection & armed delete state on query change
  useEffect(() => {
    setSelectedIndex(0);
    setArmedDeleteKey(null);
  }, [query]);

  // Disarm delete confirmation if user navigates away from index 0
  useEffect(() => {
    if (selectedIndex !== 0 && armedDeleteKey) {
      setArmedDeleteKey(null);
    }
  }, [selectedIndex, armedDeleteKey]);

  // Keep selected option scrolled into view on arrow nav
  useEffect(() => {
    const el = itemRefs.current.get(selectedIndex);
    if (el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIndex]);

  // ── Keyboard ─────────────────────────────────────────────────
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (armedDeleteKey) {
          setArmedDeleteKey(null);
          return;
        }
        onClose();
      } else if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (flatFiltered.length > 0) {
          playMechanicalClick();
          setSelectedIndex((i) => {
            const current = Number.isNaN(i) ? 0 : i;
            return (current + 1) % flatFiltered.length;
          });
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (flatFiltered.length > 0) {
          playMechanicalClick();
          setSelectedIndex((i) => {
            const current = Number.isNaN(i) ? 0 : i;
            return (current - 1 + flatFiltered.length) % flatFiltered.length;
          });
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (executing) return;
        if (flatFiltered.length > 0 && !Number.isNaN(selectedIndex)) {
          const target = flatFiltered[selectedIndex];
          if (target && target.id !== "direct-action-item") {
            playMechanicalClick();
          }
          target?.action();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, flatFiltered, selectedIndex, executing, armedDeleteKey]);

  const isDeleteDirect = Boolean(parsedAction?.type.startsWith("DELETE"));
  const currentDeleteKey =
    parsedAction && isDeleteDirect
      ? `${parsedAction.type}:${parsedAction.targetTodo?.id ?? parsedAction.targetHabit?.id ?? parsedAction.title}`
      : null;
  const isDeleteArmed = Boolean(currentDeleteKey && armedDeleteKey === currentDeleteKey);
  const activeOptionId = flatFiltered.length > 0 ? `cmd-opt-${selectedIndex}` : undefined;

  return (
    <motion.div
      className="command-palette__backdrop"
      onClick={onClose}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={TRANSITION_HOT_PATH}
    >
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="command-palette"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, scale: 0.98, y: -8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: -4 }}
        transition={TRANSITION_HOT_PATH}
      >
        <div className="command-palette__input-row">
          <Search size={14} strokeWidth={1.5} aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-busy={executing || undefined}
            aria-label="Search commands or enter natural language command"
            className="command-palette__input t-body"
            type="text"
            placeholder="Search or type: 'todo buy milk tomorrow'..."
            value={query}
            disabled={executing}
            onChange={(e) => setQuery(e.target.value)}
          />
          {executing && (
            <span className="command-palette__executing-badge t-meta">
              <Loader2 size={12} className="command-palette__spin" aria-hidden="true" />
              <span>EXECUTING</span>
            </span>
          )}
        </div>

        <div
          id="command-palette-listbox"
          role="listbox"
          aria-label="Command results"
          className="command-palette__results"
        >
          {parsedAction && (
            <button
              ref={(el) => {
                if (el) itemRefs.current.set(0, el);
                else itemRefs.current.delete(0);
              }}
              id="cmd-opt-0"
              role="option"
              type="button"
              aria-selected={selectedIndex === 0}
              disabled={executing}
              className={`command-palette__direct-action t-body${
                selectedIndex === 0 ? " command-palette__direct-action--selected" : ""
              }${isDeleteDirect ? " command-palette__direct-action--delete" : ""}${
                isDeleteArmed ? " command-palette__direct-action--armed" : ""
              }`}
              onClick={() => handleExecuteDirectAction(parsedAction)}
              onMouseEnter={() => setSelectedIndex(0)}
            >
              {selectedIndex === 0 && (
                <motion.div
                  layoutId="cmd-palette-active-pill"
                  className={`command-palette__item-active-bg${
                    isDeleteDirect ? " command-palette__item-active-bg--delete" : ""
                  }`}
                  transition={TRANSITION_HOT_PATH}
                />
              )}
              <div className="command-palette__direct-action-header">
                <span className="command-palette__direct-action-badge">
                  [ {executing ? "EXECUTING..." : parsedAction.badgeText} ]
                </span>
                <span className="command-palette__direct-action-hint">
                  {executing
                    ? "COMMITTING"
                    : isDeleteArmed
                    ? "[ PRESS ENTER TO DELETE ]"
                    : isDeleteDirect
                    ? "[ ENTER TO ARM ]"
                    : "[ ENTER TO EXECUTE ]"}
                </span>
              </div>
              <div className="command-palette__direct-action-body">
                <span className="command-palette__direct-action-icon" aria-hidden="true">
                  {executing ? (
                    <Loader2 size={16} strokeWidth={1.75} className="command-palette__spin" />
                  ) : isDeleteDirect ? (
                    <Trash2 size={16} strokeWidth={1.5} />
                  ) : (
                    <Plus size={16} strokeWidth={1.5} />
                  )}
                </span>
                <div className="command-palette__direct-action-info">
                  <div className="command-palette__direct-action-title">{parsedAction.title}</div>
                  {parsedAction.detailsHint && (
                    <div className="command-palette__direct-action-details">
                      {isDeleteArmed
                        ? "Press Enter again (or click) to permanently delete. Press Esc to cancel."
                        : parsedAction.detailsHint}
                    </div>
                  )}
                </div>
              </div>
            </button>
          )}

          {flatFiltered.length === 0 ? (
            <div className="command-palette__empty" role="status">
              <div className="command-palette__empty-title t-meta">[ NO MATCHING COMMANDS ]</div>
              <p className="command-palette__empty-hint">
                Try natural language commands:
              </p>
              <div className="command-palette__empty-examples">
                <code>todo buy milk tomorrow</code>
                <code>habit meditate daily</code>
                <code>detailed &lt;habit name&gt;</code>
              </div>
            </div>
          ) : (
            groupedWithIndices.map((group) => (
              <div key={group.category} className="command-palette__section" role="group" aria-label={CATEGORY_LABELS[group.category]}>
                <div className="command-palette__section-label t-meta">
                  [ {CATEGORY_LABELS[group.category]} ]
                </div>
                {group.items.map(({ item, flatIndex }) => {
                  const isSelected = flatIndex === selectedIndex;
                  return (
                    <button
                      ref={(el) => {
                        if (el) itemRefs.current.set(flatIndex, el);
                        else itemRefs.current.delete(flatIndex);
                      }}
                      key={item.id}
                      id={`cmd-opt-${flatIndex}`}
                      role="option"
                      type="button"
                      aria-selected={isSelected}
                      className={`command-palette__item t-body${
                        isSelected ? " command-palette__item--selected" : ""
                      }`}
                      onClick={() => {
                        playMechanicalClick();
                        item.action();
                      }}
                      onMouseEnter={() => setSelectedIndex(flatIndex)}
                    >
                      {isSelected && (
                        <motion.div
                          layoutId="cmd-palette-active-pill"
                          className="command-palette__item-active-bg"
                          transition={TRANSITION_HOT_PATH}
                        />
                      )}
                      {item.iconIsDynamic ? (
                        <LucideIcon
                          name={item.icon as string}
                          size={14}
                          style={item.accent ? { color: item.accent, position: "relative", zIndex: 1 } : { position: "relative", zIndex: 1 }}
                        />
                      ) : (
                        (() => {
                          const Icon = item.icon as LucideIconType;
                          return (
                            <Icon
                              size={14}
                              strokeWidth={1.5}
                              aria-hidden="true"
                              style={item.accent ? { color: item.accent, position: "relative", zIndex: 1 } : { position: "relative", zIndex: 1 }}
                            />
                          );
                        })()
                      )}
                      <span className="command-palette__item-text">{item.label}</span>
                      {isSelected && (
                        <span className="command-palette__item-shortcut t-meta">[ ENTER ]</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
