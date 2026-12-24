import { NpcShape } from "../types";

interface StreetNpcSpriteProps {
  shape: NpcShape;
  scale?: number;
}

const INK = "#050609";

/**
 * Renders an articulated black-silhouette pedestrian with outfit/prop variation.
 * All feet soles sit flush at y=38 (bottom edge of viewBox) so sprites stand directly on the sidewalk.
 */
export function StreetNpcSprite({
  shape,
  scale = 1,
}: StreetNpcSpriteProps) {
  if (shape === "duo") {
    return (
      <div
        className="npc-sprite"
        style={{ transform: `scale(${scale})`, transformOrigin: "bottom center" }}
      >
        <svg width="40" height="38" viewBox="0 0 40 38">
          <ellipse cx="11" cy="37.2" rx="6.5" ry="1.1" fill="rgba(0,0,0,0.5)" />
          <ellipse cx="27" cy="37.2" rx="6.5" ry="1.1" fill="rgba(0,0,0,0.5)" />

          {/* Companion A */}
          <g className="npc-person-a">
            <circle cx="11" cy="7.5" r="2.8" fill={INK} />
            <path d="M8 11 L14 11 L14.5 23 L7.5 23 Z" fill={INK} />
            <rect className="npc-leg-a" x="8.2" y="22" width="2.4" height="16" rx="1" fill={INK} />
            <rect className="npc-leg-b" x="11.4" y="22" width="2.4" height="16" rx="1" fill={INK} />
            <rect className="npc-arm-a" x="13.5" y="12" width="2" height="9" rx="1" fill={INK} />
          </g>

          {/* Companion B */}
          <g className="npc-person-b">
            <circle cx="27" cy="6" r="3" fill={INK} />
            <path d="M23 10 L31 10 L31.5 23.5 L22.5 23.5 Z" fill={INK} />
            <rect className="npc-leg-b" x="23.6" y="22.5" width="2.6" height="15.5" rx="1" fill={INK} />
            <rect className="npc-leg-a" x="27.4" y="22.5" width="2.6" height="15.5" rx="1" fill={INK} />
            <rect className="npc-arm-b" x="21" y="11" width="2.2" height="10" rx="1" fill={INK} />
          </g>
        </svg>
      </div>
    );
  }

  if (shape === "dogwalker") {
    return (
      <div
        className="npc-sprite"
        style={{ transform: `scale(${scale})`, transformOrigin: "bottom center" }}
      >
        <svg width="42" height="38" viewBox="0 0 42 38">
          <ellipse cx="11" cy="37.2" rx="6.5" ry="1.1" fill="rgba(0,0,0,0.5)" />
          <ellipse cx="32" cy="37.2" rx="6" ry="1" fill="rgba(0,0,0,0.45)" />

          <circle cx="11" cy="6" r="3" fill={INK} />
          <path d="M7.5 9.8 L14.5 9.8 L15 23 L7 23 Z" fill={INK} />
          <rect className="npc-leg-a" x="8" y="22" width="2.6" height="16" rx="1" fill={INK} />
          <rect className="npc-leg-b" x="11.4" y="22" width="2.6" height="16" rx="1" fill={INK} />
          <path d="M14 13 L20 20" stroke={INK} strokeWidth="2.1" strokeLinecap="round" />

          <path d="M20 20 Q24 26 28 25.5" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="0.9" />

          <g className="npc-dog">
            <rect x="27" y="25.5" width="10" height="5.2" rx="2.2" fill={INK} />
            <circle cx="37.5" cy="25.3" r="2.3" fill={INK} />
            <path d="M36 23.5 L37.5 21.5 L38.5 23.5 Z" fill={INK} />
            <path className="npc-dog-tail" d="M27 26.5 L24 23.5" stroke={INK} strokeWidth="1.6" strokeLinecap="round" />
            <rect className="npc-leg-a" x="28" y="30" width="1.7" height="8" rx="0.8" fill={INK} />
            <rect className="npc-leg-b" x="34.5" y="30" width="1.7" height="8" rx="0.8" fill={INK} />
          </g>
        </svg>
      </div>
    );
  }

  return (
    <div
      className={`npc-sprite ${shape === "jogger" ? "npc-sprite--jogger" : ""}`}
      style={{ transform: `scale(${scale})`, transformOrigin: "bottom center" }}
    >
      <svg width="28" height="38" viewBox="0 0 28 38">
        <ellipse cx="14" cy="37.2" rx="6.5" ry="1.1" fill="rgba(0,0,0,0.5)" />

        {shape === "umbrella" && (
          <g>
            <path d="M3 10 Q15 1 26 10 Z" fill={INK} />
            <line x1="15" y1="8" x2="17" y2="20" stroke={INK} strokeWidth="1.4" />
          </g>
        )}

        {shape === "guitar" && (
          <path d="M6 6.5 L10 5.5 L15 24.5 L10 25.5 Z" fill={INK} opacity="0.95" />
        )}

        <circle cx="14" cy={shape === "umbrella" ? 13 : 6} r="3.1" fill={INK} />
        {shape === "coat" && <rect x="8.5" y="2.6" width="11" height="1.6" rx="0.6" fill={INK} />}
        {shape === "hoodie" && <path d="M10 8 Q14 2.5 18 8 Z" fill={INK} />}
        {shape === "backpack" && <rect x="6.5" y="10.5" width="4.2" height="10" rx="1.6" fill={INK} />}

        {shape === "coat" ? (
          <path d="M9.2 9.8 L18.8 9.8 L20.5 27.5 L7.5 27.5 Z" fill={INK} />
        ) : (
          <path d="M10.2 10 L17.8 10 L18.5 22.5 L9.5 22.5 Z" fill={INK} />
        )}

        <rect className="npc-leg-a" x="10.4" y="22" width="2.6" height="16" rx="1" fill={INK} />
        <rect className="npc-leg-b" x="14.8" y="22" width="2.6" height="16" rx="1" fill={INK} />

        {shape === "phone" ? (
          <>
            <path d="M17.2 11.5 L20.5 16.5 L19 18" stroke={INK} strokeWidth="2.1" fill="none" strokeLinecap="round" />
            <rect x="19" y="14.5" width="2.2" height="3.6" rx="0.5" fill={INK} />
            <circle cx="17.5" cy="12.5" r="3" fill="rgba(91, 141, 239, 0.25)" />
            <rect className="npc-arm-b" x="8.5" y="10.8" width="2" height="9.5" rx="1" fill={INK} />
          </>
        ) : shape === "coffee" ? (
          <>
            <path d="M17.2 11.5 L20.5 16.5" stroke={INK} strokeWidth="2.1" strokeLinecap="round" />
            <rect x="19.5" y="15.5" width="2.6" height="3.2" rx="0.5" fill={INK} />
            <path className="npc-steam" d="M20.8 14 Q21.5 11.5 20.5 9.5" stroke="rgba(255,255,255,0.45)" strokeWidth="0.9" fill="none" />
            <rect className="npc-arm-b" x="8.5" y="10.8" width="2" height="9.5" rx="1" fill={INK} />
          </>
        ) : (
          <>
            <rect className="npc-arm-a" x="17.5" y="10.8" width="2.1" height="10" rx="1" fill={INK} />
            <rect className="npc-arm-b" x="8.4" y="10.8" width="2.1" height="10" rx="1" fill={INK} />
          </>
        )}

        {shape === "commuter" && (
          <rect className="npc-arm-a" x="18" y="20.5" width="6" height="5" rx="1" fill={INK} />
        )}
        {shape === "groceries" && (
          <path className="npc-arm-a" d="M18 19.5 L23.5 19.5 L24.5 27 L17 27 Z" fill={INK} />
        )}
      </svg>
    </div>
  );
}
