import { CSSProperties, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Pencil, Pipette } from "lucide-react";
import {
  DayOfWeek,
  TimeBlock,
  TIMETABLE_COLORS,
  TIMETABLE_DAYS,
} from "../types";
import { StreetNpcSprite } from "./StreetNpcSprite";
import { ElevatorCharacter } from "./ElevatorCharacter";
import { TimeInput } from "../../../shared/components/RadialTimePicker/TimeInput";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { HoldToConfirmButton } from "../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import {
  ProgressActionButton,
  ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { Skeleton } from "../../../shared/components/Skeleton/Skeleton";
import { UserStoreContext } from "../../../shared/stores/userStore";
import {
  ELASTIC_PILL_TRANSITION,
  ICON_BLUR_SWAP_VARIANTS,
  MODAL_SPRING_VARIANTS,
  ORIGIN_MENU_VARIANTS,
  SPRING_TACTILE,
} from "../../../shared/constants/motion";
import {
  applyFloorToDays,
  copyDayScheduleToDays,
  getAllDaySchedules,
  getTimetableSettings,
  saveDaySchedule,
  setTimetableNotificationsEnabled,
} from "../services/timetableService";
import {
  computeEmptyVoidsAndFreeTime,
  findActiveBlockIndex,
  findOverlappingBlock,
  formatClockLabel,
  formatDuration,
  formatMinutes,
  getActiveStreetNpcs,
  getBlockDurationMinutes,
  getSortedBlocksForWake,
  getTimeOfDayTheme,
  getWakingWindow,
  isMinuteInBlock,
  parseTimeToMinutes,
  resolveBlockEndMin,
  swapFloorOrder,
  toBuildingRelMin,
} from "../utils/timetableUtils";
import {
  playMechanicalClick,
  playSubtleThud,
} from "../../../shared/services/tactileAudioService";
import { useToast } from "../../../shared/components/Toast/Toast";
import "./TimetablePage.css";

const FAR_TOWERS = [
  { left: "1%", w: 92, h: 420, ant: true },
  { left: "9%", w: 122, h: 560, ant: false },
  { left: "18%", w: 84, h: 380, ant: false },
  { left: "26%", w: 112, h: 490, ant: true },
  { left: "63%", w: 106, h: 520, ant: true },
  { left: "72%", w: 132, h: 610, ant: false },
  { left: "82%", w: 96, h: 440, ant: false },
  { left: "90%", w: 118, h: 530, ant: true },
];

const MID_TOWERS = [
  { left: "3%", w: 116, h: 340, ant: false },
  { left: "14%", w: 136, h: 470, ant: true },
  { left: "25%", w: 96, h: 300, ant: false },
  { left: "67%", w: 100, h: 330, ant: false },
  { left: "76%", w: 142, h: 490, ant: true },
  { left: "88%", w: 112, h: 365, ant: false },
];

type ShopOpening = "none" | "window" | "door" | "wide";

const LEFT_SHOPS: Array<{ w: number; h: number; gap: number; roof: string; opening: ShopOpening; lampAfter?: number }> = [
  { w: 54, h: 46, gap: 1, roof: "slanted", opening: "door" },
  { w: 46, h: 58, gap: 0, roof: "flat", opening: "window", lampAfter: 78 },
  { w: 66, h: 42, gap: 18, roof: "ac", opening: "wide" },
  { w: 48, h: 64, gap: 1, roof: "stepped", opening: "none" },
  { w: 58, h: 50, gap: 0, roof: "gable", opening: "door" },
  { w: 44, h: 40, gap: 22, roof: "flat", opening: "window", lampAfter: 72 },
  { w: 74, h: 68, gap: 1, roof: "ac", opening: "wide" },
  { w: 52, h: 54, gap: 0, roof: "slanted", opening: "window" },
  { w: 60, h: 44, gap: 16, roof: "flat", opening: "door", lampAfter: 84 },
  { w: 48, h: 62, gap: 1, roof: "stepped", opening: "none" },
  { w: 64, h: 50, gap: 0, roof: "gable", opening: "wide" },
  { w: 52, h: 46, gap: 10, roof: "flat", opening: "window" },
];

const RIGHT_SHOPS: Array<{ w: number; h: number; gap: number; roof: string; opening: ShopOpening; lampAfter?: number }> = [
  { w: 48, h: 44, gap: 10, roof: "slanted", opening: "wide" },
  { w: 62, h: 56, gap: 1, roof: "stepped", opening: "door", lampAfter: 74 },
  { w: 44, h: 40, gap: 0, roof: "flat", opening: "window" },
  { w: 56, h: 62, gap: 20, roof: "gable", opening: "none" },
  { w: 68, h: 48, gap: 1, roof: "ac", opening: "wide", lampAfter: 86 },
  { w: 46, h: 54, gap: 0, roof: "slanted", opening: "door" },
  { w: 54, h: 42, gap: 16, roof: "flat", opening: "window" },
  { w: 72, h: 66, gap: 1, roof: "stepped", opening: "wide", lampAfter: 76 },
  { w: 48, h: 46, gap: 0, roof: "gable", opening: "none" },
  { w: 58, h: 52, gap: 18, roof: "flat", opening: "door" },
  { w: 64, h: 44, gap: 1, roof: "ac", opening: "window" },
  { w: 50, h: 58, gap: 8, roof: "slanted", opening: "none" },
];

const PX_PER_MIN = 1.25;
const MIN_SLAB_HEIGHT_PX = 46;

function getCurrentMinutes(): number {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

function getOffsetTopWithin(el: HTMLElement, ancestor: HTMLElement): number {
  let top = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== ancestor) {
    top += cur.offsetTop;
    cur = cur.offsetParent as HTMLElement | null;
  }
  return top;
}

function applyRubberBand(val: number, min: number, max: number, maxOver = 88): number {
  if (val < min) {
    const over = min - val;
    return min - Math.min(maxOver, maxOver * (1 - Math.exp(-over / 180)));
  }
  if (val > max) {
    const over = val - max;
    return max + Math.min(maxOver, maxOver * (1 - Math.exp(-over / 180)));
  }
  return val;
}

function relEndToWallEnd(startMin: number, relEnd: number): number {
  if (relEnd === 1440 && startMin > 0) return 1440;
  return ((relEnd % 1440) + 1440) % 1440 || 1440;
}

function formatDayLabel(day: DayOfWeek): string {
  return TIMETABLE_DAYS.find((td) => td.dayOfWeek === day)?.label || "";
}

export function TimetablePage() {
  const { showToast } = useToast();
  const userStore = useContext(UserStoreContext);
  const wakeUpSetting = userStore?.userDoc?.settings?.wakeUpTime || "07:00";
  const bedTimeSetting = userStore?.userDoc?.settings?.bedTime || "23:00";

  const { wakeMin, bedRelMin, totalSpanMin } = useMemo(
    () => getWakingWindow(wakeUpSetting, bedTimeSetting),
    [wakeUpSetting, bedTimeSetting]
  );
  const wakeMinRef = useRef(wakeMin);
  wakeMinRef.current = wakeMin;
  const towerHeightPx = useMemo(
    () => Math.max(820, Math.round(totalSpanMin * PX_PER_MIN)),
    [totalSpanMin]
  );
  const pxPerMin = towerHeightPx / totalSpanMin;
  const minuteToTopPx = useCallback(
    (relMin: number) => {
      const clamped = Math.max(wakeMin, Math.min(bedRelMin, relMin));
      return (bedRelMin - clamped) * pxPerMin;
    },
    [wakeMin, bedRelMin, pxPerMin]
  );

  const todayDay = new Date().getDay() as DayOfWeek;

  const [schedules, setSchedules] = useState<Record<DayOfWeek, TimeBlock[]>>({
    0: [],
    1: [],
    2: [],
    3: [],
    4: [],
    5: [],
    6: [],
  });
  const schedulesRef = useRef(schedules);
  schedulesRef.current = schedules;
  const [activeDay, setActiveDay] = useState<DayOfWeek>(todayDay);
  const activeDayRef = useRef(activeDay);
  activeDayRef.current = activeDay;
  const [notificationsOn, setNotificationsOn] = useState(true);
  const [editMode, setEditMode] = useState(false);
  const [overviewMode, setOverviewMode] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const focusedIndexRef = useRef(focusedIndex);
  focusedIndexRef.current = focusedIndex;
  const [focusSignal, setFocusSignal] = useState(0);
  const hasLoadedRef = useRef(false);
  const [loading, setLoading] = useState(true);

  // Reduced effects (body.low-graphics or prefers-reduced-motion: reduce)
  const [reducedEffects, setReducedEffects] = useState(() => {
    if (typeof document === "undefined") return false;
    return (
      document.body.classList.contains("low-graphics") ||
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    );
  });
  const reducedEffectsRef = useRef(reducedEffects);
  reducedEffectsRef.current = reducedEffects;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const sync = () => {
      setReducedEffects(
        document.body.classList.contains("low-graphics") || Boolean(mq?.matches)
      );
    };
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    mq?.addEventListener?.("change", sync);
    return () => {
      obs.disconnect();
      mq?.removeEventListener?.("change", sync);
    };
  }, []);

  // Interaction visual state
  const [resizingBlockId, setResizingBlockId] = useState<string | null>(null);
  const [pulsingIds, setPulsingIds] = useState<Record<string, boolean>>({});
  const pulseTimersRef = useRef<Map<string, number>>(new Map());
  const [isHoveringAltStrip, setIsHoveringAltStrip] = useState(false);
  const [hoveredAltIndex, setHoveredAltIndex] = useState<number | null>(null);
  // Live clock
  const [liveMinutes, setLiveMinutes] = useState<number>(getCurrentMinutes);
  const displayMinutes = liveMinutes;

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [fTitle, setFTitle] = useState("");
  const [fStart, setFStart] = useState("09:00");
  const [fEnd, setFEnd] = useState("10:30");
  const [fNote, setFNote] = useState("");
  const [fColor, setFColor] = useState(TIMETABLE_COLORS[0]);
  const [fTargetDays, setFTargetDays] = useState<DayOfWeek[]>([todayDay]);

  // Single-floor multi-day sync modal state
  const [syncFloorBlock, setSyncFloorBlock] = useState<TimeBlock | null>(null);
  const [syncFloorTargets, setSyncFloorTargets] = useState<DayOfWeek[]>([]);
  const [syncActionState, setSyncActionState] = useState<ProgressActionState>("idle");

  // Copy-day modal state
  const [isCopyModalOpen, setIsCopyModalOpen] = useState(false);
  const [copyTargets, setCopyTargets] = useState<DayOfWeek[]>([]);
  const [copyActionState, setCopyActionState] = useState<ProgressActionState>("idle");

  const lastModalTriggerRef = useRef<HTMLElement | null>(null);
  const anyModalOpen = isModalOpen || isCopyModalOpen || Boolean(syncFloorBlock);

  // Camera & parallax refs (cached bounds prevent forced layout reflow every rAF)
  const stageRef = useRef<HTMLDivElement>(null);
  const rigRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const lobbyRef = useRef<HTMLDivElement>(null);
  const farRef = useRef<HTMLDivElement>(null);
  const midRef = useRef<HTMLDivElement>(null);
  const camRef = useRef({
    y: 0,
    targetY: 0,
    scale: 1,
    targetScale: 1,
    isDragging: false,
  });
  const layoutMetricsRef = useRef({
    minY: -400,
    maxY: 24,
    stageH: 680,
    stackTopInRig: 122,
    lobbyBottomInRig: 122 + 820 + 64,
  });
  const wakeCameraRef = useRef<() => void>(() => {});
  const wheelSpringTimerRef = useRef<number | null>(null);
  const [elevatorTopPx, setElevatorTopPx] = useState<number>(40);
  const [chopperTopPx, setChopperTopPx] = useState<number>(40);
  const overviewRef = useRef(overviewMode);
  overviewRef.current = overviewMode;

  // NPC refs
  const npcElsRef = useRef<Record<string, HTMLDivElement | null>>({});

  const triggerPulse = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setPulsingIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = true;
      return next;
    });
    for (const id of ids) {
      const existing = pulseTimersRef.current.get(id);
      if (existing) window.clearTimeout(existing);
      const t = window.setTimeout(() => {
        pulseTimersRef.current.delete(id);
        setPulsingIds((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }, 950);
      pulseTimersRef.current.set(id, t);
    }
  }, []);

  useEffect(() => {
    const timers = pulseTimersRef.current;
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      if (wheelSpringTimerRef.current) window.clearTimeout(wheelSpringTimerRef.current);
    };
  }, []);

  const restoreModalFocus = useCallback(() => {
    const el = lastModalTriggerRef.current;
    lastModalTriggerRef.current = null;
    if (el && typeof el.focus === "function") {
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        el.focus();
      }, 0);
    }
  }, []);

  const focusTimerRef = useRef<number | null>(null);
  const syncCloseTimerRef = useRef<number | null>(null);
  const copyCloseTimerRef = useRef<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      if (syncCloseTimerRef.current) clearTimeout(syncCloseTimerRef.current);
      if (copyCloseTimerRef.current) clearTimeout(copyCloseTimerRef.current);
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const closeFloorModal = useCallback(() => {
    setIsModalOpen(false);
    restoreModalFocus();
  }, [restoreModalFocus]);

  const closeCopyModal = useCallback(() => {
    setIsCopyModalOpen(false);
    setCopyActionState("idle");
    restoreModalFocus();
  }, [restoreModalFocus]);

  const closeSyncModal = useCallback(() => {
    setSyncFloorBlock(null);
    setSyncActionState("idle");
    restoreModalFocus();
  }, [restoreModalFocus]);

  useEffect(() => {
    if (!anyModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        playMechanicalClick();
        if (isModalOpen) closeFloorModal();
        else if (isCopyModalOpen) closeCopyModal();
        else if (syncFloorBlock) closeSyncModal();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [anyModalOpen, isModalOpen, isCopyModalOpen, syncFloorBlock, closeFloorModal, closeCopyModal, closeSyncModal]);

  const chronoBlocks = useMemo(
    () => getSortedBlocksForWake(schedules[activeDay] || [], wakeMin),
    [schedules, activeDay, wakeMin]
  );

  const theme = useMemo(() => getTimeOfDayTheme(displayMinutes), [displayMinutes]);
  const displayRelMinutes = useMemo(() => {
    const rel = toBuildingRelMin(displayMinutes, wakeMin);
    return Math.max(wakeMin, Math.min(bedRelMin, rel));
  }, [displayMinutes, wakeMin, bedRelMin]);
  const displayRelRef = useRef(displayRelMinutes);
  displayRelRef.current = displayRelMinutes;

  const streetPhaseBucket = useMemo(() => {
    const m = ((displayMinutes % 1440) + 1440) % 1440;
    if (m >= 330 && m < 540) return "early_morning";
    if (m >= 540 && m < 1020) return "daytime";
    if (m >= 1020 && m < 1260) return "evening";
    return "night";
  }, [displayMinutes]);
  const streetNpcs = useMemo(
    () => getActiveStreetNpcs(displayMinutes),
    // Only recompute cast when time-of-day bucket changes so 30s clock ticks never reset walkers
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [streetPhaseBucket]
  );

  const liveFloorIdx = useMemo(() => {
    return chronoBlocks.findIndex((b) => isMinuteInBlock(b, displayMinutes));
  }, [chronoBlocks, displayMinutes]);

  // Empty void spans and total free minutes across the user's waking window
  const { voids: emptyVoids, freeMinutes } = useMemo(
    () => computeEmptyVoidsAndFreeTime(chronoBlocks, wakeMin, bedRelMin),
    [chronoBlocks, wakeMin, bedRelMin]
  );

  // Depth meter ticks spanning wakeMin -> bedRelMin (1h / 30m / 15m)
  const depthTicks = useMemo(() => {
    const ticks: number[] = [wakeMin];
    const firstSnap = Math.ceil((wakeMin + 1) / 15) * 15;
    for (let m = firstSnap; m < bedRelMin; m += 15) {
      ticks.push(m);
    }
    if (bedRelMin !== ticks[ticks.length - 1]) {
      ticks.push(bedRelMin);
    }
    return ticks;
  }, [wakeMin, bedRelMin]);

  // Parsed modal range for real-time conflict checking in APPLY TO DAYS & active day validation
  const modalTimeRange = useMemo(() => {
    const s = parseTimeToMinutes(fStart);
    const rawE = parseTimeToMinutes(fEnd);
    const resolved = resolveBlockEndMin(s, rawE, wakeMin, bedRelMin);
    return {
      startMin: s,
      endMin: resolved.endMin,
      isValid: resolved.isValid,
    };
  }, [fStart, fEnd, wakeMin, bedRelMin]);

  const activeDayModalConflict = useMemo(() => {
    if (!isModalOpen || !modalTimeRange.isValid) return null;
    return findOverlappingBlock(
      chronoBlocks,
      modalTimeRange.startMin,
      modalTimeRange.endMin,
      editingBlockId ?? undefined
    );
  }, [isModalOpen, modalTimeRange.isValid, modalTimeRange.startMin, modalTimeRange.endMin, chronoBlocks, editingBlockId]);

  const modalDayConflicts = useMemo(() => {
    if (!isModalOpen || !modalTimeRange.isValid) return [] as Array<{ day: DayOfWeek; label: string; block: TimeBlock }>;
    return TIMETABLE_DAYS.filter((d) => d.dayOfWeek !== activeDay)
      .map((d) => ({
        day: d.dayOfWeek,
        label: d.label,
        block: findOverlappingBlock(
          schedules[d.dayOfWeek] || [],
          modalTimeRange.startMin,
          modalTimeRange.endMin
        ),
      }))
      .filter((x): x is { day: DayOfWeek; label: string; block: TimeBlock } => Boolean(x.block));
  }, [isModalOpen, modalTimeRange.isValid, modalTimeRange.startMin, modalTimeRange.endMin, activeDay, schedules]);

  const syncDayConflicts = useMemo(() => {
    if (!syncFloorBlock) return [] as Array<{ day: DayOfWeek; label: string; block: TimeBlock }>;
    return TIMETABLE_DAYS.filter((d) => d.dayOfWeek !== activeDay)
      .map((d) => ({
        day: d.dayOfWeek,
        label: d.label,
        block: findOverlappingBlock(
          schedules[d.dayOfWeek] || [],
          syncFloorBlock.startMin,
          syncFloorBlock.endMin
        ),
      }))
      .filter((x): x is { day: DayOfWeek; label: string; block: TimeBlock } => Boolean(x.block));
  }, [syncFloorBlock, activeDay, schedules]);

  // Prune newly disabled/conflicting days from fTargetDays whenever start/end time changes
  useEffect(() => {
    if (!isModalOpen) return;
    setFTargetDays((prev) => {
      const next = prev.filter(
        (d) =>
          d === activeDay ||
          (modalTimeRange.isValid &&
            !findOverlappingBlock(
              schedules[d] || [],
              modalTimeRange.startMin,
              modalTimeRange.endMin
            ))
      );
      return next.length === prev.length ? prev : next;
    });
  }, [isModalOpen, activeDay, modalTimeRange.isValid, modalTimeRange.startMin, modalTimeRange.endMin, schedules]);

  const copyOverwriteInfo = useMemo(() => {
    const overwriteDays = copyTargets.filter((d) => (schedules[d]?.length || 0) > 0);
    const floorCount = overwriteDays.reduce<number>(
      (sum, d) => sum + (schedules[d]?.length || 0),
      0
    );
    return { overwriteDaysCount: overwriteDays.length, floorCount };
  }, [copyTargets, schedules]);

  const focusFloor = useCallback((idx: number) => {
    setFocusedIndex(idx);
    setFocusSignal((n) => n + 1);
  }, []);

  // Load saved schedules & settings
  const loadData = useCallback(async () => {
    try {
      const [allDays, settings] = await Promise.all([
        getAllDaySchedules(),
        getTimetableSettings(),
      ]);
      setSchedules(allDays);
      setNotificationsOn(settings.notificationsEnabled);
      if (!hasLoadedRef.current) {
        hasLoadedRef.current = true;
        const initialIdx = findActiveBlockIndex(
          allDays[todayDay] || [],
          getCurrentMinutes(),
          wakeMinRef.current
        );
        setFocusedIndex(initialIdx);
      }
    } catch (err) {
      console.error("[TimetablePage] Failed to load timetable:", err);
      showToast("[ ERROR: FAILED TO LOAD TIMETABLE ]");
    } finally {
      setLoading(false);
    }
  }, [todayDay, showToast]);

  useEffect(() => {
    loadData();
    const handleSync = () => loadData();
    window.addEventListener("w:data-synced", handleSync);
    window.addEventListener("w:timetable-updated", handleSync);
    return () => {
      window.removeEventListener("w:data-synced", handleSync);
      window.removeEventListener("w:timetable-updated", handleSync);
    };
  }, [loadData]);

  // Tick real clock every 30s
  useEffect(() => {
    const id = window.setInterval(() => {
      setLiveMinutes(getCurrentMinutes());
    }, 30000);
    return () => clearInterval(id);
  }, []);

  const measureCameraBounds = useCallback(() => {
    const stage = stageRef.current;
    const rig = rigRef.current;
    const stack = stackRef.current;
    const lobby = lobbyRef.current;
    const stageH = stage?.clientHeight || 680;

    let stackTopInRig = 122;
    let lobbyBottomInRig = 122 + towerHeightPx + 64;

    if (rig && stack && lobby) {
      stackTopInRig = getOffsetTopWithin(stack, rig);
      lobbyBottomInRig = getOffsetTopWithin(lobby, rig) + lobby.offsetHeight;
    }

    const minY = Math.min(0, stageH - lobbyBottomInRig - 70);
    const maxY = Math.max(24, stageH * 0.28 - stackTopInRig);
    const next = { minY, maxY, stageH, stackTopInRig, lobbyBottomInRig };
    layoutMetricsRef.current = next;
    return next;
  }, [towerHeightPx]);

  useLayoutEffect(() => {
    measureCameraBounds();
    const ro = new ResizeObserver(() => {
      measureCameraBounds();
      wakeCameraRef.current();
    });
    if (stageRef.current) ro.observe(stageRef.current);
    if (stackRef.current) ro.observe(stackRef.current);
    if (lobbyRef.current) ro.observe(lobbyRef.current);
    return () => ro.disconnect();
  }, [measureCameraBounds, loading]);

  const focusCameraOnIndex = useCallback(
    (idx: number, isOverview = overviewRef.current) => {
      const stack = stackRef.current;
      if (!stageRef.current || !stack || !lobbyRef.current) return;

      const { minY, maxY, stageH, stackTopInRig, lobbyBottomInRig } = measureCameraBounds();
      const buildingH = lobbyBottomInRig || towerHeightPx + 170;

      if (isOverview) {
        const fitScale = Math.max(0.3, Math.min(0.72, (stageH - 44) / buildingH));
        camRef.current.targetScale = fitScale;
        camRef.current.targetY = stageH - buildingH * fitScale - 16;
        wakeCameraRef.current();
        return;
      }

      camRef.current.targetScale = 1;
      const targetEl = stack.querySelector(
        `.timetable-slab[data-chrono-index="${idx}"]`
      ) as HTMLElement | null;
      const centerY = targetEl
        ? stackTopInRig + targetEl.offsetTop + targetEl.offsetHeight / 2
        : stackTopInRig + minuteToTopPx(displayRelRef.current);
      camRef.current.targetY = Math.max(minY, Math.min(maxY, stageH / 2 - centerY));
      wakeCameraRef.current();
    },
    [measureCameraBounds, minuteToTopPx, towerHeightPx]
  );

  // Recenter ONLY on initial load, day switch, overview toggle, or explicit focus signal (never edit/resize/delete)
  useEffect(() => {
    if (loading) return;
    const id = requestAnimationFrame(() =>
      focusCameraOnIndex(focusedIndexRef.current, overviewMode)
    );
    return () => cancelAnimationFrame(id);
  }, [loading, activeDay, overviewMode, focusSignal, focusCameraOnIndex]);

  // Smooth 60fps camera + grounded parallax loop (sleeps when settled, zero layout reads per frame)
  useEffect(() => {
    let rafId = 0;

    const applyTransforms = () => {
      const cam = camRef.current;
      const { minY } = layoutMetricsRef.current;
      if (rigRef.current) {
        rigRef.current.style.transform = `translate3d(0, ${cam.y.toFixed(2)}px, 0) scale(${cam.scale.toFixed(4)})`;
      }
      const progress = minY < 0 ? Math.max(0, Math.min(1, (cam.y - minY) / -minY)) : 0;
      const farShift = overviewRef.current ? 0 : progress * 65;
      const midShift = overviewRef.current ? 0 : progress * 125;

      if (farRef.current) farRef.current.style.transform = `translate3d(0, ${farShift.toFixed(1)}px, 0)`;
      if (midRef.current) midRef.current.style.transform = `translate3d(0, ${midShift.toFixed(1)}px, 0)`;
    };

    const tick = () => {
      const cam = camRef.current;
      const { minY, maxY } = layoutMetricsRef.current;

      if (reducedEffectsRef.current) {
        const clampedTarget = cam.isDragging
          ? cam.targetY
          : Math.max(minY, Math.min(maxY, cam.targetY));
        cam.targetY = clampedTarget;
        cam.y = clampedTarget;
        cam.scale = cam.targetScale;
        applyTransforms();
        rafId = 0;
        return;
      }

      // Spring overscroll smoothly back inside bounds once released
      if (!cam.isDragging && wheelSpringTimerRef.current === null) {
        if (cam.targetY < minY) {
          cam.targetY += (minY - cam.targetY) * 0.22;
          if (Math.abs(minY - cam.targetY) < 0.35) cam.targetY = minY;
        } else if (cam.targetY > maxY) {
          cam.targetY += (maxY - cam.targetY) * 0.22;
          if (Math.abs(maxY - cam.targetY) < 0.35) cam.targetY = maxY;
        }
      }

      cam.y += (cam.targetY - cam.y) * 0.2;
      cam.scale += (cam.targetScale - cam.scale) * 0.18;
      applyTransforms();

      const outOfBounds = cam.targetY < minY - 0.1 || cam.targetY > maxY + 0.1;
      const settled =
        !cam.isDragging &&
        !outOfBounds &&
        Math.abs(cam.targetY - cam.y) < 0.15 &&
        Math.abs(cam.targetScale - cam.scale) < 0.0005;

      if (settled) {
        cam.y = cam.targetY;
        cam.scale = cam.targetScale;
        applyTransforms();
        rafId = 0;
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    const wake = () => {
      if (rafId === 0) {
        rafId = requestAnimationFrame(tick);
      }
    };
    wakeCameraRef.current = wake;
    wake();

    return () => {
      wakeCameraRef.current = () => {};
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, []);

  // Anchor glass elevator cab & searchlight chopper flush to the actual rendered live floor slab
  useLayoutEffect(() => {
    const CAB_HEIGHT = 62;
    const CHOPPER_HALF = 42;
    const updateAnchor = () => {
      const stack = stackRef.current;
      if (!stack) return;

      if (liveFloorIdx !== -1) {
        const slab = stack.querySelector(
          `.timetable-slab[data-chrono-index="${liveFloorIdx}"]`
        ) as HTMLElement | null;
        if (slab) {
          setElevatorTopPx(
            Math.max(4, Math.min(towerHeightPx - CAB_HEIGHT, slab.offsetTop + slab.offsetHeight - CAB_HEIGHT))
          );
          setChopperTopPx(
            Math.max(12, Math.min(towerHeightPx - 64, slab.offsetTop + slab.offsetHeight / 2 - CHOPPER_HALF))
          );
          return;
        }
      }

      const liveLinePx = minuteToTopPx(displayRelMinutes);
      setElevatorTopPx(
        Math.max(4, Math.min(towerHeightPx - CAB_HEIGHT, liveLinePx - CAB_HEIGHT))
      );
      setChopperTopPx(
        Math.max(12, Math.min(towerHeightPx - 64, liveLinePx - CHOPPER_HALF))
      );
    };

    updateAnchor();
    const stack = stackRef.current;
    if (!stack) return;
    const ro = new ResizeObserver(updateAnchor);
    ro.observe(stack);
    stack.querySelectorAll(".timetable-slab").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [loading, activeDay, chronoBlocks, liveFloorIdx, editMode, focusedIndex, displayRelMinutes, minuteToTopPx, towerHeightPx]);

  // GTA-style Street NPC simulation: pauses cleanly when reducedEffects is active
  useEffect(() => {
    const SHOP_POIS = [760, 920, 1680, 1890];
    const state = streetNpcs.map((n, idx) => ({
      ...n,
      x: (n.startX + idx * 110) % 2560,
      bob: Math.random() * Math.PI * 2,
      isPaused: false,
      pauseMs: 0,
      cooldownMs: 3000 + idx * 1100,
    }));

    const placeStatic = () => {
      for (const n of state) {
        const el = npcElsRef.current[n.id];
        if (el) {
          el.classList.add("is-paused");
          el.style.transform = `translate3d(${n.x.toFixed(1)}px, 0px, 0) scaleX(${n.dir})`;
        }
      }
    };

    if (reducedEffects) {
      placeStatic();
      return;
    }

    for (const n of state) {
      npcElsRef.current[n.id]?.classList.remove("is-paused");
    }

    let rafId = 0;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const dtMs = dtSec * 1000;

      for (const n of state) {
        if (n.cooldownMs > 0) n.cooldownMs -= dtMs;

        const el = npcElsRef.current[n.id];

        if (n.isPaused) {
          n.pauseMs -= dtMs;
          if (n.pauseMs <= 0) {
            n.isPaused = false;
            n.cooldownMs = 5500 + Math.random() * 4500;
            el?.classList.remove("is-paused");
          }
        } else {
          n.x += n.speed * 60 * n.dir * dtSec;
          n.bob += (n.shape === "jogger" ? 12 : 7.8) * dtSec;

          if (n.x > 2720) n.x = -120;
          if (n.x < -120) n.x = 2720;

          if (
            n.cooldownMs <= 0 &&
            (n.bias === "window_shop" || n.bias === "lamp_pause" || n.bias === "lobby_visit") &&
            SHOP_POIS.some((px) => Math.abs(n.x - px) < 6)
          ) {
            n.isPaused = true;
            n.pauseMs = 2200 + Math.random() * 2000;
            el?.classList.add("is-paused");
          }
        }

        if (el) {
          const yBob = !n.isPaused ? Math.abs(Math.sin(n.bob)) * (n.shape === "jogger" ? 1.4 : 0.45) : 0;
          el.style.transform = `translate3d(${n.x.toFixed(1)}px, ${(-yBob).toFixed(1)}px, 0) scaleX(${n.dir})`;
        }
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [streetNpcs, reducedEffects]);

  // Smooth 60fps wheel with gentle rubber-band overscroll
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (overviewMode) {
      setOverviewMode(false);
      return;
    }
    const { minY, maxY } = layoutMetricsRef.current;
    const cam = camRef.current;
    const proposed = cam.targetY - e.deltaY * 0.9;
    const outOfRange = proposed < minY || proposed > maxY;
    cam.targetY = reducedEffectsRef.current
      ? Math.max(minY, Math.min(maxY, proposed))
      : applyRubberBand(proposed, minY, maxY, 84);

    if (outOfRange && !reducedEffectsRef.current) {
      if (wheelSpringTimerRef.current) window.clearTimeout(wheelSpringTimerRef.current);
      wheelSpringTimerRef.current = window.setTimeout(() => {
        wheelSpringTimerRef.current = null;
        wakeCameraRef.current();
      }, 110);
    }
    wakeCameraRef.current();
  };

  // Drag sky to pan smoothly with rubber-band overscroll
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (
      target.closest(".timetable-slab") ||
      target.closest(".timetable-empty-void") ||
      target.closest(".timetable-hud-left") ||
      target.closest(".timetable-hud-right") ||
      target.closest(".timetable-altitude-strip")
    ) {
      return;
    }
    const stage = stageRef.current;
    stage?.classList.add("panning");
    const cam = camRef.current;
    cam.isDragging = true;
    if (wheelSpringTimerRef.current) {
      window.clearTimeout(wheelSpringTimerRef.current);
      wheelSpringTimerRef.current = null;
    }
    const startY = e.clientY;
    const origY = cam.targetY;
    const { minY, maxY } = layoutMetricsRef.current;

    const onMove = (ev: PointerEvent) => {
      const raw = origY + (ev.clientY - startY);
      cam.targetY = reducedEffectsRef.current
        ? Math.max(minY, Math.min(maxY, raw))
        : applyRubberBand(raw, minY, maxY, 92);
      wakeCameraRef.current();
    };
    const onUp = () => {
      stage?.classList.remove("panning");
      cam.isDragging = false;
      cam.targetY = Math.max(minY, Math.min(maxY, cam.targetY));
      wakeCameraRef.current();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const persistDayBlocks = useCallback(
    async (day: DayOfWeek, nextBlocks: TimeBlock[], revertSnapshot?: TimeBlock[]) => {
      const sorted = getSortedBlocksForWake(nextBlocks, wakeMinRef.current);
      const prev = revertSnapshot ?? schedulesRef.current[day] ?? [];
      setSchedules((p) => ({ ...p, [day]: sorted }));
      try {
        await saveDaySchedule(day, sorted);
        return true;
      } catch (err) {
        console.error("[TimetablePage] Save failed:", err);
        setSchedules((p) => ({ ...p, [day]: prev }));
        showToast("[ ERROR: FAILED TO SAVE FLOOR — REVERTED ]");
        return false;
      }
    },
    [showToast]
  );

  const openModal = (block: TimeBlock | null, defaultStart = 840, defaultEnd = 930) => {
    lastModalTriggerRef.current = document.activeElement as HTMLElement | null;
    playMechanicalClick();
    if (block) {
      setEditingBlockId(block.id);
      setFTitle(block.title);
      setFStart(formatMinutes(block.startMin));
      setFEnd(formatMinutes(block.endMin));
      setFNote(block.note);
      setFColor(block.color);
      setFTargetDays([activeDay]);
    } else {
      setEditingBlockId(null);
      setFTitle("");
      setFStart(formatMinutes(defaultStart));
      setFEnd(formatMinutes(defaultEnd));
      setFNote("");
      setFColor(TIMETABLE_COLORS[0]);
      setFTargetDays([activeDay]);
    }
    setIsModalOpen(true);
  };

  const handleSaveFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = fTitle.trim();
    if (!title) return;
    const startMin = parseTimeToMinutes(fStart);
    const parsedEnd = parseTimeToMinutes(fEnd);
    const resolved = resolveBlockEndMin(startMin, parsedEnd, wakeMin, bedRelMin);
    if (!resolved.isValid) {
      showToast("[ INVALID TIME: END MUST BE AT LEAST 15M AFTER START ]");
      return;
    }
    const endMin = resolved.endMin;

    const currentDayBlocks = schedulesRef.current[activeDay] || [];
    const activeConflict = findOverlappingBlock(
      currentDayBlocks,
      startMin,
      endMin,
      editingBlockId ?? undefined
    );
    if (activeConflict) {
      showToast(
        `[ CONFLICT: ${activeConflict.title} (${formatMinutes(activeConflict.startMin)}–${formatMinutes(activeConflict.endMin)}) ]`
      );
      return;
    }

    const note = fNote.trim();
    const prevActiveSnapshot = [...currentDayBlocks];
    const isEditing = Boolean(editingBlockId);

    let next: TimeBlock[];
    let targetId = editingBlockId;
    if (editingBlockId) {
      next = currentDayBlocks.map((b) =>
        b.id === editingBlockId
          ? { ...b, title, startMin, endMin, note, color: fColor }
          : b
      );
    } else {
      targetId = `blk_${Date.now()}`;
      next = [
        ...currentDayBlocks,
        { id: targetId, title, startMin, endMin, note, color: fColor },
      ];
    }

    const extraDays = fTargetDays.filter(
      (d) =>
        d !== activeDay &&
        !findOverlappingBlock(schedulesRef.current[d] || [], startMin, endMin)
    );
    const prevExtraSnapshots: Array<{ day: DayOfWeek; blocks: TimeBlock[] }> = extraDays.map((d) => ({
      day: d,
      blocks: [...(schedulesRef.current[d] || [])],
    }));

    closeFloorModal();
    playMechanicalClick();
    const savedOk = await persistDayBlocks(activeDay, next, prevActiveSnapshot);
    if (!savedOk) return;

    if (targetId) triggerPulse([targetId]);

    const sortedNext = getSortedBlocksForWake(next, wakeMin);
    const newIdx = sortedNext.findIndex((b) => b.id === targetId);
    if (!isEditing && newIdx !== -1) {
      focusFloor(newIdx);
    } else if (newIdx !== -1) {
      setFocusedIndex(newIdx);
    }

    if (extraDays.length > 0) {
      try {
        const updated = await applyFloorToDays(
          { title, startMin, endMin, note, color: fColor },
          extraDays,
          { ...schedulesRef.current, [activeDay]: sortedNext }
        );
        setSchedules(updated);
        showToast(`[ ${isEditing ? "UPDATED" : "ADDED"} "${title}" ON ${extraDays.length + 1} DAYS ]`, {
          actionLabel: "UNDO",
          duration: 6000,
          onAction: () => {
            void persistDayBlocks(activeDay, prevActiveSnapshot);
            for (const snap of prevExtraSnapshots) {
              void persistDayBlocks(snap.day, snap.blocks);
            }
          },
        });
      } catch (err) {
        console.error("[TimetablePage] Multi-day apply failed:", err);
        showToast("[ ERROR: SAVED TODAY, FAILED TO APPLY TO OTHER DAYS ]");
      }
    } else {
      showToast(`[ ${isEditing ? "UPDATED" : "ADDED"} "${title}" ]`, {
        actionLabel: "UNDO",
        duration: 5500,
        onAction: () => {
          void persistDayBlocks(activeDay, prevActiveSnapshot);
        },
      });
    }
  };

  const handleOpenSyncFloorModal = (block: TimeBlock) => {
    lastModalTriggerRef.current = document.activeElement as HTMLElement | null;
    playMechanicalClick();
    setSyncActionState("idle");
    setSyncFloorBlock(block);
    setSyncFloorTargets([]);
  };

  const handleConfirmSyncFloor = async () => {
    if (!syncFloorBlock) return;
    const targets = syncFloorTargets.filter(
      (d) =>
        d !== activeDay &&
        !findOverlappingBlock(
          schedulesRef.current[d] || [],
          syncFloorBlock.startMin,
          syncFloorBlock.endMin
        )
    );
    if (targets.length === 0) return;
    playMechanicalClick();
    setSyncActionState("busy");
    try {
      const prevSnapshots = targets.map((d) => ({
        day: d,
        blocks: [...(schedulesRef.current[d] || [])],
      }));
      const updated = await applyFloorToDays(
        {
          title: syncFloorBlock.title,
          startMin: syncFloorBlock.startMin,
          endMin: syncFloorBlock.endMin,
          note: syncFloorBlock.note,
          color: syncFloorBlock.color,
        },
        targets,
        schedulesRef.current
      );
      setSchedules(updated);
      setSyncActionState("success");
      const labels = targets.map(formatDayLabel).filter(Boolean).join(", ");
      const syncedTitle = syncFloorBlock.title;
      if (syncCloseTimerRef.current) clearTimeout(syncCloseTimerRef.current);
      syncCloseTimerRef.current = window.setTimeout(() => {
        syncCloseTimerRef.current = null;
        if (!mountedRef.current) return;
        closeSyncModal();
        showToast(`[ SYNCED "${syncedTitle}" TO ${labels} ]`, {
          actionLabel: "UNDO",
          duration: 6000,
          onAction: () => {
            for (const snap of prevSnapshots) {
              void persistDayBlocks(snap.day, snap.blocks);
            }
          },
        });
      }, 480);
    } catch (err) {
      console.error("[TimetablePage] Sync floor failed:", err);
      setSyncActionState("error");
      showToast("[ ERROR: FAILED TO SYNC FLOOR ]");
    }
  };

  const handleToggleNotifs = async () => {
    playMechanicalClick();
    const next = !notificationsOn;
    setNotificationsOn(next);
    try {
      await setTimetableNotificationsEnabled(next);
      showToast(next ? "[ TIMETABLE NOTIFS ON ]" : "[ TIMETABLE NOTIFS OFF ]");
    } catch (err) {
      console.error("[TimetablePage] Notif toggle failed:", err);
      setNotificationsOn(!next);
      showToast("[ ERROR: FAILED TO UPDATE NOTIFICATIONS ]");
    }
  };

  const handleOpenCopyModal = () => {
    lastModalTriggerRef.current = document.activeElement as HTMLElement | null;
    playMechanicalClick();
    setCopyActionState("idle");
    setCopyTargets([]);
    setIsCopyModalOpen(true);
  };

  const handleConfirmCopyDays = async () => {
    const targets = copyTargets.filter((d) => d !== activeDay);
    if (targets.length === 0) return;
    playMechanicalClick();
    setCopyActionState("busy");
    const prevSnapshots = targets.map((d) => ({
      day: d,
      blocks: [...(schedulesRef.current[d] || [])],
    }));
    try {
      await copyDayScheduleToDays(chronoBlocks, targets);
      await loadData();
      setCopyActionState("success");
      const labels = targets.map(formatDayLabel).filter(Boolean).join(", ");
      if (copyCloseTimerRef.current) clearTimeout(copyCloseTimerRef.current);
      copyCloseTimerRef.current = window.setTimeout(() => {
        copyCloseTimerRef.current = null;
        if (!mountedRef.current) return;
        closeCopyModal();
        showToast(`[ COPIED TO ${labels} ]`, {
          actionLabel: "UNDO",
          duration: 6000,
          onAction: () => {
            for (const snap of prevSnapshots) {
              void persistDayBlocks(snap.day, snap.blocks);
            }
          },
        });
      }, 480);
    } catch (err) {
      console.error("[TimetablePage] Copy failed:", err);
      setCopyActionState("error");
      showToast("[ ERROR: FAILED TO COPY SCHEDULE ]");
    }
  };

  return (
    <div className="timetable-page">
      <header className="timetable-topbar">
        <div className="timetable-topbar__left">
          <span className="t-label" style={{ color: "var(--accent)" }}>
            [ TIMETABLE ]
          </span>
          <div className="timetable-days">
            {TIMETABLE_DAYS.map((d) => {
              const count = (schedules[d.dayOfWeek] || []).length;
              const isActive = activeDay === d.dayOfWeek;
              return (
                <button
                  key={d.dayOfWeek}
                  type="button"
                  aria-pressed={isActive}
                  className={`timetable-day-btn ${isActive ? "active" : ""}`}
                  onClick={() => {
                    playMechanicalClick();
                    setActiveDay(d.dayOfWeek);
                    focusFloor(
                      findActiveBlockIndex(
                        schedules[d.dayOfWeek] || [],
                        displayMinutes,
                        wakeMin
                      )
                    );
                  }}
                >
                  {isActive && (
                    <motion.span
                      layoutId="timetable-day-pill"
                      className="timetable-day-btn__pill"
                      transition={ELASTIC_PILL_TRANSITION}
                      aria-hidden="true"
                    />
                  )}
                  <span className="timetable-day-btn__label">
                    {count > 0 ? `${d.label} (${count})` : d.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="timetable-topbar__actions">
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            transition={SPRING_TACTILE}
            className="timetable-btn timetable-btn--primary"
            onClick={() => {
              playMechanicalClick();
              setOverviewMode((p) => !p);
            }}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={overviewMode ? "full" : "focus"}
                className="timetable-btn__swap"
                variants={ICON_BLUR_SWAP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
              >
                {overviewMode ? "[ VIEW: FULL BUILDING ]" : "[ VIEW: FOCUS ]"}
              </motion.span>
            </AnimatePresence>
          </motion.button>
          <button
            type="button"
            className="timetable-btn"
            onClick={() => {
              playMechanicalClick();
              setOverviewMode(false);
              focusFloor(findActiveBlockIndex(chronoBlocks, displayMinutes, wakeMin));
            }}
          >
            [ ELEVATOR TO NOW ]
          </button>
          <motion.button
            type="button"
            whileTap={{ scale: 0.96 }}
            transition={SPRING_TACTILE}
            className={`timetable-btn ${notificationsOn ? "timetable-btn--on" : ""}`}
            onClick={handleToggleNotifs}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={notificationsOn ? "on" : "off"}
                className="timetable-btn__swap"
                variants={ICON_BLUR_SWAP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
              >
                {notificationsOn ? "[ NOTIFS: ON ]" : "[ NOTIFS: OFF ]"}
              </motion.span>
            </AnimatePresence>
          </motion.button>
          <AnimatePresence initial={false}>
            {editMode && (
              <motion.button
                key="copy-day-btn"
                type="button"
                initial={{ opacity: 0, scale: 0.92, x: 6 }}
                animate={{ opacity: 1, scale: 1, x: 0 }}
                exit={{ opacity: 0, scale: 0.92, x: 6 }}
                transition={SPRING_TACTILE}
                whileTap={{ scale: 0.96 }}
                className="timetable-btn"
                onClick={handleOpenCopyModal}
              >
                [ COPY DAY ]
              </motion.button>
            )}
          </AnimatePresence>
          <button
            type="button"
            className="timetable-btn timetable-btn--primary"
            onClick={() => openModal(null)}
          >
            [ + ADD FLOOR ]
          </button>
        </div>
      </header>

      <main
        ref={stageRef}
        className={`timetable-stage ${editMode ? "edit-mode" : ""} ${
          isHoveringAltStrip || anyModalOpen ? "is-focus-staged" : ""
        }`}
        style={{ background: theme.skyGradient }}
        onWheel={handleWheel}
        onPointerDown={handleStagePointerDown}
      >
        <div className="timetable-sky-stars" style={{ opacity: theme.starsOpacity }} />
        <div className="timetable-ambient-tint" style={{ background: theme.ambientOverlay }} />

        {/* Grounded Parallax Skyline */}
        <div ref={farRef} className="timetable-skyline-layer timetable-skyline-far">
          <div className="timetable-skyline-skirt" />
          {FAR_TOWERS.map((t, i) => (
            <div
              key={i}
              className="timetable-bg-tower"
              style={{ left: t.left, width: `${t.w}px`, height: `${t.h}px` }}
            >
              {t.ant && <div className="timetable-bg-antenna" />}
              <div className="timetable-bg-windows" />
            </div>
          ))}
        </div>

        <div ref={midRef} className="timetable-skyline-layer timetable-skyline-mid">
          <div className="timetable-skyline-skirt" />
          {MID_TOWERS.map((t, i) => (
            <div
              key={i}
              className="timetable-bg-tower"
              style={{ left: t.left, width: `${t.w}px`, height: `${t.h}px` }}
            >
              {t.ant && <div className="timetable-bg-antenna" />}
              <div className="timetable-bg-windows" />
            </div>
          ))}
        </div>

        <div className="timetable-horizon-glow" style={{ background: theme.horizonGlow }} />

        {/* Foreground Center Timetable Building */}
        <div ref={rigRef} className="timetable-camera-rig">
          <div className="timetable-building-shell">
            <div className="timetable-roof-crown">
              <div className="timetable-roof-spire" />
              <div className="timetable-roof-penthouse">
                [ ROOFTOP // SLEEP {formatClockLabel(bedRelMin)} ]
              </div>
              <div className="timetable-roof-cornice" />
            </div>

            <div className="timetable-body-row">
              {/* Time-of-Day Graduated Depth Meter synced to User Wake -> Bedtime */}
              <div className="timetable-depth-meter">
                {depthTicks.map((m) => {
                  const topPct = ((bedRelMin - m) / totalSpanMin) * 100;
                  const isHour = m % 60 === 0;
                  const isHalf = m % 60 === 30;
                  const cls = isHour
                    ? "timetable-depth-tick--hour"
                    : isHalf
                      ? "timetable-depth-tick--half"
                      : "timetable-depth-tick--quarter";
                  return (
                    <div
                      key={m}
                      className={`timetable-depth-tick ${cls}`}
                      style={{ top: `${topPct.toFixed(3)}%` }}
                    >
                      {isHour && <span>{formatClockLabel(m)}</span>}
                      <span className="timetable-depth-stroke" />
                    </div>
                  );
                })}

                <div
                  className="timetable-depth-needle"
                  style={{
                    top: `${(((bedRelMin - displayRelMinutes) / totalSpanMin) * 100).toFixed(3)}%`,
                  }}
                >
                  <span className="timetable-depth-pill">{formatMinutes(displayMinutes)}</span>
                  <span className="timetable-depth-line" />
                </div>
              </div>

              {/* Full-Height User Wake-to-Bed Building Frame with Interactive Empty Voids & Floor Slabs */}
              <div
                ref={stackRef}
                className="timetable-building-frame"
                style={{ height: `${towerHeightPx}px` }}
              >
                {loading ? (
                  <div
                    className="timetable-skeleton-tower"
                    role="status"
                    aria-label="Loading timetable floors"
                  >
                    {[
                      { top: "6%", height: "12%", titleW: "56%" },
                      { top: "22%", height: "18%", titleW: "68%" },
                      { top: "44%", height: "10%", titleW: "48%" },
                      { top: "59%", height: "16%", titleW: "62%" },
                      { top: "80%", height: "12%", titleW: "52%" },
                    ].map((bar, idx) => (
                      <div
                        key={idx}
                        className="timetable-skeleton-floor"
                        style={{ top: bar.top, height: bar.height }}
                      >
                        <div className="timetable-skeleton-floor__meta">
                          <Skeleton width={40} height={10} radius={3} />
                          <Skeleton width={88} height={10} radius={3} />
                        </div>
                        <Skeleton width={bar.titleW} height={14} radius={3} />
                        <Skeleton width="38%" height={9} radius={3} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <>
                    {/* Empty Void Slots for all unscheduled time spans */}
                    {emptyVoids.map((voidSpan) => {
                      const topPx = minuteToTopPx(voidSpan.relEnd);
                      const heightPx = Math.max(14, (voidSpan.relEnd - voidSpan.relStart) * pxPerMin);
                      const dur = voidSpan.relEnd - voidSpan.relStart;
                      const modalStart = voidSpan.relStart % 1440;
                      const maxBlockEnd =
                        voidSpan.relStart >= 1440
                          ? voidSpan.relEnd % 1440 || 1440
                          : voidSpan.relEnd > 1440
                            ? 1440
                            : Math.min(1440, voidSpan.relEnd);
                      const suggestedEnd = Math.min(maxBlockEnd, modalStart + 90);
                      const isTiny = heightPx < 44;

                      return (
                        <button
                          key={`void_${voidSpan.relStart}_${voidSpan.relEnd}`}
                          type="button"
                          className={`timetable-empty-void ${isTiny ? "is-tiny" : ""}`}
                          style={{ top: `${topPx}px`, height: `${heightPx}px` }}
                          onClick={() => openModal(null, modalStart, suggestedEnd)}
                          title={`Add floor between ${formatClockLabel(voidSpan.relStart)} and ${formatClockLabel(voidSpan.relEnd)}`}
                        >
                          {!isTiny && (
                            <span className="timetable-empty-void__meta">
                              [ EMPTY // {formatClockLabel(voidSpan.relStart)} – {formatClockLabel(voidSpan.relEnd)} · {formatDuration(dur)} ]
                            </span>
                          )}
                          <span className="timetable-empty-void__cta">[ + ADD FLOOR ]</span>
                        </button>
                      );
                    })}

                    {/* Scheduled Floor Slabs positioned proportionally to User Wake-to-Bed Window */}
                    <AnimatePresence initial={false}>
                    {chronoBlocks.map((block, chronoIdx) => {
                      const relStart = toBuildingRelMin(block.startMin, wakeMin);
                      const dur = getBlockDurationMinutes(block);
                      const relEnd = relStart + dur;
                      const visStart = Math.max(wakeMin, Math.min(bedRelMin, relStart));
                      const visEnd = Math.max(wakeMin, Math.min(bedRelMin, relEnd));
                      const rawHeight = Math.max(0, (visEnd - visStart) * pxPerMin);
                      const heightPx = Math.max(MIN_SLAB_HEIGHT_PX, rawHeight);
                      const topPx = Math.max(0, Math.min(towerHeightPx - heightPx, minuteToTopPx(visEnd)));
                      const isLive = chronoIdx === liveFloorIdx;
                      const isCompact = rawHeight < 68;
                      const isSelected = chronoIdx === focusedIndex;
                      const isStageLit =
                        hoveredAltIndex !== null
                          ? chronoIdx === hoveredAltIndex
                          : chronoIdx === focusedIndex;
                      const isResizing = resizingBlockId === block.id;
                      const isPulsing = Boolean(pulsingIds[block.id]);
                      const floorNum = String(chronoIdx + 1).padStart(2, "0");

                      // Collision / boundary checks for -15M and +15M buttons
                      const isTopFloor = chronoIdx === chronoBlocks.length - 1;
                      const isBottomFloor = chronoIdx === 0;
                      const minus15Disabled = dur <= 15;
                      const plus15RelEnd = relEnd + 15;
                      const plus15WallEnd = relEndToWallEnd(block.startMin, plus15RelEnd);
                      const plus15Conflict =
                        plus15RelEnd > bedRelMin
                          ? null
                          : findOverlappingBlock(chronoBlocks, block.startMin, plus15WallEnd, block.id);
                      const plus15BlockedReason =
                        plus15RelEnd > bedRelMin
                          ? "At rooftop bedtime boundary"
                          : plus15RelEnd - relStart > 1425
                            ? "Maximum single-floor duration reached"
                            : plus15Conflict
                              ? `Blocked by ${plus15Conflict.title} (${formatMinutes(plus15Conflict.startMin)}–${formatMinutes(plus15Conflict.endMin)})`
                              : null;

                      return (
                        <motion.div
                          key={block.id}
                          initial={false}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{
                            opacity: 0,
                            scale: 0.96,
                            transition: { duration: 0.16, ease: [0.16, 1, 0.3, 1] },
                          }}
                          className={`timetable-slab ${isLive ? "is-live-now" : ""} ${
                            isCompact ? "is-compact" : ""
                          } ${isSelected ? "is-selected-slab" : ""} ${
                            isStageLit ? "is-stage-lit" : ""
                          } ${isResizing ? "is-resizing" : ""} ${
                            isPulsing ? "is-confirmed-pulse" : ""
                          }`}
                          data-chrono-index={chronoIdx}
                          style={{
                            top: `${topPx}px`,
                            height: `${heightPx}px`,
                            "--slab-color": block.color,
                          } as CSSProperties}
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest("button")) return;
                            playMechanicalClick();
                            focusFloor(chronoIdx);
                            setOverviewMode(false);
                          }}
                        >
                          <div>
                            <div className="timetable-slab-head">
                              <div className="timetable-slab-meta">
                                <span className="timetable-floor-num">FL-{floorNum}</span>
                                <span className="timetable-slab-time">
                                  {formatMinutes(block.startMin)} – {formatMinutes(block.endMin)}
                                </span>
                                <span className="timetable-slab-dur">{formatDuration(dur)}</span>
                              </div>
                              <div className="timetable-slab-head-actions">
                                {editMode && (
                                  <button
                                    type="button"
                                    className="timetable-slab-sync-btn"
                                    title="Add this floor to other days"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenSyncFloorModal(block);
                                    }}
                                  >
                                    [ + DAYS ]
                                  </button>
                                )}
                                {isLive && <span className="timetable-live-badge">NOW</span>}
                              </div>
                            </div>
                            <div className="timetable-slab-title">{block.title}</div>
                            {block.note && !isCompact && <div className="timetable-slab-note">{block.note}</div>}
                          </div>

                          <div className="timetable-slab-controls">
                            <div className="timetable-nudge-group">
                              <button
                                type="button"
                                className="timetable-mini-btn"
                                disabled={isTopFloor}
                                title={
                                  isTopFloor
                                    ? "Already at top floor (closest to rooftop)"
                                    : "Swap order with floor above"
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playMechanicalClick();
                                  const prevSnap = [...chronoBlocks];
                                  const swapped = swapFloorOrder(chronoBlocks, chronoIdx, chronoIdx + 1, wakeMin);
                                  setFocusedIndex(chronoIdx + 1);
                                  void persistDayBlocks(activeDay, swapped, prevSnap);
                                }}
                              >
                                ▲ SWAP UP
                              </button>
                              <button
                                type="button"
                                className="timetable-mini-btn"
                                disabled={isBottomFloor}
                                title={
                                  isBottomFloor
                                    ? "Already at ground floor (earliest block)"
                                    : "Swap order with floor below"
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playMechanicalClick();
                                  const prevSnap = [...chronoBlocks];
                                  const swapped = swapFloorOrder(chronoBlocks, chronoIdx, chronoIdx - 1, wakeMin);
                                  setFocusedIndex(chronoIdx - 1);
                                  void persistDayBlocks(activeDay, swapped, prevSnap);
                                }}
                              >
                                ▼ SWAP DOWN
                              </button>
                              <button
                                type="button"
                                className="timetable-mini-btn"
                                disabled={minus15Disabled}
                                title={
                                  minus15Disabled
                                    ? "Minimum floor duration is 15m"
                                    : "Shorten floor by 15 minutes"
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (minus15Disabled) return;
                                  playMechanicalClick();
                                  const prevSnap = [...chronoBlocks];
                                  const nextWallEnd = relEndToWallEnd(block.startMin, relEnd - 15);
                                  void persistDayBlocks(
                                    activeDay,
                                    chronoBlocks.map((b) =>
                                      b.id === block.id ? { ...b, endMin: nextWallEnd } : b
                                    ),
                                    prevSnap
                                  );
                                }}
                              >
                                -15M
                              </button>
                              <button
                                type="button"
                                className="timetable-mini-btn"
                                disabled={Boolean(plus15BlockedReason)}
                                title={plus15BlockedReason ?? "Extend floor by 15 minutes"}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (plus15BlockedReason) {
                                    showToast(`[ ${plus15BlockedReason.toUpperCase()} ]`);
                                    return;
                                  }
                                  playMechanicalClick();
                                  const prevSnap = [...chronoBlocks];
                                  void persistDayBlocks(
                                    activeDay,
                                    chronoBlocks.map((b) =>
                                      b.id === block.id ? { ...b, endMin: plus15WallEnd } : b
                                    ),
                                    prevSnap
                                  );
                                }}
                              >
                                +15M
                              </button>
                            </div>
                            <div className="timetable-nudge-group timetable-nudge-group--actions">
                              <button
                                type="button"
                                className="timetable-mini-btn"
                                title="Edit floor details"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openModal(block);
                                }}
                              >
                                EDIT
                              </button>
                              <span className="timetable-action-divider" aria-hidden="true" />
                              <button
                                type="button"
                                className="timetable-mini-btn timetable-mini-btn--del"
                                aria-label={`Delete ${block.title}`}
                                title="Delete floor"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  playSubtleThud();
                                  const prevSnap = [...chronoBlocks];
                                  const nextBlocks = chronoBlocks.filter((b) => b.id !== block.id);
                                  setFocusedIndex((prev) =>
                                    Math.max(0, Math.min(nextBlocks.length - 1, prev))
                                  );
                                  void persistDayBlocks(activeDay, nextBlocks, prevSnap).then((ok) => {
                                    if (!ok) return;
                                    showToast(`[ DELETED "${block.title}" ]`, {
                                      actionLabel: "UNDO",
                                      duration: 6000,
                                      onAction: () => {
                                        void persistDayBlocks(activeDay, prevSnap);
                                      },
                                    });
                                  });
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          </div>

                          <div
                            className="timetable-slab-resize"
                            title="Drag top edge up/down to resize floor length"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              const targetEl = e.currentTarget;
                              targetEl.setPointerCapture?.(e.pointerId);
                              const day = activeDayRef.current;
                              const prevSnap = [...(schedulesRef.current[day] || [])];
                              const startY = e.clientY;
                              const origEnd = block.endMin;
                              const origRelStart = toBuildingRelMin(block.startMin, wakeMin);
                              const origDur = getBlockDurationMinutes(block);
                              const origRelEnd = origRelStart + origDur;
                              const activeScale = camRef.current.scale || 1;
                              const otherBlocks = prevSnap.filter((b) => b.id !== block.id);

                              let maxRelEnd = bedRelMin;
                              for (const other of otherBlocks) {
                                const otherStartRel = toBuildingRelMin(other.startMin, wakeMin);
                                if (otherStartRel >= origRelEnd && otherStartRel < maxRelEnd) {
                                  maxRelEnd = otherStartRel;
                                }
                              }
                              maxRelEnd = Math.min(maxRelEnd, origRelStart + 1425);

                              let latestEnd = origEnd;
                              setResizingBlockId(block.id);

                              const onMove = (ev: PointerEvent) => {
                                // Dragging UP (negative clientY delta) extends endMin toward rooftop
                                const deltaMin =
                                  Math.round(-(ev.clientY - startY) / (pxPerMin * activeScale) / 15) * 15;
                                const nextRelEnd = Math.max(
                                  origRelStart + 15,
                                  Math.min(maxRelEnd, origRelEnd + deltaMin)
                                );
                                const candidateEnd = relEndToWallEnd(block.startMin, nextRelEnd);
                                if (candidateEnd === latestEnd) return;
                                if (
                                  findOverlappingBlock(otherBlocks, block.startMin, candidateEnd, block.id)
                                ) {
                                  return;
                                }
                                latestEnd = candidateEnd;
                                playMechanicalClick();
                                setSchedules((prev) => ({
                                  ...prev,
                                  [day]: (prev[day] || []).map((b) =>
                                    b.id === block.id ? { ...b, endMin: latestEnd } : b
                                  ),
                                }));
                              };
                              const onUp = () => {
                                window.removeEventListener("pointermove", onMove);
                                window.removeEventListener("pointerup", onUp);
                                window.removeEventListener("pointercancel", onUp);
                                resizeCleanupRef.current = null;
                                if (!mountedRef.current) return;
                                setResizingBlockId(null);
                                if (latestEnd === origEnd) return;
                                const freshBlocks = schedulesRef.current[day] || [];
                                const updated = freshBlocks.map((b) =>
                                  b.id === block.id ? { ...b, endMin: latestEnd } : b
                                );
                                void persistDayBlocks(day, updated, prevSnap).then((ok) => {
                                  if (!ok) return;
                                  showToast(
                                    `[ RESIZED "${block.title}" → ${formatMinutes(latestEnd)} ]`,
                                    {
                                      actionLabel: "UNDO",
                                      duration: 5500,
                                      onAction: () => {
                                        void persistDayBlocks(day, prevSnap);
                                      },
                                    }
                                  );
                                });
                              };
                              resizeCleanupRef.current?.();
                              resizeCleanupRef.current = () => {
                                window.removeEventListener("pointermove", onMove);
                                window.removeEventListener("pointerup", onUp);
                                window.removeEventListener("pointercancel", onUp);
                              };
                              window.addEventListener("pointermove", onMove);
                              window.addEventListener("pointerup", onUp);
                              window.addEventListener("pointercancel", onUp);
                            }}
                          />
                        </motion.div>
                      );
                    })}
                    </AnimatePresence>
                  </>
                )}
              </div>

              {/* Floor-Anchored Glass Elevator Shaft with Single-Play User Silhouette */}
              <div className="timetable-elevator-shaft">
                <div
                  className="timetable-elevator-car"
                  style={{ top: `${elevatorTopPx}px` }}
                >
                  <ElevatorCharacter />
                </div>
              </div>

              {/* Hovering Monochrome Silhouette Searchlight Helicopter */}
              <div className="timetable-chopper-rig" style={{ top: `${chopperTopPx}px` }}>
                <div className="timetable-chopper-bob">
                  <div className="timetable-chopper-beam" />
                  <svg viewBox="0 0 170 85" width="164" height="82">
                    {/* Main Rotor Blades */}
                    <rect className="timetable-chopper-rotor" x="22" y="17" width="134" height="2.6" rx="1.3" fill="#06080d" stroke="rgba(255,255,255,0.22)" strokeWidth="0.6" />
                    <rect x="87" y="19" width="4" height="8" fill="#06080d" />
                    {/* Tail Boom & Vertical Fin Silhouette */}
                    <path d="M104 33 L154 27 L159 18 L163 18 L160 35 L106 41 Z" fill="#06080d" stroke="rgba(255,255,255,0.18)" strokeWidth="0.8" />
                    <circle cx="159" cy="24" r="5.5" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1" strokeDasharray="3 2" />
                    {/* Sleek Black Fuselage Silhouette */}
                    <path d="M44 37 C46 25, 72 24, 102 27 C112 29, 113 42, 102 46 L54 46 C46 46, 42 42, 44 37 Z" fill="#06080d" stroke="rgba(255,255,255,0.2)" strokeWidth="0.9" />
                    {/* Subtle Monochrome Canopy Reflection */}
                    <path d="M48 36 C50 29, 62 27, 73 28 L72 38 L47 38 Z" fill="rgba(255, 255, 255, 0.14)" />
                    {/* Landing Skids */}
                    <path d="M58 46 L54 55 M94 46 L98 55 M46 55 L106 55" stroke="#06080d" strokeWidth="2.4" strokeLinecap="round" />
                    <path d="M46 55 L106 55" stroke="rgba(255,255,255,0.22)" strokeWidth="0.6" strokeLinecap="round" />
                    {/* Nose-Mounted Spotlight Housing & White Lens (x=45, y=47) */}
                    <path d="M45 43 L52 43 L50 50 L43 49 Z" fill="#06080d" stroke="rgba(255,255,255,0.25)" strokeWidth="0.7" />
                    <circle cx="44" cy="46.5" r="2.2" fill="#ffffff" />
                  </svg>
                </div>
              </div>
            </div>

            {/* Ground Lobby + Asymmetric Silhouette Shops & Irregular Streetlights */}
            <div className="timetable-ground-row">
              <div className="timetable-shops-wing timetable-shops-wing--left">
                {LEFT_SHOPS.map((s, idx) => (
                  <div key={`ls_${idx}`} style={{ display: "flex", alignItems: "flex-end" }}>
                    <div
                      className={`timetable-shop-sil timetable-shop-sil--${s.roof}`}
                      style={{ width: `${s.w}px`, height: `${s.h}px`, marginRight: `${s.gap}px` }}
                    >
                      {s.opening !== "none" && (
                        <div
                          className={`timetable-shop-light timetable-shop-light--${s.opening}`}
                          style={{ opacity: Math.max(0.25, theme.streetLampOpacity) }}
                        />
                      )}
                    </div>
                    {s.lampAfter && (
                      <div
                        className="timetable-streetlamp"
                        style={{ height: `${s.lampAfter}px`, marginRight: "10px" }}
                      >
                        <div className="timetable-streetlamp-head" />
                        <div
                          className="timetable-streetlamp-cone"
                          style={{ opacity: theme.streetLampOpacity }}
                        />
                      </div>
                    )}
                    {idx === 2 && (
                      <div className="timetable-street-prop timetable-bench-sil" style={{ marginRight: "10px" }} />
                    )}
                    {idx === 5 && (
                      <div className="timetable-street-prop timetable-bin-sil" style={{ marginRight: "8px" }} />
                    )}
                  </div>
                ))}
              </div>

              <div ref={lobbyRef} className="timetable-ground-lobby">
                <span>[ GROUND LOBBY ]</span>
                <div className="timetable-lobby-doors">START</div>
                <span>[ WAKE // {formatClockLabel(wakeMin)} ]</span>
              </div>

              <div className="timetable-shops-wing timetable-shops-wing--right">
                {RIGHT_SHOPS.map((s, idx) => (
                  <div key={`rs_${idx}`} style={{ display: "flex", alignItems: "flex-end" }}>
                    {idx === 3 && (
                      <div className="timetable-street-prop timetable-bench-sil" style={{ marginLeft: "10px" }} />
                    )}
                    {idx === 6 && (
                      <div className="timetable-street-prop timetable-bin-sil" style={{ marginLeft: "8px" }} />
                    )}
                    <div
                      className={`timetable-shop-sil timetable-shop-sil--${s.roof}`}
                      style={{ width: `${s.w}px`, height: `${s.h}px`, marginLeft: `${s.gap}px` }}
                    >
                      {s.opening !== "none" && (
                        <div
                          className={`timetable-shop-light timetable-shop-light--${s.opening}`}
                          style={{ opacity: Math.max(0.25, theme.streetLampOpacity) }}
                        />
                      )}
                    </div>
                    {s.lampAfter && (
                      <div
                        className="timetable-streetlamp"
                        style={{ height: `${s.lampAfter}px`, marginLeft: "10px" }}
                      >
                        <div className="timetable-streetlamp-head" />
                        <div
                          className="timetable-streetlamp-cone"
                          style={{ opacity: theme.streetLampOpacity }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Walking Silhouette NPCs scheduled by time of day */}
            <div className="timetable-street-npcs">
              {streetNpcs.map((npc) => (
                <div
                  key={npc.id}
                  ref={(el) => {
                    npcElsRef.current[npc.id] = el;
                  }}
                  className="timetable-npc"
                >
                  <span className="timetable-npc__tag">
                    [ {npc.citizenName} · {npc.routineLabel} ]
                  </span>
                  <StreetNpcSprite
                    shape={npc.shape}
                    scale={npc.scale ?? 1}
                  />
                </div>
              ))}
            </div>

            <div className="timetable-city-ground" />
          </div>
        </div>

        {/* Altitude Pip Strip */}
        <div
          className="timetable-altitude-strip"
          title="Click any floor to move elevator"
          onPointerEnter={() => setIsHoveringAltStrip(true)}
          onPointerLeave={() => {
            setIsHoveringAltStrip(false);
            setHoveredAltIndex(null);
          }}
        >
          {chronoBlocks.map((b, i) => (
            <div
              key={b.id}
              role="button"
              tabIndex={0}
              aria-label={`Jump to FL-${String(i + 1).padStart(2, "0")} ${b.title}`}
              className={`timetable-alt-pip ${i === focusedIndex ? "active" : ""}`}
              style={{ "--pip-color": b.color } as CSSProperties}
              title={`FL-${String(i + 1).padStart(2, "0")} · ${formatMinutes(b.startMin)} ${b.title}`}
              onPointerEnter={() => setHoveredAltIndex(i)}
              onClick={() => {
                playMechanicalClick();
                setOverviewMode(false);
                focusFloor(i);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  playMechanicalClick();
                  setOverviewMode(false);
                  focusFloor(i);
                }
              }}
            />
          ))}
        </div>

        {/* Bottom HUDs (desktop corner anchors; responsive grid dock <=768px) */}
        <div className="timetable-hud-dock">
          {/* Left Floating Bubbles: Free Time Pill + Edit Pencil Bubble (+ Expandable Controls) */}
          <div className="timetable-corner-bubbles">
            <AnimatePresence>
              {editMode && (
                <motion.div
                  key="edit-popover"
                  className="timetable-edit-popover"
                  variants={ORIGIN_MENU_VARIANTS}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  style={{ transformOrigin: "left bottom" }}
                >
                  <div className="timetable-edit-popover__meta">
                    <span>[ EDITING {formatDayLabel(activeDay)} ]</span>
                    <span>
                      {chronoBlocks.length} FLOOR{chronoBlocks.length === 1 ? "" : "S"} ·{" "}
                      {formatDuration(totalSpanMin)}
                    </span>
                  </div>
                  <div className="timetable-edit-popover__actions">
                    <button
                      type="button"
                      className="timetable-mini-btn"
                      style={{ flex: 1 }}
                      disabled={chronoBlocks.length === 0 || focusedIndex >= chronoBlocks.length - 1}
                      title={
                        chronoBlocks.length === 0
                          ? "No floors scheduled"
                          : focusedIndex >= chronoBlocks.length - 1
                            ? "Already at highest floor"
                            : "Focus next higher floor"
                      }
                      onClick={() => {
                        playMechanicalClick();
                        setOverviewMode(false);
                        focusFloor(Math.min(Math.max(0, chronoBlocks.length - 1), focusedIndex + 1));
                      }}
                    >
                      ▲ ASCEND
                    </button>
                    <button
                      type="button"
                      className="timetable-mini-btn"
                      style={{ flex: 1 }}
                      disabled={chronoBlocks.length === 0 || focusedIndex <= 0}
                      title={
                        chronoBlocks.length === 0
                          ? "No floors scheduled"
                          : focusedIndex <= 0
                            ? "Already at lowest floor"
                            : "Focus next lower floor"
                      }
                      onClick={() => {
                        playMechanicalClick();
                        setOverviewMode(false);
                        focusFloor(Math.max(0, focusedIndex - 1));
                      }}
                    >
                      ▼ DESCEND
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="timetable-bubble-row">
              <div
                className="timetable-free-bubble"
                title={`${chronoBlocks.length} floor${chronoBlocks.length === 1 ? "" : "s"} · ${formatDuration(totalSpanMin)} awake window`}
              >
                <span className="timetable-free-bubble__dot" aria-hidden="true" />
                <span className="timetable-free-bubble__label">
                  {formatDayLabel(activeDay)} FREE
                </span>
                <strong className="timetable-free-bubble__val">
                  <OdometerNumber value={formatDuration(freeMinutes)} />
                </strong>
              </div>

              <div className="timetable-edit-bubble-wrap">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.92 }}
                  transition={SPRING_TACTILE}
                  aria-label={editMode ? "Exit edit mode" : "Edit timetable"}
                  aria-pressed={editMode}
                  className={`timetable-edit-bubble ${editMode ? "is-active" : ""}`}
                  onClick={() => {
                    playMechanicalClick();
                    setEditMode((p) => !p);
                  }}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span
                      key={editMode ? "edit-check" : "edit-pencil"}
                      className="timetable-edit-bubble__icon"
                      variants={ICON_BLUR_SWAP_VARIANTS}
                      initial="initial"
                      animate="animate"
                      exit="exit"
                    >
                      {editMode ? <Check size={16} strokeWidth={2.2} /> : <Pencil size={15} strokeWidth={2} />}
                    </motion.span>
                  </AnimatePresence>
                </motion.button>
                <span className="timetable-edit-bubble__tip" role="tooltip">
                  {editMode ? "Done editing" : "Edit building"}
                </span>
              </div>
            </div>
          </div>


        </div>
      </main>

      <AnimatePresence>
        {isCopyModalOpen && (
          <motion.div
            key="copy-modal"
            className="timetable-modal-bg"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              playMechanicalClick();
              closeCopyModal();
            }}
          >
            <motion.div
              className="timetable-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Copy schedule to other days"
              variants={MODAL_SPRING_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="t-label" style={{ color: "var(--accent)" }}>
                [ COPY {formatDayLabel(activeDay) || "DAY"} SCHEDULE TO ]
              </h3>

              <div className="timetable-copy-presets">
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setCopyTargets(
                      TIMETABLE_DAYS.map((d) => d.dayOfWeek).filter((d) => d !== activeDay)
                    );
                  }}
                >
                  [ ALL DAYS ]
                </button>
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setCopyTargets(
                      ([1, 2, 3, 4, 5] as DayOfWeek[]).filter((d) => d !== activeDay)
                    );
                  }}
                >
                  [ WEEKDAYS ]
                </button>
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setCopyTargets(([6, 0] as DayOfWeek[]).filter((d) => d !== activeDay));
                  }}
                >
                  [ WEEKENDS ]
                </button>
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setCopyTargets([]);
                  }}
                >
                  [ CLEAR ]
                </button>
              </div>

              <div className="timetable-copy-days-grid">
                {TIMETABLE_DAYS.map((d) => {
                  const isSource = d.dayOfWeek === activeDay;
                  const existingCount = (schedules[d.dayOfWeek] || []).length;
                  const isSelected = copyTargets.includes(d.dayOfWeek);
                  return (
                    <button
                      key={d.dayOfWeek}
                      type="button"
                      disabled={isSource}
                      title={
                        isSource
                          ? "Source day"
                          : existingCount > 0
                            ? `Overwrites ${existingCount} existing floor${existingCount === 1 ? "" : "s"}`
                            : "Empty day"
                      }
                      aria-pressed={isSelected}
                      className={`timetable-copy-day-pill ${isSelected ? "selected" : ""}`}
                      onClick={() => {
                        playMechanicalClick();
                        setCopyActionState("idle");
                        setCopyTargets((prev) =>
                          prev.includes(d.dayOfWeek)
                            ? prev.filter((item) => item !== d.dayOfWeek)
                            : [...prev, d.dayOfWeek]
                        );
                      }}
                    >
                      {isSource
                        ? `${d.label} (SRC)`
                        : existingCount > 0
                          ? `${d.label} (${existingCount})`
                          : d.label}
                    </button>
                  );
                })}
              </div>

              {chronoBlocks.length === 0 && (
                <p className="timetable-conflict-summary">
                  Source day is empty — copying will clear any selected target days.
                </p>
              )}
              {copyOverwriteInfo.floorCount > 0 && (
                <p className="timetable-conflict-summary timetable-conflict-summary--warn">
                  Overwrites {copyOverwriteInfo.floorCount} existing floor
                  {copyOverwriteInfo.floorCount === 1 ? "" : "s"} across{" "}
                  {copyOverwriteInfo.overwriteDaysCount} day
                  {copyOverwriteInfo.overwriteDaysCount === 1 ? "" : "s"}. Hold confirm to replace.
                </p>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
                <button
                  type="button"
                  className="timetable-btn"
                  onClick={() => {
                    playMechanicalClick();
                    closeCopyModal();
                  }}
                >
                  [ CANCEL ]
                </button>
                {copyTargets.length > 0 &&
                copyOverwriteInfo.floorCount > 0 &&
                copyActionState === "idle" ? (
                  <HoldToConfirmButton
                    variant="danger"
                    duration={650}
                    onConfirm={handleConfirmCopyDays}
                    holdingLabel={`[ REPLACING ${copyOverwriteInfo.floorCount}... ]`}
                    ariaLabel={`Hold to replace ${copyOverwriteInfo.floorCount} existing floors across ${copyOverwriteInfo.overwriteDaysCount} days`}
                  >
                    {`[ HOLD TO REPLACE ${copyOverwriteInfo.floorCount} FLOOR${copyOverwriteInfo.floorCount === 1 ? "" : "S"} ]`}
                  </HoldToConfirmButton>
                ) : (
                  <ProgressActionButton
                    state={copyActionState}
                    busyLabel="COPYING..."
                    successLabel="COPIED"
                    errorLabel="RETRY"
                    disabled={copyTargets.length === 0}
                    title={
                      copyTargets.length === 0
                        ? "Select at least one target day to copy"
                        : "Copy schedule to selected days"
                    }
                    className="timetable-btn timetable-btn--primary"
                    onClick={handleConfirmCopyDays}
                  >
                    {`[ COPY TO SELECTED (${copyTargets.length}) ]`}
                  </ProgressActionButton>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isModalOpen && (
          <motion.div
            key="floor-modal"
            className="timetable-modal-bg"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              playMechanicalClick();
              closeFloorModal();
            }}
          >
            <motion.form
              className="timetable-modal"
              role="dialog"
              aria-modal="true"
              aria-label={editingBlockId ? "Edit building floor" : "Add building floor"}
              variants={MODAL_SPRING_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={(e) => e.stopPropagation()}
              onSubmit={handleSaveFloor}
            >
              <h3 className="t-label" style={{ color: "var(--accent)" }}>
                {editingBlockId ? "[ EDIT BUILDING FLOOR ]" : "[ ADD BUILDING FLOOR ]"}
              </h3>
              <div className="timetable-field">
                <label className="t-meta" htmlFor="timetable-floor-title">FLOOR ACTIVITY</label>
                <input
                  id="timetable-floor-title"
                  autoFocus
                  required
                  value={fTitle}
                  onChange={(e) => setFTitle(e.target.value)}
                  placeholder="e.g., Deep Work, Gym, Reading..."
                />
              </div>
              <div className="timetable-row-2">
                <div className="timetable-field">
                  <label className="t-meta" htmlFor="timetable-start-time">START</label>
                  <TimeInput id="timetable-start-time" value={fStart} onChange={setFStart} />
                </div>
                <div className="timetable-field">
                  <label className="t-meta" htmlFor="timetable-end-time">
                    END{modalTimeRange.isValid ? ` · ${formatDuration(getBlockDurationMinutes({ startMin: modalTimeRange.startMin, endMin: modalTimeRange.endMin }))}` : ""}
                  </label>
                  <TimeInput id="timetable-end-time" value={fEnd} onChange={setFEnd} />
                </div>
              </div>
              {!modalTimeRange.isValid && (
                <p className="timetable-conflict-summary timetable-conflict-summary--warn" role="alert">
                  End time must be at least 15m after start (within your waking window).
                </p>
              )}
              {activeDayModalConflict && (() => {
                const rawEndMin = parseTimeToMinutes(fEnd);
                const pmCandidate =
                  modalTimeRange.endMin < modalTimeRange.startMin && rawEndMin > 0 && rawEndMin < 720
                    ? rawEndMin + 720
                    : null;
                const showPmHint =
                  pmCandidate !== null && pmCandidate > modalTimeRange.startMin;
                return (
                  <p className="timetable-conflict-summary timetable-conflict-summary--warn" role="alert">
                    Overlaps {activeDayModalConflict.title} (
                    {formatMinutes(activeDayModalConflict.startMin)}–
                    {formatMinutes(activeDayModalConflict.endMin)}) on {formatDayLabel(activeDay)}.
                    {showPmHint && (
                      <>
                        {" "}
                        {fEnd} is AM ({formatDuration(getBlockDurationMinutes({ startMin: modalTimeRange.startMin, endMin: modalTimeRange.endMin }))}).{" "}
                        <button
                          type="button"
                          className="timetable-mini-btn"
                          style={{ marginLeft: "4px", display: "inline-flex", alignItems: "center" }}
                          onClick={() => {
                            playMechanicalClick();
                            setFEnd(formatMinutes(pmCandidate));
                          }}
                        >
                          [ USE {formatMinutes(pmCandidate)} PM ]
                        </button>
                      </>
                    )}
                  </p>
                );
              })()}
              <div className="timetable-field">
                <label className="t-meta">NOTES (OPTIONAL)</label>
                <textarea
                  rows={2}
                  value={fNote}
                  onChange={(e) => setFNote(e.target.value)}
                  placeholder="What happens on this floor?"
                />
              </div>
              <div className="timetable-field">
                <div className="timetable-accent-header">
                  <label className="t-meta">ACCENT LIGHT</label>
                  <span className="t-meta timetable-accent-hex" style={{ color: fColor }}>
                    [ {fColor.toUpperCase()} ]
                  </span>
                </div>
                <div className="timetable-swatches">
                  {TIMETABLE_COLORS.map((c) => {
                    const isSwatchActive = fColor.toLowerCase() === c.toLowerCase();
                    return (
                      <button
                        key={c}
                        type="button"
                        aria-label={`Select color ${c}`}
                        aria-pressed={isSwatchActive}
                        className={`timetable-swatch ${isSwatchActive ? "active" : ""}`}
                        style={{ backgroundColor: c }}
                        onClick={() => {
                          playMechanicalClick();
                          setFColor(c);
                        }}
                      >
                        {isSwatchActive && (
                          <CheckmarkDraw size={11} strokeWidth={2.8} color="#090a0e" />
                        )}
                      </button>
                    );
                  })}
                  <label
                    className={`timetable-custom-color-wrap ${
                      !TIMETABLE_COLORS.some((c) => c.toLowerCase() === fColor.toLowerCase()) ? "active" : ""
                    }`}
                    style={
                      !TIMETABLE_COLORS.some((c) => c.toLowerCase() === fColor.toLowerCase())
                        ? { backgroundColor: fColor }
                        : undefined
                    }
                    title="Pick custom accent color"
                  >
                    <input
                      type="color"
                      aria-label="Custom accent color"
                      className="timetable-custom-color-input"
                      value={fColor}
                      onChange={(e) => {
                        playMechanicalClick();
                        setFColor(e.target.value);
                      }}
                    />
                    <Pipette size={12} className="timetable-pipette-icon" />
                  </label>
                </div>
              </div>
              <div className="timetable-field">
                <div className="timetable-accent-header">
                  <label className="t-meta">APPLY TO DAYS</label>
                  <span className="t-meta" style={{ color: "var(--text-muted)" }}>
                    {fTargetDays.length === 1 ? "THIS DAY ONLY" : `${fTargetDays.length} DAYS SELECTED`}
                  </span>
                </div>
                <div className="timetable-copy-presets">
                  <button
                    type="button"
                    className="timetable-mini-btn"
                    onClick={() => {
                      playMechanicalClick();
                      setFTargetDays([activeDay]);
                    }}
                  >
                    [ THIS DAY ]
                  </button>
                  <button
                    type="button"
                    className="timetable-mini-btn"
                    onClick={() => {
                      playMechanicalClick();
                      setFTargetDays(
                        TIMETABLE_DAYS.map((d) => d.dayOfWeek).filter(
                          (d) =>
                            d === activeDay ||
                            (modalTimeRange.isValid &&
                              !findOverlappingBlock(
                                schedules[d] || [],
                                modalTimeRange.startMin,
                                modalTimeRange.endMin
                              ))
                        )
                      );
                    }}
                  >
                    [ ALL DAYS ]
                  </button>
                  <button
                    type="button"
                    className="timetable-mini-btn"
                    onClick={() => {
                      playMechanicalClick();
                      setFTargetDays(
                        Array.from(new Set<DayOfWeek>([activeDay, 1, 2, 3, 4, 5])).filter(
                          (d) =>
                            d === activeDay ||
                            (modalTimeRange.isValid &&
                              !findOverlappingBlock(
                                schedules[d] || [],
                                modalTimeRange.startMin,
                                modalTimeRange.endMin
                              ))
                        )
                      );
                    }}
                  >
                    [ WEEKDAYS ]
                  </button>
                  <button
                    type="button"
                    className="timetable-mini-btn"
                    onClick={() => {
                      playMechanicalClick();
                      setFTargetDays(
                        Array.from(new Set<DayOfWeek>([activeDay, 6, 0])).filter(
                          (d) =>
                            d === activeDay ||
                            (modalTimeRange.isValid &&
                              !findOverlappingBlock(
                                schedules[d] || [],
                                modalTimeRange.startMin,
                                modalTimeRange.endMin
                              ))
                        )
                      );
                    }}
                  >
                    [ WEEKENDS ]
                  </button>
                </div>
                <div className="timetable-apply-days-row">
                  {TIMETABLE_DAYS.map((d) => {
                    const isCurrent = d.dayOfWeek === activeDay;
                    const conflict =
                      !isCurrent && modalTimeRange.isValid
                        ? findOverlappingBlock(
                            schedules[d.dayOfWeek] || [],
                            modalTimeRange.startMin,
                            modalTimeRange.endMin
                          )
                        : null;
                    const isSelected = !conflict && fTargetDays.includes(d.dayOfWeek);
                    return (
                      <button
                        key={d.dayOfWeek}
                        type="button"
                        disabled={isCurrent || Boolean(conflict)}
                        title={
                          conflict
                            ? `Busy: ${conflict.title} (${formatMinutes(conflict.startMin)}–${formatMinutes(conflict.endMin)})`
                            : isCurrent
                              ? "Current day"
                              : `Apply to ${d.label}`
                        }
                        aria-pressed={isSelected}
                      className={`timetable-copy-day-pill ${conflict ? "is-busy" : ""} ${isSelected ? "selected" : ""}`}
                        onClick={() => {
                          if (conflict) return;
                          playMechanicalClick();
                          setFTargetDays((prev) =>
                            prev.includes(d.dayOfWeek)
                              ? prev.filter((item) => item !== d.dayOfWeek)
                              : [...prev, d.dayOfWeek]
                          );
                        }}
                      >
                        {isCurrent ? `${d.label} (SRC)` : conflict ? `${d.label} (BUSY)` : d.label}
                      </button>
                    );
                  })}
                </div>
                {modalDayConflicts.length > 0 && (
                  <p className="timetable-conflict-summary">
                    Conflicts:{" "}
                    {modalDayConflicts
                      .map(
                        (c) =>
                          `${c.label} (${c.block.title} ${formatMinutes(c.block.startMin)}–${formatMinutes(c.block.endMin)})`
                      )
                      .join(", ")}
                  </p>
                )}
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
                <button
                  type="button"
                  className="timetable-btn"
                  onClick={() => {
                    playMechanicalClick();
                    closeFloorModal();
                  }}
                >
                  [ CANCEL ]
                </button>
                <button
                  type="submit"
                  className="timetable-btn timetable-btn--primary"
                  disabled={!modalTimeRange.isValid || Boolean(activeDayModalConflict)}
                  title={
                    !modalTimeRange.isValid
                      ? "Fix invalid time range before saving"
                      : activeDayModalConflict
                        ? `Conflicts with ${activeDayModalConflict.title}`
                        : "Save floor"
                  }
                >
                  [ SAVE FLOOR ]
                </button>
              </div>
            </motion.form>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {syncFloorBlock && (
          <motion.div
            key="sync-modal"
            className="timetable-modal-bg"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              playMechanicalClick();
              closeSyncModal();
            }}
          >
            <motion.div
              className="timetable-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Add floor to other days"
              variants={MODAL_SPRING_VARIANTS}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="t-label" style={{ color: "var(--accent)" }}>
                [ ADD FLOOR TO OTHER DAYS ]
              </h3>
              <p className="t-meta" style={{ color: "var(--text-secondary)", lineHeight: 1.5 }}>
                Add <strong>{syncFloorBlock.title}</strong> ({formatMinutes(syncFloorBlock.startMin)} –{" "}
                {formatMinutes(syncFloorBlock.endMin)}) to other open days. Days already using this
                time slot are grayed out.
              </p>

              <div className="timetable-copy-presets">
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setSyncFloorTargets(
                      TIMETABLE_DAYS.map((d) => d.dayOfWeek).filter(
                        (d) =>
                          d !== activeDay &&
                          !findOverlappingBlock(
                            schedules[d] || [],
                            syncFloorBlock.startMin,
                            syncFloorBlock.endMin
                          )
                      )
                    );
                  }}
                >
                  [ ALL OPEN ]
                </button>
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setSyncFloorTargets(
                      ([1, 2, 3, 4, 5] as DayOfWeek[]).filter(
                        (d) =>
                          d !== activeDay &&
                          !findOverlappingBlock(
                            schedules[d] || [],
                            syncFloorBlock.startMin,
                            syncFloorBlock.endMin
                          )
                      )
                    );
                  }}
                >
                  [ WEEKDAYS ]
                </button>
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setSyncFloorTargets(
                      ([6, 0] as DayOfWeek[]).filter(
                        (d) =>
                          d !== activeDay &&
                          !findOverlappingBlock(
                            schedules[d] || [],
                            syncFloorBlock.startMin,
                            syncFloorBlock.endMin
                          )
                      )
                    );
                  }}
                >
                  [ WEEKENDS ]
                </button>
                <button
                  type="button"
                  className="timetable-mini-btn"
                  onClick={() => {
                    playMechanicalClick();
                    setSyncFloorTargets([]);
                  }}
                >
                  [ CLEAR ]
                </button>
              </div>

              <div className="timetable-copy-days-grid">
                {TIMETABLE_DAYS.map((d) => {
                  const isSource = d.dayOfWeek === activeDay;
                  const conflict = !isSource
                    ? findOverlappingBlock(
                        schedules[d.dayOfWeek] || [],
                        syncFloorBlock.startMin,
                        syncFloorBlock.endMin
                      )
                    : null;
                  const isSelected = !conflict && syncFloorTargets.includes(d.dayOfWeek);
                  return (
                    <button
                      key={d.dayOfWeek}
                      type="button"
                      disabled={isSource || Boolean(conflict)}
                      title={
                        conflict
                          ? `Occupied by ${conflict.title} (${formatMinutes(conflict.startMin)}–${formatMinutes(conflict.endMin)})`
                          : isSource
                            ? "Source day"
                            : `Add floor to ${d.label}`
                      }
                      aria-pressed={isSelected}
                      className={`timetable-copy-day-pill ${conflict ? "is-busy" : ""} ${isSelected ? "selected" : ""}`}
                      onClick={() => {
                        if (conflict) return;
                        playMechanicalClick();
                        setSyncActionState("idle");
                        setSyncFloorTargets((prev) =>
                          prev.includes(d.dayOfWeek)
                            ? prev.filter((item) => item !== d.dayOfWeek)
                            : [...prev, d.dayOfWeek]
                        );
                      }}
                    >
                      {isSource ? `${d.label} (SRC)` : conflict ? `${d.label} (BUSY)` : d.label}
                    </button>
                  );
                })}
              </div>

              {syncDayConflicts.length > 0 && (
                <p className="timetable-conflict-summary">
                  Conflicts:{" "}
                  {syncDayConflicts
                    .map(
                      (c) =>
                        `${c.label} (${c.block.title} ${formatMinutes(c.block.startMin)}–${formatMinutes(c.block.endMin)})`
                    )
                    .join(", ")}
                </p>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
                <button
                  type="button"
                  className="timetable-btn"
                  onClick={() => {
                    playMechanicalClick();
                    closeSyncModal();
                  }}
                >
                  [ CANCEL ]
                </button>
                <ProgressActionButton
                  state={syncActionState}
                  busyLabel="SYNCING..."
                  successLabel="SYNCED"
                  errorLabel="RETRY"
                  disabled={syncFloorTargets.length === 0}
                  title={
                    syncFloorTargets.length === 0
                      ? syncDayConflicts.length === 6
                        ? "All other days conflict with this time slot"
                        : "Select at least one open day to add this floor"
                      : "Add floor to selected open days"
                  }
                  className="timetable-btn timetable-btn--primary"
                  onClick={handleConfirmSyncFloor}
                >
                  {`[ ADD TO SELECTED (${syncFloorTargets.length}) ]`}
                </ProgressActionButton>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
