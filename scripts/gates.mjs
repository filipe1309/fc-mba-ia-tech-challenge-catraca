import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `catraca-f01-gates-${process.pid}-${randomUUID().slice(0, 8)}`;
const composeArgs = ['compose', '--project-name', project, '--file', 'compose.test.yaml'];

function run(args) {
  const result = spawnSync('docker', [...composeArgs, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) {
    console.error('Docker Compose could not be started. Confirm Docker is installed and running.');
    return 1;
  }
  return result.status ?? 1;
}

const result = run(['run', '--build', '--rm', 'test', 'npm', 'run', 'gates:container']);
const cleanup = run(['down', '--remove-orphans']);
const image = `${project}-test`;
const imageExists = spawnSync('docker', ['image', 'inspect', image], { cwd: root, stdio: 'ignore' }).status === 0;
const imageCleanup = imageExists
  ? spawnSync('docker', ['image', 'rm', image], { cwd: root, stdio: 'inherit' }).status ?? 1
  : 0;
process.exitCode = result === 0 ? (cleanup === 0 ? imageCleanup : cleanup) : result;