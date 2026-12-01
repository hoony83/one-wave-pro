// Runs the 2,346 checks of the last release with PWA, unchanged, against that release (git tag v2.2.1-pwa): node tests/preserved.mjs
// They are kept outside the published files: a copy on the website would be an installable page again.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(process.env.TEST_TMP || os.tmpdir(), 'owp-kept-'));
try {
  const git = (...a) => execFileSync('git', a, { cwd: root, maxBuffer: 1e8 });
  for (const f of git('ls-tree', '-r', '--name-only', 'v2.2.1-pwa').toString().trim().split('\n')) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), git('show', 'v2.2.1-pwa:' + f));
  }
  const r = spawnSync(process.execPath, ['tests/run.mjs'], { cwd: dir, encoding: 'utf8' });
  process.stdout.write(r.stdout + r.stderr);
  const n = Number(/ALL PASSED: (\d+) checks ok, 0 failed/.exec(r.stdout)?.[1]);
  console.log(n === 2346 ? 'PRESERVED: all 2346 checks are there and pass' : 'FAILED: expected 2346 passing checks, got ' + n);
  process.exitCode = n === 2346 && r.status === 0 ? 0 : 1;
} finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
