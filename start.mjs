// Production entry point: runs the web app (React + /api) on $PORT and the
// WhatsApp worker on loopback, so one service serves both.
import { spawn } from 'node:child_process';

const PORT = process.env.PORT || '8080';
const WORKER_PORT = PORT === '8081' ? '8082' : '8081';

const run = (script, env) => spawn(process.execPath, [script], { stdio: 'inherit', env: { ...process.env, ...env } });

const children = [
  run('whatsapp-service/server.js', {
    HOST: '127.0.0.1',
    PORT: WORKER_PORT,
    NODE_OPTIONS: '--max-old-space-size=192',
  }),
  run('build/server.mjs', {
    PORT,
    NODE_ENV: 'production',
    WHATSAPP_SERVICE_URL: `http://127.0.0.1:${WORKER_PORT}`,
  }),
];

let stopping = false;
let exitCode = 0;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill(signal);
}

process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));

let running = children.length;
for (const child of children) {
  child.on('exit', (code) => {
    // Either process ending on its own takes the container down so Railway restarts it.
    if (!stopping) {
      exitCode = code || 1;
      stop('SIGTERM');
    }
    if (--running === 0) process.exit(exitCode);
  });
}
