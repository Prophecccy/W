import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TouchEvent } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ChevronLeft, ChevronRight, Lock, X } from "lucide-react";
import { SPRING_MODAL, SPRING_TACTILE } from "../../../shared/constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import "./DiaryNotebookReader.css";

export interface DiaryEntry {
  formattedDate: string;
  rawDate: string;
  notes: string;
  sync_pending: boolean;
}

interface DiaryNotebookReaderProps {
  entry: DiaryEntry | null;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

const LINES_PER_PAGE = 14;
const LINE_HEIGHT_PX = 32;
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function paginateText(text: string, pageWidthPx: number): string[] {
  if (!text) return [""];
  if (pageWidthPx <= 40) return [text];

  const measurer = document.createElement("div");
  measurer.style.position = "fixed";
  measurer.style.visibility = "hidden";
  measurer.style.pointerEvents = "none";
  measurer.style.left = "-9999px";
  measurer.style.top = "0";
  measurer.style.width = `${pageWidthPx}px`;
  measurer.style.fontFamily = '"Comic Sans MS", "Comic Sans", cursive, sans-serif';
  measurer.style.fontSize = "15px";
  measurer.style.lineHeight = `${LINE_HEIGHT_PX}px`;
  measurer.style.whiteSpace = "pre-wrap";
  measurer.style.wordBreak = "break-word";
  document.body.appendChild(measurer);

  const maxPageHeight = LINES_PER_PAGE * LINE_HEIGHT_PX;
  const paragraphs = text.split("\n");
  const pages: string[] = [];
  let current = "";

  const fits = (candidate: string) => {
    measurer.textContent = candidate || " ";
    return measurer.scrollHeight <= maxPageHeight + 2;
  };

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx];
    const prefix = current.length > 0 ? "\n" : "";

    if (fits(current + prefix + para)) {
      current += prefix + para;
      continue;
    }

    const words = para.split(/(\s+)/);
    if (current.length > 0) {
      if (!fits(current + "\n")) {
        pages.push(current);
        current = "";
      } else {
        current += "\n";
      }
    }

    for (const token of words) {
      if (token === "") continue;
      if (fits(current + token)) {
        current += token;
      } else {
        if (current.trimEnd().length > 0) {
          pages.push(current.trimEnd());
          current = token.trimStart();
        } else {
          pages.push(token);
          current = "";
        }
      }
    }
  }

  if (current.length > 0 || pages.length === 0) {
    pages.push(current);
  }

  document.body.removeChild(measurer);
  return pages;
}

export function DiaryNotebookReader({
  entry,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onClose,
}: DiaryNotebookReaderProps) {
  const [pages, setPages] = useState<string[]>([""]);
  const [spreadIndex, setSpreadIndex] = useState(0);
  const [turnDirection, setTurnDirection] = useState<-1 | 1>(1);
  const [measuredWidth, setMeasuredWidth] = useState<number>(380);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 768 : false
  );

  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const pageTextRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Re-measure page container width with ResizeObserver to prevent clipping on window resize
  useLayoutEffect(() => {
    if (!entry) return;
    const el = pageTextRef.current;
    if (!el) return;

    const updateWidth = () => {
      const next = el.clientWidth;
      if (next > 40) {
        setMeasuredWidth((prev) => (Math.abs(prev - next) >= 2 ? next : prev));
      }
    };
    updateWidth();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [entry?.rawDate, isMobile]);

  // Reset to page 1 whenever the selected day changes
  useEffect(() => {
    setSpreadIndex(0);
  }, [entry?.rawDate]);

  // Paginate text to fit exact ruled lines
  useLayoutEffect(() => {
    if (!entry) return;
    const width = pageTextRef.current?.clientWidth || measuredWidth || 380;
    setPages(paginateText(entry.notes, width));
  }, [entry?.rawDate, entry?.notes, isMobile, measuredWidth]);

  const pagesPerSpread = isMobile ? 1 : 2;
  const totalSpreads = Math.max(1, Math.ceil(pages.length / pagesPerSpread));
  const clampedSpread = Math.min(spreadIndex, totalSpreads - 1);
  const leftPageIdx = clampedSpread * pagesPerSpread;
  const rightPageIdx = leftPageIdx + 1;
  const hasPrevPage = clampedSpread > 0;
  const hasNextPage = clampedSpread < totalSpreads - 1;

  const goPrevPage = useCallback(() => {
    if (!hasPrevPage) return;
    playMechanicalClick();
    setTurnDirection(-1);
    setSpreadIndex((s) => Math.max(0, s - 1));
  }, [hasPrevPage]);

  const goNextPage = useCallback(() => {
    if (!hasNextPage) return;
    playMechanicalClick();
    setTurnDirection(1);
    setSpreadIndex((s) => Math.min(totalSpreads - 1, s + 1));
  }, [hasNextPage, totalSpreads]);

  const goPrevDay = useCallback(() => {
    if (!hasPrev) return;
    playMechanicalClick();
    setTurnDirection(-1);
    onPrev();
  }, [hasPrev, onPrev]);

  const goNextDay = useCallback(() => {
    if (!hasNext) return;
    playMechanicalClick();
    setTurnDirection(1);
    onNext();
  }, [hasNext, onNext]);

  // Focus initial close button & restore focus strictly on modal open/close (never on page flip)
  const isOpen = Boolean(entry);
  const navHandlersRef = useRef({ hasPrevPage, hasNextPage, hasPrev, hasNext, goPrevPage, goNextPage, goPrevDay, goNextDay, onClose });
  navHandlersRef.current = { hasPrevPage, hasNextPage, hasPrev, hasNext, goPrevPage, goNextPage, goPrevDay, goNextDay, onClose };

  useEffect(() => {
    if (!isOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const rafId = requestAnimationFrame(() => {
      closeBtnRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      const h = navHandlersRef.current;
      if (e.key === "Escape") {
        e.preventDefault();
        playSubtleThud();
        h.onClose();
        return;
      }

      if (e.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !modalRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !modalRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      if (e.key === "ArrowLeft") {
        if (h.hasPrevPage) {
          e.preventDefault();
          h.goPrevPage();
        } else if (h.hasPrev) {
          e.preventDefault();
          h.goPrevDay();
        }
      } else if (e.key === "ArrowRight") {
        if (h.hasNextPage) {
          e.preventDefault();
          h.goNextPage();
        } else if (h.hasNext) {
          e.preventDefault();
          h.goNextDay();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown);
      previousFocus?.focus?.();
    };
  }, [isOpen]);

  const handleSpreadTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleSpreadTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0) {
        if (hasNextPage) goNextPage();
        else if (hasNext) goNextDay();
      } else {
        if (hasPrevPage) goPrevPage();
        else if (hasPrev) goPrevDay();
      }
    }
  };

  const prevDayTitle = hasPrev ? "Open older archived entry" : "No older archived entry available";
  const nextDayTitle = hasNext ? "Open newer archived entry" : "No newer archived entry available";
  const prevPageTitle = hasPrevPage ? "Previous page" : "Already on first page of this entry";
  const nextPageTitle = hasNextPage ? "Next page" : "Already on last page of this entry";

  return (
    <AnimatePresence>
      {entry && (
        <motion.div
          className="diary-reader-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={() => {
            playSubtleThud();
            onClose();
          }}
        >
          <motion.div
            ref={modalRef}
            className="diary-book"
            role="dialog"
            aria-modal="true"
            aria-labelledby="diary-reader-title"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={SPRING_MODAL}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="diary-book__topbar">
              <div className="diary-book__day-nav">
                <motion.button
                  type="button"
                  className="diary-book__day-btn"
                  disabled={!hasPrev}
                  title={prevDayTitle}
                  aria-label={prevDayTitle}
                  whileTap={hasPrev ? { scale: 0.96 } : undefined}
                  transition={SPRING_TACTILE}
                  onClick={goPrevDay}
                >
                  <ChevronLeft size={15} aria-hidden="true" />
                  <span className="t-label diary-btn-label">[ PREV DAY ]</span>
                </motion.button>

                <div className="diary-book__title-block">
                  <span id="diary-reader-title" className="diary-book__date">
                    {entry.formattedDate}
                  </span>
                  <span className="diary-book__id t-data">ID: {entry.rawDate}</span>
                </div>

                <motion.button
                  type="button"
                  className="diary-book__day-btn"
                  disabled={!hasNext}
                  title={nextDayTitle}
                  aria-label={nextDayTitle}
                  whileTap={hasNext ? { scale: 0.96 } : undefined}
                  transition={SPRING_TACTILE}
                  onClick={goNextDay}
                >
                  <span className="t-label diary-btn-label">[ NEXT DAY ]</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </motion.button>
              </div>

              <div className="diary-book__meta-actions">
                {entry.sync_pending ? (
                  <span className="diary-book__badge diary-book__badge--pending t-label">
                    [ PENDING BACKUP ]
                  </span>
                ) : (
                  <span className="diary-book__badge t-label">[ BACKED UP ]</span>
                )}
                <span className="diary-book__locked t-label">
                  <Lock size={10} aria-hidden="true" />
                  <span>LOCKED</span>
                </span>
                <motion.button
                  ref={closeBtnRef}
                  type="button"
                  className="diary-book__close-btn"
                  whileTap={{ scale: 0.94 }}
                  transition={SPRING_TACTILE}
                  onClick={() => {
                    playSubtleThud();
                    onClose();
                  }}
                  aria-label="Close notebook"
                  title="Close notebook (Esc)"
                >
                  <X size={18} />
                </motion.button>
              </div>
            </header>

            <div
              className="diary-book__spread"
              onTouchStart={handleSpreadTouchStart}
              onTouchEnd={handleSpreadTouchEnd}
            >
              <div className="diary-page diary-page--left">
                <div className="diary-page__margin" aria-hidden="true" />
                <div className="diary-page__lines" ref={pageTextRef}>
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={`${entry.rawDate}-p-${leftPageIdx}`}
                      className="diary-page__text"
                      initial={{ opacity: 0, x: turnDirection * 26, scale: 0.985 }}
                      animate={{ opacity: 1, x: 0, scale: 1 }}
                      exit={{ opacity: 0, x: turnDirection * -26, scale: 0.985 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                    >
                      {pages[leftPageIdx] ?? ""}
                    </motion.div>
                  </AnimatePresence>
                </div>
                <div className="diary-page__footer">
                  <span className="diary-page__num t-data">PAGE {leftPageIdx + 1}</span>
                </div>
              </div>

              {!isMobile && (
                <div className="diary-book__spine" aria-hidden="true">
                  {Array.from({ length: 14 }).map((_, idx) => (
                    <span key={idx} className="diary-book__ring" />
                  ))}
                </div>
              )}

              {!isMobile && (
                <div className="diary-page diary-page--right">
                  <div className="diary-page__margin" aria-hidden="true" />
                  <div className="diary-page__lines">
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={`${entry.rawDate}-p-${rightPageIdx}`}
                        className="diary-page__text"
                        initial={{ opacity: 0, x: turnDirection * 26, scale: 0.985 }}
                        animate={{ opacity: 1, x: 0, scale: 1 }}
                        exit={{ opacity: 0, x: turnDirection * -26, scale: 0.985 }}
                        transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                      >
                        {pages[rightPageIdx] ?? ""}
                      </motion.div>
                    </AnimatePresence>
                  </div>
                  <div className="diary-page__footer">
                    <span className="diary-page__num t-data">
                      {rightPageIdx < pages.length ? `PAGE ${rightPageIdx + 1}` : ""}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <footer className="diary-book__bottombar">
              <motion.button
                type="button"
                className="diary-book__page-btn"
                disabled={!hasPrevPage}
                title={prevPageTitle}
                aria-label={prevPageTitle}
                whileTap={hasPrevPage ? { scale: 0.96 } : undefined}
                transition={SPRING_TACTILE}
                onClick={goPrevPage}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span className="t-label">[ PREV PAGE ]</span>
              </motion.button>

              <span className="diary-book__page-indicator t-meta">
                {isMobile
                  ? `PAGE ${leftPageIdx + 1} / ${pages.length}`
                  : `PAGES ${leftPageIdx + 1}${rightPageIdx < pages.length ? `–${rightPageIdx + 1}` : ""} OF ${pages.length}`}
                <span className="diary-book__kbd-hint"> · ← / → FLIP · ESC CLOSE</span>
              </span>

              <motion.button
                type="button"
                className="diary-book__page-btn"
                disabled={!hasNextPage}
                title={nextPageTitle}
                aria-label={nextPageTitle}
                whileTap={hasNextPage ? { scale: 0.96 } : undefined}
                transition={SPRING_TACTILE}
                onClick={goNextPage}
              >
                <span className="t-label">[ NEXT PAGE ]</span>
                <ChevronRight size={14} aria-hidden="true" />
              </motion.button>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
