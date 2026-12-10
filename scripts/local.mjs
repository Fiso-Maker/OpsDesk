import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const mode = process.argv[2];
if (!['test', 'benchmark', 'demo', 'stop'].includes(mode)) throw new Error('Expected test, benchmark, demo or stop.');
const temporary = mode === 'test' || mode === 'benchmark';
const root = fileURLToPath(new URL('../', import.meta.url));
const state = path.join(root, '.local');
await mkdir(state, { recursive: true });
const stopFile = path.join(state, 'stop-demo');
if (mode === 'stop') {
  if (existsSync(path.join(state, 'demo', 'postmaster.pid'))) {
    await writeFile(stopFile, '');
    console.log('로컬 데모에 종료를 요청했습니다.');
  } else {
    console.log('실행 중인 로컬 데모가 없습니다.');
  }
  process.exit(0);
}
const dataDir = temporary ? await mkdtemp(path.join(state, mode + '-')) : path.join(state, 'demo');
const probe = createServer();
await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
const dbPort = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const dbName = { test: 'opsdesk_test', benchmark: 'opsdesk_bench_before', demo: 'opsdesk_demo' }[mode];
const pgPlatform = process.platform === 'win32' ? 'windows' : process.platform;
const { pg_ctl: pgCtl, initdb } = await import(`@embedded-postgres/${pgPlatform}-${process.arch}`);
function native(command, args) {
  return new Promise((resolve, reject) => {
    const subprocess = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
    subprocess.once('error', reject);
    subprocess.once('exit', code => code === 0 ? resolve() : reject(new Error(path.basename(command) + ' exited: ' + code)));
  });
}
const control = (...args) => native(pgCtl, ['-D', dataDir, ...args]);
let child;
let stopTimer;
let started = false;
let interrupted = false;
function interrupt() { interrupted = true; child?.kill(); }
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
try {
  if (!existsSync(path.join(dataDir, 'PG_VERSION'))) {
    const pwFile = path.join(state, 'init-' + randomUUID());
    await writeFile(pwFile, 'local_demo_only\n', { flag: 'wx', mode: 0o600 });
    try {
      await native(initdb, ['-D', dataDir, '--username=opsdesk', '--auth=scram-sha-256',
        '--pwfile=' + pwFile, '--encoding=UTF8', '--locale=C']);
    } finally { await unlink(pwFile); }
  }
  if (interrupted) throw new Error('Startup interrupted.');
  await control('start', '-w', '-t', '20', '-l', path.join(dataDir, 'server.log'),
    '-o', `-p ${dbPort} -h 127.0.0.1`);
  started = true;
  const admin = new pg.Client({ database: 'postgres', user: 'opsdesk', password: 'local_demo_only',
    host: '127.0.0.1', port: dbPort, connectionTimeoutMillis: 5000 });
  await admin.connect();
  try {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (!found.rowCount) await admin.query('CREATE DATABASE ' + dbName);
    const { rows } = await admin.query('SHOW server_version');
    console.log('PostgreSQL ' + rows[0].server_version + ' | ' + dbName);
  } finally { await admin.end(); }
  const args = {
    test: ['node_modules/jest/bin/jest.js', '--runInBand', ...process.argv.slice(3)],
    benchmark: ['scripts/benchmark-audit.mjs'],
    demo: ['dist/api/main.js'],
  }[mode];
  if (interrupted) throw new Error('Startup interrupted.');
  if (mode === 'demo') {
    await rm(stopFile, { force: true });
    stopTimer = setInterval(() => { if (existsSync(stopFile)) interrupt(); }, 500);
    console.log('OpsDesk URL: http://127.0.0.1:' + (process.env.PORT || 3000));
  }
  child = spawn(process.execPath, args, {
    cwd: root, stdio: 'inherit', env: {
      ...process.env, HOST: '127.0.0.1', WEB_DIST: path.join(root, 'web', 'dist'),
      DATABASE_URL: `postgresql://opsdesk:local_demo_only@127.0.0.1:${dbPort}/${dbName}`,
    },
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => resolve(interrupted && !temporary ? 0 : code ?? 1));
  });
} finally {
  clearInterval(stopTimer);
  if (started) await control('stop', '-w', '-t', '20', '-m', 'fast');
  if (temporary && path.dirname(dataDir) === state && !existsSync(path.join(dataDir, 'postmaster.pid'))) {
    await rm(dataDir, { recursive: true, force: true });
  }
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
