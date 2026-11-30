'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AArrowDown, AArrowUp, ArrowDown, ArrowLeft, ArrowUp, Info, LoaderCircle, LocateFixed, LocateOff } from 'lucide-react';
import type { ReadAlong, ReadAlongBlock } from '@redread/core/alignment';
import { readerTextSizes, type PlayableArticle, type ReaderTextSize } from '@redread/core/types';
import { listeningLength } from '@redread/core/duration';
import ReaderText from './reader-text';

const sizeLabels: Record<ReaderTextSize,string> = {small:'Small',medium:'Medium',large:'Large',xlarge:'Extra large'};
const headingTags = ['h2','h3','h4','h5','h6','h6'] as const;
type Where = 'above'|'below'|'visible';

/** The part of the window that is not covered by the sticky toolbar or the player. */
function readingArea() {
  const top = Math.max(0, document.querySelector('.read-along-toolbar')?.getBoundingClientRect().bottom ?? 0);
  const bottom = Math.min(window.innerHeight, document.querySelector('.player-bar')?.getBoundingClientRect().top ?? window.innerHeight);
  return {top, bottom: Math.max(top + 120, bottom)};
}
function locate(node: HTMLElement): Where {
  const rect = node.getBoundingClientRect(); const area = readingArea();
  return rect.bottom < area.top ? 'above' : rect.top > area.bottom ? 'below' : 'visible';
}

/** `active` is block-relative: -1 before the block, its length after it. Unaffected blocks skip rendering. */
const Block = memo(function Block({block,first,active,onSeek}:{block:ReadAlongBlock;first:number;active:number;onSeek:(index:number)=>void}) {
  const Tag = block.heading ? headingTags[block.heading - 1] : 'p';
  const state = active >= block.sentences.length ? 'past' : active >= 0 ? 'current' : undefined;
  return <Tag data-state={state}>{block.sentences.map((sentence,offset) =>
    <span key={offset} data-s={first+offset} className={offset===active?'is-active':offset<active?'is-past':undefined} aria-current={offset===active?'true':undefined} onClick={()=>onSeek(first+offset)}>{sentence.text}</span>,
  )}</Tag>;
});

export default function ReadAlongView({article,audioRef,seekRef,textSize,onTextSize,onBack,onDetails}:{
  article: PlayableArticle; audioRef: RefObject<HTMLAudioElement|null>; seekRef: RefObject<((time:number)=>void)|null>;
  textSize: ReaderTextSize; onTextSize: (size: ReaderTextSize) => void; onBack: () => void; onDetails: () => void;
}) {
  const audioId = article.audioId || article.versionId || '';
  const [data,setData] = useState<ReadAlong|null>(null);
  const [failed,setFailed] = useState(false);
  const [active,setActive] = useState(-1);
  const [following,setFollowing] = useState(true);
  const [where,setWhere] = useState<Where>('visible');
  const [dock,setDock] = useState(16);
  const text = useRef<HTMLDivElement>(null);
  const jumped = useRef(false);

  useEffect(() => {
    let current = true;
    setData(null); setFailed(false); jumped.current = false;
    fetch(`/api/articles/${article.id}/read-along?version=${encodeURIComponent(audioId)}`)
      .then(async response => { if (!response.ok) throw new Error(); return response.json() as Promise<ReadAlong>; })
      .then(next => { if (current) setData(next); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  },[article.id,audioId]);

  const {starts,firsts} = useMemo(() => {
    const starts: number[] = [], firsts: number[] = [];
    for (const block of data?.blocks || []) { firsts.push(starts.length); for (const sentence of block.sentences) starts.push(sentence.start); }
    return {starts,firsts};
  },[data]);

  // Follow the audio element directly: every frame while playing, on seeks while paused.
  useEffect(() => {
    if (!starts.length) return;
    let frame = 0;
    const update = () => {
      const time = audioRef.current?.currentTime ?? 0;
      let low = 0, high = starts.length - 1;
      while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= time + 0.05) low = middle; else high = middle - 1; }
      setActive(low);
    };
    const loop = () => { update(); frame = requestAnimationFrame(loop); };
    const audio = audioRef.current;
    const start = () => { cancelAnimationFrame(frame); loop(); };
    const stop = () => { cancelAnimationFrame(frame); update(); };
    audio?.addEventListener('play',start); audio?.addEventListener('pause',stop);
    audio?.addEventListener('seeked',update); audio?.addEventListener('timeupdate',update);
    if (audio && !audio.paused) start(); else update();
    return () => {
      cancelAnimationFrame(frame);
      audio?.removeEventListener('play',start); audio?.removeEventListener('pause',stop);
      audio?.removeEventListener('seeked',update); audio?.removeEventListener('timeupdate',update);
    };
  },[starts,audioRef]);

  const activeNode = useCallback(() => text.current?.querySelector<HTMLElement>(`[data-s="${active}"]`) ?? null,[active]);
  const scrollToActive = useCallback((smooth: boolean) => {
    const node = activeNode();
    if (!node) return;
    const rect = node.getBoundingClientRect(); const area = readingArea(); const height = area.bottom - area.top;
    // Keep the current sentence in the upper half; only move once it leaves that zone.
    if (rect.top >= area.top + height * 0.12 && rect.bottom <= area.top + height * 0.62) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({top: window.scrollY + rect.top - area.top - height * 0.28, behavior: smooth && !reduced ? 'smooth' : 'auto'});
  },[activeNode]);

  useEffect(() => {
    if (!following || active < 0) return;
    scrollToActive(jumped.current);
    jumped.current = true;
  },[active,following,scrollToActive]);

  // Manual scrolling pauses following until the reader asks to return.
  useEffect(() => {
    const keys = new Set(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' ']);
    const manual = (event: Event) => { if (!(event.target as HTMLElement | null)?.closest?.('.player-bar,dialog,[popover]')) setFollowing(false); };
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (keys.has(event.key) && !target?.closest('input,textarea,select,button,a,summary,[contenteditable=true],dialog,[popover]')) setFollowing(false);
    };
    window.addEventListener('wheel',manual,{passive:true}); window.addEventListener('touchmove',manual,{passive:true}); window.addEventListener('keydown',key);
    return () => { window.removeEventListener('wheel',manual); window.removeEventListener('touchmove',manual); window.removeEventListener('keydown',key); };
  },[]);
  useEffect(() => {
    if (following) { setWhere('visible'); return; }
    const check = () => {
      const node = activeNode(); setWhere(node ? locate(node) : 'visible');
      setDock(window.innerHeight - readingArea().bottom + 16);
    };
    check();
    window.addEventListener('scroll',check,{passive:true}); window.addEventListener('resize',check);
    return () => { window.removeEventListener('scroll',check); window.removeEventListener('resize',check); };
  },[following,activeNode]);

  const seek = useCallback((index: number) => {
    // Selecting text must not move playback.
    if (!window.getSelection()?.isCollapsed) return;
    const sentence = data?.blocks.flatMap(block => block.sentences)[index];
    if (!sentence) return;
    seekRef.current?.(sentence.start + 0.01);
    setFollowing(true);
  },[data,seekRef]);
  const size = readerTextSizes.indexOf(textSize);
  const resume = () => { setFollowing(true); jumped.current = true; requestAnimationFrame(() => scrollToActive(true)); };

  return <article className="read-along">
    <div className="read-along-toolbar">
      <button className="read-along-back" onClick={onBack}><ArrowLeft size={18}/><span>Library</span></button>
      <div className="read-along-tools" role="group" aria-label="Reading options">
        <button className="icon-button" aria-label="Smaller text" title={`Smaller text (${sizeLabels[textSize]})`} disabled={size<=0} onClick={()=>onTextSize(readerTextSizes[size-1])}><AArrowDown size={19}/></button>
        <button className="icon-button" aria-label="Larger text" title={`Larger text (${sizeLabels[textSize]})`} disabled={size>=readerTextSizes.length-1} onClick={()=>onTextSize(readerTextSizes[size+1])}><AArrowUp size={19}/></button>
        <button className="icon-button" aria-pressed={following} aria-label="Follow along automatically" title={following?'Auto-scroll is on':'Auto-scroll is off'} disabled={!data} onClick={()=>following?setFollowing(false):resume()}>{following?<LocateFixed size={19}/>:<LocateOff size={19}/>}</button>
        <button className="icon-button" aria-label="Article details" title="Article details" onClick={onDetails}><Info size={19}/></button>
      </div>
    </div>
    <header className="read-along-head">
      <p>{article.source}{article.duration>0&&` · ${listeningLength(article.duration)}`}{article.versionId&&' · Previous version'}</p>
      <h1>{article.title}</h1>
    </header>
    {data?<div ref={text} className="read-along-text" aria-label="Listening version">{data.blocks.map((block,index)=><Block key={index} block={block} first={firsts[index]} active={Math.max(-1,Math.min(block.sentences.length,active-firsts[index]))} onSeek={seek}/>)}</div>
      :failed?<><p className="read-along-note">Read-along timing is not available for this audio. Showing the listening version without highlighting.</p><div className="read-along-text is-plain"><ReaderText text={article.script}/></div></>
      :<div className="read-along-loading" role="status"><LoaderCircle size={20} className="spin"/>Preparing read-along text…</div>}
    {data&&!following&&<div className="read-along-resume-dock" style={{bottom:dock}}><button className="read-along-resume" onClick={resume}>{where==='above'?<ArrowUp size={16}/>:where==='below'?<ArrowDown size={16}/>:<LocateFixed size={16}/>}Back to current sentence</button></div>}
  </article>;
}
