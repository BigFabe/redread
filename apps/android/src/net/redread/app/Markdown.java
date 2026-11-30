package net.redread.app;

import android.graphics.Typeface;
import android.text.*;
import android.text.style.*;
import java.util.ArrayList;
import java.util.regex.*;

/**
 * Renders the Markdown that imports produce (Readability + Turndown) as styled
 * text: headings, paragraphs, lists, quotes, code, tables and inline emphasis.
 * Nothing from the article is interpreted as HTML. Single line breaks are kept.
 */
final class Markdown {
    static final int INK = 0xff252635, MUTED = 0xff7b7e8b, LINE = 0xffe2dfe7, CODE = 0x0f252635;
    private static final Pattern LIST = Pattern.compile("^( *)([-*+]|\\d{1,9}[.)])[\\t ]+(.*)$");
    private static final Pattern HEADING = Pattern.compile("^ {0,3}(#{1,6})[\\t ]+(.+?)(?:[\\t ]+#+)?[\\t ]*$");
    private static final Pattern DIVIDER = Pattern.compile("^\\|?[\\t ]*:?-+:?[\\t ]*(\\|[\\t ]*:?-+:?[\\t ]*)*\\|?[\\t ]*$");
    private static final Pattern RULE = Pattern.compile("^ {0,3}([-*_])([\\t ]*\\1){2,}[\\t ]*$");
    private static final Pattern CITE = Pattern.compile("^\\\\?\\[(\\d{1,3}|[a-z]|Anm\\. ?\\d{1,3})\\\\?\\]");
    private static final Pattern BREAK = Pattern.compile("^(?i)<br\\s*/?>");
    static final Pattern PAUSE = Pattern.compile("[\\t ]*\\[(?:break|long[- ]?break|pause|breath)\\]", Pattern.CASE_INSENSITIVE);

    /** A font family as a span; TypefaceSpan(Typeface) needs API 28. */
    static final class Font extends MetricAffectingSpan {
        private final Typeface typeface;
        Font(Typeface typeface) { this.typeface = typeface; }
        @Override public void updateDrawState(TextPaint paint) { paint.setTypeface(typeface); }
        @Override public void updateMeasureState(TextPaint paint) { paint.setTypeface(typeface); }
    }

    private final SpannableStringBuilder out = new SpannableStringBuilder();
    private final Typeface heading;
    private final int indentUnit;

    private Markdown(Typeface heading, int indentUnit) { this.heading = heading; this.indentUnit = indentUnit; }

    static SpannableStringBuilder render(String source, Typeface heading, int indentUnit) {
        Markdown markdown = new Markdown(heading, indentUnit);
        markdown.blocks(source.replace("\r\n", "\n").replace('\r', '\n').split("\n", -1), 0);
        return markdown.out;
    }

    static void span(SpannableStringBuilder text, int start, int end, Object... spans) {
        for (Object span : spans) text.setSpan(span, start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
    }

    /** Paragraph gap: a blank line at reduced height, so spacing stays proportional to the text size. */
    static void gap(SpannableStringBuilder text) {
        if (text.length() == 0) return;
        text.append('\n'); int start = text.length(); text.append('\n');
        span(text, start, text.length(), new RelativeSizeSpan(.55f));
    }

    static void heading(SpannableStringBuilder text, int start, int level, Typeface font) {
        float[] sizes = {1.45f, 1.35f, 1.22f, 1.1f, 1.05f, 1f};
        span(text, start, text.length(), new Font(font), new RelativeSizeSpan(sizes[Math.min(5, Math.max(0, level - 1))]), new ForegroundColorSpan(INK));
    }

    private void blocks(String[] lines, int depth) {
        int index = 0;
        while (index < lines.length) {
            String line = lines[index];
            if (line.trim().isEmpty() || line.trim().matches("(?i)^Your browser does not support (?:the )?audio.*")) { index++; continue; }
            if (line.matches("^ *(```|~~~).*")) {
                String fence = line.trim().substring(0, 3); StringBuilder body = new StringBuilder(); index++;
                while (index < lines.length && !lines[index].trim().startsWith(fence)) { if (body.length() > 0) body.append('\n'); body.append(lines[index++]); }
                index++; gap(out); int start = out.length(); out.append(body);
                span(out, start, out.length(), new TypefaceSpan("monospace"), new RelativeSizeSpan(.82f), new BackgroundColorSpan(CODE));
                continue;
            }
            Matcher heading = HEADING.matcher(line);
            if (heading.matches()) {
                gap(out); int start = out.length();
                out.append(inline(PAUSE.matcher(heading.group(2)).replaceAll("").trim()));
                heading(out, start, heading.group(1).length() + depth, this.heading);
                index++; continue;
            }
            if (RULE.matcher(line).matches()) { index++; continue; }
            if (line.matches("(?i)^ {0,3}<table[\\s>].*")) {
                StringBuilder html = new StringBuilder();
                while (index < lines.length && !lines[index].trim().isEmpty()) html.append(lines[index++]).append(' ');
                table(htmlRows(html.toString()));
                continue;
            }
            if (line.matches("^ {0,3}>.*")) {
                ArrayList<String> quote = new ArrayList<>();
                while (index < lines.length && lines[index].matches("^ {0,3}>.*")) quote.add(lines[index++].replaceFirst("^ {0,3}> ?", ""));
                gap(out); int start = out.length();
                out.append(inline(String.join("\n", quote).trim()));
                span(out, start, out.length(), new QuoteSpan(LINE), new ForegroundColorSpan(0xff55566a));
                continue;
            }
            if (line.contains("|") && index + 1 < lines.length && lines[index + 1].contains("-") && DIVIDER.matcher(lines[index + 1]).matches()) {
                ArrayList<String[]> rows = new ArrayList<>(); rows.add(cells(line)); index += 2;
                while (index < lines.length && lines[index].contains("|") && !lines[index].trim().isEmpty()) rows.add(cells(lines[index++]));
                table(rows);
                continue;
            }
            Matcher item = LIST.matcher(line);
            if (item.matches()) { index = list(lines, index, item.group(1).length()); continue; }
            ArrayList<String> paragraph = new ArrayList<>();
            while (index < lines.length && !lines[index].trim().isEmpty() && !lines[index].matches("(?i)^ {0,3}(#{1,6}[\\t ]|>|```|~~~|<table[\\s>]).*")
                && !(!paragraph.isEmpty() && LIST.matcher(lines[index]).matches())) paragraph.add(lines[index++].replaceAll("( {2,}|\\\\)$", "").trim());
            if (paragraph.isEmpty()) paragraph.add(lines[index++].trim());
            gap(out); out.append(inline(String.join("\n", paragraph)));
        }
    }

    private int list(String[] lines, int index, int indent) {
        Matcher first = LIST.matcher(lines[index]); first.matches();
        boolean ordered = Character.isDigit(first.group(2).charAt(0));
        int number = ordered ? Integer.parseInt(first.group(2).replaceAll("\\D", "")) : 0;
        gap(out);
        boolean firstItem = true;
        while (index < lines.length) {
            Matcher item = LIST.matcher(lines[index]);
            if (!item.matches() || item.group(1).length() > indent + 1 || Character.isDigit(item.group(2).charAt(0)) != ordered) {
                // Blank lines between items of the same list keep the list together.
                if (lines[index].trim().isEmpty() && index + 1 < lines.length) {
                    Matcher next = LIST.matcher(lines[index + 1]);
                    if (next.matches() && next.group(1).length() <= indent + 1 && Character.isDigit(next.group(2).charAt(0)) == ordered) { index++; continue; }
                }
                break;
            }
            index++;
            StringBuilder text = new StringBuilder(item.group(3));
            ArrayList<String> nested = new ArrayList<>();
            while (index < lines.length && !lines[index].trim().isEmpty() && lines[index].matches("^\\s.*")) {
                Matcher child = LIST.matcher(lines[index]);
                if (child.matches() && child.group(1).length() > indent + 1) { nested.add(lines[index++].substring(Math.min(indent + 2, child.group(1).length()))); continue; }
                if (!nested.isEmpty()) { nested.add(lines[index++].trim()); continue; }
                text.append('\n').append(lines[index++].trim());
            }
            if (!firstItem) out.append('\n');
            firstItem = false;
            int start = out.length();
            String marker = ordered ? (number++) + ". " : "• ";
            out.append(marker).append(inline(text.toString()));
            span(out, start, start + marker.length() - 1, new ForegroundColorSpan(MUTED));
            int margin = indentUnit * (indent / 2 + 1);
            span(out, start, out.length(), new LeadingMarginSpan.Standard(margin - indentUnit * 3 / 4, margin));
            if (!nested.isEmpty()) {
                out.append('\n');
                int nestedStart = out.length();
                Markdown child = new Markdown(heading, indentUnit);
                child.blocks(nested.toArray(new String[0]), 0);
                // Child output starts with no gap; indent it one level deeper.
                out.append(child.out);
                span(out, nestedStart, out.length(), new LeadingMarginSpan.Standard(indentUnit));
            }
        }
        return index;
    }

    private void table(ArrayList<String[]> rows) {
        // Phones are too narrow for wide grids: one line per row, cells separated by dots.
        for (int row = 0; row < rows.size(); row++) {
            if (row == 0) gap(out); else out.append('\n');
            int start = out.length();
            String[] cells = rows.get(row);
            for (int cell = 0; cell < cells.length; cell++) {
                if (cell > 0) { int dot = out.length(); out.append("  ·  "); span(out, dot, out.length(), new ForegroundColorSpan(MUTED)); }
                out.append(inline(cells[cell]));
            }
            span(out, start, out.length(), new RelativeSizeSpan(.88f));
            if (row == 0 && rows.size() > 1) span(out, start, out.length(), new StyleSpan(Typeface.BOLD));
        }
    }

    private static String[] cells(String row) {
        String trimmed = row.trim().replaceFirst("^\\|", "").replaceFirst("(?<!\\\\)\\|$", "");
        String[] cells = trimmed.split("(?<!\\\\)\\|", -1);
        for (int i = 0; i < cells.length; i++) cells[i] = cells[i].trim();
        return cells;
    }

    private static ArrayList<String[]> htmlRows(String html) {
        ArrayList<String[]> rows = new ArrayList<>();
        Matcher row = Pattern.compile("(?is)<tr[^>]*>(.*?)</tr>").matcher(html);
        while (row.find()) {
            ArrayList<String> cells = new ArrayList<>();
            Matcher cell = Pattern.compile("(?is)<t[hd][^>]*>(.*?)</t[hd]>").matcher(row.group(1));
            while (cell.find()) cells.add(Html.fromHtml(cell.group(1).replaceAll("(?i)<br\\s*/?>", " "), Html.FROM_HTML_MODE_LEGACY).toString().trim());
            if (!cells.isEmpty()) rows.add(cells.toArray(new String[0]));
        }
        return rows;
    }

    /** Inline Markdown: escapes, code, strong, emphasis, citation markers, <br>. */
    static SpannableStringBuilder inline(String text) {
        SpannableStringBuilder out = new SpannableStringBuilder();
        int index = 0;
        while (index < text.length()) {
            String rest = text.substring(index);
            char c = text.charAt(index);
            Matcher cite = c == '[' || c == '\\' ? CITE.matcher(rest) : null;
            if (cite != null && cite.find()) {
                int start = out.length(); out.append(cite.group(1));
                span(out, start, out.length(), new SuperscriptSpan(), new RelativeSizeSpan(.62f), new ForegroundColorSpan(MUTED));
                index += cite.end(); continue;
            }
            if (c == '\\' && index + 1 < text.length() && "\\`*_{}[]()#+-.!|<>~=".indexOf(text.charAt(index + 1)) >= 0) { out.append(text.charAt(index + 1)); index += 2; continue; }
            Matcher br = c == '<' ? BREAK.matcher(rest) : null;
            if (br != null && br.find()) { out.append('\n'); index += br.end(); continue; }
            if (c == '`') {
                int end = text.indexOf('`', index + 1);
                if (end > index + 1) {
                    int start = out.length(); out.append(text, index + 1, end);
                    span(out, start, out.length(), new TypefaceSpan("monospace"), new BackgroundColorSpan(CODE));
                    index = end + 1; continue;
                }
            }
            char previous = index > 0 ? text.charAt(index - 1) : ' ';
            if ((rest.startsWith("**") || rest.startsWith("__")) && (c == '*' || !Character.isLetterOrDigit(previous))) {
                String delimiter = rest.substring(0, 2);
                int end = rest.indexOf(delimiter, 3);
                if (end > 2 && !Character.isWhitespace(rest.charAt(2)) && !Character.isWhitespace(rest.charAt(end - 1))) {
                    int start = out.length(); out.append(inline(rest.substring(2, end)));
                    span(out, start, out.length(), new StyleSpan(Typeface.BOLD));
                    index += end + 2; continue;
                }
            }
            if ((c == '*' || c == '_') && (c == '*' || !Character.isLetterOrDigit(previous)) && rest.length() > 2 && !Character.isWhitespace(rest.charAt(1))) {
                int end = rest.indexOf(c, 2);
                if (end > 1 && !Character.isWhitespace(rest.charAt(end - 1)) && (end + 1 >= rest.length() || rest.charAt(end + 1) != c)) {
                    int start = out.length(); out.append(inline(rest.substring(1, end)));
                    span(out, start, out.length(), new StyleSpan(Typeface.ITALIC));
                    index += end + 1; continue;
                }
            }
            out.append(c); index++;
        }
        return out;
    }
}
