import {ext,hostPermission,serverUrl,normalizeServerUrl,submissionKey,MIN_SELECTION,type Capture,type Mode,type Submission} from './shared';
const pending=new Map<number,Promise<Submission>>();

async function request(base:string,path:string,body?:object) {
  if(!await ext.permissions.contains({origins:[hostPermission(base)]}))throw new Error('Server permission is missing. Please save the server address again in Settings.');
  let response:Response;
  try {
    response=await fetch(`${base}${path}`,{method:body?'POST':'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(25000),headers:body?{'Content-Type':'application/json','X-Redread-Extension':'1'}:{},body:body?JSON.stringify(body):undefined});
  }catch{throw new Error('The server is unreachable or timed out. Check your network or VPN connection and the server address. Before sending again, check your library.');}
  let data;
  try{data=await response.json();}catch{throw new Error(`No redread response (HTTP ${response.status}). Check the server address.`);}
  if(!response.ok)throw new Error(typeof data.error==='string'?data.error:`Server error: HTTP ${response.status}`);
  return data;
}
export async function checkConnection(address?:string) {
  const base=address===undefined?await serverUrl():normalizeServerUrl(address);
  const data=await request(base,'/api/health');
  if(data.app!=='redread')throw new Error('No redread server is responding at this address.');
  return {ready:!!data.ready};
}
export function submitTab(tabId:number,voice?:string,mode:Mode='auto',fallback=''):Promise<Submission> {
  const existing=pending.get(tabId);if(existing)return existing;
  badge(tabId,'sending',mode==='selection'?'Sending selected text…':'Reading and sending article…');
  const job=(async()=>saveTab(tabId,voice??await storedVoice(),mode,fallback))()
    .then(result=>{badge(tabId,result.state,result.message);return result;},error=>{badge(tabId,'error',error instanceof Error?error.message:'The article could not be sent.');throw error;})
    .finally(()=>pending.delete(tabId));
  pending.set(tabId,job);return job;
}
async function storedVoice() {
  const {voice}=await ext.storage.local.get('voice');return typeof voice==='string'?voice:'';
}
async function capturePage(tabId:number):Promise<Capture> {
  let results:chrome.scripting.InjectionResult<Capture | {error:string}>[];
  try{results=await ext.scripting.executeScript({target:{tabId},files:['capture.js']});}
  catch{throw new Error('This page cannot be read. Select the text and send the selection via the context menu, or paste it into the web app.');}
  const page=results[0]?.result;
  if(!page||!('selection' in page))throw new Error(page?.error||'This page cannot be read.');
  return page;
}
async function saveTab(tabId:number,voice:string,mode:Mode,fallback:string):Promise<Submission> {
  const base=await serverUrl();
  const tab=await ext.tabs.get(tabId);
  const web=!!tab.url&&/^https?:\/\//.test(tab.url);
  // Browser PDF viewers and similar pages cannot be scripted, but the context
  // menu still provides their selected text.
  if(!web&&!fallback)throw new Error('Please open a regular article page. Browser pages and add-on stores cannot be read. For PDFs, select the text and use the context menu.');
  const key=submissionKey(tabId);
  const previous=(await ext.storage.local.get(key))[key] as Submission|undefined;
  const submission:Submission={url:tab.url||'',title:tab.title||'Article',state:'sending',message:mode==='selection'?'Sending selected text…':'Reading and sending article…',serverUrl:base,updatedAt:Date.now()};
  const save=async(value=submission)=>{
    // Do not restore a submission after the user disconnected in the popup.
    if((await ext.storage.local.get('serverUrl')).serverUrl!==base)return;
    value.updatedAt=Date.now();await ext.storage.local.set({[key]:value});
  };
  await save();
  try{
    let page:Capture|undefined;
    if(web){
      try{page=await capturePage(tabId);}
      catch(error){if(!fallback)throw error;}
    }
    // Structured selection keeps paragraphs; the menu's plain text is the fallback.
    const selected=page?.selection||fallback.trim();
    let text:string;
    if(mode==='selection'||(mode==='auto'&&selected.length>=MIN_SELECTION)){
      if(!selected)throw new Error('No text is selected. Select the article text and try again.');
      text=selected;submission.source='selection';
    }else{
      if(!page?.text)throw new Error(page?.error||'No readable article was found. Select the article text and send the selection via the context menu.');
      text=page.text;submission.source='article';
      if(previous?.state==='saved'&&previous.source!=='selection'&&previous.url===tab.url&&previous.serverUrl===base){await save(previous);return previous;}
    }
    if(text.length>200000)throw new Error('The text is too long (maximum 200,000 characters). Please select a shorter section.');
    // Do not accidentally submit a different page if the user navigated during extraction.
    const current=await ext.tabs.get(tabId);
    if(current.url!==tab.url)throw new Error('The page has changed. Please send it again.');
    const title=(page?.title||tab.title||'Article').slice(0,300);
    const saved=await request(base,'/api/articles',{title,url:web?page?.url??'':'',text,process:true,voice});
    if(typeof saved.id!=='string'||!/^[a-f0-9-]{36}$/.test(saved.id))throw new Error('Invalid server response. Check your library before sending again.');
    submission.state='saved';submission.title=title;submission.articleId=saved.id;
    const what=submission.source==='selection'?'Selected text':'Article';
    submission.message=saved.status==='draft'?`${what} saved as a draft. Connect an LLM and a TTS model in the web app to create audio.`:`${what} saved. Audio processing will continue on your server.`;
    await save();return submission;
  }catch(error){
    submission.state='error';submission.message=error instanceof Error?error.message:'The article could not be sent.';
    await save();return submission;
  }
}
// Links are fetched by the server, so this only works for freely readable pages.
async function sendLink(link:string,tabId?:number) {
  badge(tabId,'sending','Sending link…');
  try{
    if(!/^https?:\/\//.test(link))throw new Error('Only web links can be sent.');
    const saved=await request(await serverUrl(),'/api/articles',{url:link,process:true,voice:await storedVoice()});
    badge(tabId,'saved',saved.status==='draft'?'Linked article saved as a draft.':'Linked article saved. Audio processing will continue on your server.');
  }catch(error){badge(tabId,'error',error instanceof Error?error.message:'The link could not be sent.');}
}
const badges=new Map<number,ReturnType<typeof setTimeout>>();
function badge(tabId:number|undefined,state:Submission['state'],message:string) {
  if(tabId===undefined||tabId<0)return;
  clearTimeout(badges.get(tabId));badges.delete(tabId);
  const ignore=()=>{};
  ext.action.setBadgeBackgroundColor({tabId,color:state==='error'?'#b53946':state==='saved'?'#34765f':'#787482'}).catch(ignore);
  ext.action.setBadgeText({tabId,text:state==='error'?'!':state==='saved'?'✓':'…'}).catch(ignore);
  ext.action.setTitle({tabId,title:`redread: ${message}`}).catch(ignore);
  if(state==='saved')badges.set(tabId,setTimeout(()=>{
    badges.delete(tabId);ext.action.setBadgeText({tabId,text:''}).catch(ignore);ext.action.setTitle({tabId,title:'Listen with redread'}).catch(ignore);
  },8000));
}
ext.runtime.onInstalled.addListener(async()=>{
  await ext.contextMenus.removeAll();
  ext.contextMenus.create({id:'article',title:'Send article to redread',contexts:['page','frame']});
  ext.contextMenus.create({id:'selection',title:'Send selected text to redread',contexts:['selection']});
  ext.contextMenus.create({id:'link',title:'Send linked article to redread',contexts:['link']});
});
ext.contextMenus.onClicked.addListener((info,tab)=>{
  if(info.menuItemId==='link'&&info.linkUrl){void sendLink(info.linkUrl,tab?.id);return;}
  if(tab?.id===undefined||tab.id<0)return;
  if(info.menuItemId==='article')submitTab(tab.id,undefined,'article').catch(()=>{});
  else if(info.menuItemId==='selection')submitTab(tab.id,undefined,'selection',info.selectionText||'').catch(()=>{});
});
ext.commands.onCommand.addListener(async(command,tab)=>{
  if(command!=='send-article')return;
  const id=tab?.id??(await ext.tabs.query({active:true,currentWindow:true}))[0]?.id;
  if(id!==undefined&&id>=0)submitTab(id).catch(()=>{});
});
ext.runtime.onMessage.addListener((payload,sender,sendResponse)=>{
  // No messages from arbitrary websites or injected content scripts.
  if(sender.id!==ext.runtime.id||!sender.url?.startsWith(ext.runtime.getURL('')))return false;
  let task:Promise<unknown>;
  if(payload?.type==='check')task=checkConnection(typeof payload.serverUrl==='string'?payload.serverUrl:undefined);
  else if(payload?.type==='voices')task=serverUrl().then(base=>request(base,'/api/voices'));
  else if(payload?.type==='submit'&&Number.isInteger(payload.tabId))task=submitTab(payload.tabId,typeof payload.voice==='string'?payload.voice:'');
  else return false;
  void task.then(data=>sendResponse({ok:true,data}),error=>sendResponse({ok:false,error:error instanceof Error?error.message:'Request failed.'}));
  return true;
});
ext.tabs.onRemoved.addListener(tabId=>{void ext.storage.local.remove(submissionKey(tabId));});
