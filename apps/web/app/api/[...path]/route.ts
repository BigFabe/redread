import { z } from 'zod';
import { createReadStream, existsSync, statSync, openSync, fstatSync, closeSync } from 'node:fs';
import { Readable } from 'node:stream';
import { addArticle, listArticles, getArticle, publicSettings, settings, saveSettings, resetSettings, queueArticle, cancelArticle, patchArticle, deleteArticle, articleDir } from '@redread/core/db';
import { articleImageModes, busy, readerTextSizes } from '@redread/core/types';
import { reprocessArticle, listAudioVersions, audioAsset, serverId, getPlayback, savePlayback } from '@redread/core/db';
import { languageVoices } from '@redread/core/language';
import { customVoices } from '@redread/core/voices';
import { createVoiceSample, listVoiceSamples, voiceSampleFile } from '@redread/core/voice-samples';
import { prepareText, speech } from '@redread/core/pipeline';
import { normalizeLlmHeaders, parseLlmHeaders } from '@redread/core/llm-headers';
import { extractArticle } from '@redread/core/extract';
import { readAlong } from '@redread/core/read-along';
import { thumbnailFile } from '@redread/core/thumbnail';
import { extensionOrigin, extensionImport } from '@redread/core/extension-access';
import { readLiveAudio, readLiveScript, streamableMp3 } from '@redread/core/live-audio';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Article } from '@redread/core/types';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => Response.json(data, {status,headers:{'Cache-Control':'no-store'}});
const httpUrl = z.string().url().refine(s => { try { const u = new URL(s); return ['http:','https:'].includes(u.protocol) && !u.username && !u.password; } catch { return false; } }, 'An HTTP(S) URL without credentials is required.');
const settingsSchema = z.object({
  theme: z.enum(['light','dark','auto']).optional(),
  readerTextSize: z.enum(readerTextSizes).optional(),
  articleImages: z.enum(articleImageModes).optional(),
  ttsProvider: z.enum(['openai','fish']).default('openai'),
  llmUrl: httpUrl, ttsUrl: httpUrl, llmModel: z.string().trim().max(200), ttsModel: z.string().trim().max(200),
  llmKey: z.string().max(2000).optional(), ttsKey: z.string().max(2000).optional(),
  llmHeaders: z.union([z.record(z.string(),z.string().nullable()),z.string().trim().max(16000)]).optional(),
  clearLlmKey: z.boolean().optional(), clearTtsKey: z.boolean().optional(),
  fishNormalize: z.boolean().optional(), fishTemperature: z.number().min(0).max(1).optional(),
  prompt: z.string().trim().min(1).max(20000), voice:z.string().trim().max(200),
  languageVoices: z.record(z.string(),z.string()).optional(),
  customVoices: z.array(z.object({name:z.string(),voice:z.string()})).max(100).optional(),
  publicUrl: z.union([httpUrl,z.literal('')]), feedTitle:z.string().trim().min(1).max(200),
  articleConcurrency: z.number().int().min(1).max(8),
  llmConcurrency: z.number().int().min(1).max(32),
  ttsConcurrency: z.number().int().min(1).max(32),
  llmChunkChars: z.number().int().min(1000).max(12000),
});
const generating = (article: Pick<Article,'status'>) => article.status === 'preparing' || article.status === 'speaking';
const liveAudio = (article: Pick<Article,'id'|'status'>) => generating(article) && !!readLiveAudio(articleDir(article.id))?.files.length;
/**
 * The unfinished episode as one continuous MP3: finished TTS chunks in order,
 * waiting for the next one until the worker marks the list complete. Seeking
 * is not possible; clients switch to the final MP3 once it exists.
 */
function liveStream(id: string, signal: AbortSignal) {
  const dir = articleDir(id);
  let next = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (!signal.aborted) {
          const live = readLiveAudio(dir);
          if (live && next < live.files.length) { controller.enqueue(streamableMp3(await readFile(join(dir, live.files[next++])))); return; }
          const article = getArticle(id);
          if (!live || live.complete || !article || !(generating(article) || article.status === 'ready')) break;
          await delay(400, undefined, {signal});
        }
      } catch { /* Aborted, or the chunks were archived: end the stream. */ }
      controller.close();
    },
  });
}
type Context = {params: Promise<{path: string[]}>};
async function handleRequest(req: Request, context: Context) {
  try {
    const {path} = await context.params;
    const [resource,id,action] = path;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.get('origin');
      const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
      let sameOrigin=!origin;
      if(origin){try{const url=new URL(origin);sameOrigin=['http:','https:'].includes(url.protocol)&&url.host===host;}catch{sameOrigin=false;}}
      if (!extensionImport(req,path) && (!sameOrigin || req.headers.get('sec-fetch-site') === 'cross-site')) return json({error:'Cross-origin requests are not allowed.'},403);
      if (resource === 'import-pdf' && path.length === 1 && req.method === 'POST') {
        if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/pdf') return json({error:'A PDF file is required.'},415);
        const {extractPdfText} = await import('../../pdf-import');
        return json({text:await extractPdfText(req)});
      }
      if (!req.headers.get('content-type')?.includes('application/json')) return json({error:'JSON is required.'},415);
    }
    if (resource === 'health' && req.method === 'GET') {
      const s=settings();return json({app:'redread',version:'0.1',serverId,ready:!!s.llmModel&&!!s.ttsModel});
    }
    if (resource === 'voices' && req.method === 'GET') return json(settings().customVoices);
    if (resource === 'voice-samples' && !action) {
      if (!id && req.method === 'GET') return json(listVoiceSamples(settings()));
      if (!id && req.method === 'POST') {
        const {voice} = z.object({voice:z.string().trim().max(200)}).parse(await req.json());
        return json({id:await createVoiceSample(settings(), voice)});
      }
      if (id && (req.method === 'GET' || req.method === 'HEAD')) {
        const file = voiceSampleFile(id);
        if (!existsSync(file)) return json({error:'Create a sample for this voice first.'},404);
        return new Response(req.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file)) as ReadableStream, {headers:{'Content-Type':'audio/mpeg','Content-Length':String(statSync(file).size),'Cache-Control':'private, max-age=31536000, immutable'}});
      }
    }
    if (resource === 'settings' && action === 'test' && path.length === 3 && req.method === 'POST' && (id === 'llm' || id === 'tts')) {
      const s = settings();
      if (!(id === 'llm' ? s.llmModel : s.ttsModel)?.trim()) return json({error:`Enter a ${id.toUpperCase()} model before testing.`},400);
      const timeout = AbortSignal.timeout(30000);
      const signal = AbortSignal.any([req.signal, timeout]);
      try {
        if (id === 'llm') {
          await prepareText({...s,prompt:'Reply with the word OK.'}, 'This is a Redread API test.', signal);
          return json({message:'The model returned text.'});
        }
        const response = await speech(s, 'This is a Redread audio test.', signal);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const mp3 = bytes.length >= 4 && ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0));
        if (!mp3) return json({error:'The TTS provider did not return MP3 audio. Check the provider, URL, and model.'},502);
        return json({message:'The provider returned audio.'});
      } catch (error) {
        if (timeout.aborted) return json({error:'The provider did not respond within 30 seconds.'},504);
        if (error instanceof SyntaxError) return json({error:'The provider returned invalid JSON. Check the LLM base URL.'},502);
        if (error instanceof TypeError) return json({error:'The provider request failed. Check the URL and make sure the server can reach it.'},502);
        return json({error:error instanceof Error ? error.message : 'The provider test failed.'},502);
      }
    }
    if (resource === 'settings' && req.method === 'GET') return json(publicSettings());
    // Reading preferences change from the reader itself, without resubmitting every setting.
    // POST serves clients without PATCH support (Android's HttpURLConnection).
    if (resource === 'settings' && path.length === 1 && (req.method === 'PATCH' || req.method === 'POST')) {
      const input = z.object({readerTextSize:z.enum(readerTextSizes)}).strict().parse(await req.json());
      saveSettings({...settings(),...input});
      return json(publicSettings());
    }
    if (resource === 'settings' && req.method === 'DELETE') { resetSettings(); return json(publicSettings()); }
    if (resource === 'settings' && req.method === 'PUT') {
      const input = settingsSchema.parse(await req.json()); const current = settings();
      const {clearLlmKey,clearTtsKey,llmHeaders,...values} = input;
      values.languageVoices=languageVoices(input.languageVoices ?? current.languageVoices);
      values.customVoices=customVoices(input.customVoices ?? current.customVoices);
      const headers = typeof llmHeaders === 'string' ? (llmHeaders ? parseLlmHeaders(llmHeaders) : current.llmHeaders)
        : llmHeaders === undefined ? current.llmHeaders : normalizeLlmHeaders(llmHeaders,current.llmHeaders);
      saveSettings({...current,...values,llmHeaders:headers,llmKey:clearLlmKey ? '' : input.llmKey || current.llmKey, ttsKey:clearTtsKey ? '' : input.ttsKey || current.ttsKey});
      return json(publicSettings());
    }
    if (resource !== 'articles') return json({error:'Not found.'},404);
    if (!id && req.method === 'GET') return json(listArticles().map(({original,script,recipe,imageUrl,...a}) => ({...a,liveAudio:liveAudio(a),excerpt:script.replace(/^#+\s*/gm,'').replace(/\s*\[break\]/g,'').replace(/\s+/g,' ').trim().slice(0,220),wordCount:original.split(/\s+/).length,hasScript:!!script})));
    if (!id && req.method === 'POST') {
      const input = z.object({url:z.union([httpUrl,z.literal('')]).optional(), title:z.string().trim().max(300).optional(),text:z.string().trim().max(200000).optional(),source:z.literal('PDF').optional(),process:z.boolean().optional(),voice:z.string().trim().max(200).optional()}).parse(await req.json());
      if (!input.text && !input.url) return json({error:'Please provide a URL or paste article text.'},400);
      const data = input.text
        ? {title:input.title || input.text.split('\n')[0].slice(0,100), original:input.text, url:input.url || '',source:input.url ? new URL(input.url).hostname : input.source || 'Custom text'}
        : await extractArticle(input.url!);
      const a = addArticle({...data,title:input.title || data.title});
      if(input.voice)patchArticle(a.id,{voice:input.voice});
      if (input.process && settings().llmModel && settings().ttsModel) queueArticle(a.id);
      return json(getArticle(a.id),201);
    }
    const article = getArticle(id);
    if (!article) return json({error:'Article not found.'},404);
    if (action === 'versions' && req.method === 'GET') return json(listAudioVersions(id));
    if (action === 'read-along' && path.length === 3 && req.method === 'GET') {
      const audioId = z.string().uuid().parse(new URL(req.url).searchParams.get('version'));
      const timing = await readAlong(id,audioId);
      return timing ? Response.json(timing,{headers:{'Cache-Control':'private, max-age=31536000, immutable'}}) : json({error:'No read-along text is available for this audio.'},404);
    }
    if (action === 'playback' && path.length === 3 && (req.method === 'GET' || req.method === 'PUT')) {
      const audioId = z.string().uuid().parse(new URL(req.url).searchParams.get('version'));
      if (!audioAsset(id,audioId)) return json({error:'Audio is not available.'},404);
      if (req.method === 'GET') return json({...getPlayback(id,audioId),serverId});
      if (req.headers.get('x-redread-server') !== serverId) return json({error:'The server identity changed. Reconnect before syncing.'},412);
      const input = z.object({
        positionMs:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),completed:z.boolean(),
        baseRevision:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),mutationId:z.string().uuid(),
        changedAt:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      }).strict().parse(await req.json());
      let result;
      // Database contention (e.g. SQLITE_BUSY while the worker writes) is
      // temporary. Report it as such so clients retry instead of giving up.
      try { result = savePlayback(id,audioId,input); }
      catch(error) { return json({error:error instanceof Error?error.message:'Playback could not be saved.'},503); }
      return result.conflict ? json({error:'Playback changed on another device.',current:{...result.current,serverId}},409) : json({...result.current,serverId});
    }
    // The .jpg alias is for podcast apps that check the artwork file extension.
    if ((action === 'thumbnail' || action === 'thumbnail.jpg') && path.length === 3 && (req.method === 'GET' || req.method === 'HEAD')) {
      const file = thumbnailFile(id);
      if (article.thumbnail !== 'ready' || !existsSync(file)) return json({error:'No thumbnail is available.'},404);
      const headers = {'Content-Type':'image/jpeg','Content-Length':String(statSync(file).size),'Cache-Control':'private, max-age=86400'};
      return new Response(req.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file)) as ReadableStream,{headers});
    }
    if (action === 'live' && path.length === 3 && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!liveAudio(article)) return json({error:'No audio is available yet.'},404);
      const headers = {'Content-Type':'audio/mpeg','Cache-Control':'no-store'};
      return new Response(req.method === 'HEAD' ? null : liveStream(id,req.signal),{headers});
    }
    if (action === 'audio' && (req.method === 'GET' || req.method === 'HEAD')) {
      const versionId = new URL(req.url).searchParams.get('version');
      const asset = audioAsset(id,versionId ?? article.audioId);
      if (!asset) return json({error:'Audio is not available.'},404);
      // Open before yielding: regeneration can rename the current pathname,
      // but an already opened descriptor still addresses this exact MP3.
      const fd = openSync(asset.file,'r');
      let streaming = false;
      try {
        const size = fstatSync(fd).size;
        const headers: Record<string,string> = {'Content-Type':'audio/mpeg','Accept-Ranges':'bytes','Cache-Control':'private, no-cache','Content-Disposition':`inline; filename="redread-${id}.mp3"`};
        let start=0,end=size-1; const range=req.headers.get('range');
        if (range) {
          const match=/^bytes=(\d*)-(\d*)$/.exec(range);
          if (!match || (!match[1] && !match[2])) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
          if (!match[1]) start=Math.max(0,size-Number(match[2]));
          else {start=Number(match[1]); if(match[2]) end=Math.min(Number(match[2]),size-1);}
          if(start>end || start>=size) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
          headers['Content-Range']=`bytes ${start}-${end}/${size}`;
        }
        headers['Content-Length']=String(end-start+1);
        if(req.method==='HEAD')return new Response(null,{status:range?206:200,headers});
        const stream = createReadStream(asset.file,{fd,start,end,autoClose:true});
        const response = new Response(Readable.toWeb(stream) as ReadableStream,{status:range?206:200,headers});
        streaming = true;
        return response;
      } finally { if(!streaming)closeSync(fd); }
    }
    if (action === 'cancel' && req.method === 'POST') return json(cancelArticle(id));
    if ((action === 'process'||action === 'reprocess') && req.method === 'POST') {
      const body=await req.text();
      const {voice,mode}=z.object({voice:z.string().trim().max(200).optional(),mode:z.enum(['audio','all']).default('all')}).parse(body?JSON.parse(body):{});
      return json(action==='process'?queueArticle(id,voice):reprocessArticle(id,voice,mode));
    }
    if (!action && req.method === 'GET') return json({...article,liveAudio:liveAudio(article),...(generating(article)&&!article.script?{liveScript:readLiveScript(articleDir(id))}:{})});
    if (!action && req.method === 'PATCH') {
      const patch=z.object({title:z.string().trim().min(1).max(500).optional(),script:z.string().trim().min(1).max(250000).optional()}).refine(value=>value.title!==undefined||value.script!==undefined,{message:'Provide a title or listening version.'}).parse(await req.json());
      if (patch.script!==undefined && (busy(article.status) || article.status === 'ready')) return json({error:'Only drafts and failed articles can be edited.'},409);
      return json(patchArticle(id,patch));
    }
    if (!action && req.method === 'DELETE') { deleteArticle(id); return json({ok:true}); }
    return json({error:'Not found.'},404);
  } catch(error) {
    if (error instanceof z.ZodError) return json({error:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join(' · ')},400);
    return json({error: error instanceof Error ? error.message : 'The request failed.'},400);
  }
}
async function handle(req:Request,context:Context) {
  const response=await handleRequest(req,context);
  if(extensionImport(req,(await context.params).path)){
    response.headers.set('Access-Control-Allow-Origin',extensionOrigin(req)!);
    response.headers.set('Vary','Origin');
  }
  return response;
}
export async function OPTIONS(req:Request,context:Context) {
  const {path}=await context.params;const origin=extensionOrigin(req);
  const headers=(req.headers.get('access-control-request-headers')||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
  if(!origin||path.length!==1||path[0]!=='articles'||req.headers.get('access-control-request-method')!=='POST'||headers.some(h=>!['content-type','x-redread-extension'].includes(h)))return json({error:'Cross-origin requests are not allowed.'},403);
  return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type, X-Redread-Extension','Vary':'Origin'}});
}
export {handle as GET,handle as HEAD,handle as POST,handle as PUT,handle as PATCH,handle as DELETE};
