import { useState, useEffect, useRef, type ChangeEvent } from "react";
import { uploadWallpaper, removeWallpaper } from "../../services/wallpaperService";
import { getAllLocalWallpapers } from "../../../../shared/utils/storageUtils";
import { Wallpapers, Aesthetics } from "../../../../shared/types";
import { useToast } from "../../../../shared/components/Toast/Toast";
import { Image as ImageIcon, Upload, Trash2, Contrast, Droplet } from "lucide-react";
import { useAuthContext } from "../../../auth/context";
import { updateUserDoc } from "../../../auth/services/userService";
import { isTauri, isMobileWeb } from "../../../../shared/utils/tauri";
import { WallpaperCropEditor, CropResult } from "../WallpaperCropEditor/WallpaperCropEditor";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { HoldToConfirmButton } from "../../../../shared/components/HoldToConfirmButton/HoldToConfirmButton";
import { ProgressActionButton, type ProgressActionState } from "../../../../shared/components/ProgressActionButton/ProgressActionButton";
import { EmptyState } from "../../../../shared/components/EmptyState/EmptyState";
import { useVelocityTilt } from "../../../../shared/hooks/useVelocityTilt";
import "./WallpaperPicker.css";

const ALL_SLOTS: Array<{ key: keyof Wallpapers; label: string; ratioHint: string }> = [
  { key: "desktop", label: "DESKTOP", ratioHint: "16:9 PNG/JPG/WebP" },
  { key: "widget", label: "WIDGET", ratioHint: "Portrait/Crop PNG/JPG/WebP" },
  { key: "mobile", label: "MOBILE", ratioHint: "9:16 PNG/JPG/WebP" },
];

/**
 * Environment-aware slot filtering:
 * - Desktop Web  → [DESKTOP] only  (stored in browser cache)
 * - Mobile Web   → [MOBILE] only   (stored in browser cache)
 * - Tauri Native → [DESKTOP] + [WIDGET] (stored locally on device)
 */
function getVisibleSlots() {
  if (isTauri()) {
    return ALL_SLOTS.filter((s) => s.key === "desktop" || s.key === "widget");
  }
  if (isMobileWeb()) {
    return ALL_SLOTS.filter((s) => s.key === "mobile");
  }
  return ALL_SLOTS.filter((s) => s.key === "desktop");
}

interface WallpaperSliderProps {
  id: string;
  label: string;
  icon: "dim" | "blur";
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: number;
  suffix: string;
  onChange: (value: number) => void;
}

function WallpaperSlider({
  id,
  label,
  icon,
  value,
  min,
  max,
  step,
  displayValue,
  suffix,
  onChange,
}: WallpaperSliderProps) {
  const [active, setActive] = useState(false);
  const tilt = useVelocityTilt<HTMLDivElement>(10);
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;

  return (
    <div className="wallpaper-control">
      <div className="wallpaper-control__label">
        {icon === "dim" ? <Contrast size={14} aria-hidden="true" /> : <Droplet size={14} aria-hidden="true" />}
        <label htmlFor={id} className="t-body">
          {label}
        </label>
        <span className="t-meta wallpaper-control__val">
          <OdometerNumber value={displayValue} suffix={suffix} instant={active} />
        </span>
      </div>
      <div className="wallpaper-slider-wrap">
        <div
          className="wallpaper-slider-bubble-pos"
          style={{ left: `calc(${pct}% + ${8 - pct * 0.16}px)` }}
          aria-hidden="true"
        >
          <div
            ref={tilt.ref}
            className={`wallpaper-slider-bubble ${active ? "is-active" : ""}`}
          >
            <OdometerNumber value={displayValue} suffix={suffix} instant={active} />
          </div>
        </div>
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onPointerDown={() => setActive(true)}
          onPointerUp={() => {
            setActive(false);
            tilt.reset();
          }}
          onPointerCancel={() => {
            setActive(false);
            tilt.reset();
          }}
          onFocus={() => setActive(true)}
          onBlur={() => {
            setActive(false);
            tilt.reset();
          }}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            const v = parseFloat(e.target.value);
            tilt.notifyValue(v);
            onChange(v);
          }}
          className="w-range"
          style={{
            background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${pct}%, rgba(255, 255, 255, 0.12) ${pct}%, rgba(255, 255, 255, 0.12) 100%)`,
          }}
        />
      </div>
    </div>
  );
}

export function WallpaperPicker({
  aesthetics,
  onUpdateAesthetics,
}: {
  aesthetics: Aesthetics;
  onUpdateAesthetics: (patch: Partial<Aesthetics>) => void;
}) {
  const { showToast } = useToast();

  const [wallpapers, setWallpapers] = useState<Wallpapers>({
    desktop: null,
    widget: null,
    mobile: null,
  });

  const [loadingObj, setLoadingObj] = useState<Record<string, boolean>>({});
  const [btnStateObj, setBtnStateObj] = useState<Record<string, ProgressActionState>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeSlotRef = useRef<keyof Wallpapers | null>(null);
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Pre-upload preview / rotate / crop editor
  const [pendingUpload, setPendingUpload] = useState<{ slot: keyof Wallpapers; file: File } | null>(null);

  const { user } = useAuthContext();
  const visibleSlots = getVisibleSlots();
  const mobileMode = isMobileWeb();

  const dimDesktop = aesthetics.desktop?.dimIntensity ?? 0.2;
  const blurDesktop = aesthetics.desktop?.blurIntensity ?? 0;
  const dimWidget = aesthetics.widget?.dimIntensity ?? 0.7;
  const blurWidget = aesthetics.widget?.blurIntensity ?? 0;
  const dimMobile = aesthetics.mobile?.dimIntensity ?? 0.2;
  const blurMobile = aesthetics.mobile?.blurIntensity ?? 0;

  const broadcastRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    try {
      broadcastRef.current = new BroadcastChannel("w_channel");
    } catch {
      broadcastRef.current = null;
    }
    const timers = timersRef.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
      broadcastRef.current?.close();
      broadcastRef.current = null;
    };
  }, []);

  useEffect(() => {
    getAllLocalWallpapers()
      .then((localWallpapers) => {
        setWallpapers(localWallpapers);
      })
      .catch((err) => {
        console.error("Failed to load local wallpapers", err);
      });
  }, []);

  const flashSlotState = (slot: string, next: ProgressActionState, ms = 1400) => {
    setBtnStateObj((p) => ({ ...p, [slot]: next }));
    if (timersRef.current[slot]) clearTimeout(timersRef.current[slot]);
    if (next === "success" || next === "error") {
      timersRef.current[slot] = setTimeout(() => {
        setBtnStateObj((p) => ({ ...p, [slot]: "idle" }));
      }, ms);
    }
  };

  const handleDimChange = (slot: "desktop" | "widget" | "mobile", v: number) => {
    if (slot === "desktop") {
      document.documentElement.style.setProperty("--app-wallpaper-dim", v.toString());
      onUpdateAesthetics({
        desktop: { ...aesthetics.desktop, dimIntensity: v },
      });
    } else if (slot === "mobile") {
      document.documentElement.style.setProperty("--app-wallpaper-dim", v.toString());
      onUpdateAesthetics({
        mobile: { ...aesthetics.mobile, dimIntensity: v },
      });
    } else {
      broadcastRef.current?.postMessage({
        type: "WIDGET_AESTHETICS_PREVIEW",
        dimIntensity: v,
        blurIntensity: aesthetics.widget?.blurIntensity ?? 0,
      });

      onUpdateAesthetics({
        widget: { ...aesthetics.widget, dimIntensity: v },
      });
    }
  };

  const handleBlurChange = (slot: "desktop" | "widget" | "mobile", v: number) => {
    if (slot === "desktop") {
      document.documentElement.style.setProperty("--app-wallpaper-blur", `${v}px`);
      onUpdateAesthetics({
        desktop: { ...aesthetics.desktop, blurIntensity: v },
      });
    } else if (slot === "mobile") {
      document.documentElement.style.setProperty("--app-wallpaper-blur", `${v}px`);
      onUpdateAesthetics({
        mobile: { ...aesthetics.mobile, blurIntensity: v },
      });
    } else {
      broadcastRef.current?.postMessage({
        type: "WIDGET_AESTHETICS_PREVIEW",
        dimIntensity: aesthetics.widget?.dimIntensity ?? 0.7,
        blurIntensity: v,
      });

      onUpdateAesthetics({
        widget: { ...aesthetics.widget, blurIntensity: v },
      });
    }
  };

  const handleUploadClick = (slot: keyof Wallpapers) => {
    activeSlotRef.current = slot;
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const slot = activeSlotRef.current;
    e.target.value = "";
    activeSlotRef.current = null;
    if (!file || !slot) return;

    setPendingUpload({ slot, file });
  };

  // ─── Editor confirm (rotate + crop) ────────────────────────
  const handleEditorConfirm = async ({ rotation, cropX, cropY }: CropResult) => {
    if (!pendingUpload) return;
    const { slot, file } = pendingUpload;
    setPendingUpload(null);
    setLoadingObj((p) => ({ ...p, [slot]: true }));
    flashSlotState(slot, "busy");
    try {
      const url = await uploadWallpaper(slot, file, rotation);
      setWallpapers((prev: Wallpapers) => ({ ...prev, [slot]: url }));
      if (slot === "widget" && user) {
        onUpdateAesthetics({
          widget: { ...aesthetics.widget, cropX, cropY },
        });
        await updateUserDoc(user.uid, {
          "aesthetics.widget.cropX": cropX,
          "aesthetics.widget.cropY": cropY,
        } as Record<string, unknown>);
      }
      // storageUtils.setLocalWallpaper already broadcasts and dispatches 'wallpaper-changed'
      flashSlotState(slot, "success");
      showToast("[ WALLPAPER SAVED ]");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ERROR";
      flashSlotState(slot, "error", 2000);
      showToast(`[ SAVE FAILED: ${msg.toUpperCase()} ]`);
    } finally {
      setLoadingObj((p) => ({ ...p, [slot]: false }));
    }
  };

  const handleRemove = async (slot: keyof Wallpapers) => {
    setLoadingObj((p) => ({ ...p, [slot]: true }));
    try {
      await removeWallpaper(slot);
      setWallpapers((prev: Wallpapers) => ({ ...prev, [slot]: null }));
      // storageUtils.removeLocalWallpaper already broadcasts and dispatches 'wallpaper-changed'
      showToast("[ WALLPAPER REMOVED ]");
    } catch {
      showToast("[ FAILED TO REMOVE — RETRY ]");
    } finally {
      setLoadingObj((p) => ({ ...p, [slot]: false }));
    }
  };

  const pendingDimIntensity = pendingUpload
    ? pendingUpload.slot === "widget"
      ? dimWidget
      : pendingUpload.slot === "mobile"
        ? dimMobile
        : dimDesktop
    : 0.52;

  return (
    <div className="wallpaper-picker">
      {/* Pre-upload rotate & crop editor modal */}
      {pendingUpload && (
        <WallpaperCropEditor
          slot={pendingUpload.slot}
          imageFile={pendingUpload.file}
          dimIntensity={pendingDimIntensity}
          onConfirm={handleEditorConfirm}
          onCancel={() => setPendingUpload(null)}
        />
      )}

      <input
        type="file"
        accept="image/png, image/jpeg, image/webp"
        ref={fileInputRef}
        onChange={handleFileChange}
        className="wallpaper-file-input"
      />

      <div
        className="wallpaper-slots"
        style={{ gridTemplateColumns: `repeat(${visibleSlots.length}, minmax(0, 1fr))` }}
      >
        {visibleSlots.map((slot) => {
          const keyStr = slot.key as string;
          const currentUrl = wallpapers[slot.key];
          const isLoading = Boolean(loadingObj[keyStr]);
          const btnState = btnStateObj[keyStr] || "idle";

          return (
            <div key={keyStr} className="wallpaper-slot">
              <span className="wallpaper-slot__label t-meta">[{slot.label}]</span>

              <div className={`wallpaper-slot__preview ${slot.key === "mobile" ? "wallpaper-slot__preview--portrait" : ""}`}>
                {isLoading ? (
                  <div className="upload-progress" role="status" aria-live="polite">
                    <div className="upload-progress__bar" style={{ width: "100%" }} />
                    <span className="upload-progress__text t-meta">SAVING 3/3...</span>
                  </div>
                ) : currentUrl ? (
                  <img src={currentUrl} alt={`${slot.label} wallpaper`} />
                ) : (
                  <EmptyState
                    className="wallpaper-slot__empty"
                    icon={<ImageIcon size={20} strokeWidth={1.2} />}
                    title={`NO ${slot.label} IMAGE`}
                    description={`Best fit: ${slot.ratioHint}. Stored locally on this device.`}
                  />
                )}
              </div>

              <div className="wallpaper-slot__actions">
                <ProgressActionButton
                  className="wallpaper-slot__btn"
                  state={btnState}
                  busyLabel="SAVING"
                  successLabel="SAVED"
                  errorLabel="RETRY"
                  onClick={() => handleUploadClick(slot.key)}
                  disabled={isLoading}
                  title={`Upload ${slot.label.toLowerCase()} wallpaper`}
                  ariaLabel={`Upload ${slot.label.toLowerCase()} wallpaper`}
                >
                  <Upload size={14} />
                  <span>{currentUrl ? "REPLACE" : "UPLOAD"}</span>
                </ProgressActionButton>
                <HoldToConfirmButton
                  variant="danger"
                  className="wallpaper-slot__btn wallpaper-slot__btn--danger"
                  holdingLabel="HOLD..."
                  disabled={!currentUrl || isLoading}
                  ariaLabel={
                    !currentUrl
                      ? `Remove disabled — no ${slot.label.toLowerCase()} wallpaper uploaded yet`
                      : `Hold to remove ${slot.label.toLowerCase()} wallpaper`
                  }
                  onConfirm={() => handleRemove(slot.key)}
                >
                  <Trash2 size={14} />
                </HoldToConfirmButton>
              </div>
              {!currentUrl && (
                <span className="wallpaper-slot__hint t-meta">
                  Upload an image to enable removal.
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div className="wallpaper-picker-controls">
        {mobileMode ? (
          <div className="wallpaper-picker-controls-group">
            <div className="t-meta" style={{ marginBottom: 12, opacity: 0.7 }}>
              MOBILE SETTINGS
            </div>
            <WallpaperSlider
              id="wp-dim-mobile"
              label="Dim Intensity"
              icon="dim"
              value={dimMobile}
              min={0}
              max={1}
              step={0.05}
              displayValue={Math.round(dimMobile * 100)}
              suffix="%"
              onChange={(v) => handleDimChange("mobile", v)}
            />
            <WallpaperSlider
              id="wp-blur-mobile"
              label="Blur Intensity"
              icon="blur"
              value={blurMobile}
              min={0}
              max={20}
              step={1}
              displayValue={blurMobile}
              suffix="px"
              onChange={(v) => handleBlurChange("mobile", v)}
            />
          </div>
        ) : (
          <div className="wallpaper-picker-controls-group">
            <div className="t-meta" style={{ marginBottom: 12, opacity: 0.7 }}>
              DESKTOP SETTINGS
            </div>
            <WallpaperSlider
              id="wp-dim-desktop"
              label="Dim Intensity"
              icon="dim"
              value={dimDesktop}
              min={0}
              max={1}
              step={0.05}
              displayValue={Math.round(dimDesktop * 100)}
              suffix="%"
              onChange={(v) => handleDimChange("desktop", v)}
            />
            <WallpaperSlider
              id="wp-blur-desktop"
              label="Blur Intensity"
              icon="blur"
              value={blurDesktop}
              min={0}
              max={20}
              step={1}
              displayValue={blurDesktop}
              suffix="px"
              onChange={(v) => handleBlurChange("desktop", v)}
            />
          </div>
        )}

        {isTauri() && (
          <div className="wallpaper-picker-controls-group" style={{ marginTop: 16 }}>
            <div className="t-meta" style={{ marginBottom: 12, opacity: 0.7 }}>
              WIDGET SETTINGS
            </div>
            <WallpaperSlider
              id="wp-dim-widget"
              label="Dim Intensity"
              icon="dim"
              value={dimWidget}
              min={0}
              max={1}
              step={0.05}
              displayValue={Math.round(dimWidget * 100)}
              suffix="%"
              onChange={(v) => handleDimChange("widget", v)}
            />
            <WallpaperSlider
              id="wp-blur-widget"
              label="Blur Intensity"
              icon="blur"
              value={blurWidget}
              min={0}
              max={20}
              step={1}
              displayValue={blurWidget}
              suffix="px"
              onChange={(v) => handleBlurChange("widget", v)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
