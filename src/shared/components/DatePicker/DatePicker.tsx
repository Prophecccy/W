import { useState, useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { getToday, addDays } from "../../utils/dateUtils";
import { LucideIcon } from "../IconPicker/LucideIcon";
import { ORIGIN_MENU_VARIANTS } from "../../constants/motion";
import { playMechanicalClick } from "../../services/tactileAudioService";
import "./DatePicker.css";

interface DatePickerProps {
  value: string; // YYYY-MM-DD
  onChange: (value: string) => void;
  min?: string; // YYYY-MM-DD
  disabled?: boolean;
  placeholder?: string;
  dailyResetTime?: string;
  direction?: "auto" | "up" | "down";
  id?: string;
  ariaLabel?: string;
}

const MONTH_NAMES = [
  "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE",
  "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER",
];

const MONTHS_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

export function DatePicker({
  value,
  onChange,
  min,
  disabled = false,
  placeholder = "SELECT DATE...",
  dailyResetTime,
  direction = "auto",
  id,
  ariaLabel = "Select date",
}: DatePickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [monthDir, setMonthDir] = useState<1 | -1>(1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const today = getToday(undefined, dailyResetTime);
  const effectiveMin = min || today;

  const [gridDate, setGridDate] = useState(() => {
    if (value) {
      const [y, m] = value.split("-").map(Number);
      return new Date(y, m - 1, 1);
    }
    const [y, m] = effectiveMin.split("-").map(Number);
    return new Date(y, m - 1, 1);
  });

  useEffect(() => {
    if (value) {
      const [y, m] = value.split("-").map(Number);
      setGridDate(new Date(y, m - 1, 1));
    } else {
      const [y, m] = effectiveMin.split("-").map(Number);
      setGridDate(new Date(y, m - 1, 1));
    }
  }, [value, effectiveMin]);

  // Outside click and Escape close with focus restore
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && containerRef.current) {
      if (direction === "up") {
        setOpenUpward(true);
        return;
      }
      if (direction === "down") {
        setOpenUpward(false);
        return;
      }
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      setOpenUpward(spaceBelow < 350 && spaceAbove > spaceBelow);
    }
  }, [isOpen, direction]);

  const year = gridDate.getFullYear();
  const month = gridDate.getMonth();
  const monthKey = `${year}-${month}`;

  const minDate = new Date(effectiveMin + "T12:00:00");
  const isPrevMonthDisabled =
    year < minDate.getFullYear() ||
    (year === minDate.getFullYear() && month <= minDate.getMonth());

  const prevMonth = () => {
    if (isPrevMonthDisabled) return;
    playMechanicalClick();
    setMonthDir(-1);
    setGridDate(new Date(year, month - 1, 1));
  };

  const nextMonth = () => {
    playMechanicalClick();
    setMonthDir(1);
    setGridDate(new Date(year, month + 1, 1));
  };

  const isDateDisabled = (dateStr: string) => {
    if (!effectiveMin) return false;
    return dateStr < effectiveMin;
  };

  const getGridCells = () => {
    const firstDayIndex = new Date(year, month, 1).getDay();
    const totalDays = new Date(year, month + 1, 0).getDate();
    const cells = [];

    for (let i = 0; i < firstDayIndex; i++) {
      cells.push({ day: 0, dateStr: "", isCurrentMonth: false });
    }

    for (let day = 1; day <= totalDays; day++) {
      const mStr = String(month + 1).padStart(2, "0");
      const dStr = String(day).padStart(2, "0");
      const dateStr = `${year}-${mStr}-${dStr}`;
      cells.push({
        day,
        dateStr,
        isCurrentMonth: true,
      });
    }

    return cells;
  };

  const presets = [
    { label: "TODAY", date: today },
    { label: "TOMORROW", date: addDays(today, 1) },
    { label: "+3 DAYS", date: addDays(today, 3) },
    { label: "+1 WEEK", date: addDays(today, 7) },
  ];

  const handleSelect = (dateStr: string) => {
    if (isDateDisabled(dateStr)) return;
    playMechanicalClick();
    onChange(dateStr);
    setIsOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const formatDisplayDate = (dateStr: string) => {
    if (!dateStr) return "";
    const [y, m, d] = dateStr.split("-").map(Number);
    return `${d} ${MONTHS_SHORT[m - 1]} ${y}`;
  };

  return (
    <div className="w-datepicker" ref={containerRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={value ? `${ariaLabel}: ${formatDisplayDate(value)}` : ariaLabel}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        className={`w-datepicker__trigger ${disabled ? "disabled" : ""} ${isOpen ? "open" : ""}`}
        onClick={() => {
          if (disabled) return;
          playMechanicalClick();
          setIsOpen((prev) => !prev);
        }}
      >
        <span className="w-datepicker__value t-data">
          {value ? formatDisplayDate(value) : placeholder}
        </span>
        <LucideIcon name="Calendar" size={14} className="w-datepicker__icon" />
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            role="dialog"
            aria-label="Date picker"
            className={`w-datepicker__popover ${openUpward ? "w-datepicker__popover--upward" : ""}`}
            style={{ transformOrigin: openUpward ? "bottom left" : "top left" }}
            variants={ORIGIN_MENU_VARIANTS}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            {/* Quick Presets */}
            <div className="w-datepicker__presets">
              {presets.map((preset) => {
                const disabledPreset = isDateDisabled(preset.date);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    className={`w-datepicker__preset-btn ${disabledPreset ? "disabled" : ""} ${
                      value === preset.date ? "active" : ""
                    }`}
                    onClick={() => !disabledPreset && handleSelect(preset.date)}
                    disabled={disabledPreset}
                    title={
                      disabledPreset
                        ? `Unavailable: earlier than minimum date (${effectiveMin})`
                        : `Select ${preset.label.toLowerCase()} (${formatDisplayDate(preset.date)})`
                    }
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {/* Month Navigator Header */}
            <div className="w-datepicker__header">
              <button
                type="button"
                className={`w-datepicker__nav-btn ${isPrevMonthDisabled ? "disabled" : ""}`}
                onClick={prevMonth}
                disabled={isPrevMonthDisabled}
                aria-label="Previous month"
                title={
                  isPrevMonthDisabled
                    ? `Cannot go before minimum date (${effectiveMin})`
                    : "Previous month"
                }
              >
                [ &lt; ]
              </button>
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={monthKey}
                  className="w-datepicker__month-title t-label"
                  initial={{ opacity: 0, x: monthDir * 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: monthDir * -10 }}
                  transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                >
                  {MONTH_NAMES[month]} {year}
                </motion.span>
              </AnimatePresence>
              <button
                type="button"
                className="w-datepicker__nav-btn"
                onClick={nextMonth}
                aria-label="Next month"
                title="Next month"
              >
                [ &gt; ]
              </button>
            </div>

            {/* Days Grid */}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={monthKey}
                className="w-datepicker__grid"
                role="grid"
                aria-label={`${MONTH_NAMES[month]} ${year}`}
                initial={{ opacity: 0, x: monthDir * 14 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: monthDir * -14 }}
                transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              >
                {["SU", "MO", "TU", "WE", "TH", "FR", "SA"].map((day) => (
                  <div key={day} className="w-datepicker__weekday t-meta" role="columnheader">
                    {day}
                  </div>
                ))}

                {getGridCells().map((cell, idx) => {
                  if (cell.day === 0) {
                    return <div key={`empty-${idx}`} className="w-datepicker__day empty" aria-hidden="true" />;
                  }

                  const isDisabled = isDateDisabled(cell.dateStr);
                  const isSelected = value === cell.dateStr;
                  const isToday = cell.dateStr === today;

                  return (
                    <button
                      key={cell.dateStr}
                      type="button"
                      aria-label={formatDisplayDate(cell.dateStr)}
                      aria-pressed={isSelected}
                      aria-current={isToday ? "date" : undefined}
                      title={
                        isDisabled
                          ? `Unavailable: earlier than minimum date (${effectiveMin})`
                          : formatDisplayDate(cell.dateStr)
                      }
                      className={`w-datepicker__day ${isDisabled ? "disabled" : ""} ${
                        isSelected ? "active" : ""
                      } ${isToday ? "today" : ""}`}
                      onClick={() => !isDisabled && handleSelect(cell.dateStr)}
                      disabled={isDisabled}
                    >
                      {cell.day}
                    </button>
                  );
                })}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
