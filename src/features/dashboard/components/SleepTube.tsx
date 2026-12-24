import { useContext, useEffect, useState, CSSProperties } from 'react';
import { useReducedMotion } from 'framer-motion';
import { useTimeLeft } from '../hooks/useTimeLeft';
import { UserStoreContext } from '../../../shared/stores/userStore';
import { OdometerNumber } from '../../../shared/components/OdometerNumber/OdometerNumber';
import './SleepTube.css';

interface SleepTubeProps {
  settings?: {
    wakeUpTime: string;
    bedTime: string;
    emptyTubeText?: string;
  };
  isWidget?: boolean;
}

export function SleepTube({ settings: propsSettings, isWidget }: SleepTubeProps) {
  const store = useContext(UserStoreContext);
  const userStoreDoc = store?.userDoc ?? null;
  const prefersReduced = useReducedMotion();
  const [lowGraphics, setLowGraphics] = useState(
    () => typeof document !== 'undefined' && document.body.classList.contains('low-graphics')
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const sync = () => setLowGraphics(document.body.classList.contains('low-graphics'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  const settings = propsSettings || userStoreDoc?.settings || { wakeUpTime: '07:00', bedTime: '23:00' };
  const { percent, phase } = useTimeLeft(
    settings?.wakeUpTime,
    settings?.bedTime
  );

  const isSleeping = phase === 'sleeping';
  const isEmpty = percent <= 0;
  const roundedPercent = Math.round(percent);
  const emptyText = settings?.emptyTubeText || 'DEPLETED';
  const MARKERS = [100, 75, 50, 25, 0];
  const showLiquidWave = !isWidget && !lowGraphics && !prefersReduced && !isEmpty && !isSleeping;

  return (
    <div
      className={`sleep-tube ${isWidget ? 'sleep-tube--widget' : ''}`}
      title={`${roundedPercent}%`}
    >
      <div className="sleep-tube__label t-meta">
        <span className="sleep-tube__label-text--desktop">{isWidget ? '[ FUEL ]' : '[ WAKING FUEL ]'}</span>
        <span className="sleep-tube__label-text--mobile">[ FUEL ]</span>
      </div>
      <div className={`sleep-tube__track ${isEmpty ? 'is-empty' : ''} ${isSleeping ? 'is-sleeping' : ''}`}>
        {MARKERS.map((m) => (
          <div
            key={m}
            className="sleep-tube__marker"
            style={{ top: `${100 - m}%` }}
          >
            <div
              className="sleep-tube__tick"
              style={{ opacity: m === 100 || m === 0 ? 0 : 1 }}
            />
            <span className="t-meta">{m}</span>
          </div>
        ))}
        <div
          className={`sleep-tube__fill ${isSleeping ? 'is-sleeping' : ''}`}
          style={{ height: `${percent}%`, '--fill-level': `${percent}%` } as CSSProperties}
        >
          {showLiquidWave ? (
            <div className="sleep-tube__wave-clip" aria-hidden="true">
              <svg
                className="sleep-tube__wave"
                viewBox="0 0 64 12"
                preserveAspectRatio="none"
              >
                <path
                  className="sleep-tube__wave-path"
                  d="M0,6 Q8,1 16,6 T32,6 T48,6 T64,6 L64,12 L0,12 Z"
                />
              </svg>
            </div>
          ) : (
            !isEmpty && !isSleeping && <div className="sleep-tube__meniscus" />
          )}
        </div>
        {isEmpty && !isWidget && (
          <div className="sleep-tube__empty-text t-data">
            {emptyText}
          </div>
        )}
      </div>
      <div className="sleep-tube__mobile-percent t-data">
        <OdometerNumber value={roundedPercent} suffix="%" />
      </div>
    </div>
  );
}
