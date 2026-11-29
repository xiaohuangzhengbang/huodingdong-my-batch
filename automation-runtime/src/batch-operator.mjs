import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { buildBatchReport, initializeBatchTask } from './batch-ledger.mjs';

const authorizedActions = 'collect,claim_drafts,publish_products,save_product_discount,save_flash_sale';
const nameOf = {
  selection_collection: '选品采集', listing: '上架', product_discount: '折扣', flash_sale: '秒杀'
};
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const readIfPresent = file => existsSync(file) ? read(file) : null;
const checkpointFor = taskPath => resolve(dirname(taskPath), 'page-verification.json');
const save = (file, data) => {
  const temp = file + '.tmp-' + randomUUID();
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
};

function show(job, taskPath, result, log) {
  const message = ['批次 ' + job.batch_id];
  if (job.mode === 'verify') {
    const pages = result?.page_verification;
    const checkpoint = readIfPresent(checkpointFor(taskPath));
    const count = checkpoint?.pages.length ?? pages?.pages.length ?? 0;
    message.push('不提交验收 ' + count + '/4 页');
    if (pages?.resumed) message.push('沿用 ' + pages.resumed + ' 页检查点');
    if (count === 4) message.push('四阶段页面验收完成');
    else message.push('可用「继续上次」接着验收');
  } else {
    const report = buildBatchReport({ task: read(taskPath), taskPath });
    const { requested, selected, collected, claimed, online, online_skus_verified } = report.totals;
    message.push(`选品 ${selected}/${requested} · 入库 ${collected} · 认领 ${claimed} · 在线 ${online} · SKU 核验通过 ${online_skus_verified}`);
    for (const campaign of report.campaigns) {
      if (campaign.campaign_id) message.push(`${nameOf[campaign.kind]} ${campaign.campaign_id} · 已核验 ${campaign.verified_products} 件`);
    }
    for (const row of report.rows.filter(item => item.listing?.status === 'online_sku_check_required')) {
      message.push(`SKU 待核 ${row.source_key} · 在线 ID ${row.listing.online_product_id}`);
    }
    const phase = result?.execution?.resume?.phase ?? (result?.source_selection?.reason ? 'selection_collection' : null);
    if (phase) message.push(`待续跑 ${nameOf[phase]} · ${result.source_selection?.reason ?? result.execution.resume.reason}`);
    if (report.timing.elapsed_seconds !== null) message.push('整批耗时 ' + report.timing.elapsed_seconds + ' 秒');
  }
  if (result?.stop_reason) message.push('最近一次中断 ' + result.stop_reason);
  message.push('批次目录 ' + dirname(taskPath));
  log(message.join('\n'));
}

export async function runBatchOperator({ action, configPath, pauseAfter, run, log = console.log }) {
  if (!['start', 'resume', 'report'].includes(action)) throw Error('请选择开始新一批、继续上次或查看结果');
  if (!existsSync(configPath)) throw Error('缺少运营配置 ' + configPath + '，请按 README 完成一次初始化。');
  const settings = read(configPath), dir = dirname(configPath);
  const localPath = (value, label) => {
    if (typeof value !== 'string' || !value.trim()) throw Error('运营配置缺少 ' + label);
    return value.startsWith('~/') ? resolve(homedir(), value.slice(2)) : resolve(dir, value);
  };
  const lastRef = configPath + '.last.json';
  const taskFile = job => {
    if (!job || !/^[\w.-]+-MY-[a-f0-9]{8}$/.test(job.batch_id) || !['verify', 'execute'].includes(job.mode)) {
      throw Error('本机运营批次记录不可用');
    }
    return resolve(dir, job.batch_id, 'task.json');
  };
  const resultFile = taskPath => resolve(dirname(taskPath), 'operator-execution.json');
  const finished = (job, taskPath, result) => job.mode === 'verify'
    ? result?.page_verification?.complete === true : !!read(taskPath).metrics?.finished_at;

  if (action === 'report') {
    const previous = readIfPresent(lastRef);
    if (!previous) throw Error('还没有本机运营批次，请先用「开始新一批」');
    const taskPath = taskFile(previous);
    show(previous, taskPath, readIfPresent(resultFile(taskPath)), log);
    return;
  }

  const clashConfig = localPath(settings.clash_config, 'clash_config');
  const lock = configPath + '.running';
  try { writeFileSync(lock, String(process.pid) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('运营入口已有任务在跑。运行记录 ' + lock);
    throw error;
  }
  const interrupted = () => { unlinkSync(lock); process.exit(130); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.once(signal, interrupted);
  try {
    let job = readIfPresent(lastRef);
    if (action === 'start') {
      if (job) {
        const previousPath = taskFile(job);
        if (!finished(job, previousPath, readIfPresent(resultFile(previousPath)))) {
          throw Error('上次批次仍在处理中，请用「继续上次」');
        }
      }
      const mode = settings.mode ?? 'verify';
      if (!['verify', 'execute'].includes(mode)) throw Error('运营模式须为 verify 或 execute');
      if (mode === 'execute' && (typeof settings.instruction !== 'string' || !settings.instruction.trim())) {
        throw Error('执行模式需要本批店铺操作的授权说明');
      }
      if (pauseAfter && mode !== 'verify') throw Error('页面暂停仅用于不提交验收');
      const fromPath = localPath(settings.seed_task, 'seed_task');
      const chromeSessionTask = settings.chrome_session_task
        ? localPath(settings.chrome_session_task, 'chrome_session_task') : fromPath;
      const timestamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      job = { batch_id: timestamp + '-MY-' + randomUUID().slice(0, 8), mode };
      initializeBatchTask({ taskPath: taskFile(job), fromPath, chromeSessionTask,
        ...(mode === 'execute' && { authorize: authorizedActions, instruction: settings.instruction }) });
      save(lastRef, job);
    }
    if (!job) throw Error('还没有本机运营批次，请先用「开始新一批」');
    const taskPath = taskFile(job);
    if (pauseAfter && job.mode !== 'verify') throw Error('页面暂停仅用于不提交验收');
    const executionRef = resultFile(taskPath);
    const previousResult = readIfPresent(executionRef);
    if (action === 'resume' && finished(job, taskPath, previousResult)) {
      show(job, taskPath, previousResult, log);
      return;
    }
    log(`正在${action === 'start' ? '开始' : '继续'} ${job.batch_id}`);
    const args = ['--task', taskPath, '--chrome-local', '--clash-config', clashConfig];
    if (job.mode === 'verify') {
      args.push('--verify-pages', checkpointFor(taskPath));
      if (pauseAfter) args.push('--pause-page-after', pauseAfter);
    } else {
      args.push('--run', '--select-sources', '--through', 'flash_sale');
    }
    try {
      await run(args, result => {
        save(executionRef, result);
        show(job, taskPath, result, log);
      });
    } catch (error) {
      save(executionRef, { ...readIfPresent(executionRef), stop_reason: error.message });
      throw error;
    }
  } finally {
    for (const signal of signals) process.removeListener(signal, interrupted);
    unlinkSync(lock);
  }
}
