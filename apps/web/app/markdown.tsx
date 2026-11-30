import { Fragment, type ReactNode } from 'react';

/**
 * Renders the Markdown that imports produce (Readability + Turndown): headings,
 * paragraphs, lists, quotes, code, GFM tables, inert HTML tables and inline
 * emphasis. Everything becomes React elements; no HTML from the article is
 * ever injected. Single line breaks are kept, as in pasted plain text.
 */
const headingTags = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
const listItem = /^( *)([-*+]|\d{1,9}[.)])[\t ]+(.*)$/;
const tableDivider = /^\|?[\t ]*:?-{1,}:?[\t ]*(\|[\t ]*:?-{1,}:?[\t ]*)*\|?[\t ]*$/;
const pauseTag = /[\t ]*\[(?:break|long[- ]?break|pause|breath)\]/gi;

/** Inline Markdown: escapes, code, strong, emphasis, citation markers, <br>. */
function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = '';
  const flush = () => { if (plain) { out.push(plain); plain = ''; } };
  for (let index = 0; index < text.length;) {
    const rest = text.slice(index);
    // Footnote markers such as [1] or \[12\] become quiet superscripts.
    const cite = /^\\?\[(\d{1,3}|[a-z]|Anm\. ?\d{1,3})\\?\]/.exec(rest);
    if (cite) { flush(); out.push(<sup key={`${key}${index}`} className="cite">{cite[1]}</sup>); index += cite[0].length; continue; }
    if (rest[0] === '\\' && /^[\\`*_{}[\]()#+\-.!|<>~=]/.test(rest.slice(1))) { plain += rest[1]; index += 2; continue; }
    const br = /^<br\s*\/?>/i.exec(rest);
    if (br) { flush(); out.push(<br key={`${key}${index}`}/>); index += br[0].length; continue; }
    if (rest[0] === '`') {
      const end = rest.indexOf('`', 1);
      if (end > 1) { flush(); out.push(<code key={`${key}${index}`}>{rest.slice(1, end)}</code>); index += end + 1; continue; }
    }
    const strong = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest);
    if (strong && (strong[1] === '**' || !/\w/.test(text[index - 1] || ''))) {
      flush(); out.push(<strong key={`${key}${index}`}>{inline(strong[2], `${key}${index}s`)}</strong>); index += strong[0].length; continue;
    }
    const em = /^([*_])(?=\S)([\s\S]*?\S)\1(?![*_])/.exec(rest);
    if (em && (em[1] === '*' || !/\w/.test(text[index - 1] || ''))) {
      flush(); out.push(<em key={`${key}${index}`}>{inline(em[2], `${key}${index}e`)}</em>); index += em[0].length; continue;
    }
    plain += rest[0]; index += 1;
  }
  flush();
  return out;
}

/** Paragraph lines keep their breaks. */
function lines(text: string[], key: string): ReactNode[] {
  return text.flatMap((line, index) => [
    ...(index ? [<br key={`${key}b${index}`}/>] : []),
    <Fragment key={`${key}l${index}`}>{inline(line.replace(/( {2,}|\\)$/, '').trim(), `${key}l${index}`)}</Fragment>,
  ]);
}

function cells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map(cell => cell.trim());
}

/** Imports keep complex tables as minimal HTML. Rebuild them from an allow-list. */
const tableTags = new Set(['table','thead','tbody','tfoot','tr','th','td','caption','p','strong','em','code','pre','ul','ol','li','blockquote','br']);
function htmlTable(source: string, key: string): ReactNode {
  if (typeof DOMParser === 'undefined') return <pre key={key}>{source}</pre>;
  const convert = (node: Node, path: string): ReactNode => {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1) return null;
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    const children = Array.from(node.childNodes).map((child, index) => convert(child, `${path}.${index}`));
    if (tag === 'script' || tag === 'style') return null;
    if (!tableTags.has(tag)) return <Fragment key={path}>{children}</Fragment>;
    if (tag === 'br') return <br key={path}/>;
    const span = (name: string) => { const value = element.getAttribute(name); return value && /^\d{1,3}$/.test(value) ? Number(value) : undefined; };
    const Tag = tag as 'td';
    return <Tag key={path} {...(tag === 'td' || tag === 'th' ? {rowSpan: span('rowspan'), colSpan: span('colspan')} : {})}>{children}</Tag>;
  };
  const body = new DOMParser().parseFromString(source, 'text/html').body;
  return <div key={key} className="md-table">{Array.from(body.childNodes).map((node, index) => convert(node, `${key}.${index}`))}</div>;
}

function blocks(source: string[], prefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let index = 0;
  const key = () => `${prefix}${out.length}`;
  while (index < source.length) {
    const line = source[index];
    if (!line.trim() || /^Your browser does not support (?:the )?audio/i.test(line.trim())) { index++; continue; }
    const fence = /^ *(```|~~~)/.exec(line);
    if (fence) {
      const body: string[] = [];
      index++;
      while (index < source.length && !source[index].trimStart().startsWith(fence[1])) body.push(source[index++]);
      index++;
      out.push(<pre key={key()}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*$/.exec(line);
    if (heading) {
      const Heading = headingTags[heading[1].length - 1];
      out.push(<Heading key={key()}>{inline(heading[2].replace(pauseTag, '').trim())}</Heading>);
      index++; continue;
    }
    if (/^ {0,3}([-*_])([\t ]*\1){2,}[\t ]*$/.test(line)) { out.push(<hr key={key()}/>); index++; continue; }
    if (/^ {0,3}<table[\s>]/i.test(line)) {
      const body: string[] = [];
      while (index < source.length && source[index].trim()) body.push(source[index++]);
      out.push(htmlTable(body.join('\n'), key()));
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const body: string[] = [];
      while (index < source.length && /^ {0,3}>/.test(source[index])) body.push(source[index++].replace(/^ {0,3}> ?/, ''));
      out.push(<blockquote key={key()}>{blocks(body, `${key()}q`)}</blockquote>);
      continue;
    }
    if (line.includes('|') && tableDivider.test(source[index + 1] || '') && source[index + 1].includes('-')) {
      const head = cells(line);
      const rows: string[][] = [];
      index += 2;
      while (index < source.length && source[index].includes('|') && source[index].trim()) rows.push(cells(source[index++]));
      const id = key();
      out.push(<div key={id} className="md-table"><table>
        <thead><tr>{head.map((cell, column) => <th key={column}>{inline(cell, `${id}h${column}`)}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{head.map((_, column) => <td key={column}>{inline(row[column] || '', `${id}r${rowIndex}c${column}`)}</td>)}</tr>)}</tbody>
      </table></div>);
      continue;
    }
    if (listItem.test(line)) {
      const indent = listItem.exec(line)![1].length;
      const ordered = /\d/.test(listItem.exec(line)![2]);
      const items: string[][] = [];
      while (index < source.length) {
        const current = source[index];
        const match = listItem.exec(current);
        if (match && match[1].length <= indent + 1) {
          // A different marker type starts a new list.
          if (/\d/.test(match[2]) !== ordered) break;
          items.push([match[3]]); index++; continue;
        }
        // Indented lines (continuations, nested lists) belong to the previous item.
        if (current.trim() && /^\s/.test(current)) {
          items[items.length - 1].push(current.slice(Math.min(current.length - current.trimStart().length, indent + 2)));
          index++; continue;
        }
        // A blank line continues the list only if another item or indented content follows.
        const next = listItem.exec(source[index + 1] || '');
        if (!current.trim() && ((next && next[1].length <= indent + 1 && /\d/.test(next[2]) === ordered) || /^ {2,}\S/.test(source[index + 1] || ''))) {
          items[items.length - 1].push(''); index++; continue;
        }
        break;
      }
      const id = key();
      const List = ordered ? 'ol' : 'ul';
      const start = ordered ? Number(/\d+/.exec(listItem.exec(line)![2])![0]) : undefined;
      out.push(<List key={id} start={start !== 1 ? start : undefined}>{items.map((item, itemIndex) => {
        const nested = item.slice(1);
        const simple = !nested.some(part => !part.trim() || listItem.test(part));
        return <li key={itemIndex}>{simple ? lines(item.filter(part => part.trim()), `${id}i${itemIndex}`) : <>{lines([item[0]], `${id}i${itemIndex}`)}{blocks(nested, `${id}i${itemIndex}n`)}</>}</li>;
      })}</List>);
      continue;
    }
    const paragraph: string[] = [];
    while (index < source.length && source[index].trim() && !/^ {0,3}(#{1,6}[\t ]|>|```|~~~|<table[\s>])/i.test(source[index]) && !(paragraph.length && listItem.test(source[index]))) paragraph.push(source[index++]);
    if (!paragraph.length) paragraph.push(source[index++]);
    out.push(<p key={key()}>{lines(paragraph, key())}</p>);
  }
  return out;
}

export default function Markdown({text}: {text: string}) {
  return <div className="reader-text markdown">{blocks(text.replace(/\r\n?/g, '\n').split('\n'), 'm')}</div>;
}
