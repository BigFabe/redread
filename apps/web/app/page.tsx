'use client';
import { useState, useEffect, useRef, useCallback, type FormEvent, type ReactNode } from 'react';
import { AudioLines, Library, Settings2, Upload, Plus, Search, ArrowUpRight, Link as LinkIcon, FileText, X, Check, Clock3, Play, Pause, RotateCcw, Download, Trash2, LoaderCircle, AlertCircle, Pencil, History, Square, BookOpenText } from 'lucide-react';
import AudioPlayer from './audio-player';
import LivePlayer from './live-player';
import ReaderText from './reader-text';
import ReadAlongView from './read-along';
import Markdown from './markdown';
import { startPlaybackSync } from './playback-sync';
import VoiceSampleButton from './voice-sample-button';
import { listeningLength } from '@redread/core/duration';
import { readArticleFile } from './file-import';
import CustomVoices, {VoiceSelect} from './custom-voices';
import type {CustomVoice} from '@redread/core/voices';
import LanguageVoices, { voiceRowsToSettings } from './language-voices';
import { normalizeLlmHeaders } from '@redread/core/llm-headers';
import { type Article, type AudioVersion, type PlayableArticle, type ReprocessMode, type PublicSettings, type ReaderTextSize, type Status, busy } from '@redread/core/types';

type CardArticle = Omit<Article,'original'|'script'|'recipe'> & {excerpt:string;wordCount:number;hasScript:boolean};
type View = 'library'|'settings'|'reader';
const statusLabels: Record<Status,string> = {draft:'Draft',queued:'Queued',preparing:'Preparing text',speaking:'Creating audio',cancelling:'Stopping processing',cancelled:'Cancelled',ready:'Ready to listen',failed:'Failed'};
// System notifications are a per-browser choice (like the permission they
// need), so they live in localStorage rather than in the server settings.
const notificationKey='redread-notifications';
const notificationsSupported=()=>{try {return 'Notification' in window&&window.isSecureContext;} catch {return false;}};
function notificationsEnabled() {
  try {return notificationsSupported()&&Notification.permission==='granted'&&localStorage.getItem(notificationKey)==='on';} catch {return false;}
}
async function api<T>(path:string, method='GET', body?:unknown):Promise<T> {
  const response=await fetch(`/api/${path}`, {method,headers:method==='GET'?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json(); if(!response.ok) throw new Error(data.error || 'Request failed.'); return data;
}
const length=(a:CardArticle|Article,rate=1)=>listeningLength(a.duration || ('wordCount' in a?a.wordCount:a.original.split(/\s+/).length)/150*60,rate);
const date=(s:string)=>new Date(s).toLocaleDateString('en-US',{day:'numeric',month:'short'});
function Wave() {return <div className="wave" aria-hidden="true">{[12,24,38,20,48,66,36,76,54,88,42,68,94,58,32,72,50,84,40,64,28,48,20,34,14].map((height,i)=><i key={i} style={{height:`${height}%`}}/>)}</div>;}
function Modal({title,children,onClose,wide=false,head,className=''}:{title:string;children:ReactNode;onClose:()=>void;wide?:boolean;head?:ReactNode;className?:string}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal();const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=previous;};},[]);
  return <dialog ref={ref} aria-label={title} className={`${wide?'modal modal-wide':'modal'} ${className}`.trim()} onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target===ref.current)onClose();}}><div className="modal-head">{head??<h2>{title}</h2>}<button className="icon-button" aria-label="Close" onClick={onClose}><X size={21}/></button></div>{children}</dialog>;
}
export default function Home() {
  const [view,setView]=useState<View>('library'); const [articles,setArticles]=useState<CardArticle[]>([]);
  const [settings,setSettings]=useState<PublicSettings|null>(null); const [loading,setLoading]=useState(true);
  const [error,setError]=useState(''); const [notice,setNotice]=useState(''); const [importPending,setImportPending]=useState(false); const importLock=useRef(false); const [importError,setImportError]=useState(''); const [importTitle,setImportTitle]=useState(''); const [importUrl,setImportUrl]=useState(''); const [importText,setImportText]=useState(''); const [importMode,setImportMode]=useState<'url'|'text'|'file'>('url');
  const [importVoice,setImportVoice]=useState('');
  const [importFile,setImportFile]=useState<File|null>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const [fileDragging,setFileDragging]=useState(false);
  const fileDragDepth=useRef(0);
  const [selected,setSelected]=useState<Article|null>(null); const [playing,setPlaying]=useState<PlayableArticle|null>(null);
  const playerAudio=useRef<HTMLAudioElement>(null); const playerPlay=useRef<(()=>void)|null>(null); const playerSeek=useRef<((time:number)=>void)|null>(null); const [playerPaused,setPlayerPaused]=useState(true);
  const [playbackRate,setPlaybackRateState]=useState(1);
  useEffect(()=>{try {const saved=Number(localStorage.getItem('redread-playback-rate'));if(Number.isFinite(saved)&&saved>=0.5&&saved<=3)setPlaybackRateState(saved);} catch { /* Private mode */ }},[]);
  const setPlaybackRate=useCallback((rate:number)=>{setPlaybackRateState(rate);try {localStorage.setItem('redread-playback-rate',String(rate));} catch { /* Private mode */ }},[]);
  const [playPending,setPlayPending]=useState<string|null>(null);
  const [stopPending,setStopPending]=useState<string[]>([]);
  const [search,setSearch]=useState(''); const [filter,setFilter]=useState('all');
  // Announce articles that finished processing since the previous refresh.
  const knownStatus=useRef<Map<string,Status>|null>(null);
  const announce=useRef<(article:CardArticle)=>void>(()=>{});
  const refresh=useCallback(async()=>{try {const [a,s]=await Promise.all([api<CardArticle[]>('articles'),api<PublicSettings>('settings')]);
    const previous=knownStatus.current;
    if(previous)for(const article of a){const before=previous.get(article.id);if(before&&busy(before)&&(article.status==='ready'||article.status==='failed'))announce.current(article);}
    knownStatus.current=new Map(a.map(article=>[article.id,article.status]));
    setArticles(a);setSettings(s);setError('');}catch(e){setError((e as Error).message);}finally{setLoading(false);}},[]);
  useEffect(()=>{startPlaybackSync();void refresh();const timer=setInterval(()=>void refresh(),5000);return()=>clearInterval(timer);},[refresh]);
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get('article');
    if(id&&/^[a-f0-9-]{36}$/.test(id))void api<Article>(`articles/${id}`).then(setSelected).catch(e=>setNotice(e.message));
  },[]);
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(''),4500);return()=>clearTimeout(timer);},[notice]);
  const ready=articles.filter(a=>a.status==='ready'); const pending=articles.filter(a=>busy(a.status));
  const theme=settings?.theme;
  useEffect(()=>{
    if(!theme)return;
    const preference=window.matchMedia('(prefers-color-scheme: dark)');
    const apply=()=>{document.documentElement.dataset.theme=theme==='auto'?(preference.matches?'dark':'light'):theme;};
    apply();
    if(theme!=='auto')return;
    preference.addEventListener('change',apply);
    return()=>preference.removeEventListener('change',apply);
  },[theme]);
  const readerTextSize=settings?.readerTextSize||'medium';
  useEffect(()=>{document.documentElement.dataset.readerSize=readerTextSize;},[readerTextSize]);
  const reading=view==='reader'&&!!playing&&!playing.live;
  // The reader follows the player; without playback there is nothing to follow.
  useEffect(()=>{if(view==='reader'&&(!playing||playing.live))setView('library');},[view,playing]);
  const previousView=useRef(view);
  useEffect(()=>{if(previousView.current==='reader'&&view!=='reader')window.scrollTo(0,0);previousView.current=view;},[view]);
  async function changeTextSize(size:ReaderTextSize) {
    setSettings(current=>current&&{...current,readerTextSize:size});
    try {setSettings(await api<PublicSettings>('settings','PATCH',{readerTextSize:size}));}
    catch(e){setNotice((e as Error).message);}
  }
  const configured=!!settings?.llmModel && !!settings?.ttsModel;
  const filtered=articles.filter(a=>(filter==='all'||(filter==='ready'?a.status==='ready':busy(a.status))) && `${a.title} ${a.source} ${a.summary} ${a.excerpt}`.toLowerCase().includes(search.toLowerCase()));
  async function openArticle(id:string) {try{setSelected(await api<Article>(`articles/${id}`));}catch(e){setNotice((e as Error).message);}}
  announce.current=article=>{
    const message=article.status==='ready'?`“${article.title}” is ready to listen.`:`“${article.title}” could not be processed.`;
    setNotice(message);
    try {
      if(!notificationsEnabled()||document.visibilityState==='visible')return;
      const notification=new Notification(article.status==='ready'?'Ready to listen':'Processing failed',{body:article.title,icon:'/logo.png',tag:`redread-${article.id}`});
      notification.onclick=()=>{window.focus();setView('library');void openArticle(article.id);notification.close();};
    } catch { /* Some browsers only allow notifications from a service worker. */ }
  };
  async function importArticle(e:FormEvent) {
    e.preventDefault();
    if(importLock.current)return;
    importLock.current=true;setImportPending(true);setImportError('');
    try {
      if(importMode==='file'&&!importFile)throw new Error('Please choose a file first.');
      const text=importMode==='file'?await readArticleFile(importFile!):importMode==='text'?importText:undefined;
      const title=importTitle||(importMode==='file'?importFile!.name.replace(/\.(txt|md|markdown|pdf)$/i,'').slice(0,300):'');
      const article=await api<Article>('articles','POST',{url:importMode==='url'?importUrl:'',text,title,source:importMode==='file'&&/\.pdf$/i.test(importFile!.name)?'PDF':undefined,process:configured,voice:importVoice});
      setImportFile(null);if(fileInput.current)fileInput.current.value='';
      setImportUrl('');setImportText('');setImportTitle('');setImportVoice('');setSearch('');setFilter('all');
      void refresh();
      setNotice(article.status==='queued'?'Article added. Processing is starting.':'Article saved as a draft.');
    } catch(e) {setImportError((e as Error).message);}
    finally {importLock.current=false;setImportPending(false);}
  }
  async function stopCard(id:string) {
    if(stopPending.includes(id))return;
    setStopPending(current=>[...current,id]);
    try {
      const next=await api<Article>(`articles/${id}/cancel`,'POST',{});
      setArticles(current=>current.map(article=>article.id===id?{...article,status:next.status,progress:next.progress,error:next.error}:article));
    } catch(e) { setNotice((e as Error).message); }
    finally { setStopPending(current=>current.filter(value=>value!==id)); }
  }
  async function playCard(id:string) {
    if(playing?.id===id&&!playing.versionId&&playerAudio.current) {
      try { if(playerAudio.current.paused) playerPlay.current?.(); else playerAudio.current.pause(); }
      catch { setNotice('Playback could not be started.'); }
      return;
    }
    setPlayPending(id);
    try {
      const article=await api<Article>(`articles/${id}`);
      // While processing, listen to the audio generated so far.
      setPlaying(busy(article.status)?{...article,live:true}:article);
    }
    catch(e) { setNotice((e as Error).message); }
    finally { setPlayPending(null); }
  }
  return <div className={reading?'app-shell is-reading':'app-shell'}>
    <aside className="sidebar">
      <a href="/" className="brand" aria-label="redread home" onClick={e=>{if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();setView('library');}}><img className="brand-mark" src="/logo.png" alt="" width={36} height={39}/>redread<span className="brand-dot">.</span></a>
      <nav aria-label="Main navigation">
        <button className={view==='library'?'nav-item active':'nav-item'} onClick={()=>setView('library')}><Library size={19}/>Library<span className="nav-count">{articles.length}</span></button>
        {playing&&!playing.live&&<button className={view==='reader'?'nav-item active':'nav-item'} onClick={()=>setView('reader')}><BookOpenText size={19}/>Read along</button>}
        <button className={view==='settings'?'nav-item active':'nav-item'} onClick={()=>setView('settings')}><Settings2 size={19}/>Settings</button>
      </nav>
    </aside>
    <div className="workspace">
      <main>
        {error&&<div className="error-banner" role="alert"><AlertCircle size={18}/>{error}<button onClick={()=>void refresh()}>Try again</button></div>}
        {view==='library'&&<>
          <div className="page-heading"><div><h1>Your library<span>.</span></h1></div></div>
          <section className="import-panel" aria-label="Add article">
            <form className="import-form" onSubmit={importArticle} aria-busy={importPending}>
              <h2>Add article</h2>
              <div className="import-modes" role="group" aria-label="Import method">
                <button type="button" disabled={importPending} aria-pressed={importMode==='url'} onClick={()=>setImportMode('url')}><LinkIcon size={16}/>Link</button>
                <button type="button" disabled={importPending} aria-pressed={importMode==='text'} onClick={()=>setImportMode('text')}><FileText size={16}/>Text</button>
                <button type="button" disabled={importPending} aria-pressed={importMode==='file'} onClick={()=>setImportMode('file')}><Upload size={16}/>File</button>
              </div>
              <div className="import-input-row">
                {importMode==='url'
                  ?<input disabled={importPending} aria-label="Article link" type="url" required placeholder="https://…" value={importUrl} onChange={e=>setImportUrl(e.target.value)}/>
                  :importMode==='file'
                  ?<label className={`import-file${fileDragging?' is-dragging':''}`}
                    onDragEnter={e=>{if(!importPending&&e.dataTransfer.types.includes('Files')){e.preventDefault();fileDragDepth.current++;setFileDragging(true);}}}
                    onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect=importPending?'none':'copy';}}}
                    onDragLeave={()=>{fileDragDepth.current=Math.max(0,fileDragDepth.current-1);if(!fileDragDepth.current)setFileDragging(false);}}
                    onDrop={e=>{e.preventDefault();fileDragDepth.current=0;setFileDragging(false);if(!importPending){setImportFile(e.dataTransfer.files[0]||null);setImportError('');if(fileInput.current)fileInput.current.value='';}}}
                  ><Upload size={24}/><span>{fileDragging?'Drop file here':importFile?.name||'Choose a file'}</span><small>TXT, Markdown or PDF</small><input ref={fileInput} disabled={importPending} aria-label="Article file" type="file" accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf" onChange={e=>{setImportFile(e.target.files?.[0]||null);setImportError('');}}/></label>
                  :<textarea disabled={importPending} aria-label="Article text" required rows={4} maxLength={200000} placeholder="Paste article text…" value={importText} onChange={e=>setImportText(e.target.value)}/>}
                <button className="button primary" aria-label="Add article" title="Add article" disabled={loading||!settings||importPending}>{importPending?<LoaderCircle size={18} className="spin"/>:<Plus size={18}/>}</button>
                <button type="button" className="import-options" aria-haspopup="dialog" popoverTarget="import-options"><Settings2 size={13}/>Options</button>
              </div>
              {!loading&&!configured&&<p className="import-note">Will be saved as a draft.</p>}
              {importError&&<p className="form-error" role="alert">{importError}</p>}
            </form>
            <div className="audio-art" aria-hidden="true"><div className="art-disc"><span>redread</span><Wave/><AudioLines size={22}/></div></div>
          </section>
          <div id="import-options" popover="auto" role="dialog" aria-label="Import options" className="import-options-popover">
            <div className="import-options-heading"><strong>Options</strong><button type="button" className="icon-button" aria-label="Close options" popoverTarget="import-options" popoverTargetAction="hide"><X size={16}/></button></div>
            <label>Title (optional)<input disabled={importPending} value={importTitle} maxLength={300} onChange={e=>setImportTitle(e.target.value)} placeholder="Detected automatically"/></label>
            <VoiceSelect voices={settings?.customVoices||[]} value={importVoice} onChange={setImportVoice} disabled={importPending}/>
          </div>
          <div className="collection-head"><div className="filter-tabs" role="group" aria-label="Filter articles">{[['all','All articles',articles.length],['ready','Ready to listen',ready.length],['active','In progress',pending.length]].map(([key,label,count])=><button key={key} className={filter===key?'selected':''} onClick={()=>setFilter(String(key))}>{label}<span>{count}</span></button>)}</div><label className="search"><Search size={17}/><input aria-label="Search library" placeholder="Search library…" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>
          {loading?<div className="empty-state"><LoaderCircle className="spin"/><h3>Loading library…</h3></div>:!articles.length?null:!filtered.length?<section className="empty-state"><Search size={25}/><h3>No matching articles.</h3><button className="text-link" onClick={()=>{setSearch('');setFilter('all');}}>Reset filters</button></section>:<div className="article-grid">{filtered.map((a,i)=><article key={a.id} className="article-card"><button className="card-open" aria-label={`Open article: ${a.title}`} onClick={()=>void openArticle(a.id)}><div className={`card-art tone-${i%4}${a.thumbnail==='ready'?' has-thumb':''}`}>{a.thumbnail==='ready'&&<img className="card-thumb" src={`/api/articles/${a.id}/thumbnail`} alt="" loading="lazy" decoding="async" onError={event=>event.currentTarget.parentElement?.classList.remove('has-thumb')}/>}<span className="card-source">{a.source}</span><span className="card-monogram">{a.title.slice(0,1).toUpperCase()}<span>↗</span></span><Wave/><span className={`status-badge ${a.status}`}>{busy(a.status)?<LoaderCircle size={12} className="spin"/>:a.status==='ready'?<Check size={12}/>:a.status==='failed'?<AlertCircle size={12}/>:<FileText size={12}/>} {statusLabels[a.status]}</span></div><div className="card-body"><h3>{a.title}</h3><p>{a.summary||a.excerpt}</p></div></button><div className="card-footer"><div className="card-meta"><span><Clock3 size={13}/>{a.duration?'':'approx. '}{length(a,playbackRate)}</span><span>{date(a.createdAt)}</span></div><div className="card-actions">
            {busy(a.status)&&<button className="icon-button card-stop" title={a.status==='cancelling'?'Stopping processing':'Stop processing'} aria-label={`Stop processing: ${a.title}`} disabled={stopPending.includes(a.id)||a.status==='cancelling'} onClick={()=>void stopCard(a.id)}><Square size={16} fill="currentColor"/></button>}{(!busy(a.status)||a.liveAudio||playing?.id===a.id&&playing.live)&&<button className="card-play" title={a.status!=='ready'&&!busy(a.status)?'No audio yet':playing?.id===a.id&&!playing.versionId&&!playerPaused?'Pause':busy(a.status)?'Listen while generating':'Play'} disabled={(a.status!=='ready'&&!a.liveAudio&&!(playing?.id===a.id&&playing.live))||playPending!==null} aria-label={playing?.id===a.id&&!playing.versionId&&!playerPaused?`Pause: ${a.title}`:`Play: ${a.title}`} onClick={()=>void playCard(a.id)}>
              {playPending===a.id?<LoaderCircle size={16} className="spin"/>:playing?.id===a.id&&!playing.versionId&&!playerPaused?<Pause size={16} fill="currentColor"/>:<Play size={16} fill="currentColor"/>}
            </button>}
            {a.url&&<a className="card-original" title="Open original article" href={a.url} target="_blank" rel="noreferrer" aria-label={`Open original article: ${a.title}`}><ArrowUpRight size={18}/></a>}
          </div></div></article>)}</div>}
        </>}
        {reading&&<ReadAlongView key={`${playing.id}:${playing.audioId||playing.versionId}`} article={playing} audioRef={playerAudio} seekRef={playerSeek} textSize={readerTextSize} onTextSize={size=>void changeTextSize(size)} onBack={()=>setView('library')} onDetails={()=>void openArticle(playing.id)}/>}
        <div hidden={view!=='settings'}><div className="page-heading"><div><h1>Settings<span>.</span></h1></div></div>{settings?<SettingsForm initial={settings} onSave={setSettings}/>:<p>Loading settings…</p>}</div>
      </main>
    </div>
    {notice&&<div className="toast" role="status">{notice}<button className="icon-button" aria-label="Close notification" onClick={()=>setNotice('')}><X size={16}/></button></div>}
    {selected&&<ArticleModal initial={selected} playbackRate={playbackRate} voices={settings?.customVoices||[]} configured={configured} onReprocess={()=>{if(playing?.id===selected.id&&!playing.versionId)setPlaying(null);}} onClose={()=>setSelected(null)} onChange={()=>void refresh()} onPlay={a=>{if(playing?.id===a.id&&playing.versionId===a.versionId&&playing.publishedAt===a.publishedAt&&!!playing.live===!!a.live&&playerAudio.current)playerPlay.current?.();else setPlaying(a);setSelected(null);setView('reader');}} onSettings={()=>{setSelected(null);setView('settings');}}/>}
    {playing?.live&&<LivePlayer key={`${playing.id}:live`} article={playing} rate={playbackRate} onRateChange={setPlaybackRate} audioRef={playerAudio} playRef={playerPlay} onPausedChange={setPlayerPaused} onClose={()=>setPlaying(null)} onOpen={()=>void openArticle(playing.id)} onReady={(article,position)=>setPlaying({...article,resumeAt:position})}/>}
    {playing&&!playing.live&&<AudioPlayer key={`${playing.id}:${playing.audioId||playing.versionId||playing.publishedAt}`} article={playing} rate={playbackRate} onRateChange={setPlaybackRate} audioRef={playerAudio} playRef={playerPlay} seekRef={playerSeek} onPausedChange={setPlayerPaused} reading={reading} onClose={()=>setPlaying(null)} onOpen={()=>setView('reader')} onRead={()=>setView(reading?'library':'reader')}/>}
  </div>;
}
function ArticleModal({initial,voices,configured,onClose,onChange,onPlay,onSettings,onReprocess,playbackRate}:{playbackRate:number;voices:CustomVoice[];onReprocess:()=>void;initial:Article;configured:boolean;onClose:()=>void;onChange:()=>void;onPlay:(a:PlayableArticle)=>void;onSettings:()=>void}) {
  const [generation,setGeneration]=useState<'process'|'reprocess'|null>(null);
  const [versions,setVersions]=useState<AudioVersion[]>([]);
  const [editingTitle,setEditingTitle]=useState(false);const [titleDraft,setTitleDraft]=useState(initial.title);
  async function saveTitle(event:FormEvent) {
    event.preventDefault();if(pending||!titleDraft.trim())return;
    setPending(true);setError('');
    try{const next=await api<Article>(`articles/${article.id}`,'PATCH',{title:titleDraft.trim()});setArticle(next);setEditingTitle(false);onChange();}
    catch(e){setError((e as Error).message);}finally{setPending(false);}
  }
  const [article,setArticle]=useState(initial); const [tab,setTab]=useState('original');const [draft,setDraft]=useState(initial.script); const [pending,setPending]=useState(false);const [error,setError]=useState('');
  useEffect(()=>{if(!busy(article.status))return;const timer=setInterval(async()=>{try{const next=await api<Article>(`articles/${article.id}`);setArticle(next);setDraft(next.script);if(!busy(next.status))onChange();}catch(e){setError((e as Error).message);}},2000);return()=>clearInterval(timer);},[article.id,article.status,onChange]);
  useEffect(()=>{let active=true;void api<AudioVersion[]>(`articles/${article.id}/versions`).then(next=>{if(active)setVersions(next);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[article.id,article.status]);
  async function action(kind:'save'|'delete'|'cancel') {
    if(kind==='delete'&&!confirm('Permanently delete this article, including its text and audio?'))return;
    setPending(true);setError('');
    try{if(kind==='delete'){await api(`articles/${article.id}`,'DELETE');onChange();onClose();return;}
      const next=kind==='cancel'?await api<Article>(`articles/${article.id}/cancel`,'POST',{}):await api<Article>(`articles/${article.id}`,'PATCH',{script:draft});setArticle(next);setDraft(next.script);onChange();
    }catch(e){setError((e as Error).message);}finally{setPending(false);}
  }
  const editable=!busy(article.status)&&article.status!=='ready';
  const ready=article.status==='ready';
  const words=article.original.trim().split(/\s+/).length;
  const voiceName=article.voice&&(voices.find(v=>v.voice===article.voice)?.name||article.voice);
  const head=<div className="detail-head">
    <span className={`status-badge inline ${article.status}`}>{busy(article.status)?<LoaderCircle size={12} className="spin"/>:ready?<Check size={12}/>:article.status==='failed'?<AlertCircle size={12}/>:<FileText size={12}/>}{statusLabels[article.status]}</span>
    <span className="detail-source" title={article.source}>{article.source}</span>
    {article.url&&<a className="icon-button" href={article.url} target="_blank" rel="noreferrer" aria-label="Open original page" title="Open original page"><ArrowUpRight size={18}/></a>}
  </div>;
  const title=editingTitle
    ?<form className="detail-title" onSubmit={saveTitle} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!pending)setEditingTitle(false);}}}>
      <input autoFocus aria-label="Article title" maxLength={500} value={titleDraft} disabled={pending} onChange={e=>setTitleDraft(e.target.value)}/>
      <button className="icon-button" type="submit" aria-label="Save title" title="Save title" disabled={pending||!titleDraft.trim()}><Check size={18}/></button>
      <button className="icon-button" type="button" aria-label="Cancel title edit" title="Cancel" disabled={pending} onClick={()=>setEditingTitle(false)}><X size={18}/></button>
    </form>
    :<div className="detail-title"><h1>{article.title}</h1><button className="icon-button" aria-label="Edit title" title="Edit title" disabled={pending} onClick={()=>{setTitleDraft(article.title);setEditingTitle(true);}}><Pencil size={17}/></button></div>;
  const primary=ready
    ?<button className="button primary" onClick={()=>onPlay(article)}><Play size={17} fill="currentColor"/>Listen &amp; read along</button>
    :busy(article.status)
    ?<div className="processing" role="status"><LoaderCircle size={18} className="spin"/>{article.progress}{article.liveAudio&&<button className="icon-button" aria-label="Listen while generating" title="Listen while generating" onClick={()=>onPlay({...article,live:true})}><Play size={15} fill="currentColor"/></button>}<button className="icon-button" aria-label="Stop processing" title={article.status==='cancelling'?'Stopping processing':'Stop processing'} disabled={pending||article.status==='cancelling'} onClick={()=>void action('cancel')}><Square size={15} fill="currentColor"/></button></div>
    :<button className="button primary" disabled={pending} onClick={()=>configured?setGeneration('process'):onSettings()}><AudioLines size={17}/>{configured?['failed','cancelled'].includes(article.status)?'Resume processing':'Create audio':'Connect models'}</button>;
  return <><Modal title={article.title} wide className="article-modal" head={head} onClose={onClose}><div className="article-detail">
    <header className="detail-header">
      {title}
      <p className="detail-facts">
        <span><Clock3 size={14}/>{ready?'':'approx. '}{length(article,playbackRate)}{playbackRate!==1&&` at ${playbackRate.toLocaleString('en-US')}×`}</span>
        <span>{words.toLocaleString('en-US')} words</span>
        <span>{date(article.createdAt)}</span>
        {article.language&&<span title="Detected article language">{article.language.toUpperCase()}</span>}
        {voiceName&&<span title="Voice">{voiceName}</span>}
      </p>
    </header>
    <div className="detail-actions">
      {primary}
      <div className="detail-tools">
        {ready&&<a className="icon-button" href={`/api/articles/${article.id}/audio?v=${encodeURIComponent(article.publishedAt)}`} download aria-label="Download MP3" title="Download MP3"><Download size={18}/></a>}
        {(ready||article.status==='failed'||article.status==='cancelled'||busy(article.status))&&<button className="icon-button" aria-label="Create a new version" title="Create a new version" aria-haspopup="dialog" disabled={pending||busy(article.status)||!configured} onClick={()=>setGeneration('reprocess')}><RotateCcw size={18}/></button>}
        <button className="icon-button danger" aria-label="Delete article" title="Delete article" disabled={busy(article.status)||pending} onClick={()=>void action('delete')}><Trash2 size={18}/></button>
      </div>
    </div>
    {article.error&&<div className="form-error" role="alert">{article.error}</div>}
    {error&&<div className="form-error" role="alert">{error}</div>}
    {versions.length>0&&<details className="version-history"><summary><History size={16}/>Previous versions <span>{versions.length}</span></summary><ul>{versions.map(version=><li key={version.versionId}><div><strong>{new Date(version.publishedAt).toLocaleString()}</strong><small>{voices.find(v=>v.voice===version.voice)?.name||version.voice||'Default voice'} · {listeningLength(version.duration,playbackRate)}</small></div><button className="icon-button" aria-label={`Listen to version from ${new Date(version.publishedAt).toLocaleString()}`} title="Listen to this version" onClick={()=>onPlay({...article,...version,status:'ready'})}><Play size={17}/></button><a className="icon-button" href={`/api/articles/${article.id}/audio?version=${encodeURIComponent(version.versionId)}`} download aria-label="Download this version" title="Download this version"><Download size={16}/></a></li>)}</ul></details>}
    <div className="reader-tabs" role="tablist" aria-label="Text">
      <button role="tab" aria-selected={tab==='original'} className={tab==='original'?'selected':''} onClick={()=>setTab('original')}><FileText size={16}/>Original</button>
      <button role="tab" aria-selected={tab==='script'} className={tab==='script'?'selected':''} onClick={()=>setTab('script')}><AudioLines size={16}/>Listening version{article.script?<Check size={13}/>:busy(article.status)&&<LoaderCircle size={13} className="spin"/>}</button>
    </div>
    <div className="detail-text" role="tabpanel">
      {tab==='original'?<Markdown text={article.original}/>
        :article.script?(editable?<div className="script-edit"><textarea className="script-editor" aria-label="Edit listening version" value={draft} onChange={e=>setDraft(e.target.value)}/><button className="button secondary" disabled={pending||draft===article.script||!draft.trim()} onClick={()=>void action('save')}>Save listening version</button></div>:<ReaderText text={article.script}/>)
        :busy(article.status)?<div className="live-script" aria-busy="true">{article.liveScript&&<ReaderText text={article.liveScript}/>}<div className="script-pending" role="status" aria-label="Writing the listening version"><i/><i/><i/></div></div>
        :<div className="empty-state compact"><AudioLines size={28}/><h3>No listening version yet.</h3></div>}
    </div>
  </div></Modal>{generation&&<GenerationModal article={article} voices={voices} intent={generation} onClose={()=>setGeneration(null)} onComplete={next=>{setArticle(next);setDraft(next.script);if(generation==='reprocess')onReprocess();setGeneration(null);onChange();}}/>}</>;
}
function GenerationModal({article,voices,intent,onClose,onComplete}:{article:Article;voices:CustomVoice[];intent:'process'|'reprocess';onClose:()=>void;onComplete:(article:Article)=>void}) {
  const [voice,setVoice]=useState(article.voice||'');
  const [mode,setMode]=useState<ReprocessMode>(article.script?'audio':'all');
  const [pending,setPending]=useState(false);const [error,setError]=useState('');
  async function submit(event:FormEvent) {
    event.preventDefault();if(pending)return;
    setPending(true);setError('');
    try{onComplete(await api<Article>(`articles/${article.id}/${intent}`,'POST',{voice,mode}));}
    catch(e){setError((e as Error).message);setPending(false);}
  }
  return <Modal title={intent==='reprocess'?'Create a new version':['failed','cancelled'].includes(article.status)?'Resume processing':'Create audio'} onClose={()=>{if(!pending)onClose();}}>
    <form className="modal-content generation-form" onSubmit={submit} aria-busy={pending}>
      {intent==='reprocess'&&<fieldset className="generation-modes" disabled={pending}><legend>What should be recreated?</legend>
        <label className={`generation-option${mode==='audio'?' selected':''}`}><input type="radio" name="generation-mode" value="audio" checked={mode==='audio'} disabled={!article.script} onChange={()=>setMode('audio')}/><span><strong>Audio only</strong><small>Keep the listening text and record it again with the selected voice.</small></span></label>
        <label className={`generation-option${mode==='all'?' selected':''}`}><input type="radio" name="generation-mode" value="all" checked={mode==='all'} onChange={()=>setMode('all')}/><span><strong>Text + audio</strong><small>Prepare a new listening text from the original and create new audio.</small></span></label>
      </fieldset>}
      <VoiceSelect voices={voices} value={voice} onChange={setVoice} disabled={pending}/>
      {intent==='reprocess'&&<p className="muted">Completed versions stay available under “Previous versions”, even if the new generation fails.</p>}
      {error&&<div className="form-error" role="alert">{error}</div>}
      <div className="modal-actions"><button type="button" className="button secondary" disabled={pending} onClick={onClose}>Cancel</button><button className="button primary" disabled={pending}>{pending?<LoaderCircle size={17} className="spin"/>:<AudioLines size={17}/>} {intent==='reprocess'?(mode==='audio'?'Recreate audio':'Recreate text + audio'):['failed','cancelled'].includes(article.status)?'Resume processing':'Create audio'}</button></div>
    </form>
  </Modal>;
}
/** Off until switched on; the browser asks for permission only then. */
function NotificationSetting() {
  const [state,setState]=useState<{on:boolean;permission:NotificationPermission|'unsupported'}|null>(null);
  const [pending,setPending]=useState(false);
  useEffect(()=>{setState({on:notificationsEnabled(),permission:notificationsSupported()?Notification.permission:'unsupported'});},[]);
  if(!state)return null;
  async function toggle(on:boolean) {
    let permission=state!.permission;
    if(on&&permission==='default'){setPending(true);try {permission=await Notification.requestPermission();} finally {setPending(false);}}
    const enabled=on&&permission==='granted';
    try {localStorage.setItem(notificationKey,enabled?'on':'off');} catch { /* Private mode */ }
    setState({on:enabled,permission});
  }
  const hint=state.permission==='unsupported'?'Not available here: browsers only allow notifications over HTTPS.'
    :state.permission==='denied'?'Blocked for this site. Allow notifications in your browser’s site settings, then switch this on.'
    :'A system notification when an article is ready or fails while redread is in the background. Applies to this browser only.';
  return <label className="checkbox-row"><input type="checkbox" checked={state.on} disabled={pending||state.permission==='unsupported'||state.permission==='denied'} onChange={e=>void toggle(e.target.checked)}/><span>Notify when articles are ready<small>{hint}</small></span></label>;
}
function ApiTestButton({provider,disabled}:{provider:'llm'|'tts';disabled:boolean}) {
  const [pending,setPending]=useState(false);
  const [result,setResult]=useState<{ok:boolean;message:string}|null>(null);
  const [showError,setShowError]=useState(false);
  async function test() {
    setShowError(false);
    setPending(true);
    setResult(null);
    try {
      const {message}=await api<{message:string}>(`settings/${provider}/test`,'POST',{});
      setResult({ok:true,message});
    } catch(e) {
      setResult({ok:false,message:(e as Error).message});
    } finally {
      setPending(false);
    }
  }
  const apiName=`${provider.toUpperCase()} API`;
  const state=pending?'loading':result?result.ok?'passed':'failed':'idle';
  const label=state==='failed'?`Failed: show ${apiName} error details`:state==='passed'?`Passed: test ${apiName} again`:state==='loading'?`Testing ${apiName}…`:`Test ${apiName}`;
  return <div className="api-test">
    <button type="button" className="button secondary api-test-button" data-state={state} aria-label={label} aria-busy={pending}
      aria-haspopup={state==='failed'?'dialog':undefined} title={state==='failed'?'Show error details':state==='passed'?'Test again':undefined}
      disabled={pending||(disabled&&state!=='failed')} onClick={()=>state==='failed'?setShowError(true):void test()}>
      <span data-visible={state==='idle'} aria-hidden="true">Test {apiName}</span>
      <span data-visible={state==='loading'} aria-hidden="true">Testing…</span>
      <span data-visible={state==='passed'} aria-hidden="true"><Check size={14}/> Passed</span>
      <span data-visible={state==='failed'} aria-hidden="true"><AlertCircle size={14}/> Failed</span>
    </button>
    <span role="status" className="api-test-status">
      {pending ? `Testing ${apiName}…` : result ? `${apiName} test ${result.ok?'passed':'failed'}. ${result.message}` : null}
    </span>
    {showError&&state==='failed'&&<Modal title={`${apiName} test failed`} onClose={()=>setShowError(false)}>
      <div className="modal-content">
        <p className="form-error">{result?.message}</p>
        <div className="modal-actions"><button type="button" className="button secondary" disabled={disabled} onClick={test}>Test again</button></div>
      </div>
    </Modal>}
  </div>;
}
// API keys are not autosaved: a stray keystroke would silently replace the stored key.
function ApiKeyField({saved,onCommit}:{saved:boolean;onCommit:(value:string)=>void}) {
  const [draft,setDraft]=useState('');
  const commit=()=>{if(!draft)return;onCommit(draft);setDraft('');};
  return <><div className="voice-field">
    <input type="password" autoComplete="new-password" value={draft} onChange={e=>setDraft(e.target.value)} placeholder={saved?'*****':''}
      onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commit();}else if(e.key==='Escape'&&draft){e.preventDefault();setDraft('');}}}/>
    {draft&&<><button type="button" className="icon-button" title="Save API key" aria-label="Save API key" onClick={commit}><Check size={16}/></button>
      <button type="button" className="icon-button" title="Discard" aria-label="Discard API key change" onClick={()=>setDraft('')}><X size={16}/></button></>}
  </div>{draft&&<small>Not saved yet. Press Enter to save or Escape to discard.</small>}</>;
}
type HeaderRow = {id:number;name:string;value:string|null};
function SettingsForm({initial,onSave}:{initial:PublicSettings;onSave:(s:PublicSettings)=>void}) {
  const [s,setS]=useState(initial);
  const [headerRows,setHeaderRows]=useState<HeaderRow[]>(()=>Object.entries(initial.llmHeaders).map(([name,value],id)=>({id,name,value})));
  const [headerError,setHeaderError]=useState('');
  const [editingHeader,setEditingHeader]=useState(false);
  const [headerRevision,setHeaderRevision]=useState(0);
  const nextHeaderId=useRef(headerRows.length);
  const [voiceRows,setVoiceRows]=useState(()=>Object.entries(initial.languageVoices||{}).map(([language,voice])=>({language,voice})));
  const [pending,setPending]=useState(false);
  const [showSaved,setShowSaved]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);
  const form=useRef<HTMLFormElement>(null);
  const filledHeaders=headerRows.filter(row=>row.name.trim()||row.value!=='');
  const snapshot=JSON.stringify({s,voiceRows,filledHeaders});
  const savedSnapshot=useRef(snapshot);
  const failedSnapshot=useRef('');
  const onSaved=useRef(onSave);
  onSaved.current=onSave;
  const dirty=snapshot!==savedSnapshot.current;
  const sampleRevision=JSON.stringify([s.ttsProvider,s.ttsUrl,s.ttsModel,...(s.ttsProvider==='fish'?[s.fishNormalize,s.fishTemperature]:[])]);
  const samplesDisabled=dirty||pending||!s.ttsModel;
  const field=(key:keyof PublicSettings,value:string|number|boolean)=>setS(prev=>({...prev,[key]:value}));
  // The reader saves its text size directly; adopt it as already saved.
  const savedTextSize=initial.readerTextSize;
  useEffect(()=>{
    setS(prev=>prev.readerTextSize===savedTextSize?prev:{...prev,readerTextSize:savedTextSize});
    const saved=JSON.parse(savedSnapshot.current);
    if(saved.s.readerTextSize!==savedTextSize){saved.s.readerTextSize=savedTextSize;savedSnapshot.current=JSON.stringify(saved);}
  },[savedTextSize]);
  function changeHeaders(update:(rows:HeaderRow[])=>HeaderRow[]) {
    setHeaderRows(update);
    setHeaderRevision(value=>value+1);
    setHeaderError('');
  }

  useEffect(()=>{
    if(dirty){setShowSaved(false);return;}
    if(!showSaved)return;
    const timer=setTimeout(()=>setShowSaved(false),2000);
    return()=>clearTimeout(timer);
  },[dirty,showSaved]);

  useEffect(()=>{
    if(!dirty&&!pending)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);
    return()=>window.removeEventListener('beforeunload',warn);
  },[dirty,pending]);

  useEffect(()=>{
    if(!dirty){setError('');return;}
    if(pending||editingHeader||failedSnapshot.current===snapshot)return;
    setError('');
    const timer=setTimeout(async()=>{
      if(!form.current?.checkValidity()){
        setError('Please check your entries. Your changes have not been saved yet.');
        return;
      }
      let languageVoices:PublicSettings['languageVoices'];
      try {languageVoices=voiceRowsToSettings(voiceRows);}
      catch(e){setError((e as Error).message);return;}
      const rows=headerRows.filter(row=>row.name.trim()||row.value!=='');
      const entries=rows.map(row=>[row.name.trim().toLowerCase(),row.value] as const);
      const llmHeaders=Object.fromEntries(entries);
      try {
        if (entries.some(([name,value])=>!name||value==='')) throw new Error('Enter a name and a value for each header.');
        if (Object.keys(llmHeaders).length!==entries.length) throw new Error('Use each header name only once.');
        const placeholders=Object.fromEntries(Object.keys(s.llmHeaders).map(name=>[name,'saved']));
        normalizeLlmHeaders(llmHeaders,placeholders);
      } catch(e) {setHeaderError((e as Error).message);return;}
      setPending(true);
      try {
        const saved=await api<PublicSettings>('settings','PUT',{...s,languageVoices,llmHeaders});
        failedSnapshot.current='';
        // Keep concurrent edits; replace only values that were just saved.
        const metadata={hasLlmKey:saved.hasLlmKey,hasTtsKey:saved.hasTtsKey,llmHeaders:saved.llmHeaders,envFields:saved.envFields,overriddenFields:saved.overriddenFields};
        const savedRows=rows.map(row=>({...row,value:saved.llmHeaders[row.name.trim().toLowerCase()]}));
        savedSnapshot.current=JSON.stringify({s:{...s,...metadata,llmKey:'',ttsKey:''},voiceRows,filledHeaders:savedRows});
        setS(current=>({...current,...metadata,llmKey:current.llmKey===s.llmKey?'':current.llmKey,ttsKey:current.ttsKey===s.ttsKey?'':current.ttsKey}));
        setHeaderRows(current=>current.map(row=>{
          const submitted=rows.find(item=>item.id===row.id);
          return submitted&&submitted.name===row.name&&submitted.value===row.value ? {...row,value:saved.llmHeaders[row.name.trim().toLowerCase()]} : row;
        }));
        setShowSaved(true);
        onSaved.current(saved);
      } catch(e) {
        failedSnapshot.current=snapshot;
        setError((e as Error).message);
      } finally {setPending(false);}
    },700);
    return()=>clearTimeout(timer);
  },[s,voiceRows,headerRows,snapshot,dirty,pending,editingHeader,retry]);
  return <form ref={form} className="settings-form" onSubmit={e=>e.preventDefault()}><section className="settings-section"><h2>Appearance</h2><label>Color mode<select value={s.theme} onChange={e=>field('theme',e.target.value)}><option value="light">Light</option><option value="dark">Dark</option><option value="auto">Automatic (system)</option></select></label><label>Reader text size<select value={s.readerTextSize} onChange={e=>field('readerTextSize',e.target.value)}><option value="small">Small</option><option value="medium">Medium</option><option value="large">Large</option><option value="xlarge">Extra large</option></select><small>Also adjustable while reading along.</small></label><label>Library images<select value={s.articleImages} onChange={e=>field('articleImages',e.target.value)}><option value="preview">Article preview images</option><option value="generic">Generic artwork</option></select><small>Preview images come from the article's web page. Generic artwork is the colored placeholder design and downloads no images.</small></label><NotificationSetting/></section><div className="settings-grid"><section className="settings-section"><h2>Text preparation</h2><label>LLM base URL<input type="url" required value={s.llmUrl} onChange={e=>field('llmUrl',e.target.value)}/></label><label>Model<input value={s.llmModel} onChange={e=>field('llmModel',e.target.value)} placeholder="Your provider's model ID"/></label><label>API key<ApiKeyField saved={s.hasLlmKey} onCommit={value=>field('llmKey',value)}/></label>
      <details className="settings-llm-headers">
        <summary>Custom LLM headers{Object.keys(s.llmHeaders).length>0?` · ${Object.keys(s.llmHeaders).length}`:''}</summary>
        <p className="muted">Headers save when you leave the fields. Use <code>{'{{session_id}}'}</code> for an automatic session ID.</p>
        {headerRows.map(({id,name,value},index)=><div key={id} className="llm-header-row" onFocus={e=>{if(e.target instanceof HTMLInputElement)setEditingHeader(true);}} onBlur={e=>{if(e.target instanceof HTMLInputElement)setEditingHeader(false);}}>
          <label>Name<input aria-label={`Header ${index+1} name`} spellCheck={false} autoComplete="off" maxLength={80} placeholder="X-Client" readOnly={value===null} value={name} onChange={e=>{const text=e.target.value;changeHeaders(rows=>rows.map(row=>row.id===id?{...row,name:text}:row));}}/></label>
          <label>Value<input aria-label={`Header ${index+1} value`} spellCheck={false} autoComplete="off" maxLength={2048} placeholder={value===null?'•••••• (saved)':'Header value'} value={value??''} onChange={e=>{const text=e.target.value;changeHeaders(rows=>rows.map(row=>row.id===id?{...row,value:text}:row));}}/></label>
          <button type="button" className="icon-button danger" aria-label={`Remove header ${index+1}`} onClick={()=>changeHeaders(rows=>rows.filter(row=>row.id!==id))}><Trash2 size={17}/></button>
        </div>)}
        {headerError&&<p className="form-error" role="alert">{headerError}</p>}
        <button type="button" className="button secondary" disabled={headerRows.length>=16} onClick={()=>{const id=nextHeaderId.current++;changeHeaders(rows=>[...rows,{id,name:'',value:''}]);}}><Plus size={16}/>Add header</button>
      </details>
      <ApiTestButton key={JSON.stringify([s.llmUrl,s.llmModel,s.hasLlmKey,!!s.llmKey,headerRevision])} provider="llm" disabled={dirty||pending}/>
    </section><section className="settings-section"><h2>Speech output</h2><label>TTS provider<select value={s.ttsProvider} onChange={e=>field('ttsProvider',e.target.value)}><option value="openai">OpenAI-compatible</option><option value="fish">Fish Audio</option></select></label><label>{s.ttsProvider==='fish'?'Fish Audio TTS URL':'TTS base URL'}<input type="url" required value={s.ttsUrl} onChange={e=>field('ttsUrl',e.target.value)}/></label><div className="field-pair"><label>Model<input value={s.ttsModel} onChange={e=>field('ttsModel',e.target.value)} placeholder="TTS model ID"/></label><label>{s.ttsProvider==='fish'?'Default voice (optional reference ID)':'Default voice'}<div className="voice-field"><input required={s.ttsProvider!=='fish'} value={s.voice} onChange={e=>field('voice',e.target.value)} placeholder={s.ttsProvider==='fish'?'Default voice':'Voice ID'}/><VoiceSampleButton key={`${sampleRevision}:${s.voice}`} voice={s.voice} name="Default voice" disabled={samplesDisabled} onError={setError}/></div></label></div><label>API key<ApiKeyField saved={s.hasTtsKey} onCommit={value=>field('ttsKey',value)}/></label>{s.ttsProvider==='fish'&&<><label>Temperature (0–1)<input type="number" required min={0} max={1} step="any" value={Number.isFinite(s.fishTemperature)?s.fishTemperature:''} onChange={e=>field('fishTemperature',e.target.value===''?NaN:Number(e.target.value))}/><small>Lower values make speech more consistent. Recommended: 0.4.</small></label><label className="checkbox-row"><input type="checkbox" checked={s.fishNormalize} onChange={e=>field('fishNormalize',e.target.checked)}/><span>Normalize text again in Fish Audio<small>Leave off: redread already prepares numbers and text for speech.</small></span></label></>}
      <ApiTestButton key={JSON.stringify([sampleRevision,s.voice,s.hasTtsKey,!!s.ttsKey])} provider="tts" disabled={dirty||pending}/>
    </section></div><CustomVoices rows={s.customVoices||[]} onChange={customVoices=>setS(prev=>({...prev,customVoices}))} disabled={false} sampleRevision={sampleRevision} samplesDisabled={samplesDisabled} onSampleError={setError}/><LanguageVoices rows={voiceRows} onChange={setVoiceRows} fish={s.ttsProvider==='fish'} disabled={false} sampleRevision={sampleRevision} samplesDisabled={samplesDisabled} onSampleError={setError}/><section className="settings-section"><h2>Concurrent processing</h2><div className="field-pair"><label>Concurrent articles<input type="number" required min={1} max={8} step={1} value={s.articleConcurrency} onChange={e=>field('articleConcurrency',Number(e.target.value))}/></label><label>Concurrent LLM calls<input type="number" required min={1} max={32} step={1} value={s.llmConcurrency} onChange={e=>field('llmConcurrency',Number(e.target.value))}/></label><label>Concurrent TTS calls<input type="number" required min={1} max={32} step={1} value={s.ttsConcurrency} onChange={e=>field('ttsConcurrency',Number(e.target.value))}/></label><label>LLM section length (characters)<input type="number" required min={1000} max={12000} step={1} value={s.llmChunkChars} onChange={e=>field('llmChunkChars',Number(e.target.value))}/></label></div></section><section className="settings-section"><label>System prompt<textarea rows={6} required value={s.prompt} onChange={e=>field('prompt',e.target.value)}/></label></section><section className="settings-section"><h2>Your podcast</h2><div className="field-pair"><label>Feed title<input required value={s.feedTitle} onChange={e=>field('feedTitle',e.target.value)}/></label><label>Accessible app URL<input type="url" value={s.publicUrl} onChange={e=>field('publicUrl',e.target.value)} placeholder="Automatic / server configuration"/></label></div></section><div className="settings-actions"><span className="muted" role="status" style={{minHeight:22}}>{pending?<><LoaderCircle size={14} className="spin"/> Saving…</>:showSaved&&!dirty&&!error?<><Check size={14}/> Saved</>:null}</span></div>{error&&<p className="form-error" role="alert">{error}</p>}{error&&<div className="settings-actions"><button type="button" className="button secondary" onClick={()=>{failedSnapshot.current='';setRetry(value=>value+1);}}>Try again</button></div>}</form>;
}
