'use client';

import type { PlaybackMutation, PlaybackProgress } from '@redread/core/types';

/*
 * Durable playback progress outbox.
 *
 * One IndexedDB entry per server + article + audio version, shared by every
 * player and tab of this browser. A local change is written to IndexedDB first
 * and uploaded afterwards. Writes use the server revision as a compare-and-set
 * base and a mutation ID for idempotent retries. When another device wrote in
 * between, the device whose listening change is more recent wins (last
 * listened wins) – no manual conflict resolution is required.
 */

type Snapshot = Pick<PlaybackProgress,'positionMs'|'completed'>;
export type PlaybackEntry = {
  key:string; serverId:string; articleId:string; audioId:string;
  snapshot:Snapshot;
  /** Time of the listening change that produced the snapshot (epoch ms). */
  changedAt:number;
  /** Last known server revision; -1 while unknown. */
  revision:number;
  generation:number; dirty:boolean; urgent?:boolean;
  pending?:PlaybackMutation & {generation:number};
  blocked?:string; retryAt:number; failures:number; seenAt:number;
};
export type SyncView = {entry?:PlaybackEntry; message:string};

const STORE = 'progress';
const TIMEOUT_MS = 6000;
const SYNC_DELAY_MS = 10000;
const STALE_MS = 90*24*60*60*1000;
const listeners = new Map<string,Set<(view:SyncView)=>void>>();
const messages = new Map<string,string>();
const running = new Map<string,Promise<void>>();
let database:Promise<IDBDatabase> | undefined;
let started = false;

function uuid() {
  // crypto.randomUUID is unavailable on HTTP Tailnet origins.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]&15)|64; bytes[8] = (bytes[8]&63)|128;
  const hex = Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
const entryKey = (serverId:string,articleId:string,audioId:string)=>`${serverId}:${articleId}:${audioId}`;

type LegacyEntry = Omit<PlaybackEntry,'seenAt'|'urgent'> & {conflict?:unknown};
function db() {
  return database ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const request = indexedDB.open('redread-playback',2);
    request.onupgradeneeded = ()=>{
      const target = request.result.createObjectStore(STORE,{keyPath:'key'});
      if(!request.result.objectStoreNames.contains('positions'))return;
      // Version 1 kept one entry per player instance. Merge them into one
      // entry per audio version, preferring unsynced and most recent changes.
      const legacy = request.transaction!.objectStore('positions');
      const merged = new Map<string,PlaybackEntry>();
      const cursor = legacy.openCursor();
      cursor.onsuccess = ()=>{
        const item = cursor.result;
        if(item) {
          const old = item.value as LegacyEntry;
          const key = entryKey(old.serverId,old.articleId,old.audioId);
          const next:PlaybackEntry = {
            key,serverId:old.serverId,articleId:old.articleId,audioId:old.audioId,snapshot:old.snapshot,
            changedAt:old.changedAt||0,revision:old.revision,generation:old.generation,dirty:old.dirty,
            pending:old.pending,retryAt:0,failures:0,seenAt:Date.now(),
          };
          const previous = merged.get(key);
          if(!previous || (next.dirty&&!previous.dirty) || (next.dirty===previous.dirty&&next.changedAt>previous.changedAt))merged.set(key,next);
          item.continue();
          return;
        }
        merged.forEach(entry=>target.put(entry));
        request.result.deleteObjectStore('positions');
      };
    };
    request.onsuccess = ()=>{
      const value = request.result;
      // Another tab upgrading the schema must not be blocked by this one.
      value.onversionchange = ()=>{ value.close(); database = undefined; };
      resolve(value);
    };
    request.onerror = ()=>{ database = undefined; reject(request.error); };
  });
}
async function allEntries() {
  const database = await db();
  return new Promise<PlaybackEntry[]>((resolve,reject)=>{
    const request = database.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = ()=>resolve(request.result);
    request.onerror = ()=>reject(request.error);
  });
}
// Every read/modify/write is one transaction, so tabs never lose each other's updates.
async function change(key:string, update:(entry:PlaybackEntry|undefined)=>PlaybackEntry|undefined|null) {
  const database = await db();
  return new Promise<PlaybackEntry|undefined>((resolve,reject)=>{
    const tx = database.transaction(STORE,'readwrite');
    const store = tx.objectStore(STORE);
    let result:PlaybackEntry|undefined;
    const request = store.get(key);
    request.onsuccess = ()=>{
      try {
        const next = update(request.result);
        if(next===null) store.delete(key);
        else if(next && next!==request.result) store.put(next);
        result = next ?? undefined;
      } catch { tx.abort(); }
    };
    tx.oncomplete = ()=>resolve(result);
    tx.onabort = tx.onerror = ()=>reject(tx.error || new Error('Playback could not be saved locally.'));
  });
}
const read = (key:string)=>change(key,entry=>entry);

function status(entry:PlaybackEntry) {
  if(entry.blocked)return entry.blocked;
  const message = messages.get(entry.key);
  if(message)return message;
  if(entry.dirty)return 'Nur lokal gespeichert · Sync ausstehend';
  if(entry.revision<0)return 'Hörposition noch nicht abgeglichen';
  return 'Synchronisiert';
}
function publish(entry:PlaybackEntry|undefined,message?:string) {
  if(!entry)return;
  if(message!==undefined)messages.set(entry.key,message);
  listeners.get(entry.key)?.forEach(listener=>listener({entry,message:status(entry)}));
}

class SyncError extends Error {
  constructor(readonly status:number, message:string, readonly current?:PlaybackProgress) { super(message); }
}
async function request<T>(path:string,init?:RequestInit):Promise<T> {
  const response = await fetch(path,{...init,cache:'no-store',signal:AbortSignal.timeout(TIMEOUT_MS)});
  let data:{error?:string;current?:PlaybackProgress} & T;
  // Proxies and restarts can answer with HTML; that is a temporary failure.
  try { data = await response.json(); }
  catch { throw new SyncError(response.ok?502:response.status>=500?response.status:503,'Ungültige Serverantwort'); }
  if(!response.ok)throw new SyncError(response.status,data.error || 'Sync fehlgeschlagen.',data.current);
  return data;
}
function endpoint(entry:PlaybackEntry) {
  return `/api/articles/${entry.articleId}/playback?version=${encodeURIComponent(entry.audioId)}`;
}
function validate(entry:PlaybackEntry,value:PlaybackProgress|undefined):PlaybackProgress {
  if(!value||value.articleId!==entry.articleId||value.audioId!==entry.audioId||!Number.isSafeInteger(value.positionMs)||value.positionMs<0||!Number.isSafeInteger(value.revision)||value.revision<0||typeof value.completed!=='boolean'||typeof value.mutationId!=='string') {
    throw new SyncError(502,'Ungültige Sync-Antwort · Position lokal gespeichert');
  }
  return {...value,changedAt:Number.isSafeInteger(value.changedAt)?value.changedAt:0};
}
const fetchRemote = async (entry:PlaybackEntry)=>validate(entry,await request<PlaybackProgress>(endpoint(entry)));

/** The server accepted our pending mutation (directly, as a replayed receipt, or seen in a 409). */
function acknowledged(current:PlaybackEntry,ack:PlaybackProgress):PlaybackEntry {
  const dirty = current.generation!==current.pending!.generation;
  return {
    ...current,revision:ack.revision,pending:undefined,dirty,failures:0,
    // The server may clamp the position to its own duration estimate.
    snapshot:dirty?current.snapshot:{positionMs:ack.positionMs,completed:ack.completed},
    retryAt:dirty?(current.urgent?0:Date.now()+SYNC_DELAY_MS):0,urgent:dirty&&current.urgent,
  };
}
type Outcome = {adopted:boolean};
/** Merge a definitive server state into the local entry: last listened wins. */
function merge(current:PlaybackEntry,remote:PlaybackProgress,outcome:Outcome):PlaybackEntry {
  if(current.pending && remote.mutationId===current.pending.mutationId)return acknowledged(current,remote);
  if(current.dirty && (remote.revision===current.revision || current.changedAt>=remote.changedAt)) {
    // Our unsynced listening is newer: rebase it on the current revision.
    return {...current,revision:remote.revision,pending:undefined,retryAt:0};
  }
  const moved = current.snapshot.positionMs!==remote.positionMs||current.snapshot.completed!==remote.completed;
  outcome.adopted ||= moved && current.revision>=0 && remote.revision!==current.revision;
  return {
    ...current,snapshot:{positionMs:remote.positionMs,completed:remote.completed},changedAt:remote.changedAt,
    revision:remote.revision,dirty:false,urgent:false,pending:undefined,failures:0,retryAt:0,
    generation:moved?current.generation+1:current.generation,
  };
}
function apply(key:string,remote:PlaybackProgress,outcome:Outcome) {
  return change(key,current=>current&&!current.blocked?merge(current,remote,outcome):current);
}
function retryable(error:unknown) {
  return !(error instanceof SyncError) || error.status>=500 || [408,425,429].includes(error.status);
}

async function performSync(key:string,readRemote:boolean) {
  let entry = await read(key);
  if(!entry || entry.blocked)return;
  if(!readRemote && (!entry.dirty || entry.retryAt>Date.now()))return;
  const outcome:Outcome = {adopted:false};
  try {
    // A few rounds: learn the revision, resolve a concurrent write, then
    // flush a snapshot that changed while the previous request was in flight.
    // Starting playback always attempts an upload, even during backoff.
    for(let round=0;round<4 && entry?.dirty && ((readRemote&&round===0) || entry.retryAt<=Date.now());round++) {
      if(entry.revision<0 && !entry.pending) { entry = await apply(key,await fetchRemote(entry),outcome); continue; }
      entry = await change(key,current=>{
        if(!current || current.blocked || !current.dirty || current.revision<0 || current.pending)return current;
        return {...current,urgent:false,pending:{
          ...current.snapshot,changedAt:current.changedAt,baseRevision:current.revision,mutationId:uuid(),generation:current.generation,
        }};
      });
      if(!entry?.pending || entry.blocked)break;
      const sent = entry;
      const {generation:_generation,...body} = sent.pending!;
      try {
        const ack = validate(sent,await request<PlaybackProgress>(endpoint(sent),{
          method:'PUT',headers:{'Content-Type':'application/json','X-Redread-Server':sent.serverId},body:JSON.stringify(body),keepalive:true,
        }));
        if(ack.mutationId!==body.mutationId)throw new SyncError(502,'Ungültige Sync-Bestätigung · Position lokal gespeichert');
        entry = await change(key,current=>current?.pending?.mutationId===body.mutationId?acknowledged(current,ack):current);
      } catch(error) {
        // 409 is definitive: another device wrote first. Merge and continue.
        if(!(error instanceof SyncError && error.status===409 && error.current))throw error;
        entry = await apply(key,validate(sent,error.current),outcome);
      }
    }
    if(readRemote && entry && !entry.dirty && !entry.blocked)entry = await apply(key,await fetchRemote(entry),outcome);
    publish(entry,outcome.adopted?'Neuere Position von anderem Gerät übernommen':'');
  } catch(error) {
    entry = await change(key,current=>{
      if(!current)return current;
      if(!retryable(error)) {
        const blocked = error instanceof SyncError && error.status===404 ? 'Audiofassung nicht mehr verfügbar'
          : error instanceof SyncError && error.status===412 ? 'Server wurde neu eingerichtet · Seite neu laden'
          : `Sync abgelehnt: ${error instanceof Error?error.message:'unbekannter Fehler'}`;
        return {...current,blocked,pending:undefined};
      }
      const failures = current.failures+1;
      return {...current,failures,retryAt:Date.now()+Math.min(60000,2000*2**Math.min(failures-1,5))};
    });
    publish(entry,entry?.blocked?'':entry?.dirty?'Server nicht erreichbar · Position lokal gespeichert':'Server nicht erreichbar · lokale Position verwendet');
  }
}
async function sync(key:string,readRemote=false,urgent=false):Promise<void> {
  const active = running.get(key);
  if(active) { await active; if(readRemote||urgent)return sync(key,readRemote,urgent); return; }
  const job = performSync(key,readRemote).catch(()=>{ /* Local storage failed; reported by callers. */ });
  running.set(key,job);
  try { await job; } finally { if(running.get(key)===job)running.delete(key); }
}
async function flushPending() {
  try {
    const now = Date.now();
    for(const entry of await allEntries()) {
      if(!entry.dirty && !entry.pending && now-entry.seenAt>STALE_MS) { void change(entry.key,current=>current&&!current.dirty&&!current.pending&&now-current.seenAt>STALE_MS?null:current); continue; }
      if(entry.dirty&&!entry.blocked&&entry.retryAt<=now)void sync(entry.key);
    }
  } catch { /* The player reports unavailable local storage; never upload without it. */ }
}
export function startPlaybackSync() {
  if(started)return;
  started = true;
  void flushPending();
  window.setInterval(()=>void flushPending(),3000);
  window.addEventListener('online',()=>{
    // Connectivity is back: retry immediately instead of waiting for backoff.
    void allEntries().then(entries=>Promise.all(entries.filter(entry=>entry.dirty&&!entry.blocked).map(entry=>
      change(entry.key,current=>current&&{...current,retryAt:0})))).then(flushPending,()=>{});
  });
}

export class PlaybackSync {
  private constructor(readonly key:string) {}
  static async open(articleId:string,audioId:string) {
    startPlaybackSync();
    let serverId = '';
    try { serverId = localStorage.getItem('redread-playback-server') || ''; } catch { /* Private mode */ }
    try {
      const health = await request<{serverId:string}>('/api/health');
      if(!health.serverId)throw new SyncError(400,'Server für Fortschrittssync aktualisieren.');
      serverId = health.serverId;
      try { localStorage.setItem('redread-playback-server',serverId); } catch { /* Private mode */ }
    } catch(error) { if(!serverId || (error instanceof SyncError && !retryable(error)))throw error; }
    const key = entryKey(serverId,articleId,audioId);
    // Opening an episode is an explicit retry: lift blocks from earlier sessions.
    await change(key,entry=>entry ? {...entry,blocked:undefined,failures:0,retryAt:0,seenAt:Date.now()} : {
      key,serverId,articleId,audioId,snapshot:{positionMs:0,completed:false},changedAt:0,
      revision:-1,generation:0,dirty:false,retryAt:0,failures:0,seenAt:Date.now(),
    });
    return new PlaybackSync(key);
  }
  subscribe(listener:(view:SyncView)=>void) {
    let set = listeners.get(this.key);
    if(!set)listeners.set(this.key,set=new Set());
    set.add(listener);
    void read(this.key).then(entry=>{ if(entry&&set.has(listener))listener({entry,message:status(entry)}); }).catch(()=>{});
    return ()=>{set.delete(listener);if(!set.size)listeners.delete(this.key);};
  }
  /** Upload local changes, then read the server state. Falls back to the local snapshot offline. */
  async prepare() {
    await sync(this.key,true,true);
    const entry = await read(this.key);
    return entry?.snapshot;
  }
  /** Upload pending local changes now, without recording a new position. */
  async flush() {
    const entry = await change(this.key,current=>current&&current.dirty&&current.retryAt>0?{...current,retryAt:0,urgent:true}:current);
    if(entry?.dirty)await sync(this.key,false,true);
  }
  async checkpoint(positionMs:number,completed:boolean,force=false) {
    if(!Number.isFinite(positionMs))return;
    const snapshot = {positionMs:Math.max(0,Math.round(positionMs)),completed};
    const entry = await change(this.key,current=>{
      if(!current)return current;
      if(current.snapshot.positionMs===snapshot.positionMs&&current.snapshot.completed===snapshot.completed) {
        return force&&current.dirty&&current.retryAt>0?{...current,retryAt:0,urgent:true}:current;
      }
      return {
        ...current,snapshot,dirty:true,generation:current.generation+1,changedAt:Date.now(),urgent:force||current.urgent,
        retryAt:force?0:current.dirty?current.retryAt:Date.now()+SYNC_DELAY_MS,
      };
    });
    publish(entry);
    if(force)await sync(this.key,false,true);
  }
}
