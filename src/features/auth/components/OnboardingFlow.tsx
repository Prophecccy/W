import { useState, useEffect, PointerEvent } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { AlertTriangle, Check, ShieldCheck } from "lucide-react";
import { useAuthContext } from "../context";
import { createUserDoc } from "../services/userService";
import { useNavigate } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useToast } from "../../../shared/components/Toast/Toast";
import { TimeInput } from "../../../shared/components/RadialTimePicker/TimeInput";
import { OdometerNumber } from "../../../shared/components/OdometerNumber/OdometerNumber";
import { MagneticButton } from "../../../shared/components/MagneticButton/MagneticButton";
import {
  ProgressActionButton,
  ProgressActionState,
} from "../../../shared/components/ProgressActionButton/ProgressActionButton";
import {
  ELASTIC_PILL_TRANSITION,
  SPRING_TACTILE,
  SPRING_POP,
} from "../../../shared/constants/motion";
import {
  playMechanicalClick,
  playSubtleThud,
  playLockLatch,
  playMilestoneChirp,
  playCompletionSound,
} from "../../../shared/services/tactileAudioService";
import "./OnboardingFlow.css";

interface OnboardingFlowProps {
  onComplete?: () => Promise<void>;
}

export function OnboardingFlow({ onComplete }: OnboardingFlowProps) {
  const { user, signingIn, signIn, signOut, devSkip } = useAuthContext();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const isTauri = typeof window !== "undefined" && !!(window as any).__TAURI_INTERNALS__;
  const appWindow = isTauri ? getCurrentWindow() : null;

  // Onboarding step (1 to 3)
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Kinetic Fuel State
  const [demoFuel, setDemoFuel] = useState(75);

  // Step 2: Interactive Strike State
  const [demoStrikes, setDemoStrikes] = useState(2);
  const [breachShakeKey, setBreachShakeKey] = useState(0);

  // Step 3: Calibration Parameters
  const [wakeTime, setWakeTime] = useState("07:00");
  const [sleepTime, setSleepTime] = useState("23:00");
  const [resetTime, setResetTime] = useState("04:00");
  const [securityMode, setSecurityMode] = useState<"standard" | "vault">("standard");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [launchState, setLaunchState] = useState<ProgressActionState>("idle");

  const handleDrag = (e: PointerEvent) => {
    if (
      e.target instanceof Element &&
      (e.target.closest("button") || e.target.closest("input") || e.target.closest("a"))
    ) {
      return;
    }
    if (!isTauri || !appWindow) return;
    try {
      appWindow.startDragging();
    } catch {
      // Ignore if not in desktop Tauri
    }
  };

  const handleStrikeTap = (index: number) => {
    const nextStrikes = index + 1 === demoStrikes ? index : index + 1;
    setDemoStrikes(nextStrikes);

    if (nextStrikes >= 5) {
      playLockLatch();
      setBreachShakeKey((prev) => prev + 1);
    } else {
      playSubtleThud();
      playMilestoneChirp();
    }
  };

  const handleCompleteSetup = async () => {
    if (!user || isSubmitting) return;
    setIsSubmitting(true);
    setLaunchState("busy");
    playCompletionSound();
    try {
      const defaultTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

      const newDoc = await createUserDoc(user.uid, user.email, user.displayName, user.photoURL, {
        dailyResetTime: resetTime,
        timezone: defaultTz,
        wakeUpTime: wakeTime,
        bedTime: sleepTime,
      });

      console.log("[OnboardingFlow] User initialized:", newDoc.uid);
      setLaunchState("success");
      await new Promise((resolve) => setTimeout(resolve, 350));

      if (onComplete) {
        await onComplete();
      }

      if (securityMode === "vault") {
        navigate("/settings?tab=security");
        showToast("[ SYSTEM INITIALIZED ] — Set up your encrypted Vault credentials.");
      } else {
        navigate("/");
        showToast("[ SYSTEM INITIALIZED ] - Operational parameters active.");
      }
    } catch (err) {
      console.error("[OnboardingFlow] Setup failed:", err);
      showToast("Error establishing preferences. Please retry.");
      setLaunchState("error");
      setIsSubmitting(false);
    }
  };

  // Auto-detect existing profile: If an existing user landed on OnboardingFlow before their cloud sync finished,
  // automatically release them directly to the command center once the doc is found.
  useEffect(() => {
    if (!user) return;
    let isMounted = true;
    import("../services/userService").then(async ({ getUserDoc }) => {
      try {
        const existing = await getUserDoc(user.uid);
        if (existing && isMounted) {
          if (onComplete) {
            await onComplete();
          }
          navigate("/");
        }
      } catch {
        // No existing doc; keep showing onboarding
      }
    });
    return () => {
      isMounted = false;
    };
  }, [user, navigate, onComplete]);

  const handleExitOrClose = async () => {
    playMechanicalClick();
    if (appWindow) {
      try {
        await appWindow.close();
        return;
      } catch {
        // Fallback to web routing
      }
    }
    if (user) {
      try {
        const { getUserDoc } = await import("../services/userService");
        const existingDoc = await getUserDoc(user.uid);
        if (existingDoc) {
          if (onComplete) {
            await onComplete();
          }
          navigate("/");
          return;
        }
      } catch (err) {
        console.warn("[OnboardingFlow] Check user doc error:", err);
      }
    }
    try {
      await signOut();
      navigate("/login");
    } catch (e) {
      console.error(e);
    }
  };

  const progressRatio = step / 3;

  return (
    <div className="onboarding-flow" onPointerDown={handleDrag}>
      {/* Window Close Control */}
      <div className="onboarding-flow__controls">
        <button
          type="button"
          className="onboarding-flow__close-btn t-label"
          onClick={handleExitOrClose}
          aria-label="Close"
        >
          [ X ]
        </button>
      </div>

      <div className="onboarding-flow__container">
        {/* Elastic 3-Stage Progress Bar */}
        <div
          className="onboarding-flow__stepper"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={3}
          aria-valuenow={step}
          aria-label={`Onboarding stage ${step} of 3`}
        >
          <div className="onboarding-flow__stepper-track">
            <motion.div
              className="onboarding-flow__stepper-fill"
              initial={false}
              animate={{ scaleX: progressRatio }}
              transition={ELASTIC_PILL_TRANSITION}
            />
          </div>
          <div className="onboarding-flow__stepper-ticks">
            {[1, 2, 3].map((s) => (
              <span
                key={s}
                className={`onboarding-flow__stepper-pill ${s <= step ? "stepper-pill--active" : ""}`}
              />
            ))}
          </div>
        </div>

        {/* Dynamic Header */}
        <header className="onboarding-flow__header">
          <span className="onboarding-flow__step-indicator t-label">STAGE {step} OF 3</span>
          <h1 className="onboarding-flow__title t-display">
            {step === 1 && "[ WAKING FUEL ]"}
            {step === 2 && "[ HARD ACCOUNTABILITY ]"}
            {step === 3 && "[ CALIBRATE & LAUNCH ]"}
          </h1>
          <p className="onboarding-flow__subtitle t-meta">
            {step === 1 && "YOUR WAKING HOURS ARE A FINITE FUEL TANK. WATCH IT DRAIN IN REAL-TIME."}
            {step === 2 && "INCOMPLETE DAILY HABITS ACCRUE STRIKES. 5 STRIKES = SYSTEM LOCKDOWN."}
            {step === 3 && "ESTABLISH YOUR WAKE AND SLEEP OPERATING BOUNDARIES."}
          </p>
        </header>

        {/* Dynamic Kinetic Stage Views */}
        <div className="onboarding-flow__content scroll-fade-y">
          <AnimatePresence mode="wait">
            {/* ─── STAGE 1: WAKING FUEL GAUGE DEMO ─── */}
            {step === 1 && (
              <motion.div
                key="step-1"
                className="onboarding-stage"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={SPRING_TACTILE}
              >
                <div className="onboarding-fuel-display">
                  <div className="onboarding-fuel-meta">
                    <span className="t-label">[ DEPLETION GAUGE ]</span>
                    <span
                      className={`onboarding-fuel-percent t-data ${
                        demoFuel <= 20 ? "fuel--critical" : ""
                      }`}
                    >
                      <OdometerNumber value={demoFuel} suffix="%" />{" "}
                      <span>{demoFuel <= 20 ? "CRITICAL" : "OPERATIONAL"}</span>
                    </span>
                  </div>

                  <div className="onboarding-fuel-track">
                    <motion.div
                      className={`onboarding-fuel-fill ${demoFuel <= 20 ? "fill--critical" : ""}`}
                      initial={false}
                      animate={{ scaleX: demoFuel / 100 }}
                      transition={SPRING_TACTILE}
                    >
                      <span className="onboarding-fuel-wave" aria-hidden="true" />
                    </motion.div>
                  </div>
                </div>

                <div className="onboarding-fuel-controls">
                  <span className="t-meta" style={{ textAlign: "center", display: "block" }}>
                    SIMULATE DAILY BURN RATE:
                  </span>
                  <div className="onboarding-pill-row">
                    {[
                      { value: 100, label: "100% WAKE", thud: false },
                      { value: 50, label: "50% MIDDAY", thud: false },
                      { value: 15, label: "15% NIGHT", thud: true },
                    ].map((preset) => {
                      const selected = demoFuel === preset.value;
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          aria-pressed={selected}
                          className={`onboarding-pill-btn ${selected ? "pill--selected" : ""}`}
                          onClick={() => {
                            if (preset.thud) playSubtleThud();
                            else playMechanicalClick();
                            setDemoFuel(preset.value);
                          }}
                        >
                          {selected && <Check size={12} className="onboarding-pill-check" aria-hidden="true" />}
                          <span>[ {preset.label} ]</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </motion.div>
            )}

            {/* ─── STAGE 2: STRIKE DRILL DEMO ─── */}
            {step === 2 && (
              <motion.div
                key="step-2"
                className="onboarding-stage"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={SPRING_TACTILE}
              >
                <motion.div
                  key={breachShakeKey}
                  className={`onboarding-strike-box ${demoStrikes >= 5 ? "strike-box--breach" : ""}`}
                  initial={false}
                  animate={
                    demoStrikes >= 5
                      ? { x: [0, -6, 6, -4, 4, -2, 0] }
                      : { x: 0 }
                  }
                  transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
                >
                  <div className="onboarding-strike-meta">
                    <span className="t-label">[ PENALTY TELEMETRY ]</span>
                    <span
                      className={`onboarding-strike-count t-data ${
                        demoStrikes >= 4 ? "count--alert" : ""
                      }`}
                    >
                      <OdometerNumber value={demoStrikes} /> / 5 STRIKES
                    </span>
                  </div>

                  <div className="onboarding-strikes-grid">
                    {[0, 1, 2, 3, 4].map((i) => {
                      const isArmed = i < demoStrikes;
                      return (
                        <motion.button
                          key={i}
                          type="button"
                          aria-pressed={isArmed}
                          className={`onboarding-strike-cell ${isArmed ? "strike-cell--armed" : ""}`}
                          whileTap={{ scale: 0.92 }}
                          transition={SPRING_POP}
                          onClick={() => handleStrikeTap(i)}
                          aria-label={`Strike ${i + 1}`}
                        >
                          ✕
                        </motion.button>
                      );
                    })}
                  </div>

                  <p className="onboarding-strike-status t-meta">
                    {demoStrikes >= 5 ? (
                      <span className="onboarding-strike-breach-text">
                        <AlertTriangle size={12} aria-hidden="true" />
                        <span>FULL LOCKDOWN TRIGGERED: PENANCE MODAL ENFORCED.</span>
                      </span>
                    ) : (
                      "TAP STRIKE CELLS TO TEST THE BREACH WARNING SYSTEM."
                    )}
                  </p>
                </motion.div>
              </motion.div>
            )}

            {/* ─── STAGE 3: CALIBRATION & LAUNCH ─── */}
            {step === 3 && (
              <motion.div
                key="step-3"
                className="onboarding-stage"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={SPRING_TACTILE}
              >
                <div className="onboarding-time-grid">
                  <div className="onboarding-time-card">
                    <label htmlFor="onboarding-wake-time" className="t-label">
                      [ WAKE TIME ]
                    </label>
                    <span className="t-meta">START FUEL DRAIN</span>
                    <TimeInput id="onboarding-wake-time" value={wakeTime} onChange={(v) => setWakeTime(v)} />
                  </div>

                  <div className="onboarding-time-card">
                    <label htmlFor="onboarding-bed-time" className="t-label">
                      [ BED TIME ]
                    </label>
                    <span className="t-meta">EMPTY FUEL CEILING</span>
                    <TimeInput id="onboarding-bed-time" value={sleepTime} onChange={(v) => setSleepTime(v)} />
                  </div>
                </div>

                <div className="onboarding-reset-row">
                  <label htmlFor="onboarding-reset-time" className="t-label">
                    [ DAILY RESET TIME ]
                  </label>
                  <span className="t-meta">DEFAULT: 04:00 AM ROLLOVER</span>
                  <TimeInput id="onboarding-reset-time" value={resetTime} onChange={(v) => setResetTime(v)} />
                </div>

                {/* Optional Signal-style Security Mode Choice */}
                <div className="onboarding-reset-row" role="group" aria-label="Security mode">
                  <span className="t-label">[ SECURITY MODE — OPTIONAL ]</span>
                  <div className="onboarding-pill-row">
                    {(
                      [
                        {
                          id: "standard",
                          label: "STANDARD",
                          desc: "Default convenience. Change anytime in Settings.",
                        },
                        {
                          id: "vault",
                          label: "ENCRYPTED VAULT",
                          desc: "Set up 5-word passphrase + Recovery Key after launch.",
                        },
                      ] as const
                    ).map((opt) => {
                      const selected = securityMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={selected}
                          className={`onboarding-pill-btn ${selected ? "pill--selected" : ""}`}
                          onClick={() => {
                            playMechanicalClick();
                            setSecurityMode(opt.id);
                          }}
                          style={{
                            flex: "1 1 180px",
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "flex-start",
                            gap: 4,
                            padding: "10px 12px",
                            textAlign: "left",
                            minHeight: 44,
                          }}
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            {selected ? (
                              <Check size={12} className="onboarding-pill-check" aria-hidden="true" />
                            ) : opt.id === "vault" ? (
                              <ShieldCheck size={12} aria-hidden="true" />
                            ) : null}
                            <span>[ {opt.label} ]</span>
                          </span>
                          <span className="t-meta" style={{ fontSize: "9px", textTransform: "none" }}>
                            {opt.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Authentication / Authorization Gate */}
                {!user && (
                  <div className="onboarding-auth-gate">
                    <p id="onboarding-launch-hint" className="onboarding-launch-hint t-meta">
                      Sign in with Google above to unlock Command Center launch.
                    </p>
                    <button
                      type="button"
                      className="onboarding-google-btn t-label"
                      onClick={signIn}
                      disabled={signingIn}
                    >
                      {signingIn ? "[ CONNECTING GOOGLE AUTH... ]" : "[ SIGN IN WITH GOOGLE ]"}
                    </button>
                    {import.meta.env.DEV && (
                      <button
                        type="button"
                        className="onboarding-dev-btn t-label"
                        onClick={devSkip}
                        disabled={signingIn}
                      >
                        [ DEV SKIP LOGIN ]
                      </button>
                    )}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Sticky Unified Navigation Footer */}
        <footer className="onboarding-flow__footer">
          {step > 1 ? (
            <button
              type="button"
              className="onboarding-nav-btn onboarding-nav-btn--back t-label"
              onClick={() => {
                playMechanicalClick();
                setStep((prev) => (prev - 1) as 1 | 2);
              }}
              disabled={isSubmitting}
            >
              [ BACK ]
            </button>
          ) : (
            <button
              type="button"
              className="onboarding-nav-btn onboarding-nav-btn--back t-label"
              onClick={handleExitOrClose}
            >
              [ EXIT ]
            </button>
          )}

          {step < 3 ? (
            <motion.button
              type="button"
              className="onboarding-nav-btn onboarding-nav-btn--primary t-label"
              whileTap={{ scale: 0.96 }}
              transition={SPRING_TACTILE}
              onClick={() => {
                playMechanicalClick();
                setStep((prev) => (prev + 1) as 2 | 3);
              }}
            >
              {step === 1 ? "[ NEXT: STRIKES → ]" : "[ NEXT: CALIBRATE → ]"}
            </motion.button>
          ) : launchState !== "idle" ? (
            <ProgressActionButton
              state={launchState}
              busyLabel="[ INITIALIZING... ]"
              successLabel="[ LAUNCHED ]"
              errorLabel="[ RETRY LAUNCH ]"
              onClick={handleCompleteSetup}
              disabled={!user}
              ariaDescribedBy={!user ? "onboarding-launch-hint" : undefined}
              className="onboarding-nav-btn onboarding-nav-btn--launch t-label"
            >
              [ LAUNCH COMMAND CENTER ]
            </ProgressActionButton>
          ) : (
            <MagneticButton
              className="onboarding-nav-btn onboarding-nav-btn--launch t-label"
              onClick={handleCompleteSetup}
              disabled={!user}
              ariaDescribedBy={!user ? "onboarding-launch-hint" : undefined}
              strength={4}
            >
              [ LAUNCH COMMAND CENTER ]
            </MagneticButton>
          )}
        </footer>
      </div>
    </div>
  );
}
