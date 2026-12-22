// Runs the conformance test against a throwaway PostgreSQL. The binaries come
// from the embedded-postgres package and the data lives in a temporary folder;
// nothing is installed on the system.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';

const root = join(import.meta.dirname, '..');
const port = await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port: free } = probe.address();
    probe.close(() => resolve(free));
  });
});

const home = await mkdtemp(join(tmpdir(), 'cabo-de-guerra-'));
const data = join(home, 'data');
let output = '';

// initdb goes through the package. The server is started with pg_ctl, which on
// Windows drops administrator rights first; postgres.exe refuses to run with them.
const cluster = new EmbeddedPostgres({
  databaseDir: data,
  user: 'postgres',
  password: 'postgres',
  persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  onLog: (message) => (output += message),
  onError: (message) => (output += message),
});
const os = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const { pg_ctl: pgCtl } = await import(`@embedded-postgres/${os}-${process.arch}`);
const control = (...args) => spawnSync(pgCtl, ['-D', data, '-w', ...args], { stdio: 'ignore' }).status;

let status = 1;
let started = false;
try {
  await cluster.initialise();
  const options = `-p ${port} -c listen_addresses=127.0.0.1 -c fsync=off -c autovacuum=off`;
  started = control('-l', join(home, 'server.log'), '-o', options, 'start') === 0;
  if (!started) throw new Error('PostgreSQL did not start');
  status = await new Promise((resolve) => {
    spawn(
      process.execPath,
      [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.conformance.config.ts', ...process.argv.slice(2)],
      {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, CABO_PG_URL: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` },
      },
    ).once('exit', (code) => resolve(code ?? 1));
  });
} catch (error) {
  console.error(output);
  console.error(error);
} finally {
  if (started) control('-m', 'immediate', 'stop');
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
process.exit(status);
