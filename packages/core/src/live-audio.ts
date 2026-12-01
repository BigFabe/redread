import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Listening while an episode is still being generated. The worker lists the
 * TTS chunks that form a gapless prefix of the episode; the web server streams
 * them in order as one continuous MP3 until the list is complete.
 */
export interface LiveAudio { files: string[]; complete: boolean }

const manifest = (dir: string) => join(dir, 'live.json');
const chunkName = /^audio-[a-f0-9]{64}\.mp3$/;

export function writeLiveAudio(dir: string, live: LiveAudio) {
  writeFileSync(manifest(dir) + '.tmp', JSON.stringify(live), {mode: 0o600});
  renameSync(manifest(dir) + '.tmp', manifest(dir));
}
export function clearLiveAudio(dir: string) {
  rmSync(manifest(dir), {force: true});
}
export function readLiveAudio(dir: string): LiveAudio | undefined {
  try {
    const value = JSON.parse(readFileSync(manifest(dir), 'utf8'));
    if (!Array.isArray(value?.files) || value.files.some((file: unknown) => typeof file !== 'string' || !chunkName.test(file))) return;
    return {files: value.files, complete: value.complete === true};
  } catch { return; }
}

/** Byte length of the MPEG Layer III frame starting at `at`, or 0 when there is none. */
function frameLength(bytes: Uint8Array, at: number) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return 0;
  const version = (bytes[at + 1] >> 3) & 3, layer = (bytes[at + 1] >> 1) & 3;
  const bitrateIndex = bytes[at + 2] >> 4, rateIndex = (bytes[at + 2] >> 2) & 3, padding = (bytes[at + 2] >> 1) & 1;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return 0;
  const mpeg1 = version === 3;
  const bitrate = (mpeg1 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[bitrateIndex];
  const sampleRate = [44100, 48000, 32000][rateIndex] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
  return Math.floor((mpeg1 ? 144000 : 72000) * bitrate / sampleRate) + padding;
}

/**
 * Prepare one TTS chunk for a continuous stream: drop ID3 tags and the
 * Xing/Info/VBRI header frame. That header describes only this chunk, so
 * players would otherwise report a wrong duration or stop after the first chunk.
 */
export function streamableMp3(bytes: Uint8Array): Uint8Array {
  let start = 0, end = bytes.length;
  while (end - start >= 10 && bytes[start] === 0x49 && bytes[start + 1] === 0x44 && bytes[start + 2] === 0x33) {
    const size = ((bytes[start + 6] & 0x7f) << 21) | ((bytes[start + 7] & 0x7f) << 14) | ((bytes[start + 8] & 0x7f) << 7) | (bytes[start + 9] & 0x7f);
    start += 10 + size + (bytes[start + 5] & 0x10 ? 10 : 0);
  }
  if (end - start >= 128 && bytes[end - 128] === 0x54 && bytes[end - 127] === 0x41 && bytes[end - 126] === 0x47) end -= 128;
  const frame = frameLength(bytes, start);
  if (frame && start + frame <= end) {
    const mono = bytes[start + 3] >> 6 === 3;
    const sideInfoLength = ((bytes[start + 1] >> 3) & 3) === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
    const tag = (offset: number) => String.fromCharCode(...bytes.subarray(start + offset, start + offset + 4));
    if (['Xing', 'Info'].includes(tag(4 + sideInfoLength)) || tag(36) === 'VBRI') start += frame;
  }
  return bytes.subarray(Math.min(start, end), end);
}

/**
 * The listening version while it is still being written: the finished LLM
 * excerpts that form a gapless prefix of the script, so readers can follow it
 * grow. Removed once the final script is stored.
 */
const liveScriptFile = (dir: string) => join(dir, 'live-script.txt');
export function writeLiveScript(dir: string, text: string) {
  writeFileSync(liveScriptFile(dir) + '.tmp', text, {mode: 0o600});
  renameSync(liveScriptFile(dir) + '.tmp', liveScriptFile(dir));
}
export function clearLiveScript(dir: string) {
  rmSync(liveScriptFile(dir), {force: true});
}
export function readLiveScript(dir: string): string {
  try { return readFileSync(liveScriptFile(dir), 'utf8'); } catch { return ''; }
}
