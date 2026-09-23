// pm2 process file for the production host. Start/refresh with:
//   pm2 startOrReload ecosystem.config.cjs && pm2 save
// `pm2 reload` restarts cluster instances one at a time, waiting for each new
// one to report ready, so a deploy never leaves the site without a live process.
// The backend runs two cluster instances: it is small and it is where the
// booking stampede lands. The frontend runs one forked process (`next start`
// is not reliable under pm2 cluster mode); it holds no state and restarts in ~2 s.

module.exports = {
  apps: [
    {
      name: 'exam-backend',
      cwd: __dirname + '/backend',
      script: 'src/index.js',
      exec_mode: 'cluster',
      instances: 2,
      wait_ready: true,          // index.js sends 'ready' once listening
      listen_timeout: 15000,
      kill_timeout: 12000,       // > the 10 s drain in index.js
      max_memory_restart: '250M',
      node_args: '--max-old-space-size=192',
      exp_backoff_restart_delay: 200,
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'exam-frontend',
      cwd: __dirname + '/frontend',
      script: 'node_modules/next/dist/bin/next',
      args: 'start -H 127.0.0.1 -p 3000',
      exec_mode: 'fork',
      instances: 1,
      kill_timeout: 8000,
      max_memory_restart: '300M',
      node_args: '--max-old-space-size=256',
      exp_backoff_restart_delay: 200,
      env: { NODE_ENV: 'production' },
    },
  ],
};
