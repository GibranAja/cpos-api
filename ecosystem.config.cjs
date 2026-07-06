// PM2 cluster runtime config (§16). Scale workers via WEB_CONCURRENCY env
// (default: one per CPU). Stateless workers → safe to run N of them.
module.exports = {
  apps: [
    {
      name: 'kasircia-api',
      script: 'dist/src/server.js',
      instances: process.env.WEB_CONCURRENCY || 'max',
      exec_mode: 'cluster',
      max_memory_restart: '400M',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
