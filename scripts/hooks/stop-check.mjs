// Stop: the agent cannot finish while `npm run check` is red (when code changed).
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
if (input.stop_hook_active || !existsSync('node_modules')) process.exit(0);
const changed = spawnSync('git', ['status', '--porcelain', '--', 'src', 'migrations'], {
  encoding: 'utf8',
}).stdout.trim();
if (!changed) process.exit(0);
const r = spawnSync('npm', ['run', '--silent', 'check'], { encoding: 'utf8' });
if (r.status !== 0) {
  console.error(`npm run check FAILED. Fix and retry:\n${(r.stdout + r.stderr).slice(-4000)}`);
  process.exit(2);
}
