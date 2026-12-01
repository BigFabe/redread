import type { AudioChapter } from './types';

export const chapterPrompt = `Navigation format (takes precedence over conflicting formatting instructions above): Preserve every actual chapter or section heading from the source on its own line as "## Heading [break]". Always include the [break] pause marker immediately after the heading text. Keep its original language and wording, apart from necessary speech normalization. Preserve leading chapter and section numbers in all headings, including top-level and nested outline numbers. Write them out for speech in the source language, for example "2.2 Ziele" as "Zwei Punkt zwei: Ziele". Never omit or renumber these structural prefixes. Preserve meaningful labels within a title, such as "Forschungsfrage eins" or "Arbeitspaket zwei". Recognize both Markdown headings and clearly identifiable plain-text headings. Do not invent headings, turn ordinary paragraphs into headings, or add headings at excerpt boundaries. Never turn table-of-contents entries, list items, figure, table or box captions, or running page headers into headings. Omit the heading of a section you remove entirely, and never write the same heading twice in a row. If an excerpt continues a section, continue its prose without repeating the heading. Keep the heading text and its [break] pause marker in the spoken content; only the ## prefix is navigation metadata. The [break] marker is not part of the chapter title. Text without headings must remain without headings.`;

/** Keep source numbering; only pause markers are not part of the title. */
function chapterTitle(title: string): string {
  return title.replace(/\[break\]/gi, '').replace(/\s+/g, ' ').trim();
}

/** Technical chunk boundaries are never chapter boundaries. */
export function chapterSections(text: string): {title?: string; text: string}[] {
  const headings = Array.from(text.matchAll(/^#{1,6}[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*\r?$/gm));
  if (!headings.length) return text.trim() ? [{text: text.trim()}] : [];
  const sections: {title?: string; text: string}[] = [];
  const intro = text.slice(0, headings[0].index).trim();
  if (intro) sections.push({text: intro});
  headings.forEach((heading, index) => sections.push({
    title: chapterTitle(heading[1]),
    text: text.slice(heading.index, headings[index + 1]?.index).trim(),
  }));
  return sections;
}

/** Chapters live with the generation recipe, including archived audio versions. */
export function chaptersFromRecipe(recipe: string): AudioChapter[] {
  try {
    const chapters: unknown = JSON.parse(recipe || '{}').chapters;
    if (!Array.isArray(chapters)) return [];
    const result: AudioChapter[] = [];
    for (const chapter of chapters) {
      if (typeof chapter?.title !== 'string' || !chapter.title.trim() || !Number.isFinite(chapter.startTime) || chapter.startTime < 0) continue;
      if (result.length && chapter.startTime <= result[result.length - 1].startTime) continue;
      result.push({title: chapterTitle(chapter.title), startTime: chapter.startTime});
    }
    return result;
  } catch { return []; }
}

export function chapterMetadata(chapters: AudioChapter[], duration: number): string {
  const escape = (title: string) => title.replace(/[\r\n]/g, ' ').replace(/([\\=;#])/g, '\\$1');
  return ';FFMETADATA1\n' + chapters.map((chapter, index) =>
    `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(chapter.startTime * 1000)}\nEND=${Math.round((chapters[index + 1]?.startTime ?? duration) * 1000)}\ntitle=${escape(chapter.title)}\n`,
  ).join('');
}
