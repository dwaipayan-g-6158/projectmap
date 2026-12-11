import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Telemetry } from '../src/telemetry';

// ProjectMap ships with no telemetry endpoint: nothing is collected or sent
// unless the user names their own endpoint in PROJECTMAP_TELEMETRY_ENDPOINT.
describe('Telemetry with no endpoint configured', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projectmap-telemetry-none-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const make = (env: Record<string, string>, fetchImpl: typeof globalThis.fetch) =>
    new Telemetry({ dir, env, fetchImpl, stderr: () => {}, installExitHook: false, devBuild: false });

  it('is off by default', () => {
    const t = make({}, vi.fn() as unknown as typeof globalThis.fetch);
    expect(t.getStatus()).toMatchObject({ enabled: false, decidedBy: 'default' });
  });

  it('sends nothing, even when PROJECTMAP_TELEMETRY=1 turns it on', async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    const envs: Record<string, string>[] = [{}, { PROJECTMAP_TELEMETRY: '1' }];
    for (const env of envs) {
      const t = make(env, fetchSpy as unknown as typeof globalThis.fetch);
      t.recordLifecycle('install', { targets: ['claude'], scope: 'local', kind: 'fresh' });
      await t.flushNow();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
