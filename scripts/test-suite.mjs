import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { constants as osConstants } from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const suite = process.argv[2];
const suiteRoots = new Map([
  ['unit', 'tests/unit'],
  ['integration', 'tests/integration'],
  ['concurrency', 'tests/concurrency'],
  ['acceptance', 'tests/acceptance'],
]);
const suiteRoot = suiteRoots.get(suite);

if (!suiteRoot) {
  console.error('Usage: node scripts/test-suite.mjs <unit|integration|concurrency|acceptance> [--run <test-file>]');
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
const serialOption = suite === 'acceptance' ? ' --no-file-parallelism' : '';
const testCommand = `npm run build && ./node_modules/.bin/vitest run ${target} --exclude '**/dist/**'${serialOption}`;

let activeChild;
let activePhase = 'test';
let receivedSignal;
let signalCleanup;

function handleSignal(signal) {
  if (receivedSignal) return;
  receivedSignal ??= signal;
  if (activePhase === 'test') {
    activeChild?.kill(signal);
    signalCleanup = runDocker([...composeArgs, 'down', '--remove-orphans']);
  }
}

process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));

function runDocker(args, { stdio = 'inherit' } = {}) {
  return new Promise((resolve) => {
    const child = spawn('docker', args, { cwd: root, stdio });
    activeChild = child;
    let settled = false;
    const finish = (status) => {
      if (settled) return;
      settled = true;
      if (activeChild === child) activeChild = undefined;
      resolve(status);
    };

    child.once('error', () => {
      console.error('Docker Compose could not be started. Confirm Docker is installed and running.');
      finish(1);
    });
    child.once('close', (code, signal) => {
      const signalNumber = signal ? osConstants.signals[signal] : undefined;
      finish(code ?? (signalNumber ? 128 + signalNumber : 1));
    });
  });
}

async function main() {
  let result = 1;
  let cleanup;
  let imageCleanup = 0;
  try {
    if (!receivedSignal) {
      result = await runDocker([...composeArgs, 'run', '--build', '--rm', 'test', 'sh', '-lc', testCommand]);
    }
  } catch (error) {
    console.error(error);
  }

  activePhase = 'cleanup';
  try {
    await signalCleanup;
    cleanup = await runDocker([...composeArgs, 'down', '--remove-orphans']);
    const image = `${project}-test`;
    const imageExists = await runDocker(['image', 'inspect', image], { stdio: 'ignore' });
    imageCleanup = imageExists === 0 ? await runDocker(['image', 'rm', image]) : 0;
  } catch (error) {
    console.error(error);
    cleanup ??= 1;
    if (cleanup === 0) imageCleanup = 1;
  }
  const signalNumber = receivedSignal ? osConstants.signals[receivedSignal] : undefined;
  process.exitCode = signalNumber
    ? 128 + signalNumber
    : result === 0
      ? cleanup === 0 ? imageCleanup : cleanup
      : result;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
