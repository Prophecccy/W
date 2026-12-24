import { useState, useEffect, PointerEvent } from "react";
import { Navigate } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { ShieldCheck, RefreshCw, AlertTriangle } from "lucide-react";
import { useAuthContext } from "../context";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { MagneticButton } from "../../../shared/components/MagneticButton/MagneticButton";
import { ProgressActionButton } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { SkeletonCard } from "../../../shared/components/Skeleton/Skeleton";
import { SPRING_MODAL } from "../../../shared/constants/motion";
import "./LoginPage.css";

export function LoginPage() {
  const isTauri = typeof window !== "undefined" && !!(window as any).__TAURI_INTERNALS__;
  const [appWindow, setAppWindow] = useState<any>(null);
  const { user, loading, error, signingIn, signIn, clearError, devSkip } = useAuthContext();

  useEffect(() => {
    if (isTauri) {
      import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => {
          setAppWindow(getCurrentWindow());
        })
        .catch(console.error);
    }
  }, [isTauri]);

  if (loading) {
    return (
      <div className="login-page" role="status" aria-live="polite">
        <div className="login-page__loading-wrap">
          <SkeletonCard rows={3} height={140} />
          <span className="t-meta">INITIALIZING WORKSPACE...</span>
        </div>
      </div>
    );
  }

  if (user) {
    return <Navigate to="/" replace />;
  }

  const handleDrag = (e: PointerEvent) => {
    if (
      e.target instanceof Element &&
      (e.target.closest("button") || e.target.closest("a") || e.target.closest("input"))
    ) {
      return;
    }

    if (isTauri) {
      import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => {
          getCurrentWindow().startDragging();
        })
        .catch(console.error);
    }
  };

  const handleRetrySignIn = () => {
    clearError();
    signIn();
  };

  return (
    <div className="login-page" onPointerDown={handleDrag}>
      {isTauri && (
        <div className="login-page__controls">
          <button
            type="button"
            className="login-page__close-btn t-label"
            onClick={() => appWindow?.close()}
            aria-label="Close window"
          >
            [ X ]
          </button>
        </div>
      )}

      <motion.div
        className="login-page__card"
        initial={{ opacity: 0, y: 12, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={SPRING_MODAL}
      >
        <h1 className="login-page__logo t-display">
          <TextDecode text="[ W ]" duration={320} />
        </h1>
        <p className="login-page__subtitle t-meta">SOVEREIGN WORKSPACE ENGINE</p>

        <div className="login-page__divider" />

        <div className="login-page__manifesto">
          <h2 className="login-page__section-title t-label">[ SYSTEM REQUIREMENT: GOOGLE DRIVE ]</h2>
          <p className="login-page__desc t-body prose-measure">
            To ensure complete self-sovereignty, this application caches all data locally and uses
            your personal <strong>Google Drive</strong> for backup and cloud synchronization.
          </p>

          <div className="login-page__features">
            <div className="login-page__feature-card">
              <span className="login-page__feature-icon" aria-hidden="true">
                <ShieldCheck size={16} strokeWidth={1.8} />
              </span>
              <div className="login-page__feature-text">
                <span className="t-label login-page__feature-title">100% CLIENT-SIDE &amp; SECURE</span>
                <span className="t-body login-page__feature-desc">
                  Your data resides safely in your personal Drive container. No external servers or
                  third-party tracking databases are used.
                </span>
              </div>
            </div>

            <div className="login-page__feature-card">
              <span className="login-page__feature-icon" aria-hidden="true">
                <RefreshCw size={16} strokeWidth={1.8} />
              </span>
              <div className="login-page__feature-text">
                <span className="t-label login-page__feature-title">CROSS-PLATFORM SYNC</span>
                <span className="t-body login-page__feature-desc">
                  Your focus metrics, habits, and lockdown states automatically sync across all your
                  authenticated desktop devices.
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="login-page__divider" />

        <div className="login-page__actions">
          <AnimatePresence>
            {error && (
              <motion.div
                className="login-page__error"
                role="alert"
                aria-live="assertive"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.16 }}
              >
                <div className="login-page__error-header">
                  <AlertTriangle size={14} className="login-page__error-icon" aria-hidden="true" />
                  <span className="t-meta login-page__error-text">{error}</span>
                </div>
                <div className="login-page__error-actions">
                  <button
                    type="button"
                    className="login-page__error-btn login-page__error-btn--retry t-meta"
                    onClick={handleRetrySignIn}
                    disabled={signingIn}
                  >
                    [ RETRY ]
                  </button>
                  <button
                    type="button"
                    className="login-page__error-btn t-meta"
                    onClick={clearError}
                  >
                    [ DISMISS ]
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {signingIn || error ? (
            <ProgressActionButton
              state={signingIn ? "busy" : "error"}
              busyLabel="[ CONNECTING PROTOCOL... ]"
              errorLabel="[ RETRY SIGN IN WITH GOOGLE ]"
              onClick={handleRetrySignIn}
              className="login-page__btn login-page__btn--primary t-label"
            >
              [ SIGN IN WITH GOOGLE ]
            </ProgressActionButton>
          ) : (
            <MagneticButton
              className="login-page__btn login-page__btn--primary t-label"
              onClick={signIn}
              strength={4}
            >
              [ SIGN IN WITH GOOGLE ]
            </MagneticButton>
          )}

          {import.meta.env.DEV && (
            <button
              type="button"
              className="login-page__btn login-page__btn--dev t-label"
              onClick={devSkip}
            >
              [ DEV-SKIP LOGIN ]
            </button>
          )}
        </div>
      </motion.div>
    </div>
  );
}

