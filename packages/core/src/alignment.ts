import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chapterSections } from './chapters';

const exec = promisify(execFile);

/**
 * Read-along timing: which sentence of the listening version is audible when.
 *
 * TTS providers return no word timestamps, so timing is reconstructed from
 * what is known exactly (the start of every TTS chunk inside the episode) and
 * refined with the pauses a voice makes between sentences. Within a chunk,
 * each sentence is first estimated from its share of the spoken characters;
 * the estimate then snaps to a nearby detected pause and re-anchors the rest
 * of the chunk, so errors do not accumulate. Chunk starts reset any remaining
 * drift. The result is sentence-level, typically accurate to a fraction of a
 * sentence.
 */
export interface ReadAlongSentence { text: string; start: number; end: number }
export interface ReadAlongBlock { heading?: number; sentences: ReadAlongSentence[] }
export interface ReadAlong {
  version: 1; audioId: string; duration: number;
  /** True when TTS chunk boundaries anchor the timing, false for the chapter/whole-episode estimate. */
  precise: boolean;
  blocks: ReadAlongBlock[];
}
export interface SpeechSection { title?: string; level?: number; text: string }
export interface Silence { start: number; end: number }

const headingLine = /^#{1,6}[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*\r?$/gm;
const pauseTags = /[\t ]*\[(?:break|long[- ]?break|pause|breath)\][\t ]*/gi;

/** The exact text sent to TTS per chapter section: headings are spoken without their Markdown prefix. */
export function speechSections(script: string): SpeechSection[] {
  return chapterSections(script).map(section => ({
    title: section.title,
    level: section.title === undefined ? undefined : /^#+/.exec(section.text)?.[0].length,
    text: section.text.replace(headingLine, '$1'),
  }));
}

/** Pauses in an MP3, as reported by FFmpeg's silencedetect. */
export async function detectSilences(file: string, signal?: AbortSignal): Promise<Silence[]> {
  const {stderr} = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.15', '-f', 'null', '-'], {timeout: 120000, signal, maxBuffer: 16 * 1024 * 1024});
  const silences: Silence[] = [];
  let start: number | undefined;
  for (const line of stderr.split('\n')) {
    const opened = /silence_start: (-?[\d.]+)/.exec(line);
    if (opened) { start = Math.max(0, Number(opened[1])); continue; }
    const closed = /silence_end: ([\d.]+)/.exec(line);
    if (closed && start !== undefined) { silences.push({start, end: Number(closed[1])}); start = undefined; }
  }
  return silences;
}

interface Unit { block: ReadAlongBlock; sentence: ReadAlongSentence; section: number; offset: number; weight: number }

function segmenter(language: string) {
  try { return new Intl.Segmenter(language || 'en', {granularity: 'sentence'}); }
  catch { return new Intl.Segmenter('en', {granularity: 'sentence'}); }
}

/** Very long sentences are split at clause boundaries, where voices pause too. */
function clauses(text: string, max = 220): number[] {
  if (text.trim().length <= max) return [];
  const middle = text.length / 2;
  let best = -1;
  for (const match of text.matchAll(/[,;:–—)]\s+/g)) {
    const cut = match.index! + match[0].length;
    if (cut < 60 || text.length - cut < 60) continue;
    if (best < 0 || Math.abs(cut - middle) < Math.abs(best - middle)) best = cut;
  }
  if (best < 0) return [];
  return [...clauses(text.slice(0, best), max), best, ...clauses(text.slice(best), max).map(cut => cut + best)];
}

/** Relative speaking time of a piece of text, including the pauses it implies. */
function weight(raw: string): number {
  const spoken = raw.replace(pauseTags, ' ');
  const letters = spoken.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  const commas = spoken.match(/[,;:–—()]/g)?.length ?? 0;
  const stops = spoken.match(/[.!?…]+/g)?.length ?? 0;
  const tags = raw.match(pauseTags)?.length ?? 0;
  return letters + commas * 4 + stops * 6 + tags * 12;
}

/**
 * Split the spoken text into display blocks (headings, paragraphs) and timing
 * units (sentences or clauses). `cuts` lists, per section, the offsets where
 * a new TTS chunk starts; units never straddle a chunk boundary.
 */
function units(sections: SpeechSection[], language: string, cuts: number[][]) {
  const segments = segmenter(language);
  const blocks: ReadAlongBlock[] = [];
  const all: Unit[] = [];
  sections.forEach((section, sectionIndex) => {
    const sectionCuts = cuts[sectionIndex] || [];
    for (const line of section.text.matchAll(/[^\n]+/g)) {
      if (!line[0].replace(pauseTags, '').trim()) continue;
      const block: ReadAlongBlock = {...(section.level && line.index === 0 ? {heading: section.level} : {}), sentences: []};
      let previous: Unit | undefined;
      for (const segment of segments.segment(line[0])) {
        const start = line.index + segment.index;
        const end = start + segment.segment.length;
        const points = [...new Set([start, ...clauses(segment.segment).map(cut => start + cut), ...sectionCuts.filter(cut => cut > start && cut < end), end])].sort((a, b) => a - b);
        for (let index = 0; index < points.length - 1; index++) {
          const raw = section.text.slice(points[index], points[index + 1]);
          const text = raw.replace(pauseTags, ' ').replace(/ {2,}/g, ' ');
          if (!/[\p{L}\p{N}]/u.test(text) && previous) {
            // Punctuation or a bare pause tag: attach it to the preceding sentence.
            previous.sentence.text += text.trimEnd() ? text : '';
            previous.weight += weight(raw);
            continue;
          }
          const leading = raw.length - raw.trimStart().length;
          const unit: Unit = {block, section: sectionIndex, offset: points[index] + leading, weight: Math.max(1, weight(raw)), sentence: {text, start: 0, end: 0}};
          block.sentences.push(unit.sentence);
          all.push(unit);
          previous = unit;
        }
      }
      // Paragraph and heading ends are longer pauses.
      if (previous) previous.weight += block.heading ? 14 : 8;
      if (block.sentences.length) {
        const last = block.sentences[block.sentences.length - 1];
        last.text = last.text.trimEnd();
        blocks.push(block);
      }
    }
  });
  return {blocks, units: all};
}

/**
 * Distribute a known time span over its units. Boundaries between units are
 * placed on detected pauses where that fits the expected speaking time, or
 * interpolated where no pause does. The placement is optimized jointly for
 * the whole span (dynamic programming), so one missed pause cannot push all
 * following sentences off.
 */
function alignSpan(span: Unit[], start: number, end: number, silences: Silence[]) {
  const count = span.length;
  if (!count) return;
  const pauses = silences.filter(silence => silence.end > start && silence.start < end);
  // Leading and trailing silence is not speech.
  let from = start, to = end;
  const lead = pauses.find(silence => silence.start <= start + 0.05);
  if (lead && lead.end < end) from = Math.min(lead.end, start + (end - start) / 4);
  const tail = pauses.findLast(silence => silence.end >= end - 0.05);
  if (tail && tail.start > from) to = Math.max(tail.start, end - (end - start) / 4);
  const inner = pauses.map(pause => ({time: (pause.start + pause.end) / 2, length: pause.end - pause.start})).filter(pause => pause.time > from && pause.time < to);
  const before = [0];
  for (const unit of span) before.push(before[before.length - 1] + unit.weight);
  const rate = (to - from) / before[count];
  // A long pause inside one unit is unlikely; short ones are commas.
  const skipped = [0];
  for (const pause of inner) skipped.push(skipped[skipped.length - 1] + Math.max(0, pause.length - 0.28) * 6);
  const window = Math.max(4, (to - from) * 0.12);
  const maxGroup = 12;
  // Node per (boundary, pause); boundary 0 is the span start, boundary `count` its end.
  type Node = {boundary: number; pause: number; time: number; cost: number; previous?: Node};
  const nodes: Node[][] = Array.from({length: count + 1}, () => []);
  nodes[0].push({boundary: 0, pause: -1, time: from, cost: 0});
  for (let boundary = 1; boundary <= count; boundary++) {
    const estimate = from + before[boundary] * rate;
    const candidates = boundary === count ? [{pause: inner.length, time: to, length: 1}]
      : inner.flatMap((pause, index) => Math.abs(pause.time - estimate) <= window ? [{pause: index, time: pause.time, length: pause.length}] : []);
    for (const candidate of candidates) {
      let best: Node | undefined;
      for (let previous = Math.max(0, boundary - maxGroup); previous < boundary; previous++) {
        for (const node of nodes[previous]) {
          if (node.pause >= candidate.pause || node.time >= candidate.time) continue;
          const expected = (before[boundary] - before[previous]) * rate;
          const sigma = expected * 0.2 + 0.6;
          const cost = node.cost + ((candidate.time - node.time - expected) / sigma) ** 2
            + (boundary - previous - 1) * 2
            + skipped[candidate.pause] - skipped[node.pause + 1]
            + (candidate.length < 0.2 ? 0.5 : 0);
          if (!best || cost < best.cost) best = {boundary, pause: candidate.pause, time: candidate.time, cost, previous: node};
        }
      }
      if (best) nodes[boundary].push(best);
    }
  }
  const anchors: {boundary: number; time: number}[] = [];
  for (let node: Node | undefined = nodes[count][0]; node; node = node.previous) anchors.unshift(node);
  if (!anchors.length) anchors.push({boundary: 0, time: from}, {boundary: count, time: to});
  // Interpolate unanchored boundaries by weight between their anchors.
  for (let index = 0; index < anchors.length - 1; index++) {
    const left = anchors[index], right = anchors[index + 1];
    const weight = before[right.boundary] - before[left.boundary];
    for (let unit = left.boundary; unit < right.boundary; unit++) {
      span[unit].sentence.start = left.time + (right.time - left.time) * (before[unit] - before[left.boundary]) / weight;
      span[unit].sentence.end = left.time + (right.time - left.time) * (before[unit + 1] - before[left.boundary]) / weight;
    }
  }
  span[0].sentence.start = start;
  span[count - 1].sentence.end = end;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Build read-along timing for one episode.
 *
 * `chunks` are the TTS inputs in episode order with their measured durations.
 * Each consists of pieces of consecutive sections (`section` indexes
 * `sections`). Without chunks, chapter start times anchor each section;
 * without chapters, the whole episode is one span.
 */
export function buildReadAlong(input: {
  audioId: string; sections: SpeechSection[]; language: string; duration: number; silences: Silence[];
  chunks?: {duration: number; pieces: {section: number; text: string}[]}[];
  chapters?: {startTime: number}[];
}): ReadAlong {
  const {sections, duration, silences} = input;
  let chunks = input.chunks;
  const cuts: number[][] = sections.map(() => []);
  // Locate each piece inside its section text (pieces are trimmed substrings).
  const chunkOffsets: {section: number; offset: number; chunk: number}[] = [];
  if (chunks) {
    const cursor = sections.map(() => 0);
    located: for (const [index, chunk] of chunks.entries()) {
      for (const piece of chunk.pieces) {
        const offset = sections[piece.section]?.text.indexOf(piece.text, cursor[piece.section]) ?? -1;
        if (offset < 0) { chunks = undefined; break located; }
        cuts[piece.section].push(offset);
        chunkOffsets.push({section: piece.section, offset, chunk: index});
        cursor[piece.section] = offset + piece.text.length;
      }
    }
  }
  const {blocks, units: all} = units(sections, input.language, chunks ? cuts : []);
  const spans: {units: Unit[]; start: number; end: number}[] = [];
  if (chunks) {
    // MP3 frame padding makes concatenated chunk durations differ slightly from the episode.
    const total = chunks.reduce((sum, chunk) => sum + chunk.duration, 0);
    const scale = total > 0 && Math.abs(duration / total - 1) < 0.05 ? duration / total : 1;
    let elapsed = 0;
    const position = (unit: Unit) => {
      // The chunk a unit belongs to is the last one starting at or before it.
      let found = 0;
      for (const piece of chunkOffsets) {
        if (piece.section < unit.section || (piece.section === unit.section && piece.offset <= unit.offset)) found = piece.chunk;
      }
      return found;
    };
    chunks.forEach(chunk => {
      spans.push({units: [], start: elapsed * scale, end: (elapsed + chunk.duration) * scale});
      elapsed += chunk.duration;
    });
    for (const unit of all) spans[position(unit)].units.push(unit);
  } else {
    const chapters = input.chapters || [];
    // With headings, every section (including an untitled intro) starts a chapter.
    if (sections.length > 1 && chapters.length === sections.length) {
      sections.forEach((_, index) => spans.push({units: [], start: chapters[index].startTime, end: chapters[index + 1]?.startTime ?? duration}));
      for (const unit of all) spans[unit.section].units.push(unit);
    } else {
      spans.push({units: all, start: 0, end: duration});
    }
  }
  for (const span of spans) alignSpan(span.units, span.start, span.end, silences);
  for (const unit of all) { unit.sentence.start = round(unit.sentence.start); unit.sentence.end = round(unit.sentence.end); }
  return {version: 1, audioId: input.audioId, duration: round(duration), precise: !!chunks, blocks};
}
