/**
 * Config files read as key names only: one section per top-level key (a TOML
 * table, an INI section), its key paths (\`database.host\`) as the section's
 * mentions. No value is ever part of the result. The readers fail closed: a
 * line they do not understand, a string that never ends, makes the whole
 * file null — index nothing — never a guess at which lines are keys, because
 * a guess is how a secret inside a multi-line value would be read as a key.
 *
 * Indexing-only. Every reader is one forward pass.
 */
import { visit } from 'jsonc-parser';
import type { ConfigFormat } from './doc-files';
import type { DocSection } from './doc-sections';

const MAX_SECTIONS = 500;
const MAX_KEYS = 2000;
const MAX_DEPTH = 6;
/** A key worth naming: an identifier, maybe dotted or dashed. A sentence or a number used as a key is data. */
const KEY_SEGMENT = /^[A-Za-z_$][\w$.-]{0,63}$/;

/** Sections in the making: opened at a line, closed at the next one's start. */
class Sections {
  readonly out: DocSection[] = [];
  private keys = 0;
  private cur: DocSection | null = null;
  private pending: DocSection | null = null;
  private readonly seen = new Set<string>();

  constructor(private readonly lines: string[]) {}

  open(heading: string, line: number): void {
    this.end(line - 1);
    this.cur = null;
    if (this.out.length >= MAX_SECTIONS) return;
    if (heading !== '' && !heading.split('.').every((seg) => KEY_SEGMENT.test(seg))) return;
    const section: DocSection = { headingPath: heading, startLine: line, endLine: line, mentions: [] };
    this.out.push(section);
    this.cur = section;
    this.pending = section;
  }

  add(path: readonly string[]): void {
    if (!this.cur || this.keys >= MAX_KEYS || path.length === 0) return;
    if (!path.every((seg) => KEY_SEGMENT.test(seg))) return;
    const key = path.slice(0, MAX_DEPTH).join('.');
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.keys++;
    this.cur.mentions.push(key);
  }

  finish(lastLine: number): DocSection[] {
    this.end(lastLine);
    return this.out;
  }

  private end(line: number): void {
    const s = this.pending;
    if (!s) return;
    let end = Math.max(s.startLine, line);
    while (end > s.startLine && (this.lines[end - 1] ?? '').trim() === '') end--;
    s.endLine = end;
    this.pending = null;
  }
}

/** The key paths of a config file, by format; null when it should not be indexed. */
export function splitConfigKeys(text: string, format: ConfigFormat): DocSection[] | null {
  const lines = text.split(/\r?\n/);
  switch (format) {
    case 'json': return jsonKeys(text, lines);
    case 'yaml': return yamlKeys(lines);
    case 'toml': return tomlKeys(lines);
    case 'ini': return iniKeys(lines);
    case 'env': return envKeys(lines);
  }
}

// =============================================================================
// JSON (JSONC, JSON5 that parses as JSONC): the parser's own visitor, so a key
// written inside a string is a string.
// =============================================================================

function jsonKeys(text: string, lines: string[]): DocSection[] | null {
  const s = new Sections(lines);
  let failed = false;
  let rootIsObject = false;
  let depth = 0;
  let rootEnd = lines.length;
  visit(text, {
    onObjectBegin: () => {
      if (depth === 0) rootIsObject = true;
      depth++;
    },
    onObjectEnd: (_offset, _length, startLine) => {
      depth--;
      if (depth === 0) rootEnd = startLine + 1;
    },
    onArrayBegin: () => {
      if (depth === 0) failed = true;
      depth++;
    },
    onArrayEnd: () => {
      depth--;
    },
    onObjectProperty: (property, _offset, _length, startLine, _startCharacter, pathSupplier) => {
      if (failed) return;
      const parent = pathSupplier();
      if (parent.length === 0) s.open(property, startLine + 1);
      const path: string[] = [];
      for (const p of parent) if (typeof p === 'string') path.push(p);
      path.push(property);
      s.add(path);
    },
    onError: () => {
      failed = true;
    },
  }, { allowTrailingComma: true, disallowComments: false });
  if (failed || !rootIsObject) return null;
  const last = s.out[s.out.length - 1];
  const end = last && rootEnd > last.startLine ? rootEnd - 1 : rootEnd;
  return s.finish(end);
}

// =============================================================================
// Shared value scanning
// =============================================================================

/** Index just past the quote that closes a string opened at \`from\` (the opening quote), or -1. */
function closeQuote(text: string, from: number, quote: string): number {
  for (let i = from + 1; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"' && ch === '\\') { i++; continue; }
    if (ch === quote) {
      if (quote === "'" && text[i + 1] === "'") { i++; continue; }
      return i + 1;
    }
  }
  return -1;
}

/** Net open brackets in \`text\`, strings skipped; -Infinity for an unterminated string. */
function bracketBalance(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const end = closeQuote(text, i, ch);
      if (end < 0) return Number.NEGATIVE_INFINITY;
      i = end - 1;
    } else if (ch === '#') {
      break;
    } else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return depth;
}

// =============================================================================
// YAML: keys by indentation; block scalars, multi-line quoted and plain values,
// and multi-line flow collections are skipped, never read as keys.
// =============================================================================

const YAML_KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'#\[\]{}&*!|>%@,`][^:#]*?)\s*:(?:[ ]+(.*))?$/;

function unquote(key: string): string {
  if (key.startsWith('"') && key.endsWith('"')) return key.slice(1, -1);
  if (key.startsWith("'") && key.endsWith("'")) return key.slice(1, -1).replace(/''/g, "'");
  return key.trim();
}

function yamlKeys(lines: string[]): DocSection[] | null {
  const s = new Sections(lines);
  const stack: Array<{ col: number; key: string }> = [];
  let skipDeeperThan = -1;
  let openQuote: string | null = null;
  let flowDepth = 0;

  /** Read a value's opening; true when the following deeper lines belong to it. */
  const startValue = (value: string): 'nest' | 'skip' | 'done' | 'fail' => {
    let v = value.trim();
    v = v.replace(/^(?:[&!][^\s]*\s*)+/, '');
    if (v === '' || v.startsWith('#')) return 'nest';
    if (/^[|>][-+0-9]*\s*(?:#.*)?$/.test(v)) return 'skip';
    if (v.startsWith('"') || v.startsWith("'")) {
      const end = closeQuote(v, 0, v[0]!);
      if (end < 0) { openQuote = v[0]!; return 'done'; }
      return 'done';
    }
    if (v.startsWith('[') || v.startsWith('{')) {
      const b = bracketBalance(v);
      if (b === Number.NEGATIVE_INFINITY || b < 0) return 'fail';
      flowDepth = b;
      return 'done';
    }
    return 'skip';
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (openQuote) {
      // The string goes on from the line before: it ends at its first unescaped quote.
      if (closeQuote(openQuote + raw, 0, openQuote) >= 0) openQuote = null;
      continue;
    }
    if (flowDepth > 0) {
      const b = bracketBalance(raw);
      if (b === Number.NEGATIVE_INFINITY) return null;
      flowDepth += b;
      if (flowDepth < 0) return null;
      continue;
    }
    if (raw.trim() === '') continue;
    const lead = /^[ \t]*/.exec(raw)![0];
    if (lead.includes('\t')) return null;
    const indent = lead.length;
    if (skipDeeperThan >= 0) {
      if (indent > skipDeeperThan) continue;
      skipDeeperThan = -1;
    }
    const body = raw.slice(indent);
    if (body.startsWith('#')) continue;
    if (indent === 0 && (/^(?:---|\.\.\.)(?:\s|$)/.test(body) || body.startsWith('%'))) {
      stack.length = 0;
      continue;
    }
    let rest = body;
    let col = indent;
    let item = false;
    while (rest === '-' || rest.startsWith('- ')) {
      item = true;
      if (rest === '-') { rest = ''; break; }
      const after = rest.slice(2);
      const pad = /^ */.exec(after)![0].length;
      rest = after.slice(pad);
      col += 2 + pad;
    }
    if (rest === '') continue;
    const m = YAML_KEY.exec(rest);
    if (!m) {
      if (!item) return null;
      const r = startValue(rest);
      if (r === 'fail') return null;
      if (r === 'skip') skipDeeperThan = indent;
      continue;
    }
    while (stack.length > 0 && stack[stack.length - 1]!.col >= col) stack.pop();
    const key = unquote(m[1]!);
    const path = [...stack.map((e) => e.key), key];
    if (path.length === 1) s.open(key, i + 1);
    s.add(path);
    const r = startValue(m[2] ?? '');
    if (r === 'fail') return null;
    if (r === 'nest') stack.push({ col, key });
    // A list item's own keys sit at its key's column: only deeper lines continue the value.
    else if (r === 'skip') skipDeeperThan = col;
  }
  if (openQuote || flowDepth > 0) return null;
  return s.finish(lines.length);
}

// =============================================================================
// TOML: [tables], [[arrays of tables]], key = value; multi-line strings and
// arrays are skipped.
// =============================================================================

const TOML_KEY_PART = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;
const TOML_DOTTED = new RegExp('^(' + TOML_KEY_PART + '(?:\\s*\\.\\s*' + TOML_KEY_PART + ')*)');
const TOML_HEADER = new RegExp('^(\\[\\[?)\\s*(' + TOML_KEY_PART + '(?:\\s*\\.\\s*' + TOML_KEY_PART + ')*)\\s*(\\]\\]?)\\s*(?:#.*)?$');

function dottedParts(key: string): string[] {
  const parts: string[] = [];
  const re = new RegExp(TOML_KEY_PART, 'g');
  for (const m of key.matchAll(re)) parts.push(unquote(m[0]));
  return parts;
}

function tomlKeys(lines: string[]): DocSection[] | null {
  const s = new Sections(lines);
  let table: string[] = [];
  let multi: string | null = null;
  let arrayDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (multi) {
      if (raw.includes(multi)) multi = null;
      continue;
    }
    if (arrayDepth > 0) {
      const b = bracketBalance(raw);
      if (b === Number.NEGATIVE_INFINITY) return null;
      arrayDepth += b;
      if (arrayDepth < 0) return null;
      continue;
    }
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const header = TOML_HEADER.exec(line);
    if (header) {
      if ((header[1] === '[[') !== (header[3] === ']]')) return null;
      table = dottedParts(header[2]!);
      s.open(table.join('.'), i + 1);
      s.add(table);
      continue;
    }
    const keyMatch = TOML_DOTTED.exec(line);
    if (!keyMatch) return null;
    const after = line.slice(keyMatch[0].length).trimStart();
    if (!after.startsWith('=')) return null;
    const keys = dottedParts(keyMatch[1]!);
    if (table.length === 0) s.open(keys[0]!, i + 1);
    s.add([...table, ...keys]);
    const v = after.slice(1).trim();
    const triple = v.startsWith('"""') ? '"""' : v.startsWith("'''") ? "'''" : null;
    if (triple) {
      if (!v.slice(3).includes(triple)) multi = triple;
      continue;
    }
    if (v.startsWith('"') || v.startsWith("'")) {
      if (closeQuote(v, 0, v[0]!) < 0) return null;
      continue;
    }
    if (v.startsWith('[')) {
      const b = bracketBalance(v);
      if (b === Number.NEGATIVE_INFINITY || b < 0) return null;
      arrayDepth = b;
      continue;
    }
    if (v.startsWith('{')) {
      if (bracketBalance(v) !== 0) return null;
      continue;
    }
    if (v === '') return null;
  }
  if (multi || arrayDepth > 0) return null;
  return s.finish(lines.length);
}

// =============================================================================
// INI: [sections], key = value or key: value; indented lines after a key are
// its continuation.
// =============================================================================

function iniKeys(lines: string[]): DocSection[] | null {
  const s = new Sections(lines);
  let section: string | null = null;
  let afterKey = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith(';') || line.startsWith('#')) continue;
    if (afterKey && /^\s/.test(raw)) continue;
    const header = /^\[([^\]]+)\]\s*(?:[;#].*)?$/.exec(line);
    if (header) {
      section = header[1]!.trim();
      s.open(section, i + 1);
      s.add([section]);
      afterKey = false;
      continue;
    }
    const kv = /^([^=:\s[][^=:]*?)\s*[=:]/.exec(line);
    if (!kv) return null;
    const key = kv[1]!.trim();
    if (section === null) s.open(key, i + 1);
    s.add(section === null ? [key] : [section, key]);
    afterKey = true;
  }
  return s.finish(lines.length);
}

// =============================================================================
// env (.env.example): variable names, one section for the file.
// =============================================================================

function envKeys(lines: string[]): DocSection[] | null {
  const s = new Sections(lines);
  s.open('', 1);
  let openQuote: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (openQuote) {
      if (closeQuote(openQuote + raw, 0, openQuote) >= 0) openQuote = null;
      continue;
    }
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) return null;
    s.add([m[1]!]);
    const v = m[2]!;
    if ((v.startsWith('"') || v.startsWith("'")) && closeQuote(v, 0, v[0]!) < 0) openQuote = v[0]!;
  }
  if (openQuote) return null;
  return s.finish(lines.length);
}
