import { useState } from 'react';
import { ExternalLink, Film, Play, ZoomIn } from 'lucide-react';
import type { VideoDescriptor } from '../lib/mediaMarkdown';

interface MediaEmbedCardProps {
  video: VideoDescriptor;
  onOpenImage?: (img: { src: string; alt: string }) => void;
}

const PROVIDER_LABEL: Record<VideoDescriptor['provider'], string> = {
  direct: 'VIDEO · 直连播放',
  github_asset: 'GITHUB MEDIA · 视频/动图',
  youtube: 'YOUTUBE · 视频演示',
  bilibili: 'BILIBILI · 视频演示',
  vimeo: 'VIMEO · 视频演示',
};

export function MediaEmbedCard({ video, onOpenImage }: MediaEmbedCardProps) {
  const [embedActive, setEmbedActive] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  // GitHub user-attachments URLs can be either video/mp4 OR image/png/gif:
  // If <video> errors, seamlessly fall back to <img> with lightbox zoom!
  if (video.provider === 'github_asset' && videoFailed && !imageFailed) {
    return (
      <figure className="my-4" data-testid="media-github-image-fallback">
        <button
          type="button"
          onClick={() => onOpenImage?.({ src: video.url, alt: video.title ?? 'GitHub 媒体预览' })}
          className="group relative block w-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 text-left cursor-zoom-in"
        >
          <img
            src={video.url}
            alt={video.title ?? 'GitHub 媒体预览'}
            loading="lazy"
            onError={() => setImageFailed(true)}
            className="w-full h-auto max-w-full block"
          />
          <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] text-white opacity-90">
            <ZoomIn className="w-3 h-3" />
            点击放大
          </span>
        </button>
      </figure>
    );
  }

  return (
    <div
      data-testid="media-video-card"
      data-provider={video.provider}
      className="my-4 overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-sm"
    >
      {/* Top tactical media header */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface-muted)]/70">
        <span className="inline-flex items-center gap-1.5 text-[10.5px] font-mono font-bold text-[var(--accent-text)] truncate">
          <Film className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
          <span className="truncate">{video.title || PROVIDER_LABEL[video.provider]}</span>
        </span>
        <a
          href={video.url}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-mono font-medium text-[var(--text-secondary)] hover:text-[var(--accent)]"
        >
          <span>原链接</span>
          <ExternalLink className="w-3 h-3" />
        </a>
      </div>

      {/* Player body */}
      {(video.provider === 'direct' || video.provider === 'github_asset') && !videoFailed ? (
        <div className="bg-black flex items-center justify-center">
          <video
            src={video.url}
            controls
            playsInline
            preload="metadata"
            onError={() => setVideoFailed(true)}
            className="w-full max-h-[380px] block"
          />
        </div>
      ) : video.embedUrl && embedActive ? (
        <div className="relative w-full aspect-video bg-black">
          <iframe
            src={video.embedUrl}
            title={video.title || '嵌入式视频播放器'}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="no-referrer-when-downgrade"
            className="absolute inset-0 w-full h-full border-0"
          />
        </div>
      ) : video.embedUrl ? (
        <button
          type="button"
          data-testid="media-video-play-btn"
          onClick={() => setEmbedActive(true)}
          className="relative w-full aspect-video bg-gradient-to-br from-[#0b1324] via-[#101e36] to-[#08101e] flex flex-col items-center justify-center gap-2.5 overflow-hidden group"
        >
          {video.thumbnailUrl && (
            <img
              src={video.thumbnailUrl}
              alt={video.title ?? '视频缩略图'}
              loading="lazy"
              className="absolute inset-0 w-full h-full object-cover opacity-55 group-hover:opacity-70 transition-opacity"
            />
          )}
          <span className="relative z-10 h-12 w-12 rounded-full bg-[var(--accent)] text-[#05101a] flex items-center justify-center shadow-lg group-active:scale-95 transition-transform">
            <Play className="w-5 h-5 ml-0.5" fill="currentColor" />
          </span>
          <span className="relative z-10 rounded-full bg-black/70 px-3 py-1 text-[11px] font-mono font-semibold text-white">
            点击加载 {video.provider.toUpperCase()} 播放器
          </span>
        </button>
      ) : (
        <div className="p-4 flex items-center justify-between gap-3 bg-[var(--bg)]/60">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--text)]">当前网络或编码暂不支持内联播放</p>
            <p className="mt-0.5 text-[11px] font-mono text-[var(--text-muted)] truncate">{video.url}</p>
          </div>
          <a
            href={video.url}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-bold text-[#05101a]"
          >
            <Play className="w-3.5 h-3.5" />
            <span>外部打开</span>
          </a>
        </div>
      )}
    </div>
  );
}
