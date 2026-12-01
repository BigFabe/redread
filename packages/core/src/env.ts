import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { articleImageModes, readerTextSizes, type Settings } from './types';
import { languageVoices } from './language';
import { customVoices } from './voices';
import { legacyOpenCodeHeaders, parseLlmHeaders } from './llm-headers';

// Web/worker workspace commands and direct commands from the repository root.
const paths = process.env.REDREAD_ENV_FILE !== undefined
  ? [process.env.REDREAD_ENV_FILE]
  : [resolve(/* turbopackIgnore: true */ '.env'), resolve(/* turbopackIgnore: true */ '../../.env')];
const file = paths.find(path => path && existsSync(path));
if (file) loadEnvFile(file);

function integerSetting(name: string, fallback: number, min: number, max: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  return value;
}
const numericNames = {
  articleConcurrency: ['ARTICLE_CONCURRENCY', 2, 1, 8],
  llmConcurrency: ['LLM_CONCURRENCY', 3, 1, 32],
  ttsConcurrency: ['TTS_CONCURRENCY', 2, 1, 32],
  llmChunkChars: ['LLM_CHUNK_CHARS', 3000, 1000, 12000],
} as const;

const names = {
  theme: 'UI_THEME', readerTextSize: 'READER_TEXT_SIZE', articleImages: 'ARTICLE_IMAGES',
  llmUrl: 'LLM_BASE_URL', llmModel: 'LLM_MODEL', llmKey: 'LLM_API_KEY',
  ttsProvider: 'TTS_PROVIDER', ttsUrl: 'TTS_URL', ttsModel: 'TTS_MODEL',
  ttsKey: 'TTS_API_KEY', voice: 'TTS_VOICE',
  prompt: 'LLM_PROMPT', publicUrl: 'PUBLIC_URL', feedTitle: 'FEED_TITLE',
} as const;
export function environmentSettings(): Partial<Settings> {
  const result: Record<string,unknown> = {};
  if(process.env.TTS_CUSTOM_VOICES!==undefined){
    try{result.customVoices=customVoices(JSON.parse(process.env.TTS_CUSTOM_VOICES));}
    catch(error){throw new Error(`TTS_CUSTOM_VOICES: ${(error as Error).message}`);}
  }
  if (process.env.TTS_LANGUAGE_VOICES !== undefined) {
    try { result.languageVoices=languageVoices(JSON.parse(process.env.TTS_LANGUAGE_VOICES)); }
    catch { throw new Error('TTS_LANGUAGE_VOICES must be a valid JSON mapping, for example {"de":"voice-de","en":"voice-en"}.'); }
  }
  for (const [field, variable] of Object.entries(names)) {
    if (process.env[variable] !== undefined) result[field] = process.env[variable]!;
  }
  for (const [field, [name, fallback, min, max]] of Object.entries(numericNames)) {
    if (process.env[name] !== undefined) result[field] = integerSetting(name, fallback, min, max);
  }
  if (process.env.LLM_HEADERS !== undefined) {
    try { result.llmHeaders = parseLlmHeaders(process.env.LLM_HEADERS); }
    catch(error) { throw new Error(`LLM_HEADERS: ${(error as Error).message}`); }
  } else if (process.env.LLM_OPENCODE_SESSION === 'true') {
    result.llmHeaders = legacyOpenCodeHeaders;
  }
  if (process.env.TTS_FISH_NORMALIZE !== undefined) {
    const value = process.env.TTS_FISH_NORMALIZE;
    if (value !== 'true' && value !== 'false') throw new Error('TTS_FISH_NORMALIZE must be true or false.');
    result.fishNormalize = value === 'true';
  }
  if (process.env.TTS_FISH_TEMPERATURE !== undefined) {
    const value = Number(process.env.TTS_FISH_TEMPERATURE);
    if (!process.env.TTS_FISH_TEMPERATURE.trim() || !Number.isFinite(value) || value < 0 || value > 1) throw new Error('TTS_FISH_TEMPERATURE must be a number between 0 and 1.');
    result.fishTemperature = value;
  }
  if (result.ttsProvider && !['openai','fish'].includes(String(result.ttsProvider))) throw new Error('TTS_PROVIDER must be openai or fish.');
  if (result.theme !== undefined && !['light','dark','auto'].includes(String(result.theme))) throw new Error('UI_THEME must be light, dark, or auto.');
  if (result.readerTextSize !== undefined && !(readerTextSizes as readonly string[]).includes(String(result.readerTextSize))) throw new Error('READER_TEXT_SIZE must be small, medium, large, or xlarge.');
  if (result.articleImages === 'generated') result.articleImages = 'generic'; // Name in v0.9.0.
  if (result.articleImages !== undefined && !(articleImageModes as readonly string[]).includes(String(result.articleImages))) throw new Error('ARTICLE_IMAGES must be preview or generic.');
  return result as Partial<Settings>;
}
