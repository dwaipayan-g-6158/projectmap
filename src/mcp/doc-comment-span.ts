/**
 * Where a symbol's leading doc comment starts.
 *
 * A node's `startLine` is its declaration (or decorator) line, so a render that
 * slices from it drops the comment above the symbol, which is often the only
 * place the code says why it exists. The extractor already decided whether the
 * symbol has a doc comment (`docstring`); this finds the lines it came from so
 * explore can print them as real, line-numbered source.
 */

/** A comment longer than this is not pulled into a render: it would spend the file's budget on prose. */
export const MAX_DOC_COMMENT_LINES = 40;

/** `//`, `///`, `/*`, `*`, `*\/`, `--`, and `#` that is not `#!`, `#[` or a preprocessor word. */
const COMMENT_LINE = /^(\/\/|\/\*|\*|--|#(?![![a-zA-Z]))/;
/** Attribute and decorator lines that may sit between a doc comment and its declaration. */
const ATTRIBUTE_LINE = /^(@|#\[)/;

/**
 * The 1-based line where the doc comment directly above `node.startLine` begins,
 * or `node.startLine` when the node has no docstring, nothing comment-shaped
 * sits directly above it, or the comment is longer than {@link MAX_DOC_COMMENT_LINES}.
 * `lines` is the file split into lines (index 0 is line 1).
 */
export function leadingDocCommentStart(
  lines: readonly string[],
  node: { startLine: number; docstring?: string | null },
): number {
  const { startLine } = node;
  if (process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS === '0') return startLine;
  if (!node.docstring?.trim() || startLine <= 1 || startLine > lines.length + 1) return startLine;
  let first = 0;
  for (let ln = startLine - 1; ln >= 1; ln--) {
    if (startLine - ln > MAX_DOC_COMMENT_LINES) return startLine;
    const text = (lines[ln - 1] ?? '').trim();
    if (text === '') break;
    // The close of a block comment: the lines inside need not start with `*`,
    // so take everything up to the line that opens it, or nothing.
    if (text.endsWith('*/') && !text.includes('/*')) {
      let open = 0;
      for (let k = ln - 1; k >= 1 && startLine - k <= MAX_DOC_COMMENT_LINES; k--) {
        if ((lines[k - 1] ?? '').includes('/*')) { open = k; break; }
      }
      if (open === 0) return startLine;
      first = open;
      ln = open;
      continue;
    }
    if (COMMENT_LINE.test(text)) { first = ln; continue; }
    if (ATTRIBUTE_LINE.test(text)) continue;
    break;
  }
  if (first === 0 || startLine - first > MAX_DOC_COMMENT_LINES) return startLine;
  // Only the comment the docstring was read from: a body docstring (Python)
  // sets `docstring` too, and the line above may be commented-out code.
  if (!isStoredDocstring(lines, first, startLine, node.docstring)) return startLine;
  return first;
}

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Whether the first line of text in `[first, startLine)` is part of the stored docstring. */
function isStoredDocstring(lines: readonly string[], first: number, startLine: number, docstring: string): boolean {
  const doc = squash(docstring);
  for (let ln = first; ln < startLine; ln++) {
    const raw = (lines[ln - 1] ?? '').trim();
    if (ATTRIBUTE_LINE.test(raw)) continue;
    const text = squash(raw
      .replace(/^(\/\*+|\*\/|\*+|\/\/+|#+|--)/, '')
      .replace(/\*+\/$/, ''));
    if (text) return doc.includes(text);
  }
  return false;
}

type DocDef = { startLine: number; docstring?: string | null };

/**
 * Prepend to each rendered part the doc comment of the first definition it
 * holds, in source order, while the extra text fits `room`. Run after a render
 * path has chosen its code, so a comment only ever fills room the code left:
 * it can never push a definition out. A part never grows into the part before
 * it. `render` must render a span exactly as the part's own text was rendered.
 */
export function widenPartsToDocComments<P extends { range: { start: number; end: number }; text: string }>(
  parts: readonly P[],
  defs: readonly DocDef[],
  lines: readonly string[],
  room: number,
  render: (r: { start: number; end: number }) => string,
): { parts: P[]; spent: number } {
  const sorted = [...defs].filter((d) => d.docstring?.trim()).sort((a, b) => a.startLine - b.startLine);
  let left = room;
  let prevEnd = 0;
  const out: P[] = [];
  for (const part of parts) {
    const { start, end } = part.range;
    const def = sorted.find((d) => d.startLine >= start && d.startLine <= end);
    const docStart = def ? Math.max(leadingDocCommentStart(lines, def), prevEnd + 1) : start;
    if (docStart < start) {
      const extra = render({ start: docStart, end: start - 1 }) + '\n';
      if (extra.length <= left) {
        left -= extra.length;
        out.push({ ...part, range: { start: docStart, end }, text: extra + part.text });
        prevEnd = end;
        continue;
      }
    }
    out.push(part);
    prevEnd = end;
  }
  return { parts: out, spent: room - left };
}
