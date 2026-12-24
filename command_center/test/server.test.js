import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4397;

// http.get keeps the path as it is, where fetch() would tidy it up first.
const status = (pathname, host = '127.0.0.1') => new Promise((resolve, reject) => {
  http.get({ host, port: PORT, path: pathname }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
});

test('the server answers over IPv4 and IPv6, and a malformed address does not stop it', async (t) => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
    cwd: ROOT, env: { ...process.env, PORT, HOST: '', DB_FILE: ':memory:', CC_PASSWORD: '' },
  });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('the server did not start')));
  });
  for (const bad of ['//', '/%E0%A4%A', '/api/%']) assert.equal(await status(bad), 400, bad);
  assert.equal(await status('/api/nope'), 404);
  assert.equal(await status('/'), 200);
  assert.equal(await status('/healthz'), 200);
  const ipv6 = Object.values(os.networkInterfaces()).flat().some((a) => a.address === '::1');
  if (ipv6) assert.equal(await status('/healthz', '::1'), 200);
});
