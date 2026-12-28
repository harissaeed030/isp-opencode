import { spawn } from 'node:child_process';

const procs = [
  spawn(process.execPath, ['--watch', 'server/index.js'], { stdio: 'inherit', env: { ...process.env, PORT: process.env.PORT || '3000' } }),
  spawn('corepack', ['pnpm', 'exec', 'vite', '--config', 'client/vite.config.ts'], { stdio: 'inherit' }),
];

const stop = () => { for (const p of procs) { try { p.kill(); } catch {} } process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { if (code) { console.error(`Process exited with ${code}`); stop(); } });
