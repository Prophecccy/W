import { useEffect, useState } from "react";

export const ELEVATOR_ANIMATIONS = [
  { id: "sipping_tea", label: "SIPPING TEA", durationMs: 2300 },
  { id: "wave_hi", label: "WAVING HI", durationMs: 2100 },
  { id: "stretch", label: "STRETCHING", durationMs: 2400 },
  { id: "check_watch", label: "CHECKING WATCH", durationMs: 2100 },
  { id: "jumping_jacks", label: "JUMPING JACKS", durationMs: 2000 },
  { id: "backflip", label: "BACKFLIP", durationMs: 1900 },
  { id: "moonwalk", label: "MOONWALK", durationMs: 2200 },
  { id: "lean_chill", label: "CHILLING", durationMs: 2300 },
  { id: "meditate_float", label: "MEDITATING", durationMs: 2400 },
  { id: "headbop_music", label: "LISTENING TO MUSIC", durationMs: 2100 },
  { id: "juggle", label: "JUGGLING", durationMs: 2200 },
  { id: "fist_pump", label: "FIST PUMP", durationMs: 2000 },
  { id: "binoculars", label: "LOOKOUT", durationMs: 2400 },
  { id: "yawn", label: "YAWNING", durationMs: 2300 },
  { id: "pushups", label: "PUSH-UPS", durationMs: 2300 },
  { id: "squats", label: "SQUATS", durationMs: 2300 },
  { id: "tip_hat", label: "SALUTE", durationMs: 2100 },
  { id: "selfie", label: "TAKING SELFIE", durationMs: 2200 },
  { id: "read_book", label: "READING", durationMs: 2400 },
  { id: "dance_groove", label: "DANCING", durationMs: 2200 },
  { id: "shadow_box", label: "SHADOW BOXING", durationMs: 2000 },
  { id: "coffee_hold", label: "WARM COFFEE", durationMs: 2300 },
] as const;

export type ElevatorAnimationId = (typeof ELEVATOR_ANIMATIONS)[number]["id"];

const USER_INK = "#090b10";

// Remember previous open-session animation so navigating back plays a fresh random action
let lastPlayedAnimIndex = -1;

function pickOnOpenAnimation(): (typeof ELEVATOR_ANIMATIONS)[number] {
  const len = ELEVATOR_ANIMATIONS.length;
  let next = Math.floor(Math.random() * len);
  if (len > 1 && next === lastPlayedAnimIndex) {
    next = (next + 1 + Math.floor(Math.random() * (len - 1))) % len;
  }
  lastPlayedAnimIndex = next;
  return ELEVATOR_ANIMATIONS[next];
}

function shouldReduceElevatorMotion(): boolean {
  if (typeof document !== "undefined" && document.body.classList.contains("low-graphics")) {
    return true;
  }
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    return true;
  }
  return false;
}

function StandingRig({ activeAnim }: { activeAnim: ElevatorAnimationId | "idle" }) {
  return (
    <svg width="40" height="54" viewBox="0 0 40 54">
      <g className="elev-body-rig">
        {/* Upper body (head, neck, slim athletic torso, arms & props) */}
        <g className="elev-upper">
          <circle className="elev-head" cx="20" cy="7.2" r="2.7" fill={USER_INK} />
          <rect x="19.1" y="9.6" width="1.8" height="2.4" rx="0.5" fill={USER_INK} />

          {activeAnim === "headbop_music" && (
            <path
              d="M16.9 7.2 A3.2 3.2 0 0 1 23.1 7.2"
              fill="none"
              stroke="#5B8DEF"
              strokeWidth="1.4"
            />
          )}
          {activeAnim === "tip_hat" && (
            <rect
              className="elev-hat"
              x="15.8"
              y="4.2"
              width="8.4"
              height="1.4"
              rx="0.5"
              fill={USER_INK}
            />
          )}

          {/* Slim tapered athletic torso */}
          <path
            className="elev-torso"
            d="M15.8 12.2 Q20 11.2 24.2 12.2 L22.5 22.5 L23.0 28.2 L17.0 28.2 L17.5 22.5 Z"
            fill={USER_INK}
          />

          {/* Left & Right slim arms */}
          <rect
            className="elev-arm-l"
            x="13.7"
            y="12.6"
            width="1.7"
            height="13.5"
            rx="0.85"
            fill={USER_INK}
          />
          <rect
            className="elev-arm-r"
            x="24.6"
            y="12.6"
            width="1.7"
            height="13.5"
            rx="0.85"
            fill={USER_INK}
          />

          {/* Single-play props */}
          {(activeAnim === "sipping_tea" || activeAnim === "coffee_hold") && (
            <g className="elev-cup">
              <rect x="24.8" y="21.5" width="2.8" height="3.4" rx="0.5" fill={USER_INK} />
              <path
                className="elev-steam"
                d="M26.2 20 Q27.2 17.5 25.8 15.5"
                stroke="rgba(255,255,255,0.75)"
                strokeWidth="1"
                fill="none"
              />
            </g>
          )}
          {activeAnim === "read_book" && (
            <path
              className="elev-book"
              d="M15.2 18.2 L20 19.6 L24.8 18.2 L24.8 22.8 L20 23.8 L15.2 22.8 Z"
              fill="#e5e7eb"
              opacity="0.9"
            />
          )}
          {activeAnim === "selfie" && (
            <g className="elev-phone">
              <rect x="26.5" y="10.2" width="2.1" height="3.8" rx="0.4" fill={USER_INK} />
              <circle className="elev-flash" cx="27.5" cy="11" r="3" fill="#fef08a" opacity="0" />
            </g>
          )}
          {activeAnim === "binoculars" && (
            <rect
              className="elev-binoc"
              x="21.2"
              y="6.2"
              width="4.4"
              height="2.2"
              rx="0.7"
              fill={USER_INK}
            />
          )}
          {activeAnim === "juggle" && (
            <g>
              <circle className="elev-orb elev-orb-1" cx="14" cy="9" r="1.3" fill="#4ade80" />
              <circle className="elev-orb elev-orb-2" cx="20" cy="4.5" r="1.3" fill="#5B8DEF" />
              <circle className="elev-orb elev-orb-3" cx="26" cy="9" r="1.3" fill="#f59e0b" />
            </g>
          )}
        </g>

        {/* Slim articulated legs with soles anchored flush at y=54 */}
        <g className="elev-leg-l">
          <path d="M17.1 28.0 L19.2 28.0 L18.9 40.5 L17.0 40.5 Z" fill={USER_INK} />
          <g className="elev-shin-l">
            <path
              d="M17.0 40.0 L18.9 40.0 L18.6 52.3 L19.4 53.1 L19.4 54.0 L15.9 54.0 L16.1 52.8 L16.9 52.2 Z"
              fill={USER_INK}
            />
          </g>
        </g>
        <g className="elev-leg-r">
          <path d="M20.8 28.0 L22.9 28.0 L23.0 40.5 L21.1 40.5 Z" fill={USER_INK} />
          <g className="elev-shin-r">
            <path
              d="M21.1 40.0 L23.0 40.0 L23.1 52.2 L23.9 52.8 L24.1 54.0 L20.6 54.0 L20.6 53.1 L21.4 52.3 Z"
              fill={USER_INK}
            />
          </g>
        </g>
      </g>
    </svg>
  );
}

/**
 * Slim, floor-grounded user silhouette inside the floor-anchored glass elevator cab.
 * Plays one random animation once each time Timetable opens, then settles into a still standing pose.
 */
export function ElevatorCharacter() {
  const [initialSpec] = useState(() => pickOnOpenAnimation());
  const [activeAnim, setActiveAnim] = useState<ElevatorAnimationId | "idle">(() =>
    shouldReduceElevatorMotion() ? "idle" : initialSpec.id
  );

  useEffect(() => {
    if (activeAnim === "idle") return;
    const timer = window.setTimeout(() => {
      setActiveAnim("idle");
    }, initialSpec.durationMs);
    return () => window.clearTimeout(timer);
  }, [activeAnim, initialSpec.durationMs]);

  const titleText =
    activeAnim === "idle" ? "[ YOU ]" : `[ YOU // ${initialSpec.label} ]`;

  // Smooth opacity crossfade between horizontal push-ups rig and standing idle rig
  if (initialSpec.id === "pushups" && !shouldReduceElevatorMotion()) {
    const isPushup = activeAnim === "pushups";
    return (
      <div className="elev-user elev-user--pushup-swap" title={titleText}>
        <div
          className={`elev-rig-layer elev-anim--pushups ${isPushup ? "is-visible" : "is-hidden"}`}
        >
          <svg width="40" height="54" viewBox="0 0 40 54">
            <g className="elev-pushup-rig">
              <circle cx="9.5" cy="43.5" r="2.5" fill={USER_INK} />
              <path
                d="M11.6 43.2 L23.5 47.4 L32.5 52.8 L32.2 54 L22.2 49.3 L11.2 45.6 Z"
                fill={USER_INK}
              />
              <path d="M32 52.5 L34.2 54 L31.2 54 Z" fill={USER_INK} />
            </g>
            <path
              className="elev-pushup-arms"
              d="M12.2 45.2 L12.2 54 L14 54 L14 45.8 Z"
              fill={USER_INK}
            />
          </svg>
        </div>
        <div
          className={`elev-rig-layer elev-anim--idle ${!isPushup ? "is-visible" : "is-hidden"}`}
        >
          <StandingRig activeAnim="idle" />
        </div>
      </div>
    );
  }

  return (
    <div className={`elev-user elev-anim--${activeAnim}`} title={titleText}>
      <StandingRig activeAnim={activeAnim} />
    </div>
  );
}
