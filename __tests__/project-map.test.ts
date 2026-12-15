/**
 * The project map derivation, called the way explore calls it: plain
 * arguments, no URL query, no wire shapes, and without the detail (dependents,
 * symbol pairs) only the viewer draws.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ProjectMap from '../src/index';
import { computeProjectMap, readMapFiles, resolveMapView } from '../src/graph/project-map';
import { buildMap, resetMapCache } from '../src/ui-server/api/map';

let dir: string;
let cg: ProjectMap;

function put(rel: string, text: string): void {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-project-map-'));
  put('src/db/store.ts', 'export function openStore() { return 1; }\nexport function readRow() { return openStore(); }\n');
  put('src/api/handler.ts', "import { readRow } from '../db/store';\nexport function handle() { return readRow(); }\n");
  put('src/index.ts', "import { handle } from './api/handler';\nexport function main() { return handle(); }\n");
  cg = await ProjectMap.init(dir, { index: true });
});

afterAll(() => {
  cg.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('computeProjectMap', () => {
  it('groups files into directory modules and links them by declared edges', () => {
    const files = readMapFiles(cg);
    const view = resolveMapView(files, null, null);
    const map = computeProjectMap(cg, { files, root: view.root, depth: view.depth, detail: false });
    expect(map.modules.map((m) => m.id)).toEqual(['src/api', 'src/db', 'src/index.ts']);
    const link = map.links.find((l) => l.source === 'src/api' && l.target === 'src/db');
    expect(link).toBeDefined();
    expect(link!.declared).toBeGreaterThanOrEqual(1);
    expect(map.modules.every((m) => m.dependents === undefined)).toBe(true);
    expect(map.links.every((l) => l.topPairs.length === 0)).toBe(true);
  });

  it('gives the viewer the same modules with detail on', () => {
    resetMapCache();
    const files = readMapFiles(cg);
    const view = resolveMapView(files, null, null);
    const map = computeProjectMap(cg, { files, root: view.root, depth: view.depth, detail: true });
    const wire = buildMap(cg, dir, new URLSearchParams());
    expect(map.modules.map((m) => [m.id, m.files])).toEqual(wire.modules.map((m) => [m.id, m.files]));
    expect(map.modules.every((m) => m.dependents !== undefined)).toBe(true);
  });
});
