import React, { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';

type NetworkInformation = { saveData?: boolean; effectiveType?: string };

/** Autoplay only where it is cheap: no data saver, not 2G, no reduced-motion preference. */
function shouldAutoplay(): boolean {
  const conn = (navigator as unknown as { connection?: NetworkInformation }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType && /(^|-)2g$/.test(conn.effectiveType)) return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  return true;
}

interface HeroVideoProps {
  src: string;
  poster: string;
  label: string;
  soundOn: string;
  soundOff: string;
  playLabel: string;
  className?: string;
}

/**
 * Training video that costs nothing until it is useful:
 * the light poster shows instantly, the video loads only when it may autoplay (or on tap),
 * and it pauses whenever it scrolls out of view (saves battery and CPU on weak phones).
 */
export const HeroVideo: React.FC<HeroVideoProps> = ({ src, poster, label, soundOn, soundOff, playLabel, className = '' }) => {
  const ref = useRef<HTMLVideoElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [muted, setMuted] = useState(true);

  // Start the video only after the page has finished loading and the browser is idle,
  // so it never competes with the first screen (text, buttons, poster).
  useEffect(() => {
    if (!shouldAutoplay()) return;
    let timer = 0;
    const start = () => {
      timer = window.setTimeout(() => setEnabled(true), 1200);
    };
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
    return () => {
      window.removeEventListener('load', start);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const video = ref.current;
    if (!enabled || !video) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void video.play().catch(() => {});
        else video.pause();
      },
      { threshold: 0.25 }
    );
    io.observe(video);
    return () => io.disconnect();
  }, [enabled]);

  return (
    <div className={`relative overflow-hidden bg-black ${className}`}>
      <img
        src={poster}
        alt=""
        width={448}
        height={960}
        fetchPriority="high"
        decoding="async"
        className="absolute inset-0 w-full h-full object-cover"
      />
      {enabled && (
        <video
          ref={ref}
          src={src}
          poster={poster}
          muted={muted}
          loop
          playsInline
          autoPlay
          preload="metadata"
          aria-label={label}
          className="absolute inset-0 w-full h-full object-cover"
        />
      )}
      {enabled ? (
        <button
          key="mute"
          type="button"
          onClick={() => setMuted((m) => !m)}
          aria-label={muted ? soundOn : soundOff}
          className="absolute right-3 bottom-3 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center"
        >
          {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
        </button>
      ) : (
        <button
          key="play"
          type="button"
          onClick={() => setEnabled(true)}
          aria-label={playLabel}
          className="absolute inset-0 flex items-center justify-center"
        >
          <span className="w-16 h-16 rounded-full bg-white/90 text-black flex items-center justify-center shadow-lg">
            <Play className="w-7 h-7 translate-x-0.5" />
          </span>
        </button>
      )}
    </div>
  );
};
