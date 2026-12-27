import { useState, useEffect, useRef, type FormEvent, type RefObject } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { KeyRound, ShieldCheck, X } from "lucide-react";
import { TextDecode } from "../../../shared/components/TextDecode/TextDecode";
import { ProgressActionButton, type ProgressActionState } from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import { CheckmarkDraw } from "../../../shared/components/CheckmarkDraw/CheckmarkDraw";
import {
  ELASTIC_PILL_TRANSITION,
  SHEET_MOBILE_VARIANTS,
  SPRING_MODAL,
} from "../../../shared/constants/motion";
import {
  unlockVaultWithPassphrase,
  unlockVaultWithRecoveryKey,
  VaultError,
  type VaultEnvelopeV1,
} from "../../../shared/utils/vaultCrypto";
import { playLockLatch, playMechanicalClick, playSubtleThud } from "../../../shared/services/tactileAudioService";
import { useDeviceContext } from "../../../shared/hooks/useDeviceContext";
import "./VaultUnlockModal.css";

export type UnlockMode = "passphrase" | "recovery";

export interface VaultUnlockModalProps {
  open: boolean;
  vaultEnvelope: VaultEnvelopeV1;
  title?: string;
  subtitle?: string;
  /** Called with the verified 32-byte raw DEK; caller must zero it after use/persistence */
  onUnlock: (dek: Uint8Array) => Promise<void>;
  onClose?: () => void;
}

export function VaultUnlockModal({
  open,
  vaultEnvelope,
  title = "[ VAULT LOCKED ]",
  subtitle = "Enter your 5-word passphrase or paste your Recovery Key to unlock your encrypted data on this device.",
  onUnlock,
  onClose,
}: VaultUnlockModalProps) {
  const { isMobile } = useDeviceContext();
  const [mode, setMode] = useState<UnlockMode>("passphrase");
  const [credential, setCredential] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [submitState, setSubmitState] = useState<ProgressActionState>("idle");
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const errorResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  const submitStateRef = useRef(submitState);
  onCloseRef.current = onClose;
  submitStateRef.current = submitState;

  // Reset form state and focus input strictly when modal opens
  useEffect(() => {
    if (!open) {
      if (errorResetTimerRef.current) {
        clearTimeout(errorResetTimerRef.current);
        errorResetTimerRef.current = null;
      }
      return;
    }
    setError(null);
    setProgress(null);
    setSubmitState("idle");
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && onCloseRef.current && submitStateRef.current !== "busy") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(timer);
      if (errorResetTimerRef.current) {
        clearTimeout(errorResetTimerRef.current);
        errorResetTimerRef.current = null;
      }
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleModeSwitch = (nextMode: UnlockMode) => {
    if (nextMode === mode || submitState === "busy") return;
    playMechanicalClick();
    setMode(nextMode);
    setCredential("");
    setError(null);
    setProgress(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitState === "busy") return;
    const trimmed = credential.trim();
    if (!trimmed) {
      setError(
        mode === "passphrase"
          ? "Enter your 5 English passphrase words separated by spaces."
          : "Paste your W1-... Recovery Key."
      );
      playSubtleThud();
      return;
    }

    setError(null);
    setSubmitState("busy");
    setProgress(mode === "passphrase" ? 0.05 : null);

    try {
      const dek =
        mode === "passphrase"
          ? await unlockVaultWithPassphrase(vaultEnvelope, trimmed, {
              onProgress: (p) => setProgress(p),
            })
          : await unlockVaultWithRecoveryKey(vaultEnvelope, trimmed);

      try {
        await onUnlock(dek);
      } finally {
        dek.fill(0);
      }

      playLockLatch();
      setCredential("");
      setProgress(1);
      setSubmitState("success");
    } catch (err) {
      playSubtleThud();
      setProgress(null);
      setSubmitState("error");
      if (err instanceof VaultError) {
        setError(err.message);
      } else {
        setError(
          err instanceof Error
            ? err.message
            : "Could not unlock vault. Verify your passphrase or Recovery Key and retry."
        );
      }
      if (errorResetTimerRef.current) clearTimeout(errorResetTimerRef.current);
      errorResetTimerRef.current = setTimeout(() => {
        errorResetTimerRef.current = null;
        setSubmitState((prev) => (prev === "error" ? "idle" : prev));
      }, 1200);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={`vault-unlock-backdrop ${isMobile ? "vault-unlock-backdrop--mobile" : ""}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={(e) => {
            if (e.target === e.currentTarget && onClose && submitState !== "busy") {
              onClose();
            }
          }}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="vault-unlock-title"
            className={`vault-unlock-modal ${isMobile ? "vault-unlock-modal--mobile" : ""}`}
            variants={isMobile ? SHEET_MOBILE_VARIANTS : undefined}
            initial={isMobile ? "hidden" : { opacity: 0, scale: 0.96, y: 12 }}
            animate={isMobile ? "visible" : { opacity: 1, scale: 1, y: 0 }}
            exit={isMobile ? "exit" : { opacity: 0, scale: 0.97, y: 8 }}
            transition={SPRING_MODAL}
          >
            <div className="vault-unlock-modal__header">
              <div className="vault-unlock-modal__title-group">
                <ShieldCheck size={18} className="vault-unlock-modal__icon" aria-hidden="true" />
                <h2 id="vault-unlock-title" className="t-label vault-unlock-modal__title">
                  <TextDecode text={title} />
                </h2>
              </div>
              {onClose && (
                <button
                  type="button"
                  className="vault-unlock-modal__close"
                  onClick={onClose}
                  disabled={submitState === "busy"}
                  aria-label="Close unlock dialog"
                >
                  <X size={16} />
                </button>
              )}
            </div>

            <p className="vault-unlock-modal__subtitle prose-measure">{subtitle}</p>

            {/* Segmented Mode Switcher */}
            <div className="vault-unlock-tabs" role="tablist" aria-label="Unlock method">
              {(
                [
                  { id: "passphrase", label: "5-WORD PASSPHRASE" },
                  { id: "recovery", label: "RECOVERY KEY" },
                ] as const
              ).map((tab) => {
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`vault-unlock-tab ${active ? "vault-unlock-tab--active" : ""}`}
                    onClick={() => handleModeSwitch(tab.id)}
                  >
                    {active && (
                      <motion.span
                        layoutId="vault-unlock-mode-pill"
                        className="vault-unlock-tab__pill"
                        aria-hidden="true"
                        transition={ELASTIC_PILL_TRANSITION}
                      />
                    )}
                    <span className="vault-unlock-tab__text">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSubmit} className="vault-unlock-form">
              <div className="vault-unlock-field">
                <label htmlFor="vault-unlock-input" className="t-label vault-unlock-label">
                  {mode === "passphrase" ? "[ 5-WORD PASSPHRASE ]" : "[ RECOVERY KEY ]"}
                </label>
                {mode === "passphrase" ? (
                  <input
                    ref={inputRef as RefObject<HTMLInputElement>}
                    id="vault-unlock-input"
                    type="text"
                    className="vault-unlock-input"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="wordone wordtwo wordthree wordfour wordfive"
                    value={credential}
                    onChange={(e) => {
                      setCredential(e.target.value);
                      if (error) setError(null);
                    }}
                    disabled={submitState === "busy" || submitState === "success"}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "vault-unlock-error" : "vault-unlock-hint"}
                  />
                ) : (
                  <textarea
                    ref={inputRef as RefObject<HTMLTextAreaElement>}
                    id="vault-unlock-input"
                    className="vault-unlock-input vault-unlock-input--textarea"
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    rows={3}
                    placeholder="W1-XXXX-XXXX-XXXX-..."
                    value={credential}
                    onChange={(e) => {
                      setCredential(e.target.value);
                      if (error) setError(null);
                    }}
                    disabled={submitState === "busy" || submitState === "success"}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "vault-unlock-error" : "vault-unlock-hint"}
                  />
                )}
                <span id="vault-unlock-hint" className="vault-unlock-hint">
                  {mode === "passphrase"
                    ? "Enter the 5 distinct English words separated by spaces (case-insensitive)."
                    : "Paste your W1-... Recovery Key (hyphens, spaces, and letter case are normalized automatically)."}
                </span>
              </div>

              {progress !== null && submitState === "busy" && (
                <div className="vault-unlock-progress" aria-live="polite">
                  <div className="vault-unlock-progress__track">
                    <div
                      className="vault-unlock-progress__fill"
                      style={{ transform: `scaleX(${Math.max(0.05, Math.min(1, progress))})` }}
                    />
                  </div>
                  <span className="t-data vault-unlock-progress__label">
                    DERIVING KEY (ARGON2ID): {Math.round(progress * 100)}%
                  </span>
                </div>
              )}

              {error && (
                <div id="vault-unlock-error" role="alert" className="vault-unlock-error">
                  {error}
                </div>
              )}

              {submitState === "success" && (
                <div className="vault-unlock-success" aria-live="polite">
                  <CheckmarkDraw size={18} withCircle pulse />
                  <span className="t-label">[ VAULT UNLOCKED ]</span>
                </div>
              )}

              <div className="vault-unlock-footer">
                {onClose && (
                  <button
                    type="button"
                    className="btn-action btn-action--secondary"
                    onClick={onClose}
                    disabled={submitState === "busy"}
                  >
                    CANCEL
                  </button>
                )}
                <ProgressActionButton
                  type="submit"
                  className="btn-action btn-action--primary vault-unlock-submit"
                  state={submitState}
                  busyLabel="UNLOCKING..."
                  successLabel="UNLOCKED"
                  errorLabel="RETRY"
                  disabled={!credential.trim() && submitState !== "busy"}
                >
                  <KeyRound size={14} aria-hidden="true" />
                  <span>[ UNLOCK VAULT ]</span>
                </ProgressActionButton>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
