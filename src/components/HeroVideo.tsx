import React, { useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';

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
 * The training video always plays (muted, inline, looped).
 * - The light poster paints first; the video element is attached right after the first frame,
 *   so it never delays the first screen.
 * - It pauses while scrolled out of view or when the tab is hidden (battery on weak phones)
 *   and resumes when it comes back.
 * - If a browser blocks autoplay (e.g. iPhone low-power mode), the first tap anywhere starts it.
 */
export const HeroVideo: React.FC<HeroVideoProps> = ({ src, poster, label, soundOn, soundOff, playLabel, className = '' }) => {
  const ref = useRef<HTMLVideoElement>(null);
  const [attached, setAttached] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [muted, setMuted] = useState(true);

  // Attach the video after the first paint
  useEffect(() => {
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setAttached(true)));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const video = ref.current;
    if (!attached || !video) return;
    let visible = true;

    const tryPlay = () => {
      if (!visible || document.visibilityState !== 'visible') return;
      video.muted = muted;
      const p = video.play();
      if (p) p.then(() => setBlocked(false)).catch(() => setBlocked(true));
    };

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        if (visible) tryPlay();
        else video.pause();
      },
      { threshold: 0.2 }
    );
    io.observe(video);

    const onVisibility = () => (document.visibilityState === 'visible' ? tryPlay() : video.pause());
    // Autoplay blocked: start on the first interaction with the page
    const onFirstTouch = () => tryPlay();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pointerdown', onFirstTouch, { once: true, passive: true });

    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointerdown', onFirstTouch);
    };
  }, [attached, muted]);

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
      {attached && (
        <video
          ref={ref}
          src={src}
          poster={poster}
          muted
          loop
          playsInline
          autoPlay
          preload="auto"
          aria-label={label}
          onPlaying={() => setPlaying(true)}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ${playing ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
      {blocked && !playing ? (
        <button
          key="play"
          type="button"
          onClick={() => {
            setBlocked(false);
            void ref.current?.play().catch(() => setBlocked(true));
          }}
          aria-label={playLabel}
          className="absolute inset-0 flex items-center justify-center"
        >
          <span className="play-pulse w-16 h-16 rounded-full bg-white/90 text-black flex items-center justify-center shadow-lg">
            <Play className="w-7 h-7 translate-x-0.5" />
          </span>
        </button>
      ) : (
        <button
          key="mute"
          type="button"
          onClick={() => {
            const next = !muted;
            setMuted(next);
            if (ref.current) ref.current.muted = next;
          }}
          aria-label={muted ? soundOn : soundOff}
          className="absolute right-3 bottom-3 w-11 h-11 rounded-full bg-black/50 text-white flex items-center justify-center transition-transform active:scale-90"
        >
          {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
        </button>
      )}
    </div>
  );
};
