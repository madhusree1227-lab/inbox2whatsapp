// Production entry point: runs the web app (React + /api) on $PORT and the
// WhatsApp worker on an internal port, or runs worker-only on $PORT when
// SERVICE_ROLE=worker (or WORKER_ONLY=true) is set.
import { spawn } from 'node:child_process';

const rawPort = Number(process.env.PORT);
const PORT = String(Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 8080);
const WORKER_ONLY =
  (process.env.SERVICE_ROLE || '').trim().toLowerCase() === 'worker' ||
  (process.env.WORKER_ONLY || '').trim().toLowerCase() === 'true';
const WORKER_PORT = PORT === '8081' ? '8082' : '8081';

const run = (script, env) => spawn(process.execPath, [script], { stdio: 'inherit', env: { ...process.env, ...env } });

const children = WORKER_ONLY
  ? [
      run('whatsapp-service/server.js', {
        HOST: '0.0.0.0',
        PORT,
        NODE_OPTIONS: '--max-old-space-size=256',
      }),
    ]
  : [
      run('whatsapp-service/server.js', {
        HOST: '0.0.0.0',
        PORT: WORKER_PORT,
        NODE_OPTIONS: '--max-old-space-size=256',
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
