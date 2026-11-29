import test from 'node:test';
import assert from 'node:assert/strict';
import * as transport from '../src/chrome-tool-transport.mjs';

function fakeDaemon() {
  const sessions = new Map();
  const history = [];
  let pid = 100;
  return {
    version: '1.13.0', history,
    isDaemonRunning: id => sessions.has(id),
    async startDaemon(args, id) {
      assert.match(id, /^[a-fA-F0-9-]+$/);
      assert.equal(sessions.has(id), false);
      const state = { args, pid: ++pid, startDate: '2026-11-28T02:00:00Z', version: this.version };
      sessions.set(id, state);
      history.push(['start', id]);
    },
    async sendCommand(request, id) {
      const state = sessions.get(id);
      assert.ok(state);
      history.push([request.method, id, request.tool]);
      return { success: true, result: JSON.stringify(request.method === 'status' ? state : {
        content: [{ type: 'text', text: request.tool }]
      }) };
    },
    async stopDaemon(id) {
      history.push(['stop', id]);
      sessions.delete(id);
    }
  };
}

test('separate batch commands reuse the approved Chrome server until the batch releases it', async () => {
  const daemon = fakeDaemon();
  const options = { entry: '/local/bin/chrome-devtools-mcp.js', scope: '/runs/batch-a/task.json', loadDaemon: async () => daemon };
  const first = await transport.createBatchChromeSession(options).connect();
  assert.equal(first.session.reused, false);
  first.close();

  const batch = transport.createBatchChromeSession(options);
  const second = await batch.connect();
  assert.equal(second.session.reused, true);
  assert.equal(second.session.pid, first.session.pid);
  assert.equal((await second.call('mcp__chrome_devtools__fill_form', {})).content[0].text, 'fill_form');
  assert.equal(daemon.history.filter(([method]) => method === 'start').length, 1);
  assert.equal(await batch.release(), true);
  assert.equal(await batch.release(), false);
});

test('a timed-out attach makes one read-only request and keeps the same daemon for resuming', async () => {
  const daemon = fakeDaemon();
  const send = daemon.sendCommand.bind(daemon);
  daemon.sendCommand = async (request, id) => request.method === 'invoke_tool'
    ? (daemon.history.push(['attach', id]), { success: true, result: JSON.stringify({
      isError: true, content: [{ type: 'text', text: 'waiting for the browser connection' }]
    }) }) : send(request, id);
  const options = { entry: '/local/bin/chrome-devtools-mcp.js', scope: '/runs/batch-b/task.json', loadDaemon: async () => daemon };
  await assert.rejects(transport.createBatchChromeSession(options).connect(), /waiting for the browser connection/);
  assert.equal(daemon.history.filter(([method]) => method === 'attach').length, 1);
  assert.ok(daemon.isDaemonRunning(daemon.history[0][1]));
});

test('an existing-only attach borrows the native connection without starting or stopping the daemon', async () => {
  const daemon = fakeDaemon();
  const options = { entry: '/local/bin/chrome-devtools-mcp.js', scope: '/runs/already-authorized/task.json',
    loadDaemon: async () => daemon };
  const borrowed = transport.createBatchChromeSession({ ...options, existingOnly: true });
  await assert.rejects(borrowed.connect(), /no retained Chrome session/i);
  assert.deepEqual(daemon.history, []);

  const original = await transport.createBatchChromeSession(options).connect();
  const reused = await borrowed.connect();
  assert.deepEqual(reused.session, { ...original.session, reused: true });
  reused.close();
  await assert.rejects(borrowed.release(), /borrowed Chrome session/i);
  assert.equal(daemon.history.filter(([method]) => method === 'start').length, 1);
  assert.ok(!daemon.history.some(([method]) => method === 'stop'));
  original.close();
});

test('macOS Chrome privacy errors explain the local permission and preserve the same anchor for resume', async () => {
  const daemon = fakeDaemon();
  const send = daemon.sendCommand.bind(daemon);
  let denied = true;
  daemon.sendCommand = async (request, id) => denied && request.method === 'invoke_tool'
    ? { success: false, error: 'EPERM: DevToolsActivePort' } : send(request, id);
  const options = { entry: '/Users/operator/ERP/chrome-devtools-mcp.js',
    scope: '/Users/operator/ERP/runs/shop-template/task.json', platform: 'darwin', loadDaemon: async () => daemon };
  await assert.rejects(transport.createBatchChromeSession(options).connect(), /隐私与安全性.*文件与文件夹/);
  denied = false;
  const resumed = await transport.createBatchChromeSession(options).connect();
  assert.equal(resumed.session.reused, true);
  assert.equal(daemon.history.filter(([method]) => method === 'start').length, 1);
  resumed.close();
});
