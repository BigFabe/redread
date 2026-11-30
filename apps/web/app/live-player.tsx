'use client';

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { AudioLines, LoaderCircle, Pause, Play, Volume2, VolumeX, X } from 'lucide-react';
import { busy, type Article, type PlayableArticle } from '@redread/core/types';
import { timestamp } from '@redread/core/duration';
import { RateControl } from './audio-player';

/**
 * Plays an episode while it is still being generated. The server streams the
 * finished TTS chunks in episode order; seeking, chapters, read-along and
 * position sync need the final MP3. Once it exists, playback continues there
 * at the current position (immediately while playing, otherwise on Play).
 */
export default function LivePlayer({ article, audioRef, playRef, onPausedChange, rate, onRateChange, onClose, onOpen, onReady }: {
  article: PlayableArticle; audioRef: RefObject<HTMLAudioElement|null>; playRef: RefObject<(()=>void)|null>;
  onPausedChange: (paused: boolean) => void; rate: number; onRateChange: (rate: number) => void;
  onClose: () => void; onOpen: () => void; onReady: (article: Article, position: number) => void;
}) {
  const audio = audioRef;
  const [paused, setPaused] = useState(true);
  const [waiting, setWaiting] = useState(true);
  const [position, setPosition] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(article.progress);
  const [final, setFinal] = useState<Article|null>(null);
  const handedOver = useRef(false);

  function handOver(next: Article) {
    if (handedOver.current) return;
    handedOver.current = true;
    onReady(next, audio.current?.currentTime || 0);
  }
  function play() {
    if (final) { handOver(final); return; }
    audio.current?.play().catch(() => { /* Reported through the error event or left paused when blocked. */ });
  }
  const playLatest = useRef(play);
  playLatest.current = play;

  useEffect(() => { if (audio.current) audio.current.playbackRate = rate; }, [audio, rate]);
  useEffect(() => { playRef.current = () => playLatest.current(); return () => { playRef.current = null; }; }, [playRef]);
  useEffect(() => { onPausedChange(paused); }, [paused, onPausedChange]);
  // The player is opened by an explicit Play.
  useEffect(() => { playLatest.current(); }, []);
  useEffect(() => {
    let active = true;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(`/api/articles/${article.id}`, {cache: 'no-store'});
        if (!response.ok || !active) return;
        const next: Article = await response.json();
        if (!active) return;
        setProgress(next.progress);
        if (next.status === 'ready') { setFinal(next); clearInterval(timer); }
        else if (!busy(next.status)) { setError(next.status === 'failed' ? 'Audio generation failed.' : 'Audio generation was stopped.'); clearInterval(timer); }
      } catch { /* Try again on the next tick. */ }
    }, 2000);
    return () => { active = false; clearInterval(timer); };
  }, [article.id]);
  // While listening, continue in the final MP3 as soon as it exists.
  useEffect(() => { if (final && !paused) handOver(final); });

  function updateBuffered() {
    const ranges = audio.current?.buffered;
    if (ranges?.length) setBuffered(ranges.end(ranges.length - 1));
  }

  return <section className="player-bar" aria-label="Audioplayer">
    <audio ref={audio} src={`/api/articles/${article.id}/live`} preload="auto"
      onLoadedMetadata={() => { if (audio.current) audio.current.playbackRate = rate; }}
      onTimeUpdate={() => { setPosition(audio.current?.currentTime || 0); updateBuffered(); }} onProgress={updateBuffered}
      onPlay={() => { setPaused(false); setError(''); }}
      onPause={() => { setPaused(true); setWaiting(false); }}
      onPlaying={() => setWaiting(false)} onWaiting={() => setWaiting(true)}
      onCanPlay={() => setWaiting(false)} onEnded={() => { setPaused(true); setWaiting(false); }}
      onError={() => { if (!handedOver.current) { setError('Audio konnte nicht geladen werden.'); setWaiting(false); setPaused(true); } }} />
    <div className="player-main">
      <button className="player-article" onClick={onOpen} title={article.title} aria-label={`Details: ${article.title}`}>
        <AudioLines size={24}/><span><strong>{article.title}</strong><small>{final ? 'Audio complete · seeking available on Play' : `Listening while generating · ${progress}`}</small></span>
      </button>
      <div className="player-transport">
        <button className="player-toggle" aria-label={paused?'Abspielen':'Pausieren'} onClick={() => { if (paused) play(); else audio.current?.pause(); }} disabled={!!error&&!final}>
          {waiting&&!paused?<LoaderCircle size={21} className="spin"/>:paused?<Play size={21} fill="currentColor"/>:<Pause size={21} fill="currentColor"/>}
        </button>
      </div>
      <div className="player-options">
        <RateControl rate={rate} onRateChange={onRateChange}/>
        <button className="icon-button player-mute" aria-label={muted?'Ton einschalten':'Stummschalten'} onClick={() => { if(audio.current) audio.current.muted=!muted; setMuted(!muted); }}>{muted?<VolumeX size={19}/>:<Volume2 size={19}/>}</button>
        <button className="icon-button" aria-label="Close player" onClick={onClose}><X size={19}/></button>
      </div>
    </div>
    <div className="player-timeline"><time>{timestamp(position/rate)}</time><div className="player-track"><input type="range" min={0} max={buffered || 1} step={0.1} value={Math.min(position, buffered || 1)} disabled aria-label="Wiedergabeposition" aria-valuetext={`${timestamp(position/rate)}, ${timestamp(buffered/rate)} generated so far`} style={{'--progress':`${buffered?position/buffered*100:0}%`} as CSSProperties}/></div><time title="Audio generated so far">{timestamp(buffered/rate)}+</time></div>
    {error&&!final&&<p className="player-error" role="alert">{error}</p>}
  </section>;
}
