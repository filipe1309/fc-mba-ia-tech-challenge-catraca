import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `catraca-f01-${createHash('sha256').update(root).digest('hex').slice(0, 10)}`;
const result = spawnSync(
  'docker',
  [
    'compose',
    '--project-name',
    project,
    '--file',
    'compose.yaml',
    'run',
    '--build',
    '--rm',
    'seed',
  ],
  { cwd: root, stdio: 'inherit' },
);

if (result.error) {
  console.error('Docker Compose could not be started. Start the development stack with npm run up first.');
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}