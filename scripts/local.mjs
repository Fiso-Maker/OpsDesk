import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const mode = process.argv[2];
if (!['test', 'demo'].includes(mode)) throw new Error('Expected test or demo.');
const testing = mode === 'test';
const root = fileURLToPath(new URL('../', import.meta.url));
const state = path.join(root, '.local');
await mkdir(state, { recursive: true });
const dataDir = testing ? await mkdtemp(path.join(state, 'test-')) : path.join(state, 'demo');
const probe = createServer();
await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
const dbPort = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const dbName = testing ? 'opsdesk_test' : 'opsdesk_demo';
const postgres = new EmbeddedPostgres({
  databaseDir: dataDir, port: dbPort, user: 'opsdesk', password: 'local_demo_only',
  persistent: !testing, authMethod: 'scram-sha-256',
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
  postgresFlags: ['-h', '127.0.0.1'],
  onLog: message => { if (process.env.PG_VERBOSE) process.stderr.write(message); },
});
let child;
try {
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) await postgres.initialise();
  await postgres.start();
  const admin = postgres.getPgClient('postgres', '127.0.0.1');
  await admin.connect();
  try {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!found.rowCount) await admin.query('CREATE DATABASE ' + dbName);
    const { rows } = await admin.query('SHOW server_version');
    console.log('PostgreSQL ' + rows[0].server_version + ' | ' + dbName);
  } finally { await admin.end(); }
  const args = testing
    ? ['node_modules/jest/bin/jest.js', '--runInBand', ...process.argv.slice(3)]
    : ['dist/api/main.js'];
  child = spawn(process.execPath, args, {
    cwd: root, stdio: 'inherit', env: {
      ...process.env, HOST: '127.0.0.1', WEB_DIST: path.join(root, 'web', 'dist'),
      DATABASE_URL: `postgresql://opsdesk:local_demo_only@127.0.0.1:${dbPort}/${dbName}`,
    },
  });
  process.once('SIGINT', () => child.kill());
  process.once('SIGTERM', () => child.kill());
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 0 : 1)));
  });
} finally {
  await postgres.stop();
}
