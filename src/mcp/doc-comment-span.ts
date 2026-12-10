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
  if (!node.docstring?.trim() || startLine <= 1 || startLine > lines.length + 1) return startLine;
  let first = 0;
  for (let ln = startLine - 1; ln >= 1; ln--) {
    const text = (lines[ln - 1] ?? '').trim();
    if (text === '') break;
    if (COMMENT_LINE.test(text)) { first = ln; continue; }
    if (ATTRIBUTE_LINE.test(text)) continue;
    break;
  }
  if (first === 0 || startLine - first > MAX_DOC_COMMENT_LINES) return startLine;
  return first;
}
