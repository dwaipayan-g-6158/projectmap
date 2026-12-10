import { describe, it, expect } from 'vitest';
import { leadingDocCommentStart, MAX_DOC_COMMENT_LINES } from '../src/mcp/doc-comment-span';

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
