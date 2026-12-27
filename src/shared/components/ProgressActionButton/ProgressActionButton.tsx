import { ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2 } from "lucide-react";
import { CheckmarkDraw } from "../CheckmarkDraw/CheckmarkDraw";
import { ICON_BLUR_SWAP_VARIANTS, SPRING_TACTILE } from "../../constants/motion";
import "./ProgressActionButton.css";

export type ProgressActionState = "idle" | "busy" | "success" | "error";

interface ProgressActionButtonProps {
  state?: ProgressActionState;
  /** Optional determinate progress 0..100 */
  progress?: number;
  children: ReactNode;
  busyLabel?: ReactNode;
  successLabel?: ReactNode;
  errorLabel?: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  disabled?: boolean;
  className?: string;
  title?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
}

/**
 * Action button that morphs into an inline progress fill / spinner,
 * briefly confirms with CheckmarkDraw + pulse, then returns cleanly.
 */
export function ProgressActionButton({
  state = "idle",
  progress,
  children,
  busyLabel = "WORKING...",
  successLabel = "SAVED",
  errorLabel = "RETRY",
  onClick,
  type = "button",
  disabled = false,
  className = "",
  title,
  ariaLabel,
  ariaDescribedBy,
}: ProgressActionButtonProps) {
  const isDeterminate = typeof progress === "number" && Number.isFinite(progress);
  const clamped = isDeterminate ? Math.max(0, Math.min(100, progress)) : 0;
  const isBusy = state === "busy";
  const isSuccess = state === "success";
  const isError = state === "error";
  const lowGraphics =
    typeof document !== "undefined" && document.body.classList.contains("low-graphics");
  const swapVariants = lowGraphics
    ? {
        initial: { opacity: 0 },
        animate: { opacity: 1, transition: { duration: 0.08 } },
        exit: { opacity: 0, transition: { duration: 0.06 } },
      }
    : ICON_BLUR_SWAP_VARIANTS;

  return (
    <motion.button
      type={type}
      title={title}
      aria-label={isBusy || isSuccess || isError ? undefined : ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-busy={isBusy || undefined}
      disabled={disabled || isBusy}
      onClick={onClick}
      whileTap={!disabled && !isBusy ? { scale: 0.97 } : undefined}
      transition={SPRING_TACTILE}
      className={`progress-action-btn progress-action-btn--${state} ${className}`}
    >
      {isBusy && isDeterminate && (
        <motion.span
          role="progressbar"
          aria-valuenow={Math.round(clamped)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={ariaLabel || "Action progress"}
          className="progress-action-btn__bar"
          initial={false}
          animate={{ scaleX: clamped / 100 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        />
      )}
      <span className="progress-action-btn__content">
        <AnimatePresence mode="wait" initial={false}>
          {isBusy ? (
            <motion.span
              key="busy"
              variants={swapVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className="progress-action-btn__inner"
            >
              <Loader2 size={12} className="progress-action-btn__spin" aria-hidden="true" />
              <span>{isDeterminate ? `${Math.round(clamped)}%` : busyLabel}</span>
            </motion.span>
          ) : isSuccess ? (
            <motion.span
              key="success"
              variants={swapVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className="progress-action-btn__inner"
            >
              <CheckmarkDraw size={13} withCircle pulse />
              <span>{successLabel}</span>
            </motion.span>
          ) : isError ? (
            <motion.span
              key="error"
              variants={swapVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className="progress-action-btn__inner"
            >
              {errorLabel}
            </motion.span>
          ) : (
            <motion.span
              key="idle"
              variants={swapVariants}
              initial="initial"
              animate="animate"
              exit="exit"
              className="progress-action-btn__inner"
            >
              {children}
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </motion.button>
  );
}
