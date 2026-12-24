import { Transition, Variants } from "framer-motion";

/**
 * Tactical Endfield Physics Constants
 * Benchmarked from Linear, Apple HIG, Stripe, and Raycast.
 */

// Instant, tactile physical response for buttons, cards, and micro-haptics
export const SPRING_TACTILE: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 30,
  mass: 0.75,
};

// Fluid FLIP layout reflow physics for list reordering, deletion, and insertion
export const SPRING_LAYOUT: Transition = {
  type: "spring",
  stiffness: 380,
  damping: 32,
  mass: 1,
};

// Modal, dialog, and command palette entry and exit spring
export const SPRING_MODAL: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 32,
  mass: 0.9,
};

// Silky, smooth cubic-bezier curve matching Apple/Stripe standard [0.16, 1, 0.3, 1]
export const TRANSITION_SMOOTH: Transition = {
  duration: 0.2,
  ease: [0.16, 1, 0.3, 1],
};

// Snappy pop transition for checkmarks, badges, and icons
export const SPRING_POP: Transition = {
  type: "spring",
  stiffness: 580,
  damping: 26,
  mass: 0.7,
};

// Card tap / hover micro-motion variants
export const CARD_PRESS_VARIANTS: Variants = {
  idle: { scale: 1 },
  hover: { y: -2, transition: { duration: 0.15, ease: [0.16, 1, 0.3, 1] } },
  tap: { scale: 0.985, transition: { duration: 0.08 } },
};

// Modal spring reveal variants
export const MODAL_SPRING_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.95, y: -10 },
  visible: { 
    opacity: 1, 
    scale: 1, 
    y: 0, 
    transition: SPRING_MODAL 
  },
  exit: { 
    opacity: 0, 
    scale: 0.96, 
    y: -6, 
    transition: { duration: 0.14, ease: [0.16, 1, 0.3, 1] } 
  },
};

// Staggered list container variants
export const LIST_STAGGER_CONTAINER: Variants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.035,
      delayChildren: 0.02,
    },
  },
};

// Individual item reveal within a staggered list
export const LIST_ITEM_VARIANTS: Variants = {
  hidden: { opacity: 0, y: 8 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] },
  },
  exit: {
    opacity: 0,
    scale: 0.94,
    transition: { duration: 0.15, ease: [0.16, 1, 0.3, 1] },
  },
};

/**
 * Extended Tactical Motion Primitives (W Motion & UX Craft Standard)
 * All spatial motion stays GPU-composited and respects <MotionConfig reducedMotion="user">.
 */

// Elastic pill indicator glide (leading edge snappy, minimal overshoot)
export const ELASTIC_PILL_TRANSITION: Transition = {
  type: "spring",
  stiffness: 480,
  damping: 32,
  mass: 0.85,
};

// Origin-aware popover / context menu reveal
export const ORIGIN_MENU_VARIANTS: Variants = {
  hidden: { opacity: 0, scale: 0.92 },
  visible: {
    opacity: 1,
    scale: 1,
    transition: { type: "spring", stiffness: 520, damping: 32, mass: 0.72 },
  },
  exit: {
    opacity: 0,
    scale: 0.94,
    transition: { duration: 0.12, ease: [0.16, 1, 0.3, 1] },
  },
};

// Crossfade icon morph with subtle blur (scale + opacity + blur)
export const ICON_BLUR_SWAP_VARIANTS: Variants = {
  initial: { opacity: 0, scale: 0.78, filter: "blur(3px)" },
  animate: {
    opacity: 1,
    scale: 1,
    filter: "blur(0px)",
    transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] },
  },
  exit: {
    opacity: 0,
    scale: 0.78,
    filter: "blur(3px)",
    transition: { duration: 0.12, ease: [0.16, 1, 0.3, 1] },
  },
};

// Masked clip-path reveal for signature banners / overlays (T2)
export const MASK_REVEAL_VARIANTS: Variants = {
  hidden: { opacity: 0, clipPath: "inset(0 0 100% 0)" },
  visible: {
    opacity: 1,
    clipPath: "inset(0 0 0% 0)",
    transition: { duration: 0.34, ease: [0.16, 1, 0.3, 1] },
  },
  exit: {
    opacity: 0,
    clipPath: "inset(100% 0 0 0)",
    transition: { duration: 0.18, ease: [0.16, 1, 0.3, 1] },
  },
};

// Delete collapse exit for list rows (pairs with AnimatePresence mode="popLayout" + layout)
export const DELETE_COLLAPSE_VARIANTS: Variants = {
  initial: { opacity: 0, y: 8, scale: 0.98 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: SPRING_LAYOUT,
  },
  exit: {
    opacity: 0,
    scale: 0.94,
    y: -4,
    transition: { duration: 0.16, ease: [0.16, 1, 0.3, 1] },
  },
};

// Mobile bottom-sheet vertical spring reveal (matches bottom-docked CSS <=768px)
export const SHEET_MOBILE_VARIANTS: Variants = {
  hidden: { opacity: 0, y: "100%" },
  visible: {
    opacity: 1,
    y: 0,
    transition: SPRING_MODAL,
  },
  exit: {
    opacity: 0,
    y: "100%",
    transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] },
  },
};

// Power-curve hold-to-verify easing (deliberate acceleration)
export const HOLD_POWER_EASE = [0.32, 0, 0.67, 1] as const;

// Hot-path transition (T0: CommandPalette / keyboard nav)
export const TRANSITION_HOT_PATH: Transition = {
  duration: 0.1,
  ease: [0.16, 1, 0.3, 1],
};
