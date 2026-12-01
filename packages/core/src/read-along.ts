import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Article } from './types';
import { articleDir, getArticle, versionDir } from './db';
import { chaptersFromRecipe } from './chapters';
import { buildReadAlong, detectSilences, speechSections, type ReadAlong } from './alignment';
import { audioChunkHash, audioDuration, speechParts } from './pipeline';

const pending = new Map<string, Promise<ReadAlong | undefined>>();

/** The listening text and audio files of one audio generation, current or archived. */
function source(articleId: string, audioId: string): {dir: string; article: Article} | undefined {
  if (!/^[a-f0-9-]{36}$/.test(audioId)) return;
  const article = getArticle(articleId);
  if (!article) return;
  if (article.status === 'ready' && article.audioId === audioId) return {dir: articleDir(articleId), article};
  const dir = versionDir(articleId, audioId);
  if (!existsSync(join(dir, 'article.json'))) return;
  const archived: Article = JSON.parse(readFileSync(join(dir, 'article.json'), 'utf8'));
  return archived.status === 'ready' ? {dir, article: archived} : undefined;
}

/**
 * Recover the TTS chunks of an episode created before read-along existed.
 * concat.txt lists the chunk files in order and each name is the hash of its
 * exact input, so the split that produced them can be identified reliably.
 */
async function chunks(dir: string, article: Article) {
  const list = join(dir, 'concat.txt');
  if (!existsSync(list) || !article.recipe) return;
  const files = readFileSync(list, 'utf8').split('\n').map(line => /^file '(audio-[a-f0-9]{64}\.mp3)'$/.exec(line.trim())?.[1]).filter(Boolean);
  const recipe = JSON.parse(article.recipe);
  const sections = speechSections(article.script);
  for (let concurrency = 1; concurrency <= 32; concurrency++) {
    const parts = speechParts(sections, concurrency);
    if (parts.length !== files.length || parts.some((part, index) => `audio-${audioChunkHash(recipe, part.text)}.mp3` !== files[index])) continue;
    if (files.some(file => !existsSync(join(dir, file!)))) return;
    const durations = await Promise.all(files.map(file => audioDuration(join(dir, file!))));
    return parts.map((part, index) => ({duration: durations[index], pieces: [{section: part.section, text: part.text}]}));
  }
}

async function create(articleId: string, audioId: string): Promise<ReadAlong | undefined> {
  const found = source(articleId, audioId);
  if (!found) return;
  const {dir, article} = found;
  const file = join(dir, 'read-along.json');
  if (existsSync(file)) {
    try {
      const stored: ReadAlong = JSON.parse(readFileSync(file, 'utf8'));
      if (stored.version === 1 && stored.audioId === audioId) return stored;
    } catch { /* Rebuild below. */ }
  }
  const episode = join(dir, 'episode.mp3');
  if (!existsSync(episode) || !article.script.trim()) return;
  const readAlong = buildReadAlong({
    audioId, sections: speechSections(article.script), language: article.language, duration: article.duration || await audioDuration(episode),
    silences: await detectSilences(episode), chunks: await chunks(dir, article).catch(() => undefined),
    chapters: chaptersFromRecipe(article.recipe),
  });
  // The audio may have been archived or replaced meanwhile; never write into the wrong generation.
  if (source(articleId, audioId)?.dir !== dir) return readAlong;
  const temporary = join(dir, `read-along.${randomUUID()}.tmp`);
  writeFileSync(temporary, JSON.stringify(readAlong), {mode: 0o600});
  renameSync(temporary, file);
  return readAlong;
}

/** Sentence timing for one audio generation; built once and cached next to its MP3. */
export function readAlong(articleId: string, audioId: string): Promise<ReadAlong | undefined> {
  const key = `${articleId}:${audioId}`;
  let job = pending.get(key);
  if (!job) {
    job = create(articleId, audioId).finally(() => pending.delete(key));
    pending.set(key, job);
  }
  return job;
}
