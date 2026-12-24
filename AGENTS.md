# W — Permanent UI, Motion & UX Blueprint Rule

> **Mandatory for every session editing `d:\Projects\W`.**
> Before creating or modifying any UI component, page, modal, drawer, overlay, or mobile view, read **Section 9 of [DESIGN.md](DESIGN.md)** and follow these non-negotiable standards.

---

## 1. Core Principles (Always Apply)

1. **Tasteful Restraint — Velocity Tiers (No Animation Spam):**
   - **T0 — Hot paths** (`CommandPalette` `Ctrl+K`, `TrayMenuPage`, typing, keyboard nav): `0–120ms` (`TRANSITION_HOT_PATH`). NO `TextDecode`, NO `MagneticButton`, NO slow stagger, NO decorative blur sweeps.
   - **T1 — Everyday UI** (tabs, toggles, cards, popovers, accordions, forms, lists, HUDs): `140–240ms`, centralized springs from `src/shared/constants/motion.ts`. GPU-composited properties only (`transform`, `opacity`, `clip-path`, `scaleX`/`scaleY`).
   - **T2 — Signature moments** (Lockout / Access Denied / Welcome Back / Sync Required reveals, Accent Wipe confirm, desktop `SleepTube` meniscus slosh, hero CTAs, 100% pulses): one-shot only, never looping idly at rest, always gated behind `body.low-graphics` and `<MotionConfig reducedMotion="user">`.
2. **Styling & Code Discipline:**
   - Pure Vanilla CSS using tokens from `src/index.css` (`var(--accent)`, `var(--accent-rgb)`, `Departure Mono`, `tabular-nums`, bracketed `[ LABEL ]` headers). Zero Tailwind, zero hardcoded blue drift.
   - Never use `import React from 'react'`; import hooks/types directly.
   - Never alter the 4 tested spring constants (`SPRING_LAYOUT`, `SPRING_MODAL`, `SPRING_TACTILE`, `SPRING_POP`) in `src/shared/constants/motion.ts`.
3. **Always Respect Accessibility & Performance:**
   - `<MotionConfig reducedMotion="user">` stays mounted in `src/App.tsx`; all blur/wave/loop animations pause or disable cleanly under `body.low-graphics`.
   - Transparent Tauri windows (`WidgetApp`, `StickyNote`, `TrayMenuPage`, `TodoCreatorPage`, `BlockOverlay`) must keep **zero mid-drag React state re-renders**, `shadow: false`, and `TrayMenuPage.css` must never use `background-position:`.
   - Mobile (`<=768px`) uses `SHEET_MOBILE_VARIANTS` for bottom-docked modals/sheets, `useDragControls` scoped to handle/header only, minimum `44px` touch targets, and no CSS `:active` transform competing with Framer `whileTap`.

---

## 2. Reusable Primitives (Always Import — Never Duplicate)

- **Numbers:** `src/shared/components/OdometerNumber/OdometerNumber.tsx` (`instant` while scrubbing sliders)
- **T2 Scramble Reveal:** `src/shared/components/TextDecode/TextDecode.tsx` (signature overlays/headers only)
- **Checkmarks:** `src/shared/components/CheckmarkDraw/CheckmarkDraw.tsx` (`withCircle`, `pulse`)
- **Switches:** `src/shared/components/TactileToggle/TactileToggle.tsx` (knob squash + audio + `role="switch"`)
- **Destructive Holds:** `src/shared/components/HoldToConfirmButton/HoldToConfirmButton.tsx` (GPU `scaleX` + drain-back)
- **Async Action CTAs:** `src/shared/components/ProgressActionButton/ProgressActionButton.tsx` (idle → busy/progress → check → idle)
- **Loading / Empty:** `src/shared/components/Skeleton/Skeleton.tsx` (`Skeleton`, `SkeletonCard`) and `src/shared/components/EmptyState/EmptyState.tsx`
- **Hero CTAs (max 4, desktop only):** `src/shared/components/MagneticButton/MagneticButton.tsx` (swap with `ProgressActionButton` while busy — never nest `<button>`)
- **Mobile Swipes:** `src/mobile/components/SwipeActionRow/SwipeActionRow.tsx` (touch-only with hold-cancelling deadzone; never on `TimetablePage`, `StickyNote`, or `WidgetHabitCard`)
- **Hooks:** `src/shared/hooks/useAccentWipe.ts` (on confirm only), `src/shared/hooks/useVelocityTilt.ts` (floating slider value bubbles only), `src/shared/hooks/useScrollMemory.ts`
- **Motion Presets:** `src/shared/constants/motion.ts` (`ELASTIC_PILL_TRANSITION`, `ORIGIN_MENU_VARIANTS`, `ICON_BLUR_SWAP_VARIANTS`, `MASK_REVEAL_VARIANTS`, `DELETE_COLLAPSE_VARIANTS`, `SHEET_MOBILE_VARIANTS`, `HOLD_POWER_EASE`, `TRANSITION_HOT_PATH`)
- **Global CSS Helpers:** `.scroll-fade-x`, `.scroll-fade-y`, `.prose-measure` (`65ch` on reading prose — keep `DailyNote` input `width: 100%`), `.sr-only`

---

## 3. Mandatory UX Checklist (Every New or Edited UI)

- **Elastic tab pill:** Shared `layoutId` + `ELASTIC_PILL_TRANSITION` on tabs/segments.
- **Origin-aware popovers:** `ORIGIN_MENU_VARIANTS` anchored to trigger/click point.
- **Icon state swaps:** `ICON_BLUR_SWAP_VARIANTS` instead of jarring instant icon swaps.
- **Sticky CTA footers** across multi-step flows + `Step X of Y` progress bar.
- **Labels above inputs** (`<label htmlFor>`) + inline actionable errors (`role="alert"`, `aria-describedby`).
- **Obvious selected states** (border + checkmark + `aria-checked`/`aria-pressed`, never color tint alone).
- **Separate destructive actions** spatially from Save/Edit/Enable, and explain disabled buttons inline.
- **Scroll preservation** (`useScrollMemory`) + `.scroll-fade-x`/`.scroll-fade-y` on hidden-scrollbar overflow rails.
- **Verify** every edit with `npx tsc --noEmit`, `npx vitest run` (preserving `motion.test.ts`, `DailyNote.test.ts`, `security.test.ts`, `TrayMenuPage.test.ts`, `timetableUtils.test.ts`).

---

## 4. Reference Docs

- Full 40-pattern matrix, surface rules & anti-patterns: **[DESIGN.md](DESIGN.md)** (Sections 8 & 9)
- Architecture, security, Rust IPC & batch log: **[agent.md](agent.md)**
