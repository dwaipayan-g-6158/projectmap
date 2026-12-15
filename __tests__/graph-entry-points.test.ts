/**
 * The entry-file ranking, called without the viewer: files that run
 * something at module level, tests left out.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ProjectMap from '../src/index';
import { rankEntryFiles } from '../src/graph/entry-points';

let dir: string;
let cg: ProjectMap;

function put(rel: string, text: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-entry-points-'));
  put('src/lib/work.ts', 'export function a() {}\nexport function b() {}\nexport function c() {}\n');
  put('src/main.ts', "import { a, b, c } from './lib/work';\na();\nb();\nc();\n");
  put('src/main.test.ts', "import { a, b, c } from './lib/work';\na();\nb();\nc();\na();\nb();\n");
  cg = await ProjectMap.init(dir, { index: true });
});

afterAll(() => {
  cg.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('rankEntryFiles', () => {
  it('ranks a file that runs code at module level first and leaves tests out', () => {
    const ranked = rankEntryFiles(cg, 5, () => null);
    expect(ranked.items.length).toBeGreaterThan(0);
    expect(ranked.items[0]!.node.filePath.replace(/\\/g, '/')).toBe('src/main.ts');
    expect(ranked.items.some((i) => /\.test\./.test(i.node.filePath))).toBe(false);
  });
});
