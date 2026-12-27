import { useState, useRef, useEffect, type PointerEvent } from "react";
import { motion } from "framer-motion";
import { RotateCcw, RotateCw } from "lucide-react";
import { Wallpapers } from "../../../../shared/types";
import {
  RotationDeg,
  normalizeRotation,
  createRotatedPreviewUrl,
} from "../../services/wallpaperService";
import { SkeletonCard } from "../../../../shared/components/Skeleton/Skeleton";
import { OdometerNumber } from "../../../../shared/components/OdometerNumber/OdometerNumber";
import { ELASTIC_PILL_TRANSITION, SPRING_MODAL, SPRING_TACTILE } from "../../../../shared/constants/motion";
import "./WallpaperCropEditor.css";

export interface CropResult {
  rotation: RotationDeg;
  cropX: number; // 0-100 percentage
  cropY: number; // 0-100 percentage
}

interface WallpaperCropEditorProps {
  slot: keyof Wallpapers;
  imageFile: File;
  dimIntensity?: number;
  onConfirm: (result: CropResult) => void;
  onCancel: () => void;
}

type SizeId = "small" | "medium" | "large";

const SIZE_TABS: { id: SizeId; label: string; tasks: number; logicalH: number }[] = [
  { id: "small", label: "SMALL", tasks: 2, logicalH: 280 },
  { id: "medium", label: "MEDIUM", tasks: 4, logicalH: 428 },
  { id: "large", label: "LARGE", tasks: 7, logicalH: 650 },
];

const WIDGET_W = 420; // logical widget width in px
const WIDGET_PREVIEW_W = 220;
const DESKTOP_PREVIEW_W = 320;
const MOBILE_PREVIEW_W = 180;

export function WallpaperCropEditor({
  slot,
  imageFile,
  dimIntensity = 0.52,
  onConfirm,
  onCancel,
}: WallpaperCropEditorProps) {
  const isWidget = slot === "widget";
  const [activeTab, setActiveTab] = useState<SizeId>("medium");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [rotation, setRotation] = useState<RotationDeg>(0);
  const [cropX, setCropX] = useState(50);
  const [cropY, setCropY] = useState(50);
  const [draggingFrame, setDraggingFrame] = useState(false);

  const isDragging = useRef(false);
  const lastPos = useRef({ x: 0, y: 0 });
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRotation(0);
    setCropX(50);
    setCropY(50);
  }, [imageFile]);

  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;
    setImageUrl(null);

    createRotatedPreviewUrl(imageFile, rotation)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setImageUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          const fallback = URL.createObjectURL(imageFile);
          createdUrl = fallback;
          setImageUrl(fallback);
        }
      });

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [imageFile, rotation]);

  const currentSize = SIZE_TABS.find((t) => t.id === activeTab)!;
  const previewW = isWidget
    ? WIDGET_PREVIEW_W
    : slot === "mobile"
      ? MOBILE_PREVIEW_W
      : DESKTOP_PREVIEW_W;
  const previewH = isWidget
    ? Math.round((WIDGET_PREVIEW_W * currentSize.logicalH) / WIDGET_W)
    : slot === "mobile"
      ? Math.round((MOBILE_PREVIEW_W * 16) / 9)
      : Math.round((DESKTOP_PREVIEW_W * 9) / 16);

  const handleRotate = (delta: -90 | 90) => {
    setRotation((prev) => normalizeRotation(prev + delta));
    if (isWidget) {
      setCropX(50);
      setCropY(50);
    }
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!isWidget) return;
    isDragging.current = true;
    setDraggingFrame(true);
    lastPos.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!isWidget || !isDragging.current || !previewRef.current) return;
    const dx = e.clientX - lastPos.current.x;
    const dy = e.clientY - lastPos.current.y;
    lastPos.current = { x: e.clientX, y: e.clientY };

    const rect = previewRef.current.getBoundingClientRect();
    const pctDx = (dx / rect.width) * 100;
    const pctDy = (dy / rect.height) * 100;

    setCropX((prev) => Math.max(0, Math.min(100, prev - pctDx)));
    setCropY((prev) => Math.max(0, Math.min(100, prev - pctDy)));
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!isWidget) return;
    isDragging.current = false;
    setDraggingFrame(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const handleConfirm = () => {
    onConfirm({ rotation, cropX, cropY });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return (
    <div
      className="crop-editor-backdrop"
      onClick={(e) => e.target === e.currentTarget && onCancel()}
    >
      <motion.div
        className="crop-editor"
        role="dialog"
        aria-modal="true"
        aria-label="Wallpaper crop and rotation editor"
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={SPRING_MODAL}
      >
        {/* Step Cue */}
        <div className="crop-editor__steps t-meta" aria-label="Upload progress">
          <span className="crop-editor__step is-done">1/3 SELECT</span>
          <span aria-hidden="true">→</span>
          <span className="crop-editor__step is-active">2/3 CROP</span>
          <span aria-hidden="true">→</span>
          <span className="crop-editor__step">3/3 UPLOAD</span>
        </div>

        {/* Header */}
        <div className="crop-editor__header">
          <span className="crop-editor__title">
            {isWidget ? "POSITION WALLPAPER" : `${slot.toUpperCase()} WALLPAPER`}
          </span>
          <span className="crop-editor__hint">
            {isWidget ? "DRAG OR ROTATE" : "ROTATE IF NEEDED"}
          </span>
        </div>

        {/* Preview frame */}
        <div
          ref={previewRef}
          className={`crop-editor__preview ${!isWidget ? "crop-editor__preview--static" : ""} ${draggingFrame ? "is-dragging" : ""}`}
          style={{ width: previewW, height: previewH }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {!imageUrl ? (
            <div className="crop-editor__skeleton-wrap">
              <SkeletonCard rows={3} height={previewH - 16} />
            </div>
          ) : (
            <motion.div
              key={`${rotation}`}
              className="crop-editor__photo"
              initial={{ opacity: 0.65, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={SPRING_TACTILE}
              style={{
                backgroundImage: `url(${imageUrl})`,
                backgroundPosition: isWidget ? `${cropX}% ${cropY}%` : "center",
              }}
            />
          )}

          {isWidget && imageUrl && (
            <>
              <div
                className="crop-editor__dim"
                style={{ background: `rgba(0, 0, 0, ${Math.max(0, Math.min(0.95, dimIntensity))})` }}
              />
              <div className="crop-editor__skeleton">
                <div className="crop-editor__sk-header">
                  <div className="crop-editor__sk-ring" />
                </div>
                <div className="crop-editor__sk-cards">
                  {Array.from({ length: currentSize.tasks }).map((_, i) => (
                    <div key={i} className="crop-editor__sk-card" />
                  ))}
                </div>
              </div>
              <div className="crop-editor__crosshair">
                <span className="crop-editor__pct">
                  <OdometerNumber value={Math.round(cropX)} suffix="% " instant={draggingFrame} />
                  <OdometerNumber value={Math.round(cropY)} suffix="%" instant={draggingFrame} />
                </span>
              </div>
            </>
          )}
        </div>

        {/* Rotation controls */}
        <div className="crop-editor__rotate-row">
          <button
            type="button"
            className="crop-editor__rotate-btn"
            onClick={() => handleRotate(-90)}
            title="Rotate 90° Left"
          >
            <RotateCcw size={14} />
            <span>-90°</span>
          </button>
          <span className="crop-editor__rotate-angle">
            <OdometerNumber value={rotation} suffix="°" />
          </span>
          <button
            type="button"
            className="crop-editor__rotate-btn"
            onClick={() => handleRotate(90)}
            title="Rotate 90° Right"
          >
            <span>+90°</span>
            <RotateCw size={14} />
          </button>
        </div>

        {/* Size tabs (widget only) */}
        {isWidget && (
          <div className="crop-editor__tabs" role="tablist" aria-label="Widget preview height">
            {SIZE_TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`crop-editor__tab ${isActive ? "crop-editor__tab--active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  {isActive && (
                    <motion.span
                      layoutId="crop-size-pill"
                      aria-hidden="true"
                      className="crop-editor__tab-pill"
                      transition={ELASTIC_PILL_TRANSITION}
                    />
                  )}
                  <span className="crop-editor__tab-text">{tab.label}</span>
                  <span className="crop-editor__tab-count">{tab.tasks} tasks</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Actions */}
        <div className="crop-editor__actions">
          <button type="button" className="crop-editor__btn crop-editor__btn--cancel" onClick={onCancel}>
            CANCEL
          </button>
          <button
            type="button"
            className="crop-editor__btn crop-editor__btn--confirm"
            onClick={handleConfirm}
            disabled={!imageUrl}
          >
            CONFIRM &amp; UPLOAD
          </button>
        </div>
      </motion.div>
    </div>
  );
}
