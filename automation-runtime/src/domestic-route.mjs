import { readFileSync, readdirSync } from 'node:fs';
import { get } from 'node:http';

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

export async function checkDomesticRoutes(configPath, { allowRuleProof = false } = {}) {
  const config = readFileSync(configPath, 'utf8');
  const prefix = '\\\\.\\pipe\\';
  let pipe = config.match(/^external-controller-pipe:\s*(.+)$/m)?.[1]?.trim();
  if (!pipe?.startsWith(prefix)) throw Error('Clash controller pipe is unavailable');
  const active = readdirSync(prefix);
  if (!active.includes(pipe.slice(prefix.length))) {
    const cores = active.filter(name => /^verge-mihomo-(?:production|sidecar-release)-[a-f0-9]+$/i.test(name));
    if (cores.length !== 1) throw Error('Active Clash controller pipe is unavailable or ambiguous');
    pipe = prefix + cores[0];
  }
  const readController = path => new Promise((resolve, reject) => {
    const request = get({ socketPath: pipe, path }, response => {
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
