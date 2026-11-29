import { readFileSync, readdirSync } from 'node:fs';
import { get } from 'node:http';
import { posix } from 'node:path';

export function directDomainRule(rules, host) {
  for (const { type, payload, proxy } of rules) {
    const domain = String(payload).toLowerCase();
    if (type === 'Domain' || type === 'DomainSuffix' || type === 'DomainKeyword') {
      const matches = type === 'Domain' ? host === domain
        : type === 'DomainSuffix' ? host === domain || host.endsWith('.' + domain) : host.includes(domain);
      if (matches) return proxy === 'DIRECT';
    } else {
      return false;
    }
  }
  return false;
}

function socketSetting(config, key) {
  const line = new RegExp('^' + key + ':[ \\t]*([^\\r\\n]*)', 'm')
    .exec(config.replace(/^\uFEFF/, ''))?.[1].trim();
  if (!line) return null;
  if (line[0] === '"' || line[0] === "'") {
    const end = line.indexOf(line[0], 1);
    return end > 1 ? line.slice(1, end) : null;
  }
  return line.replace(/\s+#.*$/, '').trim();
}

export function clashControllerSocket(config, configPath, platform = process.platform) {
  if (platform !== 'win32') {
    const socket = socketSetting(config, 'external-controller-unix');
    if (!socket) throw Error('Clash controller Unix socket is unavailable (external-controller-unix)');
    return posix.resolve(posix.dirname(configPath), socket);
  }
  const prefix = '\\\\.\\pipe\\';
  const pipe = socketSetting(config, 'external-controller-pipe');
  if (!pipe?.startsWith(prefix)) throw Error('Clash controller pipe is unavailable');
  const active = readdirSync(prefix);
  if (active.includes(pipe.slice(prefix.length))) return pipe;
  const cores = active.filter(name => /^verge-mihomo-(?:production|sidecar-release)-[a-f0-9]+$/i.test(name));
  if (cores.length !== 1) throw Error('Active Clash controller pipe is unavailable or ambiguous');
  return prefix + cores[0];
}

export async function checkDomesticRoutes(configPath, { allowRuleProof = false } = {}) {
  const socketPath = clashControllerSocket(readFileSync(configPath, 'utf8'), configPath);
  const readController = path => new Promise((resolve, reject) => {
    const request = get({ socketPath, path }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) throw Error('Clash controller HTTP ' + response.statusCode);
          resolve(JSON.parse(body));
        } catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.setTimeout(3000, () => request.destroy(Error('Clash controller timed out')));
  });
  const snapshot = await readController('/connections');
  if (!Array.isArray(snapshot.connections)) throw Error('Clash connection snapshot is unavailable');
  const sites = { pdd: ['pinduoduo.com', 'yangkeduo.com', 'pddpic.com'], erp: ['huodingdong.com', 'huohanhan.com'] };
  const results = Object.fromEntries(Object.entries(sites).map(([site, domains]) => {
    const rows = snapshot.connections.filter(({ metadata }) => {
      const host = metadata?.host?.toLowerCase();
      return host && domains.some(domain => host === domain || host.endsWith('.' + domain));
    });
    return [site, { connections: rows.length, status: !rows.length ? 'unobserved' :
      rows.every(row => row.chains?.length === 1 && row.chains[0] === 'DIRECT') ? 'direct' : 'mixed_or_non_direct' }];
  }));
  if (allowRuleProof && Object.values(results).some(value => value.status === 'unobserved')) {
    const [runtime, activeRules] = await Promise.all([readController('/configs'), readController('/rules')]);
    const hosts = { pdd: ['mobile.yangkeduo.com', 'pinduoduo.com', 'pddpic.com'], erp: ['www.huodingdong.com'] };
    if (runtime.mode === 'rule' && Array.isArray(activeRules.rules)) {
      for (const [site, required] of Object.entries(hosts)) {
        if (results[site].status === 'unobserved' && required.every(host => directDomainRule(activeRules.rules, host))) {
          results[site] = { ...results[site], status: 'direct', proof: 'active_domain_rules' };
        }
      }
    }
  }
  return { observed_at: new Date().toISOString(), ...results };
}
