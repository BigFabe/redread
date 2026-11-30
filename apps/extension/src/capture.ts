import { Readability } from '@mozilla/readability';
import type { Capture } from './shared';
import { articleTextFromDocument } from '../../../packages/core/src/text';

const PRIVATE='script,style,form,input,textarea,select,[contenteditable="true"]';

// Reads both the Readability article and the current selection. The background
// decides which one to send, so a single injection serves every trigger.
export function capture():Capture {
  if(!['http:','https:'].includes(location.protocol)) throw new Error('This page cannot be saved as an article.');
  const url=new URL(location.href);url.hash='';url.username='';url.password='';
  const result:Capture={title:(document.title||url.hostname).slice(0,300),url:url.href,selection:selectionText()};
  try{
    const documentCopy=document.cloneNode(true) as Document;
    // Remove private inputs before article extraction. The result is Markdown
    // with minimal inert HTML only for tables Markdown cannot represent.
    documentCopy.querySelectorAll(PRIVATE).forEach(node=>node.remove());
    const article=new Readability(documentCopy,{charThreshold:80}).parse();
    if(!article?.content)throw new Error('No article was found. Select the article text and send the selection instead.');
    const text=articleTextFromDocument(new DOMParser().parseFromString(article.content,'text/html'));
    if(text.length<80)throw new Error('Too little article text was found. Select the article text and send the selection instead.');
    result.text=text;
    if(article.title)result.title=article.title.slice(0,300);
  }catch(error){result.error=error instanceof Error?error.message:'The article could not be read.';}
  return result;
}

// Selected text keeps its paragraphs, headings and lists. This is the fallback
// for paywalled or unusual layouts where Readability picks the wrong part.
function selectionText() {
  const selection=window.getSelection();
  if(!selection||selection.isCollapsed||!selection.rangeCount)return '';
  const container=document.implementation.createHTMLDocument('');
  for(let i=0;i<selection.rangeCount;i++)container.body.append(selection.getRangeAt(i).cloneContents());
  container.querySelectorAll(PRIVATE).forEach(node=>node.remove());
  return articleTextFromDocument(container);
}
