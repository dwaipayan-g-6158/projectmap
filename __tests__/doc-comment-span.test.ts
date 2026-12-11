import { describe, it, expect } from 'vitest';
import { leadingDocCommentStart, MAX_DOC_COMMENT_LINES, widenPartsToDocComments } from '../src/mcp/doc-comment-span';

const L = (src: string) => src.split(/\r?\n/);

describe('leadingDocCommentStart', () => {
  it('includes a JSDoc block', () => {
    const lines = L('/**\n * Retries because the API rate-limits.\n */\nexport function fetchAll() {}');
    expect(leadingDocCommentStart(lines, { startLine: 4, docstring: 'Retries because the API rate-limits.' })).toBe(1);
  });

  it('includes // line comments (Go, TS, Rust ///)', () => {
    expect(leadingDocCommentStart(L('// One\n// Two\n// Three\nfunc X() {}'), { startLine: 4, docstring: 'One' })).toBe(1);
    expect(leadingDocCommentStart(L('/// One\n/// Two\n/// Three\nfn x() {}'), { startLine: 4, docstring: 'One' })).toBe(1);
  });

  it('includes # comments (Python, Ruby)', () => {
    expect(leadingDocCommentStart(L('# Runs nightly.\n# Because reasons.\ndef f():\n    pass'), { startLine: 3, docstring: 'Runs nightly.' })).toBe(1);
  });

  it('returns startLine when docstring is empty', () => {
    const lines = L('/**\n * Doc.\n */\nexport function fetchAll() {}');
    expect(leadingDocCommentStart(lines, { startLine: 4, docstring: undefined })).toBe(4);
    expect(leadingDocCommentStart(lines, { startLine: 4, docstring: '' })).toBe(4);
    expect(leadingDocCommentStart(lines, { startLine: 4, docstring: null })).toBe(4);
  });

  it('stops at a blank line', () => {
    expect(leadingDocCommentStart(L('// License\n\n// Explains f\nfunction f(){}'), { startLine: 4, docstring: 'Explains f' })).toBe(3);
  });

  it('steps over attribute lines', () => {
    expect(leadingDocCommentStart(L('/// Doc\n#[derive(Debug)]\nstruct S;'), { startLine: 3, docstring: 'Doc' })).toBe(1);
    expect(leadingDocCommentStart(L('/** Doc */\n@Injectable()\nclass S {}'), { startLine: 3, docstring: 'Doc' })).toBe(1);
    expect(leadingDocCommentStart(L('#[derive(Debug)]\nstruct S;'), { startLine: 2, docstring: 'x' })).toBe(2);
  });

  it('does not treat preprocessor lines as comments', () => {
    expect(leadingDocCommentStart(L('#define X 1\nint f(){}'), { startLine: 2, docstring: 'x' })).toBe(2);
    expect(leadingDocCommentStart(L('#include <a.h>\nint f(){}'), { startLine: 2, docstring: 'x' })).toBe(2);
    expect(leadingDocCommentStart(L('#!/usr/bin/env node\nfunction f(){}'), { startLine: 2, docstring: 'x' })).toBe(2);
  });

  it('does not extend past 40 lines', () => {
    expect(MAX_DOC_COMMENT_LINES).toBe(40);
    const over = L(Array(41).fill('// x').join('\n') + '\nfunction f(){}');
    expect(leadingDocCommentStart(over, { startLine: 42, docstring: 'x' })).toBe(42);
    const at = L(Array(40).fill('// x').join('\n') + '\nfunction f(){}');
    expect(leadingDocCommentStart(at, { startLine: 41, docstring: 'x' })).toBe(1);
  });

  it('startLine 1 or invalid returns startLine unchanged', () => {
    expect(leadingDocCommentStart(L('function f(){}'), { startLine: 1, docstring: 'x' })).toBe(1);
    expect(leadingDocCommentStart(L('function f(){}'), { startLine: 0, docstring: 'x' })).toBe(0);
  });
});

describe('PROJECTMAP_EXPLORE_DOC_COMMENTS=0', () => {
  it('turns the doc comment span off', () => {
    const lines = L('/**\n * Doc.\n */\nexport function f() {}');
    const prev = process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS;
    process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS = '0';
    try {
      expect(leadingDocCommentStart(lines, { startLine: 4, docstring: 'Doc.' })).toBe(4);
    } finally {
      if (prev === undefined) delete process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS;
      else process.env.PROJECTMAP_EXPLORE_DOC_COMMENTS = prev;
    }
  });
});

describe('widenPartsToDocComments', () => {
  // 1 /**  2 * Doc A  3 */  4 function a() {  5 }  6 (blank)  7 // Doc B  8 function b() {  9 }
  const lines = L('/**\n * Doc A\n */\nfunction a() {\n}\n\n// Doc B\nfunction b() {\n}');
  const render = (r: { start: number; end: number }) =>
    lines.slice(r.start - 1, r.end).map((t, i) => `${r.start + i}\t${t}`).join('\n');
  const defs = [{ startLine: 4, docstring: 'Doc A' }, { startLine: 8, docstring: 'Doc B' }];
  const part = (start: number, end: number) => ({ range: { start, end }, text: render({ start, end }) });

  it('prepends each part\'s doc comment when the room holds it', () => {
    const out = widenPartsToDocComments([part(4, 5), part(8, 9)], defs, lines, 10_000, render);
    expect(out.parts.map((p) => p.range)).toEqual([{ start: 1, end: 5 }, { start: 7, end: 9 }]);
    expect(out.parts[0]!.text).toBe(render({ start: 1, end: 5 }));
    expect(out.parts[1]!.text).toBe(render({ start: 7, end: 9 }));
    expect(out.spent).toBe(render({ start: 1, end: 3 }).length + 1 + render({ start: 7, end: 7 }).length + 1);
  });

  it('spends nothing past the room, in source order', () => {
    const roomForA = render({ start: 1, end: 3 }).length + 1;
    const out = widenPartsToDocComments([part(4, 5), part(8, 9)], defs, lines, roomForA, render);
    expect(out.parts.map((p) => p.range)).toEqual([{ start: 1, end: 5 }, { start: 8, end: 9 }]);
    expect(out.spent).toBe(roomForA);
  });

  it('never widens into the previous part', () => {
    const out = widenPartsToDocComments([part(1, 5), part(8, 9)], defs, lines, 10_000, render);
    expect(out.parts[0]!.range).toEqual({ start: 1, end: 5 });
    const touching = widenPartsToDocComments([part(4, 7), part(8, 9)], defs, lines, 10_000, render);
    expect(touching.parts[1]!.range).toEqual({ start: 8, end: 9 });
  });

  it('keeps extra fields on a part', () => {
    const cut = { ...part(4, 5), cut: { host: 'a', hostStart: 4, hostEnd: 5 } };
    const out = widenPartsToDocComments([cut], defs, lines, 10_000, render);
    expect(out.parts[0]).toMatchObject({ cut: { host: 'a' }, range: { start: 1, end: 5 } });
  });

  it('returns parts unchanged with no room', () => {
    const parts = [part(4, 5)];
    const out = widenPartsToDocComments(parts, defs, lines, 0, render);
    expect(out.parts).toEqual(parts);
    expect(out.spent).toBe(0);
  });
});

describe('leadingDocCommentStart only takes the comment the docstring came from', () => {
  it('ignores a # line that is not the stored docstring (commented-out code above a body docstring)', () => {
    const lines = L('# old_total = compute_legacy(rows)  # disabled 2023\ndef settle_ledger(rows):\n    """Settle the ledger."""\n    return 0');
    expect(leadingDocCommentStart(lines, { startLine: 2, docstring: 'Settle the ledger.' })).toBe(2);
  });

  it('takes a whole plain /* */ block, not just its closing line', () => {
    const lines = L('/*\n  Plain block comment explaining reconcileBatch.\n*/\nexport function reconcileBatch(n: number) {\n  return n;\n}');
    expect(leadingDocCommentStart(lines, { startLine: 4, docstring: 'Plain block comment explaining reconcileBatch.' })).toBe(1);
  });

  it('takes nothing when a plain block has no opening within the cap', () => {
    const lines = L(['  text'].concat(Array(45).fill('  more text'), ['*/', 'function f() {}']).join('\n'));
    expect(leadingDocCommentStart(lines, { startLine: lines.length, docstring: 'more text' })).toBe(lines.length);
  });
});
