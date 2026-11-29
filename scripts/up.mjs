import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = `catraca-f01-${createHash('sha256').update(root).digest('hex').slice(0, 10)}`;
const composeArgs = ['compose', '--project-name', project, '--file', 'compose.yaml'];
const hostPort = process.env.CATRACA_HTTP_PORT ?? '3000';

function run(args) {
  const result = spawnSync('docker', [...composeArgs, ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) {
    console.error('Docker Compose could not be started. Confirm Docker is installed and running.');
    return 1;
  }
  return result.status ?? 1;
}

async function waitForHealthy(service, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listed = spawnSync('docker', [...composeArgs, 'ps', '-q', service], {
      cwd: root,
      encoding: 'utf8',
    });
    const containerId = listed.stdout.trim();
    if (listed.status === 0 && containerId) {
      const state = spawnSync('docker', ['inspect', '--format', '{{.State.Health.Status}}', containerId], {
        cwd: root,
        encoding: 'utf8',
      });
      if (state.stdout.trim() === 'healthy') return true;
      if (state.stdout.trim() === 'unhealthy') return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function main() {
  if (!/^\d+$/.test(hostPort) || Number(hostPort) < 1 || Number(hostPort) > 65535) {
    console.error('CATRACA_HTTP_PORT must be an integer from 1 through 65535.');
    return 1;
  }
  if (run(['build', 'init', 'seed', 'web', 'worker']) !== 0) return 1;
  if (run(['up', '-d', 'db']) !== 0 || !(await waitForHealthy('db'))) {
    console.error('PostgreSQL did not become healthy.');
    run(['down', '--remove-orphans']);
    return 1;
  }
  if (run(['run', '--rm', 'init']) !== 0) {
    console.error('Database migration or identity seed failed.');
    run(['down', '--remove-orphans']);
    return 1;
  }
  if (run(['up', '-d', 'web', 'worker']) !== 0) {
    run(['down', '--remove-orphans']);
    return 1;
  }
  for (const service of ['web', 'worker']) {
    if (!(await waitForHealthy(service))) {
      run(['logs', '--no-color', service]);
      console.error(`${service} did not become healthy.`);
      run(['down', '--remove-orphans']);
      return 1;
    }
  }
  console.log(`Catraca F01 services are healthy at http://localhost:${hostPort}.`);
  return 0;
}

process.exitCode = await main();