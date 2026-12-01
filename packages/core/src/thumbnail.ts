import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { Article } from './types';
import { articleDir, getArticle, patchArticle } from './db';
import { fetchPage, fetchPublic, previewImage } from './extract';

const exec = promisify(execFile);
export const thumbnailFile = (id: string) => join(articleDir(id), 'thumbnail.jpg');

async function findImage(article: Pick<Article, 'url' | 'imageUrl'>, signal?: AbortSignal) {
  if (article.imageUrl) return article.imageUrl;
  if (!article.url) return '';
  // Articles sent as text (browser extension) still have their page URL.
  const {url, body} = await fetchPage(article.url, signal);
  const dom = new JSDOM(body.toString('utf8'), {url: url.href, virtualConsole: new VirtualConsole()});
  try { return previewImage(dom.window.document, url.href); } finally { dom.window.close(); }
}
/**
 * Stores a small library card image from the article's preview image.
 * Returns false when the page declares no usable image.
 */
export async function createThumbnail(article: Article, signal?: AbortSignal) {
  const imageUrl = await findImage(article, signal);
  if (!imageUrl) return false;
  const image = await fetchPublic(imageUrl, {
    signal, maxBytes: 15_000_000, tooLarge: 'The preview image is too large.', headers: {Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8'},
    httpError: status => `The preview image responded with HTTP ${status}.`,
    accept: type => type.startsWith('image/') && !type.startsWith('image/svg') ? undefined : 'The preview image has an unsupported format.',
  });
  const dir = articleDir(article.id);
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const source = join(dir, 'thumbnail-source.tmp'), output = join(dir, 'thumbnail.tmp.jpg');
  try {
    writeFileSync(source, image.body, {mode: 0o600});
    // First frame only, at most 720 px wide. JPEG works in podcast apps too;
    // transparent areas (logos) become white instead of black.
    const filter = "[0:v]scale='min(720,iw)':-2,format=rgba,split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay=format=auto,format=yuvj420p";
    await exec('ffmpeg', ['-y','-v','error','-i',source,'-frames:v','1','-filter_complex',filter,'-c:v','mjpeg','-q:v','4','-f','mjpeg',output], {timeout: 30000, signal});
    if (!getArticle(article.id)) return false; // Deleted meanwhile.
    renameSync(output, thumbnailFile(article.id));
  } finally {
    rmSync(source, {force: true}); rmSync(output, {force: true});
    if (!getArticle(article.id)) rmSync(dir, {recursive: true, force: true});
  }
  return true;
}
/** Remembers the outcome so the worker does not try again. */
export async function updateThumbnail(article: Article, signal?: AbortSignal) {
  const created = await createThumbnail(article, signal);
  if (getArticle(article.id)) patchArticle(article.id, {thumbnail: created ? 'ready' : 'none'});
}
