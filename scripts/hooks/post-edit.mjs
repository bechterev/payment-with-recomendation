// PostToolUse: after editing a file, run prettier + eslint --fix and return errors to the agent.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const file = String(input.tool_input?.file_path ?? '');
if (!/\.(ts|js|json|md)$/.test(file) || !existsSync(file) || !existsSync('node_modules'))
  process.exit(0);
spawnSync('npx', ['prettier', '--write', file], { encoding: 'utf8' });
if (/\.ts$/.test(file)) {
  const r = spawnSync('npx', ['eslint', '--fix', '--max-warnings', '0', file], {
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    console.error(`eslint:\n${r.stdout}${r.stderr}`);
    process.exit(2);
  }
}
