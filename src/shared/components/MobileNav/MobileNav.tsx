import { NavLink } from "react-router-dom";
import { motion } from "framer-motion";
import {
  LayoutDashboard,
  Target,
  ListChecks,
  BookOpen,
  Settings,
} from "lucide-react";
import { ELASTIC_PILL_TRANSITION, SPRING_TACTILE } from "../../constants/motion";
import { playMechanicalClick } from "../../services/tactileAudioService";
import "./MobileNav.css";

const MotionNavLink = motion.create(NavLink);

interface MobileNavProps {
  strikeCount?: number;
  strikeSystemEnabled?: boolean;
  habitsCount?: number;
  todosCount?: number;
  isLocked?: boolean;
  isFrozen?: boolean;
}

export function MobileNav({
  strikeCount = 0,
  strikeSystemEnabled = true,
  habitsCount = 0,
  todosCount = 0,
  isLocked = false,
  isFrozen = false,
}: MobileNavProps) {
  const isWarning = strikeCount >= 3;

  const navItems = [
    { to: "/", label: "Dash", icon: LayoutDashboard },
    {
      to: "/habits",
      label: "Habits",
      icon: Target,
      countBadge: habitsCount > 0 ? String(habitsCount) : undefined,
    },
    {
      to: "/todos",
      label: "Todos",
      icon: ListChecks,
      countBadge: todosCount > 0 ? String(todosCount) : undefined,
    },
    { to: "/logbook", label: "Logs", icon: BookOpen },
    {
      to: "/settings",
      label: "Settings",
      icon: Settings,
      strikeBadge: strikeSystemEnabled && strikeCount > 0 ? `${strikeCount}/5` : undefined,
    },
  ];

  return (
    <nav className={`mobile-nav ${isFrozen ? "mobile-nav--frozen" : ""}`} aria-label="Mobile Navigation">
      {navItems.map((item) => (
        <MotionNavLink
          key={item.to}
          to={isLocked ? "#" : item.to}
          end={item.to === "/"}
          aria-disabled={isLocked || undefined}
          {...(isLocked ? { "aria-current": undefined } : {})}
          title={isLocked ? `${item.label} (locked: 5/5 strikes reached)` : item.label}
          whileTap={isLocked ? undefined : { scale: 0.94 }}
          transition={SPRING_TACTILE}
          onClick={(e) => {
            if (isLocked) {
              e.preventDefault();
              window.dispatchEvent(
                new CustomEvent("w:toast", {
                  detail: "[ LOCKED — 5/5 STRIKES REACHED ]",
                })
              );
              return;
            }
            playMechanicalClick();
          }}
          className={({ isActive }) =>
            `mobile-nav__link${isActive && !isLocked ? " mobile-nav__link--active" : ""}${isLocked ? " mobile-nav__link--disabled" : ""}`
          }
        >
          {({ isActive }) => (
            <>
              {isActive && !isLocked && (
                <motion.span
                  layoutId="mobile-nav-active-pill"
                  className="mobile-nav__active-pill"
                  transition={ELASTIC_PILL_TRANSITION}
                  aria-hidden="true"
                />
              )}
              <div className="mobile-nav__icon-wrapper">
                <item.icon size={18} strokeWidth={1.75} aria-hidden="true" />
                {item.strikeBadge && (
                  <span className={`mobile-nav__badge ${isWarning ? "mobile-nav__badge--strike" : ""}`}>
                    {item.strikeBadge}
                  </span>
                )}
                {!item.strikeBadge && item.countBadge && (
                  <span className="mobile-nav__badge mobile-nav__badge--accent">
                    {item.countBadge}
                  </span>
                )}
              </div>
              <span>{item.label}</span>
            </>
          )}
        </MotionNavLink>
      ))}
    </nav>
  );
}
