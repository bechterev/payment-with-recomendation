// PreToolUse: blocks dangerous actions. exit 2 = block, stderr goes back to the agent.
import { readFileSync } from 'node:fs';
const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const ti = input.tool_input ?? {};
const deny = (msg) => {
  console.error(`BLOCKED: ${msg}`);
  process.exit(2);
};

const file = String(ti.file_path ?? '');
if (file) {
  if (/(^|\/)\.env(\.|$)/.test(file) && !file.endsWith('.env.example'))
    deny('.env* files must not be edited');
  if (/(^|\/)migrations\/.+\.(sql|ts|js)$/.test(file) && input.tool_name === 'Edit')
    deny('Existing migrations are never edited: create a new migration.');
  if (
    /(^|\/)(eslint\.config\.js|tsconfig\.json|\.dependency-cruiser\.cjs|vitest\.config\.ts)$/.test(
      file,
    )
  )
    deny('Quality configs must not be changed without explicit user permission. Ask the user.');
}
const cmd = String(ti.command ?? '');
if (cmd) {
  if (/--no-verify|-n\b.*git commit/.test(cmd))
    deny('--no-verify is forbidden: quality hooks are mandatory.');
  if (/git\s+push\s+.*(--force|-f\b)/.test(cmd)) deny('force push is forbidden.');
  if (/git\s+reset\s+--hard|rm\s+-rf\s+(\/|~|\.)/.test(cmd))
    deny('destructive command is forbidden.');
  if (/(cat|less|head|tail|source)\s+.*\.env(\s|$)/.test(cmd)) deny('reading .env is forbidden.');
}
