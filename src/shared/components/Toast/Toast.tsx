import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  type ReactNode,
  type FocusEvent,
} from "react";
import { motion, AnimatePresence, type PanInfo } from "framer-motion";
import { SPRING_TACTILE } from "../../constants/motion";
import { CheckmarkDraw } from "../CheckmarkDraw/CheckmarkDraw";
import { playMechanicalClick, playSubtleThud } from "../../services/tactileAudioService";
import "./Toast.css";

interface Toast {
  id: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  duration: number;
  createdAt: number;
}

interface ToastOptions {
  actionLabel?: string;
  onAction?: () => void;
  duration?: number;
}

interface ToastContextType {
  showToast: (message: string, options?: ToastOptions) => void;
  hideToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

const MAX_STACK = 3;
const DEFAULT_DURATION = 5000;

const SUCCESS_PATTERN = /\b(SAVED|CREATED|COMPLETED|SYNCED|BACKUP|DOWNLOADED|VERIFIED)\b/i;
const FAILURE_PATTERN = /\b(FAILED|ERROR|CANNOT|DENIED|LOCKED|EXPIRED|INVALID|ABORTED)\b/i;

function isSuccessToast(message: string): boolean {
  return SUCCESS_PATTERN.test(message) && !FAILURE_PATTERN.test(message);
}

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 768px)").matches : false
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isMobile;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const isPaused = isHovered || isFocused;
  const isMobile = useIsMobileViewport();

  const timeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const remainingRef = useRef<Map<string, number>>(new Map());
  const startedAtRef = useRef<Map<string, number>>(new Map());
  const toastsRef = useRef<Toast[]>([]);
  toastsRef.current = toasts;

  const hideToast = useCallback((id: string) => {
    playSubtleThud();
    const t = timeoutsRef.current.get(id);
    if (t) {
      clearTimeout(t);
      timeoutsRef.current.delete(id);
    }
    remainingRef.current.delete(id);
    startedAtRef.current.delete(id);
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback((message: string, options?: ToastOptions) => {
    const current = toastsRef.current;
    if (current.some((t) => t.message === message)) {
      return;
    }
    playMechanicalClick();
    const id = Math.random().toString(36).substring(2, 9);
    const duration = options?.duration ?? DEFAULT_DURATION;
    remainingRef.current.set(id, duration);
    const newToast: Toast = {
      id,
      message,
      actionLabel: options?.actionLabel,
      onAction: options?.onAction,
      duration,
      createdAt: Date.now(),
    };
    const next = [newToast, ...current].slice(0, MAX_STACK);
    const activeIds = new Set(next.map((n) => n.id));
    for (const existing of current) {
      if (!activeIds.has(existing.id)) {
        const oldTimer = timeoutsRef.current.get(existing.id);
        if (oldTimer) clearTimeout(oldTimer);
        timeoutsRef.current.delete(existing.id);
        remainingRef.current.delete(existing.id);
        startedAtRef.current.delete(existing.id);
      }
    }
    toastsRef.current = next;
    setToasts(next);
  }, []);

  useEffect(() => {
    const handleWindowToast = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail.trim()) {
        showToast(detail);
      }
    };
    window.addEventListener("w:toast", handleWindowToast);
    return () => window.removeEventListener("w:toast", handleWindowToast);
  }, [showToast]);

  // Manage per-toast timers with pause-on-hover/focus and remaining-time preservation
  useEffect(() => {
    if (isPaused) {
      const now = Date.now();
      timeoutsRef.current.forEach((timer, id) => {
        clearTimeout(timer);
        const startedAt = startedAtRef.current.get(id);
        const prevRem = remainingRef.current.get(id) ?? DEFAULT_DURATION;
        if (startedAt !== undefined) {
          remainingRef.current.set(id, Math.max(0, prevRem - (now - startedAt)));
          startedAtRef.current.delete(id);
        }
      });
      timeoutsRef.current.clear();
      return;
    }

    toasts.forEach((toast) => {
      if (!timeoutsRef.current.has(toast.id)) {
        const rem = remainingRef.current.get(toast.id) ?? toast.duration;
        startedAtRef.current.set(toast.id, Date.now());
        const timeout = setTimeout(() => {
          hideToast(toast.id);
        }, Math.max(0, rem));
        timeoutsRef.current.set(toast.id, timeout);
      }
    });

    return () => {
      const now = Date.now();
      timeoutsRef.current.forEach((timer, id) => {
        clearTimeout(timer);
        const startedAt = startedAtRef.current.get(id);
        const prevRem = remainingRef.current.get(id);
        if (startedAt !== undefined && prevRem !== undefined) {
          remainingRef.current.set(id, Math.max(0, prevRem - (now - startedAt)));
          startedAtRef.current.delete(id);
        }
      });
      timeoutsRef.current.clear();
    };
  }, [toasts, isPaused, hideToast]);

  const pauseTimers = useCallback(() => {
    const now = Date.now();
    timeoutsRef.current.forEach((timer, id) => {
      clearTimeout(timer);
      const startedAt = startedAtRef.current.get(id);
      const prevRem = remainingRef.current.get(id) ?? DEFAULT_DURATION;
      if (startedAt !== undefined) {
        remainingRef.current.set(id, Math.max(0, prevRem - (now - startedAt)));
        startedAtRef.current.delete(id);
      }
    });
    timeoutsRef.current.clear();
  }, []);

  const handleBlurCapture = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsFocused(false);
    }
  };

  const handleMobileDragEnd = (id: string, info: PanInfo) => {
    if (info.offset.y < -36 || info.velocity.y < -250) {
      hideToast(id);
    }
  };

  return (
    <ToastContext.Provider value={{ showToast, hideToast }}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="false"
        className={`toast-container ${isPaused ? "toast-container--expanded" : ""} ${
          isMobile ? "toast-container--mobile" : ""
        }`}
        onMouseEnter={() => {
          pauseTimers();
          setIsHovered(true);
        }}
        onMouseLeave={() => setIsHovered(false)}
        onFocusCapture={() => {
          pauseTimers();
          setIsFocused(true);
        }}
        onBlurCapture={handleBlurCapture}
      >
        <AnimatePresence mode="popLayout">
          {toasts.map((toast, index) => {
            const isStackedBehind = !isPaused && index > 0;
            const stackOffset = isMobile ? index * 10 : -index * 10;
            const yOffset = isPaused ? 0 : stackOffset;
            const scale = isPaused ? 1 : 1 - index * 0.045;
            const opacity = isPaused ? 1 : Math.max(0.62, 1 - index * 0.18);
            const zIndex = MAX_STACK - index;
            const showCheck = isSuccessToast(toast.message);
            const remainingMs = remainingRef.current.get(toast.id) ?? toast.duration;
            const remainingFrac = Math.max(0, Math.min(1, remainingMs / toast.duration));

            return (
              <motion.div
                key={toast.id}
                layout
                className={`toast ${isStackedBehind ? "toast--stacked" : ""} ${
                  showCheck ? "toast--success" : ""
                }`}
                style={{ zIndex }}
                initial={{ opacity: 0, y: isMobile ? -20 : 28, scale: 0.92 }}
                animate={{
                  opacity,
                  y: yOffset,
                  scale,
                  transition: SPRING_TACTILE,
                }}
                exit={{
                  opacity: 0,
                  y: isMobile ? -20 : 16,
                  scale: 0.92,
                  transition: { duration: 0.15 },
                }}
                drag={isMobile && index === 0 ? "y" : false}
                dragConstraints={{ top: -120, bottom: 8 }}
                dragElastic={0.25}
                onDragEnd={(_, info) => handleMobileDragEnd(toast.id, info)}
              >
                {showCheck && (
                  <span className="toast__check" aria-hidden="true">
                    <CheckmarkDraw size={14} withCircle pulse color="var(--accent)" />
                  </span>
                )}
                <span className="toast__message t-body">{toast.message}</span>
                {toast.actionLabel && toast.onAction && (
                  <button
                    type="button"
                    className="toast__action t-label"
                    onClick={() => {
                      playMechanicalClick();
                      toast.onAction!();
                      hideToast(toast.id);
                    }}
                  >
                    [ {toast.actionLabel} ]
                  </button>
                )}
                <button
                  type="button"
                  className="toast__close"
                  onClick={() => hideToast(toast.id)}
                  aria-label="Dismiss notification"
                >
                  ×
                </button>
                <motion.div
                  key={isPaused ? `paused-${toast.id}` : `run-${toast.id}`}
                  aria-hidden="true"
                  className="toast__progress"
                  initial={{ scaleX: remainingFrac }}
                  animate={isPaused ? { scaleX: remainingFrac } : { scaleX: 0 }}
                  transition={
                    isPaused
                      ? { duration: 0 }
                      : { duration: Math.max(0.05, remainingMs / 1000), ease: "linear" }
                  }
                />
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used within ToastProvider");
  return context;
}
