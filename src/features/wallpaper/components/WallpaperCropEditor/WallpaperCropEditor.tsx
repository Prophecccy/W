import { useState, useRef, useEffect, PointerEvent } from 'react';
import { RotateCcw, RotateCw } from 'lucide-react';
import { Wallpapers } from '../../../../shared/types';
import {
  RotationDeg,
  normalizeRotation,
  createRotatedPreviewUrl,
} from '../../services/wallpaperService';
import './WallpaperCropEditor.css';

export interface CropResult {
  rotation: RotationDeg;
  cropX: number; // 0-100 percentage
  cropY: number; // 0-100 percentage
}

interface WallpaperCropEditorProps {
  slot: keyof Wallpapers;
  imageFile: File;
  onConfirm: (result: CropResult) => void;
  onCancel: () => void;
}

type SizeId = 'small' | 'medium' | 'large';

const SIZE_TABS: { id: SizeId; label: string; tasks: number; logicalH: number }[] = [
  { id: 'small',  label: 'SMALL',  tasks: 2, logicalH: 280 },
  { id: 'medium', label: 'MEDIUM', tasks: 4, logicalH: 428 },
  { id: 'large',  label: 'LARGE',  tasks: 7, logicalH: 650 },
];

const WIDGET_W = 420; // logical widget width in px
const WIDGET_PREVIEW_W = 220;
const DESKTOP_PREVIEW_W = 320;
const MOBILE_PREVIEW_W = 180;

export function WallpaperCropEditor({
  slot,
  imageFile,
  onConfirm,
  onCancel,
}: WallpaperCropEditorProps) {
  const isWidget = slot === 'widget';
  const [activeTab, setActiveTab] = useState<SizeId>('medium');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [rotation, setRotation] = useState<RotationDeg>(0);
  const [cropX, setCropX] = useState(50);
  const [cropY, setCropY] = useState(50);

  const isDragging = useRef(false);
  const lastPos = useRef({ x: 0, y: 0 });
  const previewRef = useRef<HTMLDivElement>(null);

  // Reset rotation/crop when a new file is selected
  useEffect(() => {
    setRotation(0);
    setCropX(50);
    setCropY(50);
  }, [imageFile]);

  // Render preview URL whenever file or rotation changes, revoking stale URLs
  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;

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

  const currentSize = SIZE_TABS.find(t => t.id === activeTab)!;
  const previewW = isWidget
    ? WIDGET_PREVIEW_W
    : slot === 'mobile'
      ? MOBILE_PREVIEW_W
      : DESKTOP_PREVIEW_W;
  const previewH = isWidget
    ? Math.round(WIDGET_PREVIEW_W * currentSize.logicalH / WIDGET_W)
    : slot === 'mobile'
      ? Math.round(MOBILE_PREVIEW_W * 16 / 9)
      : Math.round(DESKTOP_PREVIEW_W * 9 / 16);

  // ─── Rotate ──────────────────────────────────────────────
  const handleRotate = (delta: -90 | 90) => {
    setRotation((prev) => normalizeRotation(prev + delta));
    if (isWidget) {
      setCropX(50);
      setCropY(50);
    }
  };

  // ─── Drag to reposition (widget only) ─────────────────────
  const onPointerDown = (e: PointerEvent) => {
    if (!isWidget) return;
    isDragging.current = true;
    lastPos.current = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!isWidget || !isDragging.current || !previewRef.current) return;
    const dx = e.clientX - lastPos.current.x;
    const dy = e.clientY - lastPos.current.y;
    lastPos.current = { x: e.clientX, y: e.clientY };

    const rect = previewRef.current.getBoundingClientRect();
    // Dragging right = image moves right = focal point shifts left
    const pctDx = (dx / rect.width) * 100;
    const pctDy = (dy / rect.height) * 100;

    setCropX(prev => Math.max(0, Math.min(100, prev - pctDx)));
    setCropY(prev => Math.max(0, Math.min(100, prev - pctDy)));
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!isWidget) return;
    isDragging.current = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
  };

  // ─── Confirm ─────────────────────────────────────────────
  const handleConfirm = () => {
    onConfirm({ rotation, cropX, cropY });
  };

  if (!imageUrl) return null;

  return (
    <div className="crop-editor-backdrop" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="crop-editor">
        {/* Header */}
        <div className="crop-editor__header">
          <span className="crop-editor__title">
            {isWidget ? 'POSITION WALLPAPER' : `${slot.toUpperCase()} WALLPAPER`}
          </span>
          <span className="crop-editor__hint">
            {isWidget ? 'DRAG OR ROTATE' : 'ROTATE IF NEEDED'}
          </span>
        </div>

        {/* Preview frame */}
        <div
          ref={previewRef}
          className={`crop-editor__preview ${!isWidget ? 'crop-editor__preview--static' : ''}`}
          style={{ width: previewW, height: previewH }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {/* Photo layer */}
          <div
            className="crop-editor__photo"
            style={{
              backgroundImage: `url(${imageUrl})`,
              backgroundPosition: isWidget ? `${cropX}% ${cropY}%` : 'center',
            }}
          />
          {isWidget && (
            <>
              {/* Dim overlay */}
              <div className="crop-editor__dim" />
              {/* Widget content skeleton */}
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
              {/* Corner crosshair */}
              <div className="crop-editor__crosshair">
                <span className="crop-editor__pct">{Math.round(cropX)}% {Math.round(cropY)}%</span>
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
            <RotateCcw size={13} />
            <span>-90°</span>
          </button>
          <span className="crop-editor__rotate-angle">{rotation}°</span>
          <button
            type="button"
            className="crop-editor__rotate-btn"
            onClick={() => handleRotate(90)}
            title="Rotate 90° Right"
          >
            <span>+90°</span>
            <RotateCw size={13} />
          </button>
        </div>

        {/* Size tabs (widget only) */}
        {isWidget && (
          <div className="crop-editor__tabs">
            {SIZE_TABS.map(tab => (
              <button
                key={tab.id}
                className={`crop-editor__tab ${activeTab === tab.id ? 'crop-editor__tab--active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
                <span className="crop-editor__tab-count">{tab.tasks} tasks</span>
              </button>
            ))}
          </div>
        )}

        {/* Actions */}
        <div className="crop-editor__actions">
          <button className="crop-editor__btn crop-editor__btn--cancel" onClick={onCancel}>
            CANCEL
          </button>
          <button className="crop-editor__btn crop-editor__btn--confirm" onClick={handleConfirm}>
            CONFIRM
          </button>
        </div>
      </div>
    </div>
  );
}
