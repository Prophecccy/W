import { ShieldCheck } from "lucide-react";
import { useUserStore } from "../../../shared/stores/userStore";
import { EmptyState } from "../../../shared/components/EmptyState/EmptyState";
import "./TimelineReview.css";

interface StrikeHistoryEntry {
  date?: string;
  habitTitle?: string;
  reason?: string;
}

export function TimelineReview() {
  const { userDoc } = useUserStore();

  if (!userDoc || userDoc.settings?.strikeSystemEnabled === false) return null;

  const strikes = (userDoc.strikes?.history || []) as StrikeHistoryEntry[];

  return (
    <div className="timeline-review analytics-card">
      <h2 className="t-label">[ STRIKE TIMELINE ]</h2>
      <div className="timeline-container scroll-fade-x">
        {strikes.length === 0 ? (
          <EmptyState
            icon={<ShieldCheck size={24} />}
            title="No strikes on record"
            description="Flawless execution. Keep maintaining your scheduled habits to protect your discipline score."
            className="timeline-empty"
          />
        ) : (
          <div className="timeline-track">
            {strikes.map((s, i) => (
              <div key={`${s.date ?? "strike"}-${i}`} className="timeline-event">
                <div className="event-dot" aria-hidden="true" />
                <div className="event-content">
                  <div className="t-meta event-date">{s.date}</div>
                  <div className="t-body event-title">{s.habitTitle}</div>
                  <div className="t-meta text-muted">Reason: {s.reason}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
