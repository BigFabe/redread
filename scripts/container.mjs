// Runs the web app and the worker in one container.
// Signals are forwarded to both; if either exits, the other is stopped and the
// container exits so the restart policy brings both back together.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = process.env.PORT || '3210';
const services = [
  { name: 'web', cwd: root, args: ['node_modules/next/dist/bin/next', 'start', 'apps/web', '--hostname', '0.0.0.0', '--port', port] },
  { name: 'worker', cwd: `${root}apps/worker`, args: [`${root}node_modules/tsx/dist/cli.mjs`, 'index.ts'] },
];

let stopping = false;
let exitCode = 0;
const running = new Map();

function stopAll(signal) {
  for (const child of running.values()) child.kill(signal);
}

for (const service of services) {
  const child = spawn(process.execPath, service.args, { cwd: service.cwd, stdio: 'inherit', env: process.env });
  running.set(service.name, child);
  child.on('exit', (code, signal) => {
    running.delete(service.name);
    if (!stopping) {
      console.error(`redread ${service.name} exited (${signal ?? code}); stopping container.`);
      stopping = true;
      exitCode = code || 1;
      stopAll('SIGTERM');
    }
    if (running.size === 0) process.exit(exitCode);
  });
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => { stopping = true; stopAll(signal); });
}
