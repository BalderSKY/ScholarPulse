import { useEffect, useRef, useState, type TouchEvent } from 'react';
import { RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

interface ImageLightboxProps {
  src: string;
  alt: string;
  onClose: () => void;
}

export function ImageLightbox({ src, alt, onClose }: ImageLightboxProps) {
  const [scale, setScale] = useState(1);
  const pinchStartDistance = useRef<number | null>(null);
  const pinchStartScale = useRef<number>(1);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistance.current = Math.hypot(dx, dy);
      pinchStartScale.current = scale;
    }
  };

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStartDistance.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const next = Math.max(0.5, Math.min(4, pinchStartScale.current * (dist / pinchStartDistance.current)));
      setScale(Number(next.toFixed(2)));
    }
  };

  const handleTouchEnd = () => {
    pinchStartDistance.current = null;
  };

  return (
    <div
      data-testid="image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={alt || '图片大图预览'}
      className="fixed inset-0 z-50 flex flex-col bg-black/92 text-white backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between gap-2 px-4 py-3 bg-black/50"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="text-xs text-slate-300 truncate">{alt || '图片预览'}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
            className="rounded-lg p-1.5 bg-white/10 hover:bg-white/20"
            aria-label="缩小"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs tabular-nums min-w-[3rem] text-center">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}
            className="rounded-lg p-1.5 bg-white/10 hover:bg-white/20"
            aria-label="放大"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setScale(1)}
            className="rounded-lg p-1.5 bg-white/10 hover:bg-white/20"
            aria-label="重置缩放"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            data-testid="lightbox-close"
            onClick={onClose}
            className="rounded-lg p-1.5 bg-white/15 hover:bg-white/25 ml-1"
            aria-label="关闭大图"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        className="flex-1 overflow-auto flex items-center justify-center p-4 touch-pinch-zoom"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <img
          src={src}
          alt={alt}
          style={{
            transform: `scale(${scale})`,
            transformOrigin: 'center center',
            transition: 'transform 120ms ease-out',
          }}
          className="max-w-full max-h-[82vh] rounded-lg select-none"
        />
      </div>
    </div>
  );
}
