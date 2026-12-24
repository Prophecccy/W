import { useState, useMemo, useRef } from "react";
import { X, Search } from "lucide-react";
import { ICON_DATA, type IconCategory } from "./iconData";
import { CheckmarkDraw } from "../CheckmarkDraw/CheckmarkDraw";
import { EmptyState } from "../EmptyState/EmptyState";
import { useScrollMemory } from "../../hooks/useScrollMemory";
import "./IconPicker.css";

interface IconPickerProps {
  selectedIcon: string;
  onSelect: (iconName: string) => void;
}

const CATEGORIES: IconCategory[] = [
  "PRODUCTIVITY",
  "HEALTH & FITNESS",
  "TECH & DEV",
  "FINANCE",
  "HOME & LIFE",
  "MINDFULNESS",
  "CREATIVE & ART",
  "SOCIAL & COMMUNITY",
  "ACADEMIC & LEARNING",
  "NATURE & TRAVEL",
];

export function IconPicker({ selectedIcon, onSelect }: IconPickerProps) {
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const { ref: scrollRef } = useScrollMemory<HTMLDivElement>("icon-picker");

  const filteredIcons = useMemo(() => {
    if (!search.trim()) return ICON_DATA;
    const lower = search.trim().toLowerCase();
    return ICON_DATA.filter(
      (item) =>
        item.id.toLowerCase().includes(lower) ||
        item.tags.some((tag) => tag.toLowerCase().includes(lower))
    );
  }, [search]);

  const isSelected = (id: string) =>
    selectedIcon === id || (Boolean(selectedIcon) && selectedIcon.replace(/^Lucide/, "") === id);

  const handleClear = () => {
    setSearch("");
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div className="icon-picker">
      <div className="icon-picker__search-wrap">
        <label htmlFor="icon-picker-search" className="sr-only">
          Search icons by name or tag
        </label>
        <input
          ref={inputRef}
          id="icon-picker-search"
          type="text"
          className="icon-picker__search t-data"
          placeholder="Search icons (e.g. 'gym', 'code', 'wallet')..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search && (
          <button
            type="button"
            className="icon-picker__clear-btn"
            onClick={handleClear}
            aria-label="Clear icon search"
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      <div ref={scrollRef} className="icon-picker__scroll-area scroll-fade-y">
        <div className="icon-picker__grid">
          {search.trim() ? (
            filteredIcons.length > 0 ? (
              <div className="icon-picker__category-grid">
                {filteredIcons.map((item) => {
                  const Icon = item.icon;
                  const active = isSelected(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      aria-label={item.id}
                      className={`icon-picker__btn ${active ? "icon-picker__btn--active" : ""}`}
                      onClick={() => onSelect(item.id)}
                      title={item.id}
                    >
                      <Icon size={20} strokeWidth={2.5} aria-hidden="true" />
                      {active && (
                        <span className="icon-picker__active-check" aria-hidden="true">
                          <CheckmarkDraw size={10} strokeWidth={3} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                icon={<Search size={20} />}
                title={`NO ICONS MATCH "${search.trim().toUpperCase()}"`}
                description="Try tags like 'gym', 'code', 'wallet', 'book', 'music', or 'sleep'."
                actionLabel="Clear search"
                onAction={handleClear}
              />
            )
          ) : (
            CATEGORIES.map((category) => {
              const categoryIcons = ICON_DATA.filter((i) => i.category === category);
              if (categoryIcons.length === 0) return null;

              return (
                <div key={category} className="icon-picker__category-container">
                  <div className="t-meta icon-picker__category-header">[ {category} ]</div>
                  <div className="icon-picker__category-grid">
                    {categoryIcons.map((item) => {
                      const Icon = item.icon;
                      const active = isSelected(item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={active}
                          aria-label={item.id}
                          className={`icon-picker__btn ${active ? "icon-picker__btn--active" : ""}`}
                          onClick={() => onSelect(item.id)}
                          title={item.id}
                        >
                          <Icon size={20} strokeWidth={2.5} aria-hidden="true" />
                          {active && (
                            <span className="icon-picker__active-check" aria-hidden="true">
                              <CheckmarkDraw size={10} strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
