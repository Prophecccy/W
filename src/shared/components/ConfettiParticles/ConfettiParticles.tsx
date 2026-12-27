import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import "./ConfettiParticles.css";

interface ConfettiParticlesProps {
  x?: number;
  y?: number;
  particleCount?: number;
  onComplete?: () => void;
  lowGraphics?: boolean;
}

interface ParticleStyle {
  "--tx": string;
  "--ty": string;
  "--rot": string;
}

function shouldSkipConfetti(lowGraphics: boolean): boolean {
  if (lowGraphics) return true;
  if (typeof document !== "undefined" && document.body.classList.contains("low-graphics")) {
    return true;
  }
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    return true;
  }
  return false;
}

export function ConfettiParticles({
  x = 0,
  y = 0,
  particleCount = 12,
  onComplete,
  lowGraphics = false,
}: ConfettiParticlesProps) {
  const skip = shouldSkipConfetti(lowGraphics);
  const [mounted, setMounted] = useState(!skip);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (skip) {
      setMounted(false);
      onCompleteRef.current?.();
      return;
    }
    const timer = setTimeout(() => {
      setMounted(false);
      onCompleteRef.current?.();
    }, 800);
    return () => clearTimeout(timer);
  }, [skip]);

  const particles = useMemo<ParticleStyle[]>(() => {
    return Array.from({ length: particleCount }).map(() => {
      const angle = Math.random() * Math.PI * 2;
      const distance = 20 + Math.random() * 40;
      const tx = Math.cos(angle) * distance;
      const ty = Math.sin(angle) * distance;
      const rot = Math.random() * 360;
      return {
        "--tx": `${tx}px`,
        "--ty": `${ty}px`,
        "--rot": `${rot}deg`,
      };
    });
  }, [particleCount]);

  if (!mounted || skip) return null;

  return (
    <div className="confetti-container" aria-hidden="true" style={{ left: x, top: y }}>
      {particles.map((style, i) => (
        <div key={i} className="confetti-p" style={style as CSSProperties} />
      ))}
    </div>
  );
}
