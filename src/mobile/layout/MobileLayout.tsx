import { useState, useEffect, useMemo, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Plus, Search, X } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { MobileNav } from "../../shared/components/MobileNav/MobileNav";
import { QuickAddSheet } from "../components/QuickAddSheet/QuickAddSheet";
import { OdometerNumber } from "../../shared/components/OdometerNumber/OdometerNumber";
import { useScrollMemory } from "../../shared/hooks/useScrollMemory";
import { useTimeLeft } from "../../features/dashboard/hooks/useTimeLeft";
import type { User } from "../../shared/types";
import { ICON_BLUR_SWAP_VARIANTS, SPRING_TACTILE } from "../../shared/constants/motion";
import { playMechanicalClick, playSubtleThud } from "../../shared/services/tactileAudioService";
import "./MobileLayout.css";

interface MobileLayoutProps {
  userDoc: User | null;
  strikes?: any;
  globalStreak?: number;
  isLocked?: boolean;
  habitsCount?: number;
  todosCount?: number;
  onOpenCommandPalette?: () => void;
  children: ReactNode;
}

export function MobileLayout({
  userDoc,
  strikes,
  isLocked = false,
  habitsCount = 0,
  todosCount = 0,
  onOpenCommandPalette,
  children,
}: MobileLayoutProps) {
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const location = useLocation();
  const isDashboard = location.pathname === "/";
  const isLowGraphics = Boolean(userDoc?.settings?.lowGraphicsMode);

  const { ref: scrollRef } = useScrollMemory<HTMLElement>(`mobile-route:${location.pathname}`);

  const platformTag = useMemo(() => {
    if (typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent)) {
      return "ANDROID";
    }
    return "MOBILE";
  }, []);

  useEffect(() => {
    const openQuickAdd = () => {
      if (!isLocked) setQuickAddOpen(true);
    };
    window.addEventListener("w:open-quick-add", openQuickAdd);
    return () => window.removeEventListener("w:open-quick-add", openQuickAdd);
  }, [isLocked]);

  const timeLeft = useTimeLeft(
    userDoc?.settings?.wakeUpTime || "07:00",
    userDoc?.settings?.bedTime || "23:00"
  );

  const strikeCount = strikes?.current ?? userDoc?.strikes?.current ?? 0;
  const isStrikeEnabled = userDoc?.settings?.strikeSystemEnabled ?? true;
  const fuelPct = Math.max(0, Math.min(100, Math.round(timeLeft.percent)));

  return (
    <div className="mobile-shell">
      {/* ─── Tactical Mobile Header ─── */}
      <header className="mobile-shell__header">
        <div className="mobile-shell__brand">
          <span className="mobile-shell__logo">[ W ]</span>
          <span className="mobile-shell__build-tag">{platformTag}</span>
        </div>

        <div className="mobile-shell__telemetry-pill">
          <span className="mobile-shell__fuel-val">
            {timeLeft.phase === "sleeping" ? (
              "[ SLEEP ]"
            ) : (
              <>
                [ <OdometerNumber value={fuelPct} suffix="%" /> FUEL ]
              </>
            )}
          </span>
        </div>

        <div className="mobile-shell__actions">
          {onOpenCommandPalette && (
            <motion.button
              type="button"
              className="mobile-shell__icon-btn"
              whileTap={{ scale: 0.92 }}
              transition={SPRING_TACTILE}
              onClick={() => {
                playMechanicalClick();
                onOpenCommandPalette();
              }}
              aria-label="Search and Commands"
            >
              <Search size={18} strokeWidth={2} aria-hidden="true" />
            </motion.button>
          )}
        </div>
      </header>

      {/* ─── Main Touch Viewport Scroll Container ─── */}
      <main
        ref={scrollRef}
        className={`mobile-shell__content${isDashboard && !isLocked ? " mobile-shell__content--has-fab" : ""}`}
        id="mobile-main-scroll"
      >
        {children}
      </main>

      {/* ─── Floating Tactical Action Button (FAB) (Dashboard only) ─── */}
      {isDashboard && !isLocked && (
        <motion.button
          type="button"
          className="mobile-shell__fab"
          whileTap={{ scale: 0.92 }}
          transition={SPRING_TACTILE}
          onClick={() => {
            playSubtleThud();
            setQuickAddOpen((prev) => !prev);
          }}
          aria-label={quickAddOpen ? "Close quick add sheet" : "Quick Add Habit or Todo"}
          aria-expanded={quickAddOpen}
        >
          <AnimatePresence mode="wait" initial={false}>
            {quickAddOpen ? (
              <motion.span
                key="close"
                className="mobile-shell__fab-icon"
                variants={isLowGraphics ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } } : ICON_BLUR_SWAP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
              >
                <X size={22} strokeWidth={2.5} aria-hidden="true" />
              </motion.span>
            ) : (
              <motion.span
                key="plus"
                className="mobile-shell__fab-icon"
                variants={isLowGraphics ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } } : ICON_BLUR_SWAP_VARIANTS}
                initial="initial"
                animate="animate"
                exit="exit"
              >
                <Plus size={22} strokeWidth={2.5} aria-hidden="true" />
              </motion.span>
            )}
          </AnimatePresence>
        </motion.button>
      )}

      {/* ─── Bottom Navigation Dock ─── */}
      <footer className="mobile-shell__footer">
        <MobileNav
          strikeCount={strikeCount}
          strikeSystemEnabled={isStrikeEnabled}
          habitsCount={habitsCount}
          todosCount={todosCount}
          isLocked={isLocked}
          isFrozen={!!userDoc?.freeze?.active}
        />
      </footer>

      {/* ─── Quick Add Bottom Sheet ─── */}
      <QuickAddSheet
        isOpen={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
      />
    </div>
  );
}
