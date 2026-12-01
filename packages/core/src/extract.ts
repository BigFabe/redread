import { lookup } from 'node:dns';
import { Agent, fetch } from 'undici';
import ipaddr from 'ipaddr.js';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { articleTextFromDocument } from './text';

export function isPublicAddress(address: string) {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
}
// Validate the address used by the actual connection, not just a preceding DNS query.
const dispatcher = new Agent({connect: {lookup(hostname, options, callback) {
  lookup(hostname, {all: true}, (error, addresses) => {
    if (error) return callback(error, '', 4);
    if (!addresses.length || addresses.some(a => !isPublicAddress(a.address))) {
      return callback(new Error('Private network addresses are blocked for article imports.'), '', 4);
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}}});
interface FetchOptions {
  /** Returns an error message when the content type is not wanted. */
  accept: (contentType: string) => string | undefined;
  httpError: (status: number) => string;
  maxBytes: number; tooLarge: string; headers?: Record<string, string>; signal?: AbortSignal;
}
/** GET a public HTTP(S) URL, following redirects without ever reaching private networks. */
export async function fetchPublic(input: string, options: FetchOptions) {
  let url = new URL(input);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Please use a public HTTP(S) URL.');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (ipaddr.isValid(host) && !isPublicAddress(host)) throw new Error('Private network addresses are blocked for article imports.');
    const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000);
    const response = await fetch(url, {dispatcher, redirect: 'manual', signal, headers: {'User-Agent': 'redread/0.1 (article reader)', ...options.headers}});
    if ([301,302,303,307,308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) throw new Error('Redirect without a destination.');
      url = new URL(location, url); continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(options.httpError(response.status)); }
    const contentType = response.headers.get('content-type') || '';
    const rejected = options.accept(contentType);
    if (rejected) { await response.body?.cancel(); throw new Error(rejected); }
    const reader = response.body!.getReader();
    const chunks: Uint8Array[] = []; let length = 0;
    try {
      while (true) {
        const {done, value} = await reader.read(); if (done) break;
        length += value.length;
        if (length > options.maxBytes) throw new Error(options.tooLarge);
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    return {url, contentType, body: Buffer.concat(chunks)};
  }
  throw new Error('Too many redirects.');
}
export function fetchPage(input: string, signal?: AbortSignal) {
  return fetchPublic(input, {
    signal, maxBytes: 5_000_000, tooLarge: 'The website is too large (maximum 5 MB).',
    httpError: status => `The website responded with HTTP ${status}. You can paste the text instead.`,
    accept: type => type.includes('text/html') ? undefined : 'Only HTML articles are supported. Please paste the text directly.',
  });
}
/** The preview image a page declares for link previews (Open Graph, Twitter cards). */
export function previewImage(document: Document, base: string) {
  const selectors = ['meta[property="og:image:secure_url"]', 'meta[property="og:image"]', 'meta[name="og:image"]', 'meta[name="twitter:image"]', 'meta[property="twitter:image"]', 'meta[name="twitter:image:src"]', 'link[rel="image_src"]'];
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    const value = (element?.getAttribute('content') || element?.getAttribute('href') || '').trim();
    if (!value) continue;
    try {
      const url = new URL(value, base);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href.slice(0, 2000);
    } catch { /* Try the next declaration. */ }
  }
  return '';
}
export async function extractArticle(input: string) {
  const {url, body} = await fetchPage(input);
  const dom = new JSDOM(body.toString('utf8'), {url: url.href});
  try {
    // Readability modifies the document, so read the metadata first.
    const imageUrl = previewImage(dom.window.document, url.href);
    const parsed = new Readability(dom.window.document).parse();
    const content = new JSDOM(parsed?.content || '');
    let original: string;
    try { original = articleTextFromDocument(content.window.document); }
    finally { content.window.close(); }
    if (!original || original.length < 80) throw new Error('No readable article was found. Please paste the article text directly.');
    if (original.length > 200_000) throw new Error('The article is too long (maximum 200,000 characters).');
    return {title: (parsed?.title || url.hostname).slice(0,300), original, source: url.hostname.replace(/^www\./,''), url: url.href, imageUrl};
  } finally { dom.window.close(); }
}
