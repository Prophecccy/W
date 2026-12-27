import { useState, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Pipette } from "lucide-react";
import { CheckmarkDraw } from "../CheckmarkDraw/CheckmarkDraw";
import { useAccentWipe } from "../../hooks/useAccentWipe";
import { ORIGIN_MENU_VARIANTS } from "../../constants/motion";
import { playMechanicalClick } from "../../services/tactileAudioService";
import "./ColorPicker.css";

const PRESET_COLORS = [
  "#5B8DEF", "#E8736C", "#4ade80", "#c084fc", "#fbbf24",
  "#f472b6", "#2dd4bf", "#818cf8", "#f87171", "#a3e635",
];

function hexToRgbString(hex: string): string | null {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `${r}, ${g}, ${b}`;
}

function getContrastInk(hex: string): string {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return "#ffffff";
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.62 ? "#0b0c0e" : "#ffffff";
}

interface ColorPickerProps {
  selectedColor: string;
  onSelect: (color: string) => void;
}

export function ColorPicker({ selectedColor, onSelect }: ColorPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [tempColor, setTempColor] = useState(selectedColor);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const previewActiveRef = useRef(false);
  const applyAccentWipe = useAccentWipe();

  useEffect(() => {
    setTempColor(selectedColor);
  }, [selectedColor]);

  const applyColorPreview = (color: string) => {
    document.documentElement.style.setProperty("--accent", color);
    const rgb = hexToRgbString(color);
    if (rgb) {
      document.documentElement.style.setProperty("--accent-rgb", rgb);
    }
    const isTauri = typeof window !== "undefined" && !!(window as any).__TAURI_INTERNALS__;
    if (isTauri) {
      import("@tauri-apps/api/event")
        .then(({ emit }) => {
          emit("color-preview", color).catch(() => {});
        })
        .catch(console.error);
    }
  };

  // Live preview strictly while popover is open — never emits or writes CSS vars on mount while closed
  useEffect(() => {
    if (!isOpen) {
      if (previewActiveRef.current) {
        previewActiveRef.current = false;
        applyColorPreview(selectedColor);
      }
      return;
    }
    previewActiveRef.current = true;
    applyColorPreview(tempColor);
  }, [tempColor, isOpen, selectedColor]);

  useEffect(() => {
    if (!isOpen || !popoverRef.current) return;
    const rect = popoverRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setOpenUpward(spaceBelow < 280 && spaceAbove > spaceBelow);
  }, [isOpen]);

  const closeAndRestoreFocus = (revert = false) => {
    if (revert) setTempColor(selectedColor);
    setIsOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  // Close on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setTempColor(selectedColor);
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeAndRestoreFocus(true);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, selectedColor]);

  const isCustomActive = !PRESET_COLORS.some(
    (c) => c.toLowerCase() === tempColor.toLowerCase()
  );

  const handleConfirm = (e: ReactMouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const origin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    playMechanicalClick();
    previewActiveRef.current = false;
    applyAccentWipe(() => {
      applyColorPreview(tempColor);
      onSelect(tempColor);
      setIsOpen(false);
    }, origin);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const handleCancel = () => {
    playMechanicalClick();
    closeAndRestoreFocus(true);
  };

  return (
    <div className="color-picker-component" ref={popoverRef}>
      <button
        ref={triggerRef}
        type="button"
        className="color-picker-trigger"
        style={{ background: selectedColor }}
        onClick={() => {
          playMechanicalClick();
          setIsOpen((prev) => !prev);
        }}
        title={`Pick an accent color (current: ${selectedColor.toUpperCase()})`}
        aria-label={`Pick an accent color, current ${selectedColor.toUpperCase()}`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
      />

      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="dialog"
            aria-label="Accent color picker"
            className={`color-picker-popover${openUpward ? " color-picker-popover--upward" : ""}`}
            style={{ transformOrigin: openUpward ? "bottom right" : "top right" }}
            variants={ORIGIN_MENU_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="color-picker-header">
              <span className="t-meta color-picker-header__label">ACCENT</span>
              <span className="t-data color-picker-hex">{tempColor.toUpperCase()}</span>
            </div>

            <div
              className="color-picker-component__grid"
              role="radiogroup"
              aria-label="Preset accent colors"
            >
              {PRESET_COLORS.map((c) => {
                const isSelected = tempColor.toLowerCase() === c.toLowerCase();
                return (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    aria-label={`Select accent color ${c.toUpperCase()}`}
                    className={`color-picker-component__btn ${
                      isSelected ? "color-picker-component__btn--active" : ""
                    }`}
                    style={{ background: c }}
                    onClick={() => {
                      playMechanicalClick();
                      setTempColor(c);
                    }}
                  >
                    {isSelected && (
                      <CheckmarkDraw
                        size={14}
                        strokeWidth={2.8}
                        color={getContrastInk(c)}
                      />
                    )}
                  </button>
                );
              })}

              {/* Native color picker for custom options */}
              <div
                className={`color-picker-component__custom-wrap ${
                  isCustomActive ? "color-picker-component__custom-wrap--active" : ""
                }`}
                title="Pick custom color"
              >
                <div
                  className="color-picker-component__custom-preview"
                  style={{ background: isCustomActive ? tempColor : "transparent" }}
                />
                <Pipette size={14} className="color-picker-component__pipette" aria-hidden="true" />
                <input
                  type="color"
                  aria-label="Custom accent color"
                  className="color-picker-component__native"
                  value={tempColor}
                  onChange={(e) => setTempColor(e.target.value)}
                />
              </div>
            </div>

            <div className="color-picker-actions">
              <button type="button" className="t-label color-picker-cancel" onClick={handleCancel}>
                [ CANCEL ]
              </button>
              <button
                type="button"
                className="t-label color-picker-confirm"
                onClick={handleConfirm}
                style={{
                  background: tempColor,
                  color: getContrastInk(tempColor),
                }}
              >
                [ CONFIRM ]
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
