import { AnimatePresence, motion } from "framer-motion";
import { ColorPicker } from "../../../shared/components/ColorPicker/ColorPicker";
import { TactileToggle } from "../../../shared/components/TactileToggle/TactileToggle";
import { Palette, Volume2, VolumeX, Zap } from "lucide-react";
import { Settings, Aesthetics } from "../../../shared/types";
import { ICON_BLUR_SWAP_VARIANTS } from "../../../shared/constants/motion";
import { playMechanicalClick, setAudioHapticsEnabled } from "../../../shared/services/tactileAudioService";

interface AppearanceSectionProps {
  settings: Settings;
  onUpdate: (patch: Partial<Settings>) => void;
  aesthetics: Aesthetics;
  onUpdateAesthetics: (patch: Partial<Aesthetics>) => void;
}

export function AppearanceSection({ settings, onUpdate, aesthetics, onUpdateAesthetics }: AppearanceSectionProps) {
  const accentColor = aesthetics.desktop.accentColor;
  const completionSound = settings.completionSound;
  const lowGraphicsMode = settings.lowGraphicsMode;

  const handleColorChange = (color: string) => {
    document.documentElement.style.setProperty("--accent", color);
    onUpdateAesthetics({
      desktop: { ...aesthetics.desktop, accentColor: color },
      widget: { ...aesthetics.widget, accentColor: color },
      mobile: { ...aesthetics.mobile, accentColor: color },
    });
  };

  const handleSoundToggle = () => {
    const nextVal = !completionSound;
    setAudioHapticsEnabled(nextVal);
    if (nextVal) {
      playMechanicalClick();
    }
    onUpdate({ completionSound: nextVal });
  };

  const handleGraphicsToggle = () => {
    const newVal = !lowGraphicsMode;
    if (newVal) {
      document.body.classList.add("low-graphics");
    } else {
      document.body.classList.remove("low-graphics");
    }
    onUpdate({ lowGraphicsMode: newVal });
  };

  return (
    <div className="settings-section" id="settings-appearance">
      <h2 className="settings-section__header t-label">[ APPEARANCE ]</h2>

      <div className="settings-section__content">
        {/* Accent Color */}
        <div className="settings-row">
          <div className="settings-row__label">
            <Palette size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0 }} />
            <div>
              <span className="t-body">Accent Color</span>
              <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                Applies live across desktop, widget, and mobile surfaces after saving.
              </p>
            </div>
          </div>
          <ColorPicker selectedColor={accentColor} onSelect={handleColorChange} />
        </div>

        {/* Completion Sound */}
        <div className="settings-row">
          <div className="settings-row__label">
            <span style={{ display: "inline-flex", width: 14, height: 14, marginTop: 2, flexShrink: 0 }}>
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={completionSound ? "sound-on" : "sound-off"}
                  variants={ICON_BLUR_SWAP_VARIANTS}
                  initial="initial"
                  animate="animate"
                  exit="exit"
                  style={{ display: "inline-flex" }}
                >
                  {completionSound ? <Volume2 size={14} strokeWidth={1.5} /> : <VolumeX size={14} strokeWidth={1.5} />}
                </motion.span>
              </AnimatePresence>
            </span>
            <div>
              <span className="t-body">Completion Sound &amp; Tactile Audio</span>
              <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                Subtle mechanical clicks, hold hums, and lock latches generated locally via Web Audio.
              </p>
            </div>
          </div>
          <TactileToggle
            checked={completionSound}
            onChange={handleSoundToggle}
            sound={false}
            ariaLabel="Toggle completion sound and tactile audio"
          />
        </div>

        {/* Low Graphics Mode */}
        <div className="settings-row">
          <div className="settings-row__label">
            <Zap size={14} strokeWidth={1.5} style={{ marginTop: 2, flexShrink: 0, color: lowGraphicsMode ? "var(--accent)" : undefined }} />
            <div>
              <span className="t-body">Low Graphics Mode</span>
              <p className="t-meta prose-measure" style={{ marginTop: 2 }}>
                Disables blur filters, glow loops, and rolling counters to save GPU/battery on older hardware.
              </p>
            </div>
          </div>
          <TactileToggle
            checked={lowGraphicsMode}
            onChange={handleGraphicsToggle}
            ariaLabel="Toggle low graphics mode"
          />
        </div>
      </div>
    </div>
  );
}
