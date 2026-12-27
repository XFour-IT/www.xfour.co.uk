import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// XFO-5636: the Worker x4-website-preview was deleted on 15 Dec 2026 (XFO-2850), so its
// name is no longer on LEGACY_NON_PROD. A new Worker by that name must fail the
// one-Worker rule like any other -preview name.
// Same case as app-starter's src/config/workerConfig.test.ts.
const script = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'worker-config.mjs');

function check(name) {
  const root = mkdtempSync(join(tmpdir(), 'worker-config-'));
  try {
    mkdirSync(join(root, 'backend'));
    writeFileSync(
      join(root, 'backend', 'wrangler.toml'),
      `name = "${name}"\nworkers_dev = true\npreview_urls = true\nroutes = []\n`,
    );
    const r = spawnSync('node', [script, 'check', '--root', root], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test' },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('LEGACY_NON_PROD: x4-website-preview fails, the Worker was deleted (XFO-2850), so a new one by that name is not legacy', () => {
  const { code, out } = check('x4-website-preview');
  assert.match(out, /ends in -preview/);
  assert.equal(code, 1);
});
