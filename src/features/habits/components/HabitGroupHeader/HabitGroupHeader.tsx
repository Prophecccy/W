import { useState, ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronRight } from "lucide-react";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { ICON_BLUR_SWAP_VARIANTS, SPRING_LAYOUT } from "../../../../shared/constants/motion";
import "./HabitGroupHeader.css";

interface HabitGroupHeaderProps {
  title: string;
  defaultExpanded?: boolean;
  children: ReactNode;
  count?: number;
}

export function HabitGroupHeader({ title, defaultExpanded = true, children, count }: HabitGroupHeaderProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div className="habit-group-section">
      <button
        type="button"
        className="habit-group-header t-label"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <div className="habit-group-header__left">
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={expanded ? "open" : "closed"}
              variants={ICON_BLUR_SWAP_VARIANTS}
              initial="initial"
              animate="animate"
              exit="exit"
              className="habit-group-header__chevron"
              aria-hidden="true"
            >
              {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </motion.span>
          </AnimatePresence>
          <span>[ {title.toUpperCase()} ]</span>
        </div>
        {count !== undefined && (
          <span className="habit-group-header__count">
            <OdometerNumber value={count} />
          </span>
        )}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="content"
            className="habit-group-content"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={SPRING_LAYOUT}
          >
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
