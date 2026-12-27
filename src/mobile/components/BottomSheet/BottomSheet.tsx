import { useEffect, useId, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  motion,
  AnimatePresence,
  useDragControls,
  useMotionValue,
  useTransform,
  type PanInfo,
} from "framer-motion";
import { X } from "lucide-react";
import { SPRING_MODAL } from "../../../shared/constants/motion";
import { playSubtleThud, playMechanicalClick } from "../../../shared/services/tactileAudioService";
import "./BottomSheet.css";

interface BottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  maxHeight?: string;
}

export function BottomSheet({
  isOpen,
  onClose,
  title,
  children,
  footer,
  maxHeight = "85vh",
}: BottomSheetProps) {
  const titleId = useId();
  const dragControls = useDragControls();
  const dragY = useMotionValue(0);
  const backdropOpacity = useTransform(dragY, [0, 320], [1, 0]);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    dragY.set(0);
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    playSubtleThud();

    const focusTimer = requestAnimationFrame(() => {
      const card = cardRef.current;
      if (card && !card.contains(document.activeElement)) {
        const focusables = card.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        focusables[0]?.focus();
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        playMechanicalClick();
        onCloseRef.current();
      } else if (e.key === "Tab" && cardRef.current) {
        const focusables = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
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
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      const prev = prevFocusRef.current;
      if (prev && typeof prev.focus === "function" && document.contains(prev)) {
        requestAnimationFrame(() => prev.focus());
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleDragEnd = (_: any, info: PanInfo) => {
    if (info.offset.y > 90 || info.velocity.y > 400) {
      playMechanicalClick();
      onClose();
    }
  };

  const startHandleDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".bottom-sheet__close-btn")) return;
    dragControls.start(e);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="bottom-sheet-portal"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <motion.div
            className="bottom-sheet__backdrop"
            style={{ opacity: backdropOpacity }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            onClick={() => {
              playMechanicalClick();
              onClose();
            }}
          />
          <motion.div
            ref={cardRef}
            className="bottom-sheet__card"
            style={{ maxHeight, y: dragY }}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={SPRING_MODAL}
            drag="y"
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0 }}
            dragElastic={{ top: 0, bottom: 0.3 }}
            onDragEnd={handleDragEnd}
          >
            <div className="bottom-sheet__handle-bar" onPointerDown={startHandleDrag}>
              <div className="bottom-sheet__handle" aria-hidden="true" />
            </div>

            <div className="bottom-sheet__header" onPointerDown={startHandleDrag}>
              <h2 id={titleId} className="bottom-sheet__title t-label">
                {title}
              </h2>
              <button
                type="button"
                className="bottom-sheet__close-btn"
                onClick={() => {
                  playMechanicalClick();
                  onClose();
                }}
                aria-label="Close sheet"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="bottom-sheet__content">{children}</div>

            {footer && <div className="bottom-sheet__footer">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
