import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import type { ComponentType, TouchEvent } from "react";
import { motion } from "framer-motion";
import {
  Search,
  X,
  BookOpen,
  Terminal,
  Target,
  Clock,
  AlertTriangle,
  BatteryCharging,
  CheckSquare,
  Monitor,
  Shield,
  Keyboard,
  ChevronLeft,
  ChevronRight,
  Info,
  CheckCircle2,
  AlertOctagon,
  Sparkles,
  Download,
  Bot,
} from "lucide-react";
import { MANUAL_CHAPTERS, ManualChapter } from "../data/manualContent";
import { exportManualForLLM } from "../services/manualExportService";
import { useToast } from "../../../shared/components/Toast/Toast";
import {
  ProgressActionButton,
  type ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import { useScrollMemory } from "../../../shared/hooks/useScrollMemory";
import { useDeviceContext } from "../../../shared/hooks/useDeviceContext";
import { ELASTIC_PILL_TRANSITION } from "../../../shared/constants/motion";
import { playMechanicalClick } from "../../../shared/services/tactileAudioService";
import "./ManualPage.css";

const ICON_MAP: Record<string, ComponentType<{ size?: number; className?: string }>> = {
  Terminal,
  Target,
  Clock,
  AlertTriangle,
  BatteryCharging,
  CheckSquare,
  Monitor,
  BookOpen,
  Shield,
  Keyboard,
};

const SUGGESTED_TOPICS = ["streaks", "lockdown", "shortcuts", "backup", "sleep"];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ManualPage() {
  const { showToast } = useToast();
  const { isMobile } = useDeviceContext();
  const [activeChapterId, setActiveChapterId] = useState<string>("system-basics");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isSearchExpanded, setIsSearchExpanded] = useState<boolean>(false);
  const [exportState, setExportState] = useState<ProgressActionState>("idle");
  const [isMobileNavOpen, setIsMobileNavOpen] = useState<boolean>(false);
  const [readProgress, setReadProgress] = useState<number>(0);
  const [activeSectionId, setActiveSectionId] = useState<string>("");

  const sidebarRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement>(null);
  const mobileToggleBtnRef = useRef<HTMLButtonElement>(null);
  const pendingSectionRef = useRef<string | null>(null);
  const exportResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerTouchStartRef = useRef<{ x: number; y: number } | null>(null);

  const { ref: contentContainerRef, restore: restoreChapterScroll } =
    useScrollMemory<HTMLElement>(`manual:${activeChapterId}`);

  const activeChapterIndex = useMemo(() => {
    const idx = MANUAL_CHAPTERS.findIndex((c) => c.id === activeChapterId);
    return idx >= 0 ? idx : 0;
  }, [activeChapterId]);

  const activeChapter = MANUAL_CHAPTERS[activeChapterIndex];
  const prevChapter = activeChapterIndex > 0 ? MANUAL_CHAPTERS[activeChapterIndex - 1] : null;
  const nextChapter =
    activeChapterIndex < MANUAL_CHAPTERS.length - 1
      ? MANUAL_CHAPTERS[activeChapterIndex + 1]
      : null;

  useEffect(() => {
    return () => {
      if (exportResetRef.current) clearTimeout(exportResetRef.current);
    };
  }, []);

  const scheduleExportReset = () => {
    if (exportResetRef.current) clearTimeout(exportResetRef.current);
    exportResetRef.current = setTimeout(() => {
      setExportState("idle");
      exportResetRef.current = null;
    }, 2400);
  };

  const handleDownloadLLMManual = async () => {
    if (exportState === "busy") return;
    setExportState("busy");
    try {
      const saved = await exportManualForLLM();
      if (saved) {
        setExportState("success");
        showToast("[ MANUAL DOWNLOADED FOR LLM ]");
      } else {
        setExportState("idle");
      }
    } catch (err) {
      console.error("Failed to export LLM manual:", err);
      setExportState("error");
      showToast("[ EXPORT FAILED: Check permissions or free space and retry ]");
    } finally {
      scheduleExportReset();
    }
  };

  // Filtered chapters & sections based on search query
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;

    const matchedChapters: { chapter: ManualChapter; matchedSectionIds: Set<string> }[] = [];

    MANUAL_CHAPTERS.forEach((chapter) => {
      const chapterTitleMatch =
        chapter.title.toLowerCase().includes(q) || chapter.summary.toLowerCase().includes(q);
      const keywordMatch = chapter.keywords.some((k) => k.toLowerCase().includes(q));
      const matchedSectionIds = new Set<string>();

      chapter.sections.forEach((sec) => {
        const titleMatch = sec.title.toLowerCase().includes(q);
        const contentMatch = sec.content.some((p) => p.toLowerCase().includes(q));
        const calloutMatch = sec.callouts?.some(
          (c) => c.title.toLowerCase().includes(q) || c.text.toLowerCase().includes(q)
        );
        const subMatch = sec.subsections?.some(
          (s) => s.title.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)
        );

        if (titleMatch || contentMatch || calloutMatch || subMatch) {
          matchedSectionIds.add(sec.id);
        }
      });

      if (chapterTitleMatch || keywordMatch || matchedSectionIds.size > 0) {
        matchedChapters.push({ chapter, matchedSectionIds });
      }
    });

    return matchedChapters;
  }, [searchQuery]);

  // Smoothly scroll to a pending section right after the target chapter mounts (no 50ms timeout)
  useEffect(() => {
    const targetSection = pendingSectionRef.current;
    const rafId = requestAnimationFrame(() => {
      if (targetSection) {
        pendingSectionRef.current = null;
        const el = document.getElementById(`section-${targetSection}`);
        if (el) {
          setActiveSectionId(targetSection);
          el.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
      }
      restoreChapterScroll();
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeChapterId, restoreChapterScroll]);

  // Default active section pill to first section when chapter changes
  useEffect(() => {
    setActiveSectionId(activeChapter.sections[0]?.id ?? "");
  }, [activeChapter]);

  // Reading progress bar + active jump pill sync
  const updateReadProgress = useCallback(() => {
    const el = contentContainerRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    const progress = maxScroll > 0 ? Math.max(0, Math.min(1, el.scrollTop / maxScroll)) : 1;
    setReadProgress(progress);
  }, [contentContainerRef]);

  useEffect(() => {
    const el = contentContainerRef.current;
    if (!el) return;
    updateReadProgress();
    el.addEventListener("scroll", updateReadProgress, { passive: true });
    window.addEventListener("resize", updateReadProgress);
    return () => {
      el.removeEventListener("scroll", updateReadProgress);
      window.removeEventListener("resize", updateReadProgress);
    };
  }, [activeChapterId, contentContainerRef, updateReadProgress]);

  useEffect(() => {
    const rootEl = contentContainerRef.current;
    if (!rootEl || typeof IntersectionObserver === "undefined") return;

    const sectionEls = activeChapter.sections
      .map((s) => document.getElementById(`section-${s.id}`))
      .filter((el): el is HTMLElement => el !== null);
    if (sectionEls.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) {
          const id = visible[0].target.id.replace(/^section-/, "");
          setActiveSectionId(id);
        }
      },
      {
        root: rootEl,
        rootMargin: "-12% 0px -65% 0px",
        threshold: 0,
      }
    );

    sectionEls.forEach((sec) => observer.observe(sec));
    return () => observer.disconnect();
  }, [activeChapter, contentContainerRef]);

  // Escape + focus trap + focus restoration for mobile drawer
  useEffect(() => {
    if (!isMobileNavOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const rafId = requestAnimationFrame(() => {
      drawerCloseBtnRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsMobileNavOpen(false);
        return;
      }

      if (e.key === "Tab" && sidebarRef.current) {
        const focusables = Array.from(
          sidebarRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !sidebarRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !sidebarRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", handleKeyDown);
      (previousFocus ?? mobileToggleBtnRef.current)?.focus?.();
    };
  }, [isMobileNavOpen]);

  const handleSelectChapter = (chapterId: string, sectionId?: string) => {
    playMechanicalClick();
    setIsMobileNavOpen(false);

    if (chapterId === activeChapterId) {
      if (sectionId) {
        const el = document.getElementById(`section-${sectionId}`);
        if (el) {
          setActiveSectionId(sectionId);
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } else if (contentContainerRef.current) {
        contentContainerRef.current.scrollTo({ top: 0, behavior: "smooth" });
      }
      return;
    }

    pendingSectionRef.current = sectionId ?? null;
    setActiveChapterId(chapterId);
  };

  const handleClearSearch = () => {
    setSearchQuery("");
    searchInputRef.current?.focus();
  };

  const handleDrawerTouchStart = (e: TouchEvent<HTMLElement>) => {
    if (!isMobileNavOpen) return;
    const t = e.touches[0];
    if (!t) return;
    drawerTouchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleDrawerTouchEnd = (e: TouchEvent<HTMLElement>) => {
    const start = drawerTouchStartRef.current;
    drawerTouchStartRef.current = null;
    if (!isMobileNavOpen || !start) return;
    const t = e.changedTouches[0];
    if (!t) return;

    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (dx < -50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      setIsMobileNavOpen(false);
    }
  };

  return (
    <div className="manual-page">
      {/* Mobile Backdrop Overlay */}
      {isMobileNavOpen && (
        <div
          className="manual-page__backdrop"
          aria-hidden="true"
          onClick={() => setIsMobileNavOpen(false)}
        />
      )}

      {/* Left Sidebar: Search, Chapter Nav, then LLM info card */}
      <aside
        ref={sidebarRef}
        className={`manual-page__sidebar ${isMobileNavOpen ? "manual-page__sidebar--open" : ""}`}
        aria-label="Field Manual chapters"
        inert={isMobile && !isMobileNavOpen ? true : undefined}
        aria-hidden={isMobile && !isMobileNavOpen ? true : undefined}
        onTouchStart={handleDrawerTouchStart}
        onTouchEnd={handleDrawerTouchEnd}
      >
        <div className="manual-page__sidebar-mobile-header">
          <span className="t-meta">[ FIELD MANUAL MODULES ]</span>
          <button
            ref={drawerCloseBtnRef}
            type="button"
            className="manual-page__sidebar-close-btn"
            onClick={() => setIsMobileNavOpen(false)}
            aria-label="Close chapters menu"
          >
            <X size={18} />
          </button>
        </div>

        <div className="manual-page__search-container">
          <div
            className={`manual-page__search-bar ${
              isSearchExpanded || searchQuery ? "is-expanded" : ""
            }`}
          >
            <Search size={14} className="manual-page__search-icon" aria-hidden="true" />
            <label htmlFor="manual-search-input" className="sr-only">
              Search manual topics or shortcuts
            </label>
            <input
              ref={searchInputRef}
              id="manual-search-input"
              type="text"
              className="manual-page__search-input t-meta"
              placeholder="SEARCH TOPICS OR SHORTCUTS..."
              value={searchQuery}
              onFocus={() => setIsSearchExpanded(true)}
              onBlur={() => {
                if (!searchQuery.trim()) setIsSearchExpanded(false);
              }}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="manual-page__search-clear"
                onClick={handleClearSearch}
                aria-label="Clear search"
                title="Clear search"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <nav className="manual-page__nav">
          {searchResults ? (
            <div className="manual-page__search-results">
              <div className="manual-page__nav-header t-meta">
                [ SEARCH RESULTS: {searchResults.length} ]
              </div>
              {searchResults.length === 0 ? (
                <div className="manual-page__empty-wrap">
                  <EmptyState
                    icon={<Search size={20} />}
                    title="No matching topics"
                    description={`Nothing matched "${searchQuery.trim()}".`}
                    actionLabel="Clear search"
                    onAction={handleClearSearch}
                  />
                  <div className="manual-page__suggestions">
                    <span className="t-meta manual-page__suggestions-label">TRY:</span>
                    <div className="manual-page__suggestions-list">
                      {SUGGESTED_TOPICS.map((topic) => (
                        <button
                          key={topic}
                          type="button"
                          className="manual-page__suggestion-chip t-meta"
                          onClick={() => {
                            setSearchQuery(topic);
                            setIsSearchExpanded(true);
                          }}
                        >
                          {topic}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                searchResults.map(({ chapter, matchedSectionIds }) => {
                  const Icon = ICON_MAP[chapter.iconName] || BookOpen;
                  const isActive = chapter.id === activeChapterId;
                  return (
                    <div key={chapter.id} className="manual-page__result-group">
                      <button
                        type="button"
                        aria-current={isActive ? "page" : undefined}
                        className={`manual-page__chapter-btn ${
                          isActive ? "manual-page__chapter-btn--active" : ""
                        }`}
                        onClick={() => handleSelectChapter(chapter.id)}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="manual-chapter-pill"
                            className="manual-page__chapter-pill"
                            transition={ELASTIC_PILL_TRANSITION}
                            aria-hidden="true"
                          />
                        )}
                        <span className="manual-page__chapter-num t-meta">[{chapter.number}]</span>
                        <Icon size={14} className="manual-page__chapter-icon" />
                        <span className="manual-page__chapter-title t-body">
                          {chapter.shortTitle}
                        </span>
                      </button>

                      {matchedSectionIds.size > 0 && (
                        <div className="manual-page__matched-subsections">
                          {chapter.sections
                            .filter((s) => matchedSectionIds.has(s.id))
                            .map((s) => (
                              <button
                                key={s.id}
                                type="button"
                                className="manual-page__matched-sub-btn t-meta"
                                onClick={() => handleSelectChapter(chapter.id, s.id)}
                              >
                                <ChevronRight size={10} aria-hidden="true" />
                                <span>{s.title}</span>
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="manual-page__chapters-list">
              <div className="manual-page__nav-header t-meta">[ FIELD MANUAL MODULES ]</div>
              {MANUAL_CHAPTERS.map((chapter) => {
                const Icon = ICON_MAP[chapter.iconName] || BookOpen;
                const isActive = chapter.id === activeChapterId;
                return (
                  <button
                    key={chapter.id}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    className={`manual-page__chapter-btn ${
                      isActive ? "manual-page__chapter-btn--active" : ""
                    }`}
                    onClick={() => handleSelectChapter(chapter.id)}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="manual-chapter-pill"
                        className="manual-page__chapter-pill"
                        transition={ELASTIC_PILL_TRANSITION}
                        aria-hidden="true"
                      />
                    )}
                    <span className="manual-page__chapter-num t-meta">[{chapter.number}]</span>
                    <Icon size={14} className="manual-page__chapter-icon" />
                    <span className="manual-page__chapter-title t-body">{chapter.shortTitle}</span>
                  </button>
                );
              })}
            </div>
          )}
        </nav>

        {/* Export info card moved below chapter nav so chapters remain immediately accessible */}
        <div className="manual-page__llm-card">
          <div className="manual-page__llm-card-header">
            <Bot size={13} className="manual-page__llm-icon" aria-hidden="true" />
            <span className="manual-page__llm-card-title t-meta">[ AI ASSISTANT READY ]</span>
          </div>
          <p className="manual-page__llm-card-desc t-meta">
            Use the header Export button to save a pre-prompted `.txt` manual for ChatGPT, Claude, or Gemini.
          </p>
        </div>
      </aside>

      {/* Right Content Area: Reading Progress Bar + Detailed Chapter Guide */}
      <div className="manual-page__content-shell">
        <div className="manual-page__progress-track" aria-hidden="true">
          <motion.div
            className="manual-page__progress-fill"
            style={{ transformOrigin: "left center" }}
            animate={{ scaleX: readProgress }}
            transition={{ duration: 0.12, ease: "linear" }}
          />
        </div>

        <main className="manual-page__content" ref={contentContainerRef}>
          <div className="manual-page__article prose-measure">
            <header className="manual-page__article-header">
              <div className="manual-page__header-top">
                <button
                  ref={mobileToggleBtnRef}
                  type="button"
                  className="manual-page__mobile-chapters-toggle t-meta"
                  onClick={() => setIsMobileNavOpen(true)}
                  title="Browse Field Manual Chapters"
                >
                  <BookOpen size={13} aria-hidden="true" />
                  <span>[ MODULES: {activeChapter.number} ]</span>
                </button>
                <div className="manual-page__article-meta t-meta">
                  <span className="manual-page__badge">CHAPTER [{activeChapter.number}]</span>
                  <span className="manual-page__separator">/</span>
                  <span>TACTICAL DOCUMENTATION</span>
                </div>

                {/* Single consolidated primary export action (Hick's Law) */}
                <ProgressActionButton
                  state={exportState}
                  onClick={handleDownloadLLMManual}
                  busyLabel="[ EXPORTING... ]"
                  successLabel="[ EXPORTED ]"
                  errorLabel="[ RETRY EXPORT ]"
                  className="btn-action btn-action--primary manual-page__header-export-btn"
                  title="Download full manual (.txt) to feed into ChatGPT, Claude, or Gemini"
                >
                  <Download size={12} aria-hidden="true" />
                  <span>EXPORT FOR LLM</span>
                </ProgressActionButton>
              </div>

              <h1 className="manual-page__article-title t-display">{activeChapter.title}</h1>
              <p className="manual-page__article-summary prose-measure t-body">
                {activeChapter.summary}
              </p>

              <div className="manual-page__jump-pills scroll-fade-x">
                <span className="manual-page__jump-label t-meta">SECTIONS:</span>
                {activeChapter.sections.map((sec) => {
                  const isActive = activeSectionId === sec.id;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      aria-current={isActive ? "true" : undefined}
                      className={`manual-page__jump-pill t-meta ${
                        isActive ? "manual-page__jump-pill--active" : ""
                      }`}
                      onClick={() => {
                        setActiveSectionId(sec.id);
                        const el = document.getElementById(`section-${sec.id}`);
                        if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
                      }}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="manual-jump-pill"
                          className="manual-page__jump-pill-bg"
                          transition={ELASTIC_PILL_TRANSITION}
                          aria-hidden="true"
                        />
                      )}
                      <span className="manual-page__jump-pill-text">{sec.title}</span>
                    </button>
                  );
                })}
              </div>
            </header>

            <div className="manual-page__divider" />

            <div className="manual-page__sections">
              {activeChapter.sections.map((section) => (
                <section key={section.id} id={`section-${section.id}`} className="manual-section">
                  <div className="manual-section__header">
                    {section.tag && (
                      <span className="manual-section__tag t-meta">[ {section.tag} ]</span>
                    )}
                    <h2 className="manual-section__title t-display">{section.title}</h2>
                  </div>

                  <div className="manual-section__body">
                    {section.content.map((p, idx) => (
                      <p key={idx} className="manual-section__paragraph prose-measure t-body">
                        {p}
                      </p>
                    ))}
                  </div>

                  {section.subsections && (
                    <div className="manual-section__subsections">
                      {section.subsections.map((sub, sIdx) => (
                        <div key={sIdx} className="manual-subsection">
                          <h3 className="manual-subsection__title t-body">{sub.title}</h3>
                          <p className="manual-subsection__desc prose-measure t-body">
                            {sub.description}
                          </p>
                          {sub.bulletPoints && (
                            <ul className="manual-subsection__bullets">
                              {sub.bulletPoints.map((bp, bIdx) => (
                                <li key={bIdx} className="manual-subsection__bullet t-body">
                                  <span className="manual-subsection__bullet-dot" aria-hidden="true">
                                    ›
                                  </span>
                                  <span>{bp}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {section.callouts && (
                    <div className="manual-section__callouts">
                      {section.callouts.map((c, cIdx) => (
                        <div key={cIdx} className={`manual-callout manual-callout--${c.type}`}>
                          <div className="manual-callout__header">
                            {c.type === "info" && <Info size={14} aria-hidden="true" />}
                            {c.type === "tip" && <Sparkles size={14} aria-hidden="true" />}
                            {c.type === "warning" && (
                              <AlertTriangle size={14} aria-hidden="true" />
                            )}
                            {c.type === "rule" && <AlertOctagon size={14} aria-hidden="true" />}
                            <span className="manual-callout__title t-meta">[ {c.title} ]</span>
                          </div>
                          <div className="manual-callout__text prose-measure t-body">
                            {c.text.split("\n").map((line, lIdx) => (
                              <p key={lIdx}>{line}</p>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </div>

            {/* Prev / Next Chapter Stepper */}
            <nav className="manual-page__stepper" aria-label="Chapter pagination">
              {prevChapter ? (
                <button
                  type="button"
                  className="manual-page__step-btn manual-page__step-btn--prev"
                  onClick={() => handleSelectChapter(prevChapter.id)}
                >
                  <ChevronLeft size={15} aria-hidden="true" />
                  <span className="manual-page__step-copy">
                    <span className="t-meta">PREVIOUS CHAPTER</span>
                    <span className="t-body">{prevChapter.shortTitle}</span>
                  </span>
                </button>
              ) : (
                <div aria-hidden="true" />
              )}

              {nextChapter ? (
                <button
                  type="button"
                  className="manual-page__step-btn manual-page__step-btn--next"
                  onClick={() => handleSelectChapter(nextChapter.id)}
                >
                  <span className="manual-page__step-copy">
                    <span className="t-meta">NEXT CHAPTER</span>
                    <span className="t-body">{nextChapter.shortTitle}</span>
                  </span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              ) : (
                <div aria-hidden="true" />
              )}
            </nav>

            {/* Footer Guidance (no duplicate export button) */}
            <footer className="manual-page__footer">
              <div className="manual-page__footer-card">
                <CheckCircle2 size={16} className="manual-page__footer-icon" aria-hidden="true" />
                <div className="manual-page__footer-content">
                  <span className="manual-page__footer-title t-body">
                    NEED FAST HELP WHILE WORKING?
                  </span>
                  <p className="manual-page__footer-desc prose-measure t-meta">
                    Press <kbd className="manual-kbd">Ctrl</kbd> +{" "}
                    <kbd className="manual-kbd">/</kbd> from anywhere in the app to return to this
                    Field Manual, or press <kbd className="manual-kbd">Ctrl</kbd> +{" "}
                    <kbd className="manual-kbd">K</kbd> to search commands. Use{" "}
                    <strong>Export for LLM</strong> at the top of any chapter to download the full
                    AI guide.
                  </p>
                </div>
              </div>
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
}
