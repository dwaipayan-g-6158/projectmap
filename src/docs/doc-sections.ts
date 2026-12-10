/**
 * Split a prose file into sections by heading, in one forward pass, and collect
 * the code-like names each section mentions in backticks.
 */
import type { DocKind } from './doc-files';

export interface DocSection {
  /** Headings from the outermost in, joined with ' > '; '' for the preamble. */
  headingPath: string;
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  mentions: string[];
}

const MAX_MENTIONS = 200;
const TEXT_GROUP_LINES = 60;
const TEXT_HEADING_CHARS = 80;

const IDENT_CHAIN = /^[A-Za-z_$][\w$]*(?:(?:\.|::|#)[A-Za-z_$][\w$]*)*$/;
const REL_PATH = /^[\w.@-]+(?:\/[\w.@\[\]+-]+)+$/;
const FILE_NAME = /^[\w@-][\w.@-]*\.[A-Za-z0-9]+$/;
const CODE_SPAN = /(`+)([^`\n]+?)\1(?!`)/g;

function mentionOf(raw: string): string | null {
  let s = raw.trim();
  if (s.endsWith('()')) s = s.slice(0, -2);
  if (!s) return null;
  return IDENT_CHAIN.test(s) || REL_PATH.test(s) || FILE_NAME.test(s) ? s : null;
}

function addMentions(line: string, into: Set<string>): void {
  if (into.size >= MAX_MENTIONS || line.indexOf('`') < 0) return;
  CODE_SPAN.lastIndex = 0;
  for (let m = CODE_SPAN.exec(line); m; m = CODE_SPAN.exec(line)) {
    const t = mentionOf(m[2]!);
    if (t) { into.add(t); if (into.size >= MAX_MENTIONS) return; }
  }
}

/** The code-like names a piece of prose mentions in backticks, deduped, in order. */
export function mentionTokens(sectionText: string): string[] {
  const out = new Set<string>();
  for (const line of sectionText.split(/\r?\n/)) addMentions(line, out);
  return [...out];
}

/** The last segment of a qualified name; a path is its own tail. */
export function mentionTail(token: string): string {
  if (token.includes('/')) return token;
  const parts = token.split(/\.|::|#/);
  return parts[parts.length - 1] || token;
}

function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Collects sections as headings open; each closes where the next starts. */
class Builder {
  readonly out: DocSection[] = [];
  private cur: { headingPath: string; startLine: number; mentions: Set<string>; hasText: boolean } | null = null;

  open(headingPath: string, startLine: number): void {
    this.close(startLine - 1);
    this.cur = { headingPath, startLine, mentions: new Set(), hasText: headingPath !== '' };
  }

  line(text: string, scanMentions = true): void {
    if (!this.cur) return;
    if (!this.cur.hasText && text.trim() !== '') this.cur.hasText = true;
    if (scanMentions) addMentions(text, this.cur.mentions);
  }

  close(endLine: number): void {
    const c = this.cur;
    this.cur = null;
    if (!c || !c.hasText || endLine < c.startLine) return;
    this.out.push({ headingPath: c.headingPath, startLine: c.startLine, endLine, mentions: [...c.mentions] });
  }
}

class HeadingStack {
  private stack: string[] = [];
  push(level: number, title: string): string {
    this.stack.length = level;
    this.stack[level] = title;
    return this.stack.filter((t) => t !== undefined && t !== '').join(' > ');
  }
}

const ATX = /^(#{1,6}) +(.*?)\s*#*\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const SETEXT = /^\s{0,3}(=+|-+)\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

function splitMarkdown(lines: string[]): DocSection[] {
  const b = new Builder();
  const hs = new HeadingStack();
  b.open('', 1);
  let fence: string | null = null;
  let start = 0;
  // YAML front matter is not a heading.
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) { for (let i = 0; i <= end; i++) b.line(lines[i]!, false); start = end + 1; }
  }
  let prevIsTitleCandidate = false;
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]!;
    const f = FENCE.exec(l);
    if (f) {
      const ch = f[1]![0]!;
      if (!fence) fence = ch;
      else if (ch === fence) fence = null;
      b.line(l, false);
      prevIsTitleCandidate = false;
      continue;
    }
    if (fence) { b.line(l, false); continue; }
    const atx = ATX.exec(l);
    if (atx) {
      b.open(hs.push(atx[1]!.length - 1, atx[2]!), i + 1);
      prevIsTitleCandidate = false;
      continue;
    }
    const se = SETEXT.exec(l);
    if (se && prevIsTitleCandidate) {
      // The previous line was the title: the section opens there.
      b.open(hs.push(se[1]![0] === '=' ? 0 : 1, lines[i - 1]!.trim()), i);
      b.line(lines[i - 1]!);
      b.line(l, false);
      prevIsTitleCandidate = false;
      continue;
    }
    b.line(l);
    prevIsTitleCandidate = l.trim() !== '' && !LIST_ITEM.test(l) && !SETEXT.test(l);
  }
  b.close(lines.length);
  return b.out;
}

const RST_ADORN = /^([!-\/:-@\[-`{-~])\1+\s*$/;

function splitRst(lines: string[]): DocSection[] {
  const b = new Builder();
  const hs = new HeadingStack();
  const levels: string[] = [];
  const levelOf = (key: string) => { let k = levels.indexOf(key); if (k < 0) { levels.push(key); k = levels.length - 1; } return k; };
  b.open('', 1);
  const isText = (s: string | undefined) => s !== undefined && s.trim() !== '' && !RST_ADORN.test(s);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (RST_ADORN.test(l) && isText(lines[i + 1]) && i + 2 < lines.length && lines[i + 2]!.trim() === l.trim()) {
      b.open(hs.push(levelOf('o' + l.trim()[0]), lines[i + 1]!.trim()), i + 1);
      b.line(lines[i + 1]!);
      i += 2;
      continue;
    }
    if (isText(l) && i + 1 < lines.length && RST_ADORN.test(lines[i + 1]!) && lines[i + 1]!.trim().length >= l.trim().length) {
      b.open(hs.push(levelOf('u' + lines[i + 1]!.trim()[0]), l.trim()), i + 1);
      b.line(l);
      i += 1;
      continue;
    }
    b.line(l);
  }
  b.close(lines.length);
  return b.out;
}

const ADOC = /^(={1,6})\s+(.+?)\s*$/;

function splitAdoc(lines: string[]): DocSection[] {
  const b = new Builder();
  const hs = new HeadingStack();
  b.open('', 1);
  for (let i = 0; i < lines.length; i++) {
    const h = ADOC.exec(lines[i]!);
    if (h) { b.open(hs.push(h[1]!.length - 1, h[2]!), i + 1); continue; }
    b.line(lines[i]!);
  }
  b.close(lines.length);
  return b.out;
}

function splitText(lines: string[]): DocSection[] {
  const out: DocSection[] = [];
  // Paragraphs as [first, last] 0-based line indexes.
  const paras: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() === '') continue;
    let j = i;
    while (j + 1 < lines.length && lines[j + 1]!.trim() !== '' && j + 1 - i < TEXT_GROUP_LINES) j++;
    paras.push([i, j]);
    i = j;
  }
  const groups: number[] = []; // starting paragraph index of each group
  let gStart = -1;
  for (let p = 0; p < paras.length; p++) {
    if (gStart < 0 || paras[p]![1] - paras[gStart]![0] + 1 > TEXT_GROUP_LINES) { groups.push(p); gStart = p; }
  }
  for (let g = 0; g < groups.length; g++) {
    const first = paras[groups[g]!]![0];
    const start = g === 0 ? 0 : first;
    const end = g + 1 < groups.length ? paras[groups[g + 1]!]![0] - 1 : lines.length - 1;
    const mentions = new Set<string>();
    for (let i = start; i <= end; i++) addMentions(lines[i]!, mentions);
    out.push({ headingPath: lines[first]!.trim().slice(0, TEXT_HEADING_CHARS), startLine: start + 1, endLine: end + 1, mentions: [...mentions] });
  }
  return out;
}

export function splitDocSections(text: string, kind: DocKind): DocSection[] {
  const lines = linesOf(text);
  switch (kind) {
    case 'markdown': return splitMarkdown(lines);
    case 'rst': return splitRst(lines);
    case 'adoc': return splitAdoc(lines);
    default: return splitText(lines);
  }
}
