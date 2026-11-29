import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

function chromeToolName(name) {
  const tool = /^mcp__chrome_devtools__([a-z_]+)$/.exec(name)?.[1];
  if (!tool) throw Error('Unsupported browser tool');
  return tool;
}

async function loadInstalledDaemon(entry) {
  // The installed Chrome tool version is pinned by setup:chrome. Use its own
  // daemon client so the full MCP tool schema remains available over the local pipe.
  const bin = pathToFileURL(entry);
  const [client, utils, { VERSION }] = await Promise.all([
    import(new URL('../daemon/client.js', bin).href),
    import(new URL('../daemon/utils.js', bin).href),
    import(new URL('../version.js', bin).href)
  ]);
  return { ...client, isDaemonRunning: utils.isDaemonRunning, version: VERSION };
}

export function createBatchChromeSession({ entry, scope, logFile, onAttachWaiting, existingOnly = false,
  platform = process.platform, loadDaemon = loadInstalledDaemon }) {
  const id = createHash('sha256').update('huodingdong:' + scope).digest('hex').slice(0, 20);
  const browserArgs = ['--autoConnect', '--no-usage-statistics'];
  let provider;
  const daemon = () => (provider ??= loadDaemon(entry));
  async function command(service, request, timeout) {
    const response = await service.sendCommand(request, id, timeout);
    if (!response.success) throw Error('Local Chrome daemon: ' + response.error);
    return JSON.parse(response.result);
  }
  async function status(service) {
    const state = await command(service, { method: 'status' }, 5000);
    const flags = state.args?.filter(arg => !arg.startsWith('--logFile='));
    if (state.version !== service.version || JSON.stringify(flags) !== JSON.stringify(browserArgs)) {
      throw Error('The retained Chrome session does not match this batch connection');
    }
    return state;
  }
  return {
    async connect() {
      const service = await daemon();
      const reused = service.isDaemonRunning(id);
      if (!reused && existingOnly) throw Error('No retained Chrome session for the specified task');
      if (!reused) await service.startDaemon([...browserArgs, ...(logFile ? ['--logFile=' + logFile] : [])], id);
      const state = await status(service);
      const invoke = (tool, args, timeout = 35000) => command(service, { method: 'invoke_tool', tool, args }, timeout);
      const waiting = onAttachWaiting ? setTimeout(onAttachWaiting, 4000) : null;
      try {
        const pages = await invoke('list_pages', {}, 65000);
        if (pages?.isError || !Array.isArray(pages?.content)) {
          throw Error('Chrome attachment failed: ' + (pages?.content?.[0]?.text ?? 'invalid page inventory'));
        }
      } catch (error) {
        if (platform === 'darwin' && /DevToolsActivePort|EPERM|EACCES|operation not permitted/i.test(error.message)) {
          throw Error('Chrome 本机连接失败。请确认 Chrome 已运行并开启远程调试，' +
            '在系统设置 → 隐私与安全性 → 文件与文件夹检查启动终端对 Google Chrome 的访问权限。 ' +
            error.message, { cause: error });
        }
        throw error;
      } finally { clearTimeout(waiting); }
      let closed = false;
      return {
        session: { pid: state.pid, started_at: state.startDate, reused },
        call(name, args) {
          if (closed) throw Error('Chrome client is closed');
          return invoke(chromeToolName(name), args);
        },
        close() { closed = true; }
      };
    },
    async release() {
      if (existingOnly) throw Error('Cannot release a borrowed Chrome session');
      const service = await daemon();
      if (!service.isDaemonRunning(id)) return false;
      await status(service);
      await service.stopDaemon(id);
      return true;
    }
  };
}

// Connect the fixed executor to an explicitly selected, locally installed MCP server.
export async function connectChromeTools({ entry, port, timeoutMs = 35000, logFile, onAttachWaiting }) {
  if (typeof entry !== 'string' || !entry) throw Error('Chrome DevTools MCP entry is required');
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw Error('Invalid loopback browser port');
  }
  const args = port === undefined ? ['--autoConnect'] : ['--browserUrl', 'http://127.0.0.1:' + port];
  if (logFile) args.push('--logFile', logFile);
  const child = spawn(process.execPath, [entry, ...args, '--no-usage-statistics'], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true
  });
  const pending = new Map();
  let sequence = 0;
  let stopped = false;
  function stop(error) {
    if (stopped) return;
    stopped = true;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
    child.kill();
  }
  child.on('error', stop);
  child.stdin.on('error', stop);
  child.on('exit', () => stop(Error('Chrome tool server exited')));
  createInterface({ input: child.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  });
  const send = value => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
  const request = (method, params, deadline = timeoutMs) => new Promise((resolve, reject) => {
    if (stopped) { reject(Error('Chrome tool server is closed')); return; }
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('Chrome tool request timed out: ' + (params?.name ?? method)));
    }, deadline);
    pending.set(id, { resolve, reject, timer });
    send({ id, method, params });
  });
  try {
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {},
      clientInfo: { name: 'my-batch-runtime', version: '1.0.0' } });
    send({ method: 'notifications/initialized' });
    // The MCP handshake does not attach to Chrome. Attach with a read-only
    // request before any tool tries to create or navigate a page.
    const waiting = port === undefined && onAttachWaiting ? setTimeout(onAttachWaiting, 4000) : null;
    let browser;
    try {
      const attempts = port === undefined ? 3 : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        browser = await request('tools/call', { name: 'list_pages', arguments: {} },
          port === undefined ? 65000 : timeoutMs);
        const reason = browser?.content?.[0]?.text ?? '';
        if (!browser?.isError || !/timed out.*waiting for the browser connection/i.test(reason)) break;
      }
    } catch (error) {
      if (port !== undefined || !error.message.startsWith('Chrome tool request timed out')) throw error;
      throw Error('Chrome attachment timed out. In the existing Chrome window, check the remote debugging permission prompt.', { cause: error });
    } finally {
      clearTimeout(waiting);
    }
    if (browser?.isError || !Array.isArray(browser?.content)) {
      const reason = browser?.content?.[0]?.text ?? 'invalid page inventory';
      const hint = port === undefined && /timed out.*browser connection/i.test(reason)
        ? ' In the existing Chrome window, allow this local connection if the remote debugging prompt is shown.'
        : '';
      throw Error('Chrome attachment failed: ' + reason + hint);
    }
  } catch (error) { stop(error); throw error; }
  return {
    listTools: () => request('tools/list', {}),
    call: (name, args) => request('tools/call', { name: chromeToolName(name), arguments: args }),
    close: () => stop(Error('Chrome tool connection closed'))
  };
}
