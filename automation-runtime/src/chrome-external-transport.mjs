import { readFile, writeFile, rename } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

let sequence = 0;
const directories = new Set();

export function connectExternalChromeDirectory({ directory, timeoutMs = 30000 }) {
  directory = resolve(directory);
  if (!directories.has(directory)) {
    writeFileSync(resolve(directory, 'batch-session.json'), JSON.stringify({ pid: process.pid }), { flag: 'wx' });
    directories.add(directory);
  }
  let closed = false;
  return {
    async call(name, args) {
      if (closed) throw Error('External Chrome connection closed');
      if (!/^mcp__chrome_devtools__[a-z_]+$/.test(name)) throw Error('Unsupported external Chrome tool');
      const id = ++sequence;
      const request = resolve(directory, id + '.request.json');
      await writeFile(request + '.tmp', JSON.stringify({ id, name, args }), { flag: 'wx' });
      await rename(request + '.tmp', request);
      const deadline = Date.now() + timeoutMs;
      const response = resolve(directory, id + '.response.json');
      while (!closed && Date.now() < deadline) {
        let raw;
        try { raw = await readFile(response, 'utf8'); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          await delay(80);
          continue;
        }
        const message = JSON.parse(raw);
        if (message.id !== id) throw Error('External Chrome response ID mismatch');
        if (typeof message.error === 'string') throw Error(message.error);
        return message.result;
      }
      throw Error('External Chrome timed out: ' + name);
    },
    close() { closed = true; }
  };
}
