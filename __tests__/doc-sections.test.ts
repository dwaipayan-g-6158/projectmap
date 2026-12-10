import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { splitDocSections, mentionTokens, mentionTail } from '../src/docs/doc-sections';

const heads = (s: ReturnType<typeof splitDocSections>) => s.map((x) => [x.headingPath, x.startLine, x.endLine]);
const BT = '`';

describe('splitDocSections: markdown', () => {
  it('nests ATX headings into heading paths', () => {
    const md = ['# A', 'a', '## B', 'b', '### C', 'c', '## D', 'd'].join('\n');
    expect(heads(splitDocSections(md, 'markdown'))).toEqual([
      ['A', 1, 2], ['A > B', 3, 4], ['A > B > C', 5, 6], ['A > D', 7, 8],
    ]);
  });

  it('keeps a preamble with text, drops a blank one', () => {
    expect(heads(splitDocSections('intro\n\n# A\nx', 'markdown'))).toEqual([['', 1, 2], ['A', 3, 4]]);
    expect(heads(splitDocSections('\n\n# A\nx', 'markdown'))).toEqual([['A', 3, 4]]);
  });

  it('reads setext headings, not a rule after a blank line, not a heading in a fence', () => {
    const md = ['Title', '=====', 'text', 'Sub', '---', 'more', '', '---', 'after', '~~~', '# not', '~~~', BT.repeat(3), '## nor', BT.repeat(3)].join('\n');
    expect(heads(splitDocSections(md, 'markdown'))).toEqual([['Title', 1, 3], ['Title > Sub', 4, 15]]);
  });

  it('gives the same sections for CRLF', () => {
    const md = '# A\na\n## B\nb';
    expect(splitDocSections(md.replace(/\n/g, '\r\n'), 'markdown')).toEqual(splitDocSections(md, 'markdown'));
  });
});

describe('splitDocSections: rst, adoc, text', () => {
  it('rst underline levels by first-seen character', () => {
    const rst = ['=====', 'Guide', '=====', 'x', 'Install', '-------', 'y', 'Usage', '-----', 'z'].join('\n');
    expect(heads(splitDocSections(rst, 'rst'))).toEqual([['Guide', 1, 4], ['Guide > Install', 5, 7], ['Guide > Usage', 8, 10]]);
  });

  it('adoc = headings', () => {
    expect(heads(splitDocSections('= T\nx\n== S\ny', 'adoc'))).toEqual([['T', 1, 2], ['T > S', 3, 4]]);
  });

  it('text: paragraphs grouped up to 60 lines, covering every line', () => {
    const para = (n: number, tag: string) => Array.from({ length: 50 }, (_, i) => tag + i).join('\n');
    const txt = [para(50, 'a'), para(50, 'b'), para(50, 'c')].join('\n\n');
    const s = splitDocSections(txt, 'text');
    for (const x of s) expect(x.endLine - x.startLine + 1).toBeLessThanOrEqual(60);
    expect(s[0].startLine).toBe(1);
    for (let i = 1; i < s.length; i++) expect(s[i].startLine).toBe(s[i - 1].endLine + 1);
    expect(s[s.length - 1].endLine).toBe(152);
    expect(s[0].headingPath).toBe('a0');
  });
});

describe('mentions', () => {
  it('keeps code-like backticked spans only', () => {
    const text = 'call ' + BT + 'chargeCustomer()' + BT + ' and ' + BT + 'Billing.refund' + BT + ', see ' + BT + 'src/billing.ts' + BT + ', not ' + BT + 'npm test' + BT + ' or ' + BT + BT + 'Billing.refund' + BT + BT;
    expect(mentionTokens(text)).toEqual(['chargeCustomer', 'Billing.refund', 'src/billing.ts']);
    expect(mentionTokens('see ' + BT + 'package.json' + BT)).toEqual(['package.json']);
  });
  it('sections carry their mentions', () => {
    const s = splitDocSections('# A\nuse ' + BT + 'foo' + BT + '\n# B\nuse ' + BT + 'bar' + BT, 'markdown');
    expect(s.map((x) => x.mentions)).toEqual([['foo'], ['bar']]);
  });
  it('tails', () => {
    expect(mentionTail('Foo.bar')).toBe('bar');
    expect(mentionTail('a::b')).toBe('b');
    expect(mentionTail('A#m')).toBe('m');
    expect(mentionTail('src/x.ts')).toBe('src/x.ts');
    expect(mentionTail('plain')).toBe('plain');
  });
});

describe('real files', () => {
  for (const f of ['README.md', 'AGENTS.md']) {
    it(f + ' headings all become sections in order', () => {
      const text = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
      const lines = text.split(/\r?\n/);
      const expected: string[] = [];
      let fence: string | null = null;
      for (const l of lines) {
        const m = /^\s{0,3}(\`{3,}|~{3,})/.exec(l);
        if (m) { if (!fence) fence = m[1][0]; else if (m[1][0] === fence) fence = null; continue; }
        if (!fence) { const h = /^(#{1,6}) +(.*?)\s*#*\s*$/.exec(l); if (h) expected.push(h[2]); }
      }
      const got = splitDocSections(text, 'markdown').filter((s) => s.headingPath !== '').map((s) => s.headingPath.split(' > ').pop());
      expect(got).toEqual(expected);
    });
  }

  it('CHANGELOG splits in linear time', () => {
    const one = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
    const four = one.repeat(4);
    splitDocSections(one, 'markdown'); // warm up
    let t = performance.now(); splitDocSections(one, 'markdown'); const t1 = performance.now() - t;
    t = performance.now(); splitDocSections(four, 'markdown'); const t4 = performance.now() - t;
    expect(t1).toBeLessThan(1000);
    expect(t4).toBeLessThan(6 * t1 + 50);
  });
});
