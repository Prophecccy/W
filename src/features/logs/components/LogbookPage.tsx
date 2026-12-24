import { useState, useEffect, useMemo, useRef } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { getLocalNoteHistory } from "../services/localLogService";
import { HabitLog } from "../../habits/types";
import { useAuthContext } from "../../auth/context";
import { getToday } from "../../../shared/utils/dateUtils";
import { initEncryptionKey } from "../../../shared/utils/noteCrypto";
import { syncDownLogbookNotes } from "../../../shared/services/googleDriveService";
import { Archive, BookOpen, FolderOpen, List, Lock, RefreshCw, Search, X } from "lucide-react";
import { GDriveLockout } from "../../lockdown/components/GDriveLockout";
import { ELASTIC_PILL_TRANSITION, SPRING_TACTILE } from "../../../shared/constants/motion";
import { playMechanicalClick } from "../../../shared/services/tactileAudioService";
import {
  ProgressActionButton,
  type ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import { useToast } from "../../../shared/components/Toast/Toast";
import { useScrollMemory } from "../../../shared/hooks/useScrollMemory";
import { DiaryNotebookReader } from "./DiaryNotebookReader";
import "./LogbookPage.css";

type LogbookViewMode = "notebook" | "timeline";
const VIEW_MODE_STORAGE_KEY = "w_logbook_view_mode";

interface GroupedDateEntry {
  formattedDate: string;
  rawDate: string;
  notes: string;
  sync_pending: boolean;
}

interface GroupedMonthEntry {
  monthYear: string;
  dates: GroupedDateEntry[];
}

const SYSTEM_NOTE_PATTERNS = [
  /^\[\s*AUTO-FREEZE\s*\]$/i,
  /^\[\s*FROZEN\s*\]$/i,
  /^\[\s*SYSTEM\s*\]$/i,
];

function isSystemPlaceholder(notes: string): boolean {
  const trimmed = notes.trim();
  return SYSTEM_NOTE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function groupNotesByMonthAndDate(logs: HabitLog[]): GroupedMonthEntry[] {
  const sortedLogs = [...logs].sort((a, b) => b.date.localeCompare(a.date));
  const groups: GroupedMonthEntry[] = [];

  for (const log of sortedLogs) {
    if (!log.notes || log.notes.trim() === "") continue;
    if (isSystemPlaceholder(log.notes)) continue;

    const [year, monthVal, dayVal] = log.date.split("-").map(Number);
    const dateObj = new Date(year, monthVal - 1, dayVal);
    if (isNaN(dateObj.getTime())) continue;

    const monthName = dateObj.toLocaleString("en-US", { month: "long" }).toUpperCase();
    const monthYearStr = `${monthName} ${year}`;
    const monthShort = dateObj.toLocaleString("en-US", { month: "short" });
    const dayOfWeek = dateObj.toLocaleString("en-US", { weekday: "long" });
    const dateStr = `${monthShort} ${dayVal}, ${dayOfWeek}`;

    let monthGroup = groups.find((g) => g.monthYear === monthYearStr);
    if (!monthGroup) {
      monthGroup = { monthYear: monthYearStr, dates: [] };
      groups.push(monthGroup);
    }

    monthGroup.dates.push({
      formattedDate: dateStr,
      rawDate: log.date,
      notes: log.notes,
      sync_pending: Boolean((log as HabitLog & { sync_pending?: boolean }).sync_pending),
    });
  }

  return groups;
}

export function LogbookPage() {
  const { user, isDriveLinked } = useAuthContext();
  const { userDoc } = useOutletContext<{ userDoc?: { settings?: { dailyResetTime?: string } } }>() || {};
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [groupedLogs, setGroupedLogs] = useState<GroupedMonthEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [syncState, setSyncState] = useState<ProgressActionState>("idle");
  const [filterQuery, setFilterQuery] = useState("");
  const [isSearchExpanded, setIsSearchExpanded] = useState(false);
  const [viewMode, setViewMode] = useState<LogbookViewMode>(() => {
    try {
      const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
      return saved === "timeline" ? "timeline" : "notebook";
    } catch {
      return "notebook";
    }
  });
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const syncResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { ref: feedScrollRef } = useScrollMemory<HTMLElement>(`logbook:${viewMode}`);

  const handleViewModeChange = (mode: LogbookViewMode) => {
    if (mode === viewMode) return;
    playMechanicalClick();
    setViewMode(mode);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      /* ignore storage errors */
    }
  };

  const filteredGroups = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return groupedLogs;
    return groupedLogs
      .map((group) => ({
        ...group,
        dates: group.dates.filter(
          (d) =>
            d.rawDate.toLowerCase().includes(q) ||
            d.formattedDate.toLowerCase().includes(q) ||
            d.notes.toLowerCase().includes(q)
        ),
      }))
      .filter((group) => group.dates.length > 0);
  }, [groupedLogs, filterQuery]);

  const orderedEntries = useMemo(
    () => filteredGroups.flatMap((group) => group.dates),
    [filteredGroups]
  );

  const selectedIndex = useMemo(
    () => (selectedDate ? orderedEntries.findIndex((e) => e.rawDate === selectedDate) : -1),
    [orderedEntries, selectedDate]
  );
  const activeEntry = selectedIndex >= 0 ? orderedEntries[selectedIndex] : null;

  const resetTime = userDoc?.settings?.dailyResetTime || "04:00";
  const getLogicalToday = () => getToday(undefined, resetTime);

  const scheduleSyncReset = () => {
    if (syncResetRef.current) clearTimeout(syncResetRef.current);
    syncResetRef.current = setTimeout(() => {
      setSyncState("idle");
      syncResetRef.current = null;
    }, 2200);
  };

  useEffect(() => {
    return () => {
      if (syncResetRef.current) clearTimeout(syncResetRef.current);
    };
  }, []);

  const handleManualSync = async () => {
    if (syncState === "busy") return;
    setSyncState("busy");
    try {
      const synced = await syncDownLogbookNotes();
      if (!synced) {
        setSyncState("error");
        showToast("[ DRIVE SYNC FAILED: RECONNECT GOOGLE DRIVE AND RETRY ]");
        scheduleSyncReset();
        return;
      }

      const history = await getLocalNoteHistory();
      const currentToday = getLogicalToday();
      const pastLogs = history.filter((log) => log.date !== currentToday);
      setGroupedLogs(groupNotesByMonthAndDate(pastLogs));
      setSyncState("success");
      showToast("[ LOGBOOK SYNCED FROM DRIVE ]");
    } catch (err) {
      console.error("Manual sync from Drive failed:", err);
      setSyncState("error");
      showToast("[ DRIVE SYNC ERROR: CHECK CONNECTION AND RETRY ]");
    } finally {
      scheduleSyncReset();
    }
  };

  useEffect(() => {
    let isMounted = true;

    async function loadLogs() {
      setIsLoading(true);
      try {
        await initEncryptionKey();
        const history = await getLocalNoteHistory();
        if (!isMounted) return;
        const currentToday = getLogicalToday();
        const pastLogs = history.filter((log) => log.date !== currentToday);
        setGroupedLogs(groupNotesByMonthAndDate(pastLogs));

        if (isDriveLinked) {
          syncDownLogbookNotes().catch((err) => {
            console.warn("Background Drive sync-down failed:", err);
          });
        }
      } catch (err) {
        if (isMounted) {
          console.error("Failed to load logbook history:", err);
          showToast("[ FAILED TO DECRYPT LOCAL LOGBOOK ARCHIVES ]");
        }
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    loadLogs();

    const handleSyncUpdate = () => {
      getLocalNoteHistory()
        .then((history) => {
          if (!isMounted) return;
          const currentToday = getLogicalToday();
          const pastLogs = history.filter((log) => log.date !== currentToday);
          setGroupedLogs(groupNotesByMonthAndDate(pastLogs));
        })
        .catch((err) => {
          if (isMounted) console.error("Failed to reload history on sync event:", err);
        });
    };

    window.addEventListener("w:note-saved", handleSyncUpdate);
    window.addEventListener("w:note-synced", handleSyncUpdate);

    return () => {
      isMounted = false;
      window.removeEventListener("w:note-saved", handleSyncUpdate);
      window.removeEventListener("w:note-synced", handleSyncUpdate);
    };
  }, [user, resetTime, isDriveLinked]);

  if (!isDriveLinked) {
    return <GDriveLockout mode="page" />;
  }

  return (
    <div className="logbook-page">
      <header className="logbook-header">
        <div className="logbook-header__top">
          <div className="logbook-header__title-area">
            <Archive size={20} className="accent-text" aria-hidden="true" />
            <h1 className="t-display">[ LOGBOOK ARCHIVE ]</h1>
          </div>

          <div className="logbook-header__actions">
            <div
              className={`logbook-search ${isSearchExpanded || filterQuery ? "is-expanded" : ""}`}
            >
              <button
                type="button"
                className="logbook-search__toggle"
                aria-label="Filter logbook entries"
                onClick={() => {
                  setIsSearchExpanded(true);
                  requestAnimationFrame(() => searchInputRef.current?.focus());
                }}
              >
                <Search size={13} aria-hidden="true" />
              </button>
              <label htmlFor="logbook-filter-input" className="sr-only">
                Filter archived entries by date or text
              </label>
              <input
                ref={searchInputRef}
                id="logbook-filter-input"
                type="text"
                className="logbook-search__input t-meta"
                placeholder="DATE OR TEXT..."
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                onFocus={() => setIsSearchExpanded(true)}
                onBlur={() => {
                  if (!filterQuery.trim()) setIsSearchExpanded(false);
                }}
              />
              {filterQuery && (
                <button
                  type="button"
                  className="logbook-search__clear"
                  aria-label="Clear filter"
                  onClick={() => {
                    setFilterQuery("");
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="logbook-view-toggle" role="group" aria-label="Logbook view mode">
              {(["notebook", "timeline"] as LogbookViewMode[]).map((mode) => {
                const isActive = viewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={isActive}
                    className={`logbook-view-btn ${isActive ? "logbook-view-btn--active" : ""}`}
                    onClick={() => handleViewModeChange(mode)}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="logbook-view-pill"
                        className="logbook-view-pill"
                        transition={ELASTIC_PILL_TRANSITION}
                        aria-hidden="true"
                      />
                    )}
                    <span className="logbook-view-btn__content">
                      {mode === "notebook" ? <BookOpen size={13} aria-hidden="true" /> : <List size={13} aria-hidden="true" />}
                      <span className="t-label">[{mode === "notebook" ? " NOTEBOOK " : " TIMELINE "}]</span>
                    </span>
                  </button>
                );
              })}
            </div>

            <ProgressActionButton
              state={syncState}
              onClick={handleManualSync}
              busyLabel="[ SYNCING... ]"
              successLabel="[ SYNCED ]"
              errorLabel="[ RETRY SYNC ]"
              className="logbook-sync-btn"
              title="Pull latest historical daily notes from Google Drive"
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span className="t-label">[ SYNC FROM DRIVE ]</span>
            </ProgressActionButton>
          </div>
        </div>

        <div className="logbook-header__meta t-meta">
          {isLoading ? (
            <TextDecode
              text="[ DECRYPTING TACTICAL ARCHIVES... ]"
              duration={420}
              triggerKey="logbook-decrypt"
            />
          ) : (
            <span>HISTORICAL RECORD DIRECTORY // READ-ONLY</span>
          )}
        </div>
      </header>

      <main className="logbook-timeline-container" ref={feedScrollRef}>
        <AnimatePresence mode="wait" initial={false}>
          {isLoading ? (
            <motion.div
              key="logbook-skeleton"
              className="logbook-timeline"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
              aria-busy="true"
              aria-label="Loading archived logbook entries"
            >
              <div className="logbook-shelf">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <SkeletonCard key={idx} rows={3} height={158} />
                ))}
              </div>
            </motion.div>
          ) : groupedLogs.length === 0 ? (
            <motion.div
              key="logbook-empty"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="logbook-empty-wrap"
            >
              <EmptyState
                icon={<FolderOpen size={42} />}
                title="NO ARCHIVED ENTRIES COMMITTED"
                description="Past notes assemble here automatically after today's daily log wraps up and rolls into the archive."
                actionLabel="OPEN TODAY'S NOTE"
                onAction={() => navigate("/")}
              />
            </motion.div>
          ) : filteredGroups.length === 0 ? (
            <motion.div
              key="logbook-no-matches"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="logbook-empty-wrap"
            >
              <EmptyState
                icon={<Search size={32} />}
                title="NO MATCHING ENTRIES"
                description={`No archived notes matched "${filterQuery.trim()}". Try another keyword or date (YYYY-MM-DD).`}
                actionLabel="CLEAR FILTER"
                onAction={() => setFilterQuery("")}
              />
            </motion.div>
          ) : (
            <motion.div
              key={viewMode}
              className="logbook-timeline"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            >
              {filteredGroups.map((monthGroup) => (
                <section key={monthGroup.monthYear} className="logbook-month-section">
                  <div className="logbook-month-header t-label">
                    <span className="logbook-month-bracket">[ {monthGroup.monthYear} ]</span>
                    <div className="logbook-month-header__line" />
                  </div>

                  {viewMode === "notebook" ? (
                    <div className="logbook-shelf">
                      {monthGroup.dates.map((entry) => (
                        <motion.button
                          key={entry.rawDate}
                          type="button"
                          className="notebook-cover"
                          whileHover={{ y: -3 }}
                          whileTap={{ scale: 0.98 }}
                          transition={SPRING_TACTILE}
                          onClick={() => {
                            playMechanicalClick();
                            setSelectedDate(entry.rawDate);
                          }}
                        >
                          <div className="notebook-cover__spine" aria-hidden="true" />
                          <div className="notebook-cover__body">
                            <div className="notebook-cover__top">
                              <span className="notebook-cover__date">{entry.formattedDate}</span>
                              <span className="notebook-cover__id t-data">{entry.rawDate}</span>
                            </div>
                            <p className="notebook-cover__preview">{entry.notes}</p>
                            <div className="notebook-cover__footer">
                              {entry.sync_pending ? (
                                <span className="logbook-badge-pending t-label">[ PENDING ]</span>
                              ) : (
                                <span className="logbook-badge-synced t-label">[ BACKED UP ]</span>
                              )}
                              <span className="notebook-cover__open t-label">[ OPEN ]</span>
                            </div>
                          </div>
                        </motion.button>
                      ))}
                    </div>
                  ) : (
                    <div className="logbook-month-entries">
                      {monthGroup.dates.map((entry) => (
                        <article key={entry.rawDate} className="logbook-entry">
                          <div className="logbook-entry__meta-wrapper">
                            <div className="logbook-entry__tree-line" aria-hidden="true" />

                            <div className="logbook-entry__header">
                              <span className="logbook-entry__date t-meta">
                                {entry.formattedDate}
                              </span>

                              <div className="logbook-entry__header-badges">
                                <span className="logbook-index-badge t-data">
                                  ID: {entry.rawDate}
                                </span>
                                {entry.sync_pending ? (
                                  <span className="logbook-badge-pending t-label">
                                    [ PENDING BACKUP ]
                                  </span>
                                ) : (
                                  <span className="logbook-badge-synced t-label">
                                    [ BACKED UP ]
                                  </span>
                                )}
                                <span className="logbook-locked-badge">
                                  <Lock size={10} aria-hidden="true" />
                                  <span className="t-label">LOCKED</span>
                                </span>
                              </div>
                            </div>
                          </div>

                          <hr className="logbook-entry__divider" />

                          <div className="logbook-entry__content prose-measure t-body">
                            {entry.notes}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <DiaryNotebookReader
        entry={activeEntry}
        hasPrev={selectedIndex >= 0 && selectedIndex < orderedEntries.length - 1}
        hasNext={selectedIndex > 0}
        onPrev={() => {
          if (selectedIndex < orderedEntries.length - 1) {
            setSelectedDate(orderedEntries[selectedIndex + 1].rawDate);
          }
        }}
        onNext={() => {
          if (selectedIndex > 0) {
            setSelectedDate(orderedEntries[selectedIndex - 1].rawDate);
          }
        }}
        onClose={() => setSelectedDate(null)}
      />
    </div>
  );
}
