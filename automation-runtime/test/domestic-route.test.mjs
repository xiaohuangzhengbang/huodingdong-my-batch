import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as routes from '../src/domestic-route.mjs';

test('the Darwin branch reads the configured Unix socket, including quoted paths and relative socket names', () => {
  const file = '/Users/operator/Library/Application Support/Clash/clash-verge.yaml';
  const config = '\uFEFFexternal-controller-unix: "/private/tmp/Clash Verge/core.sock" # runtime\r\n' +
    'external-controller-pipe: \\\\.\\pipe\\windows-only\r\n';
  assert.equal(routes.clashControllerSocket(config, file, 'darwin'), '/private/tmp/Clash Verge/core.sock');
  assert.equal(routes.clashControllerSocket("external-controller-unix: 'core.sock'", file, 'darwin'),
    '/Users/operator/Library/Application Support/Clash/core.sock');
  assert.throws(() => routes.clashControllerSocket('external-controller: 0.0.0.0:9090', file, 'darwin'), /Unix socket/);
});

test('domestic checks read only the local controller and keep mixed routes blocked', async t => {
  const dir = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'hdd-ipc-'));
  const pipeName = 'hdd-test-' + process.pid + '-' + Date.now();
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\' + pipeName : join(dir, 'core.sock');
  const key = process.platform === 'win32' ? 'external-controller-pipe' : 'external-controller-unix';
  const path = join(dir, 'clash-verge.yaml');
  writeFileSync(path, key + ': ' + socket + '\n');
  const requests = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url]);
    const replies = {
      '/configs': { mode: 'rule' },
      '/connections': { connections: [{ metadata: { host: 'www.huodingdong.com' }, chains: ['PROXY'] }] },
      '/rules': { rules: ['yangkeduo.com', 'pinduoduo.com', 'pddpic.com'].map(payload =>
        ({ type: 'DomainSuffix', payload, proxy: 'DIRECT' })) }
    };
    response.end(JSON.stringify(replies[request.url]));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  const result = await routes.checkDomesticRoutes(path, { allowRuleProof: true });
  assert.deepEqual(result.pdd, { connections: 0, status: 'direct', proof: 'active_domain_rules' });
  assert.deepEqual(result.erp, { connections: 1, status: 'mixed_or_non_direct' });
  assert.deepEqual(requests.sort(), [['GET', '/configs'], ['GET', '/connections'], ['GET', '/rules']]);
});
