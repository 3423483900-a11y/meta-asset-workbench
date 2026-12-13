import test from 'node:test';
import assert from 'node:assert/strict';
import { openBatchQueue } from '../extension/batch-queue.mjs';
import { createOpsQueueAggregator, resolveModuleForKind } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, val) => map.set(key, String(val)),
    removeItem: key => map.delete(key)
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('batch-queue：recheckItem 单条实时回查与 retryFailedItem 失败项单条重试补发', async () => {
  const storage = makeMemoryStorage();
  let nowMs = 1_750_000_000_000;
  const clock = {
    now: () => nowMs,
    setTimeout: (fn, delay) => setTimeout(fn, Math.min(delay, 5)),
    clearTimeout: id => clearTimeout(id)
  };

  let attempt = 0;
  let recheckMode = 'still-failed';
  const queue = openBatchQueue({
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    kind: 'bm_invite',
    storage,
    area: null,
    locks: null,
    delayRange: [0, 0],
    clock,
    random: () => 0,
    submit: async () => {
      attempt += 1;
      if (attempt === 1) {
        return { kind: 'item-error', reason: '目标邮箱暂不可达' };
      }
      return { kind: 'success', reason: '已发送邀请' };
    },
    check: async () => {
      if (recheckMode === 'still-failed') {
        return { kind: 'item-error', reason: 'Meta 回查确认尚未生效' };
      }
      return { kind: 'success', reason: 'Meta 回查确认已生效' };
    }
  });
  await queue.ready;

  const batchId = queue.start([{ itemKey: 'invite:a@example.com', title: 'a@example.com' }]);
  for (let i = 0; i < 6; i++) await settle();

  let batch = queue.snapshot().batches.find(b => b.id === batchId);
  assert.equal(batch.status, 'finished');
  assert.equal(batch.items[0].status, 'failed');

  // 1) 单条回查仍未生效 -> 保持 failed 并更新 checkedAt 与 reason
  const recheck1 = await queue.recheckItem(batchId, 'invite:a@example.com');
  assert.equal(recheck1.ok, true);
  batch = queue.snapshot().batches.find(b => b.id === batchId);
  assert.equal(batch.items[0].status, 'failed');
  assert.equal(batch.items[0].reason, 'Meta 回查确认尚未生效');
  assert.equal(Number.isFinite(batch.items[0].checkedAt), true);

  // 2) 单条重试补发 -> 重新入队并执行成功
  const retryRes = queue.retryFailedItem(batchId, 'invite:a@example.com');
  assert.equal(retryRes.ok, true);
  for (let i = 0; i < 6; i++) await settle();

  batch = queue.snapshot().batches.find(b => b.id === batchId);
  assert.equal(batch.status, 'finished');
  assert.equal(batch.items[0].status, 'success');
  assert.equal(batch.items[0].reason, '已发送邀请');

  // 3) 若回查已生效，recheckItem 直接更新为 success
  recheckMode = 'applied';
  const batchId2 = queue.start([{ itemKey: 'invite:b@example.com', title: 'b@example.com' }]);
  attempt = 0; // force next submit to fail
  for (let i = 0; i < 6; i++) await settle();
  const recheck2 = await queue.recheckItem(batchId2, 'invite:b@example.com');
  assert.equal(recheck2.ok, true);
  const batch2 = queue.snapshot().batches.find(b => b.id === batchId2);
  assert.equal(batch2.items[0].status, 'success');
  assert.equal(batch2.items[0].reason, 'Meta 回查确认已生效');

  queue.close();
});

test('inline-execution：当前右侧分栏内就地切换实时进度、筛选标签计数与单条刷新', async t => {
  const activeTimers = new Set();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    const id = origSetTimeout(() => {
      activeTimers.delete(id);
      fn(...args);
    }, delay);
    activeTimers.add(id);
    return id;
  };
  globalThis.clearTimeout = id => {
    activeTimers.delete(id);
    return origClearTimeout(id);
  };

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(async () => {
    for (const id of activeTimers) origClearTimeout(id);
    activeTimers.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    await app.cleanup();
  });

  await app.openBmAndUpdate();
  app.click('input[data-bm-id="20001"]');
  app.click('#bm-action-invite');
  await app.waitFor(() => Boolean(app.byId('bm-invite-emails')), {
    label: 'bm invite form open'
  });

  app.input('#bm-invite-emails', 'unknown-receipt@fixture.test');
  app.click('#bm-invite-review');
  await app.waitFor(() => Boolean(app.byId('bm-invite-confirm')), {
    label: 'bm invite review ready'
  });

  app.click('#bm-invite-confirm');
  await app.waitFor(() => Boolean(app.$('[data-inline-execution="true"]')), {
    label: 'inline execution panel mounted'
  });

  await app.waitFor(
    () => {
      const txt = app.text('[data-inline-execution="true"]');
      return txt.includes('全部（1）') && txt.includes('待核验（1）');
    },
    { timeout: 4000, label: 'inline execution counts settled' }
  );

  const panelText = app.text('[data-inline-execution="true"]');
  assert.ok(panelText.includes('全部（1）'));
  assert.ok(panelText.includes('成功（0）'));
  assert.ok(panelText.includes('失败（0）'));
  assert.ok(panelText.includes('待核验（1）'));

  // 切换到「待核验」筛选页签，仅展示待核验项且提供单条刷新按钮
  app.click('[data-inline-execution="true"] [data-filter="unknown"]');
  await app.waitFor(
    () => app.$$('[data-inline-execution="true"] .ops-item-row').length === 1,
    { label: 'filtered to unknown item' }
  );
  const rows = app.$$('[data-inline-execution="true"] .ops-item-row');
  assert.equal(rows.length, 1);
  assert.ok(app.text(rows[0]).includes('unknown-receipt@fixture.test'));
  assert.equal(app.$$('[data-inline-execution="true"] [data-action="recheck-item"]').length, 1);

  // 切换到「成功」筛选页签，空态提示正确
  app.click('[data-inline-execution="true"] [data-filter="success"]');
  await app.waitFor(
    () =>
      app.$$('[data-inline-execution="true"] .ops-item-row').length === 0 &&
      app.text('[data-inline-execution="true"]').includes('当前筛选条件下暂无记录'),
    { label: 'filtered to empty success tab' }
  );
});

test('ops-drawer：三模块切割、跨会话历史归档折叠、24h 淘汰与一键清空', async t => {
  assert.equal(resolveModuleForKind('bm_invite'), 'bm');
  assert.equal(resolveModuleForKind('page_auth'), 'page');
  assert.equal(resolveModuleForKind('share'), 'pixel');

  const storage = makeMemoryStorage();
  let nowMs = 1_750_000_000_000;
  const clock = {
    now: () => nowMs,
    setTimeout: (fn, delay) => setTimeout(fn, Math.min(delay, 5)),
    clearTimeout: id => clearTimeout(id)
  };

  // 预先写入两条历史会话已完结批次（1 条 < 24h，1 条 > 24h）
  const qOld = openBatchQueue({
    context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' },
    kind: 'bm_connect',
    storage,
    area: null,
    locks: null,
    delayRange: [0, 0],
    clock,
    submit: async () => ({ kind: 'success', reason: '已接入' }),
    check: async () => ({ kind: 'success', reason: '已接入' })
  });
  await qOld.ready;
  const recentFinishedId = qOld.start([{ itemKey: 'recent', title: '近期历史接入' }]);
  for (let i = 0; i < 6; i++) await settle();

  // 模拟更早之前（25 小时前）的已完结批次
  const expiredFinishedId = qOld.start([{ itemKey: 'expired', title: '25小时前历史接入' }]);
  for (let i = 0; i < 6; i++) await settle();
  const expiredRaw = JSON.parse(storage.getItem(`pixel.batch.v1.live.10001.ACCOUNT.bm_connect.${expiredFinishedId}`));
  expiredRaw.finishedAt = nowMs - 25 * 60 * 60 * 1000;
  storage.setItem(`pixel.batch.v1.live.10001.ACCOUNT.bm_connect.${expiredFinishedId}`, JSON.stringify(expiredRaw));
  qOld.close();

  // 新开工作台会话
  const qBm = openBatchQueue({
    context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' },
    kind: 'bm_connect',
    storage,
    area: null,
    locks: null,
    delayRange: [0, 0],
    clock,
    submit: async () => ({ kind: 'success', reason: '已接入' }),
    check: async () => ({ kind: 'success', reason: '已接入' })
  });
  await qBm.ready;

  const qPage = openBatchQueue({
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    kind: 'page_auth',
    storage,
    area: null,
    locks: null,
    delayRange: [0, 0],
    clock,
    submit: async () => ({ kind: 'success', reason: '已授权' }),
    check: async () => ({ kind: 'success', reason: '已授权' })
  });
  await qPage.ready;

  const aggregator = createOpsQueueAggregator({ now: () => nowMs });
  aggregator.setScope({ mode: 'live', accountId: '10001' });
  aggregator.registerQueue({ context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' }, kind: 'bm_connect', queue: qBm });
  aggregator.registerQueue({ context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' }, kind: 'page_auth', queue: qPage });

  // 新会话发起一条主页操作
  qPage.start([{ itemKey: 'page-1', title: '新会话主页授权' }]);
  for (let i = 0; i < 6; i++) await settle();

  // 验证聚合快照：BM 近期历史归档保留、25h 历史自动淘汰、主页新会话操作严格切割
  const snap = aggregator.snapshot();
  const bmActive = snap.entries.filter(e => e.moduleId === 'bm' && !e.archived);
  const bmArchived = snap.entries.filter(e => e.moduleId === 'bm' && e.archived);
  const pageActive = snap.entries.filter(e => e.moduleId === 'page' && !e.archived);

  assert.equal(bmActive.length, 0);
  assert.equal(bmArchived.length, 1);
  assert.equal(bmArchived[0].batch.id, recentFinishedId);
  assert.equal(bmArchived[0].batch.items[0].title, '近期历史接入');
  assert.equal(snap.entries.some(e => e.batch.id === expiredFinishedId), false);
  assert.equal(pageActive.length, 1);
  assert.equal(pageActive[0].batch.items[0].title, '新会话主页授权');

  // 一键清空归档
  qBm.clearArchived();
  assert.equal(aggregator.snapshot().entries.filter(e => e.moduleId === 'bm' && e.archived).length, 0);

  qBm.close();
  qPage.close();

  // 验证真实 React TaskQueuePanel 三模块切换与 Collapsible 24h 归档区（零原生 <details>）
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(() => app.cleanup());

  app.click('#nav-task-queue');
  await app.waitFor(() => Boolean(app.byId('ops-archive-toggle')), {
    label: 'task queue panel ready'
  });

  assert.equal(app.$$('details').length, 0);
  assert.ok(app.$('[data-ops-module="bm"]'));
  assert.ok(app.$('[data-ops-module="page"]'));
  assert.ok(app.$('[data-ops-module="pixel"]'));

  const archiveToggle = app.byId('ops-archive-toggle');
  assert.equal(archiveToggle.getAttribute('aria-expanded'), 'false');
  app.click(archiveToggle);
  await app.waitFor(
    () => archiveToggle.getAttribute('aria-expanded') === 'true',
    { label: 'archive collapsible expanded' }
  );

  app.click('[data-ops-module="page"]');
  await app.waitFor(
    () => app.$('[data-ops-module="page"]')?.getAttribute('data-state') === 'active',
    { label: 'switched to page module tab' }
  );
});
