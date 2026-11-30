import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const suite = process.argv[2];
const suiteRoots = new Map([
  ['unit', 'tests/unit'],
  ['integration', 'tests/integration'],
  ['concurrency', 'tests/concurrency'],
]);
const suiteRoot = suiteRoots.get(suite);

if (!suiteRoot) {
  console.error('Usage: node scripts/test-suite.mjs <unit|integration|concurrency> [--run <test-file>]');
  process.exit(2);
}

const requestedFile = process.argv.slice(3).find((argument) => argument !== '--run');
if (requestedFile && (
  !requestedFile.startsWith(`${suiteRoot}/`) ||
  !requestedFile.endsWith('.test.ts') ||
  !/^[A-Za-z0-9._/-]+$/.test(requestedFile) ||
  requestedFile.split('/').includes('..')
)) {
  console.error(`Test file must be a TypeScript test under ${suiteRoot}.`);
  process.exit(2);
}

const target = requestedFile ?? suiteRoot;
const project = `catraca-${suite}-tests-${process.pid}-${randomUUID().slice(0, 8)}`;
const composeArgs = ['compose', '--project-name', project, '--file', 'compose.test.yaml'];
const testCommand = `npm run build && ./node_modules/.bin/vitest run ${target} --exclude '**/dist/**'`;

function run(args, options = {}) {
  const result = spawnSync('docker', [...composeArgs, ...args], {
    cwd: root,
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    console.error('Docker Compose could not be started. Confirm Docker is installed and running.');
    return 1;
  }
  return result.status ?? 1;
}

const result = run(['run', '--build', '--rm', 'test', 'sh', '-lc', testCommand]);
const cleanup = run(['down', '--remove-orphans']);
const image = `${project}-test`;
const imageExists = spawnSync('docker', ['image', 'inspect', image], { cwd: root, stdio: 'ignore' }).status === 0;
const imageCleanup = imageExists
  ? spawnSync('docker', ['image', 'rm', image], { cwd: root, stdio: 'inherit' }).status ?? 1
  : 0;
process.exitCode = result === 0 ? (cleanup === 0 ? imageCleanup : cleanup) : result;
