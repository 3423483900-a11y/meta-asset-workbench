import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { QUEUE_POLICIES } from '../extension/batch-queue.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import {
  SAMPLE_BM_AD_ACCOUNTS_BY_BM,
  SAMPLE_BM_BUSINESSES_BY_ACCOUNT,
  SAMPLE_BM_INVITATIONS,
  SAMPLE_BM_PAGES,
  SAMPLE_BM_PEOPLE_BY_BM,
  resetBmFixtureState
} from '../extension/features/bm-fixtures.mjs';
import bmManagement, { fixtureHandlers } from '../extension/features/bm-management.mjs';
import {
  BM_ADD_PAGE_MAX_ITEMS,
  BM_ADD_PAGE_MODE_LABELS,
  BM_ADD_PAGE_MODES,
  BM_ADD_PAGE_PERMISSION_PRESETS,
  createBmWorkbench,
  parseBmAddPageTargets,
  validateAddAssetSelection
} from '../extension/features/bm-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

const readJSON = async path => JSON.parse(await readFile(new URL('../extension/' + path, import.meta.url), 'utf8'));

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

function makeFakeClock(initialNow = 1_760_000_000_000) {
  let now = initialNow;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, Number(delay) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pendingDelays() {
      return [...timers.values()].map(entry => Math.max(0, entry.at - now));
    },
    async advanceBy(ms) {
      const target = now + Math.max(0, ms);
      while (true) {
        let next = null;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= target && (!next || entry.at < next.at)) {
            next = { id, ...entry };
          }
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.at;
        next.fn();
        await settle();
      }
      now = target;
    }
  };
}

async function makeFixtureEnvironment() {
  const contracts = await readJSON('features/bm-management.contracts.json');
  return createEnvironment({
    readJSON,
    features: [{ ...bmManagement, fixtureHandlers, contracts }]
  });
}

test('validateAddAssetSelection：严格限制仅单选 1 个有效 BM', () => {
  assert.equal(validateAddAssetSelection([]).ok, false);
  assert.equal(validateAddAssetSelection([]).code, 'EMPTY_SELECTION');

  const multi = validateAddAssetSelection([{ id: '20001' }, { id: '20003' }]);
  assert.equal(multi.ok, false);
  assert.equal(multi.code, 'MULTI_BM_SELECTION');

  const invalid = validateAddAssetSelection([{ id: 'bm_abc' }]);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_INPUT');

  const ok = validateAddAssetSelection([{ id: '20001', name: '星河工作室' }]);
  assert.equal(ok.ok, true);
  assert.equal(ok.business.id, '20001');
});

test('parseBmAddPageTargets：支持合法主页链接与纯数字 ID，拦截非白名单域名/非 HTTPS/缺 id 及超 15 项', () => {
  assert.equal(BM_ADD_PAGE_MAX_ITEMS, 15);
  assert.deepEqual(BM_ADD_PAGE_MODES, ['claim', 'request']);
  assert.equal(BM_ADD_PAGE_MODE_LABELS.claim, '获取归属权');
  assert.equal(BM_ADD_PAGE_MODE_LABELS.request, '申请访问权限');
  const defaultPreset = BM_ADD_PAGE_PERMISSION_PRESETS.find(p => p.defaultSelected);
  assert.ok(defaultPreset);
  assert.deepEqual(defaultPreset.keys, ['FULL_CONTROL']);

  const parsed = parseBmAddPageTargets([
    '61500002001',
    'https://www.facebook.com/profile.php?id=61500002001', // duplicate of 61500002001
    'https://m.facebook.com/profile.php?id=61500002002',
    'https://business.facebook.com/61500002003/',
    'https://facebook.com/61500002004',
    'http://www.facebook.com/profile.php?id=61500002005', // non-HTTPS
    'https://evil.example.com/profile.php?id=61500002006', // non-whitelisted host
    'https://www.facebook.com/profile.php?foo=1', // missing id
    'https://www.facebook.com/some-vanity-slug' // vanity slug without numeric ID
  ].join('\n'));

  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.items.map(item => item.profileId),
    ['61500002001', '61500002002', '61500002003', '61500002004']
  );
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.invalid.length, 4);

  const overLimit = parseBmAddPageTargets(
    Array.from({ length: 16 }, (_, idx) => String(61500002100 + idx)).join('\n')
  );
  assert.equal(overLimit.ok, false);
  assert.equal(overLimit.code, 'MAX_ITEMS_EXCEEDED');
  assert.equal(overLimit.maxItems, 15);
});

test('bm-fixtures.mjs 保持既有样本不变且 8 类增加主页夹具与 resetBmFixtureState 行为完整', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  // 既有 BM / 邀请 / 成员 / 广告账户样本 ID 与数量保持完全不变
  assert.equal(SAMPLE_BM_BUSINESSES_BY_ACCOUNT['10001'].length, 3);
  assert.equal(SAMPLE_BM_BUSINESSES_BY_ACCOUNT['10002'].length, 2);
  assert.equal(Object.keys(SAMPLE_BM_INVITATIONS).length, 10);
  assert.equal(SAMPLE_BM_PEOPLE_BY_BM['20001'].length, 4);
  assert.equal(SAMPLE_BM_AD_ACCOUNTS_BY_BM['20001'].owned.length, 1);
  assert.equal(SAMPLE_BM_AD_ACCOUNTS_BY_BM['20001'].client.length, 2);
  assert.equal(Object.keys(SAMPLE_BM_PAGES).length, 9);

  const env = await makeFixtureEnvironment();
  const storage = makeMemoryStorage();
  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  assert.equal(auth.ok, true);
  const bmAdapter = session.adapterForBm('20001');
  const bmCtx = session.contextForBm('20001');

  // 61500002999 -> READ_FAILED
  const badResolve = await bmAdapter.execute('resolveBmPage', { bmId: '20001', profileId: '61500002999' }, bmCtx);
  assert.equal(badResolve.ok, false);
  assert.equal(badResolve.code, 'READ_FAILED');

  // 61500002007 -> LEGACY_PAGE
  const legacyResolve = await bmAdapter.execute('resolveBmPage', { bmId: '20001', profileId: '61500002007' }, bmCtx);
  assert.equal(legacyResolve.ok, true);
  assert.equal(legacyResolve.data.pageInternalId, '32007');
  assert.equal(legacyResolve.data.variant, 'LEGACY_PAGE');

  // 未互证拦截
  const unverifiedClaim = await bmAdapter.execute(
    'claimBmPage',
    { bmId: '20001', profileId: '61500002001', pageInternalId: '32001', dualIdVerified: false },
    bmCtx
  );
  assert.equal(unverifiedClaim.ok, false);
  assert.equal(unverifiedClaim.code, 'INVALID_INPUT');

  // LEGACY_PAGE 跨变体权限拦截
  const crossVariant = await bmAdapter.execute(
    'requestBmPageAccess',
    {
      bmId: '20001',
      profileId: '61500002007',
      pageInternalId: '32007',
      dualIdVerified: true,
      variant: 'LEGACY_PAGE',
      permissionKeys: ['FULL_CONTROL']
    },
    bmCtx
  );
  assert.equal(crossVariant.ok, false);
  assert.equal(crossVariant.code, 'INVALID_INPUT');
});

test('reviewBmAddPages：双 ID 互证、已归属跳过、双 ID 错配阻断、认领他方持有阻断与禁止未互证入队', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const env = await makeFixtureEnvironment();
  const storage = makeMemoryStorage();
  const session = new WorkbenchSession(env.adapterFor, { storage });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const model = createBmWorkbench({
    session,
    context: session.context,
    storage,
    locks: null
  });

  const claimPlan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'claim',
    rawInput: [
      '61500002001', // 可认领
      '61500002002', // 已被 BM 29002 持有 -> 认领阻断
      '61500002004', // 已归属当前 BM 20001 -> 跳过
      '61500002999'  // 双 ID 失败 -> 阻断
    ].join('\n')
  });

  assert.equal(claimPlan.ok, true);
  assert.equal(claimPlan.sendCount, 1);
  assert.equal(claimPlan.skipCount, 1);
  assert.equal(claimPlan.blockCount, 2);
  assert.equal(claimPlan.canConfirm, true);

  const byId = Object.fromEntries(claimPlan.rows.map(row => [row.profileId, row]));
  assert.equal(byId['61500002001'].status, 'queued');
  assert.equal(byId['61500002001'].pageInternalId, '32001');
  assert.equal(byId['61500002001'].dualIdVerified, true);
  assert.equal(byId['61500002002'].status, 'blocked');
  assert.match(byId['61500002002'].reason, /29002/);
  assert.equal(byId['61500002004'].status, 'skipped');
  assert.equal(byId['61500002999'].status, 'blocked');
  assert.equal(byId['61500002999'].dualIdVerified, false);

  // 严禁未互证的原始 profileId 强行进入待提交队列
  assert.throws(
    () =>
      model.confirmBmAddPages({
        ...claimPlan,
        rows: [
          {
            itemKey: 'bm_add_page:20001:claim:61500002099',
            bmId: '20001',
            mode: 'claim',
            profileId: '61500002099',
            pageInternalId: '',
            dualIdVerified: false,
            status: 'queued'
          }
        ]
      }),
    /双 ID 互证/
  );

  // LEGACY_PAGE 权限兼容性校验
  const legacyFullControlPlan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'request',
    permissionKeys: ['FULL_CONTROL'],
    rawInput: '61500002007'
  });
  assert.equal(legacyFullControlPlan.ok, true);
  assert.equal(legacyFullControlPlan.rows[0].status, 'blocked');
  assert.equal(legacyFullControlPlan.canConfirm, false);
});

test('confirmBmAddPages：5–12s 串行队列、claim 写后回查、request 自动获批 vs 待审批区分', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  assert.deepEqual(QUEUE_POLICIES.bm_add_page.delayRange, [5000, 12000]);
  assert.equal(QUEUE_POLICIES.bm_add_page.maxItems, 15);

  const env = await makeFixtureEnvironment();
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  const session = new WorkbenchSession(env.adapterFor, { storage, now: clock.now });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const model = createBmWorkbench({
    session,
    context: session.context,
    storage,
    locks: null,
    clock,
    random: () => 0.5, // 8500ms within [5000, 12000]
    opsQueue
  });

  // 1) claim 分支：61500002001/32001 写后经 resolveBmPage(readback: true) 回查确认归属
  const claimPlan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'claim',
    rawInput: '61500002001\n61500002004'
  });
  const claimStarted = model.confirmBmAddPages(claimPlan);
  assert.equal(claimStarted.sendCount, 1);
  await settle();
  await settle();

  let entry = opsQueue.snapshot().entries.find(e => e.batch.id === claimStarted.batchId);
  assert.equal(entry.batch.status, 'finished');
  assert.equal(entry.batch.items[0].status, 'success');
  assert.match(entry.batch.items[0].reason, /已认领并回查确认归属 BM 20001/);
  assert.equal(entry.batch.items[1].status, 'skipped');

  // 2) request 分支：61500002002(自动获批) + 61500002003(待审批) + 61500002007(LEGACY_PAGE)
  const reqPlan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'request',
    permissionKeys: ['ANALYZE', 'ADVERTISE'],
    rawInput: '61500002002\n61500002003\n61500002007'
  });
  assert.equal(reqPlan.sendCount, 3);
  const reqStarted = model.confirmBmAddPages(reqPlan);
  await settle();

  // 第 1 项等待 8500ms（继承自上一批 nextAt），第 2/3 项各等待 8500ms
  assert.ok(clock.pendingDelays().some(d => d >= 5000 && d <= 12000));
  await clock.advanceBy(8500);
  await clock.advanceBy(8500);
  await clock.advanceBy(8500);
  await settle();
  await settle();

  entry = opsQueue.snapshot().entries.find(e => e.batch.id === reqStarted.batchId);
  assert.equal(entry.batch.status, 'finished');
  assert.equal(entry.batch.items[0].status, 'success');
  assert.match(entry.batch.items[0].reason, /自动获批并回查确认/);
  assert.equal(entry.batch.items[1].status, 'success');
  assert.match(entry.batch.items[1].reason, /已提交申请，待原主页方审批/);
  assert.equal(entry.batch.items[2].status, 'success');
  assert.match(entry.batch.items[2].reason, /自动获批并回查确认/);
});

test('confirmBmAddPages：2FA SECURITY_CHALLENGE 暂停附原生引导 + 恢复成功、RESULT_UNKNOWN 先回查、跨重开回挂与切号阻断', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const env = await makeFixtureEnvironment();
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  const session = new WorkbenchSession(env.adapterFor, { storage, now: clock.now });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const sessionLife1 = new AbortController();
  const model = createBmWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife1.signal,
    storage,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });

  // 1) 61500002005(首次 2FA) + 61500002006(首次 RESULT_UNKNOWN)
  const plan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'claim',
    rawInput: '61500002005\n61500002006'
  });
  const started = model.confirmBmAddPages(plan);
  await settle();

  // 第 1 项触发 SECURITY_CHALLENGE -> 全局暂停并提示工作台内完成安全验证（不裸露 2136001 与原生链接）
  let entry = opsQueue.snapshot().entries[0];
  assert.equal(entry.batch.status, 'paused');
  assert.equal(entry.batch.items[0].status, 'unknown');
  assert.equal(entry.batch.items[1].status, 'queued');
  assert.match(entry.batch.reason, /安全验证/);
  assert.doesNotMatch(entry.batch.reason, /2136001|business\.facebook\.com/);

  // 操作员完成原生 2FA 后重新核验身份（新会话生命周期回挂批次）并恢复批次
  sessionLife1.abort();
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  const opsQueueAfter2fa = createOpsQueueAggregator();
  opsQueueAfter2fa.setScope({ mode: 'fixture', accountId: '10001' });
  const sessionLife2 = new AbortController();
  t.after(() => sessionLife2.abort());
  createBmWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife2.signal,
    storage,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: opsQueueAfter2fa
  });
  await settle();

  entry = opsQueueAfter2fa.snapshot().entries.find(e => e.batch.id === started.batchId);
  await entry.queue.resume(started.batchId);
  await settle();
  await clock.advanceBy(5000);
  await settle();
  await settle();

  // 第 1 项在 verify 阶段回查未认领，随后调度第 2 项并命中 RESULT_UNKNOWN
  entry = opsQueueAfter2fa.snapshot().entries.find(e => e.batch.id === started.batchId);
  assert.equal(entry.batch.items[1].status, 'unknown');
  sessionLife2.abort();

  // 模拟关闭工作台重开（零自动 listBusinesses 请求，自动回挂 bm_add_page 批次）
  const session2 = new WorkbenchSession(env.adapterFor, { storage, now: clock.now });
  await session2.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  const opsQueue2 = createOpsQueueAggregator();
  opsQueue2.setScope({ mode: 'fixture', accountId: '10001' });

  let listBusinessesCalls = 0;
  const wrappedAdapterFor = mode => {
    const base = env.adapterFor(mode);
    return {
      availability: op => base.availability(op),
      execute: (op, input, ctx, opts) => {
        if (op === 'listBusinesses') listBusinessesCalls += 1;
        return base.execute(op, input, ctx, opts);
      }
    };
  };
  const sessionReopen = new WorkbenchSession(wrappedAdapterFor, { storage, now: clock.now });
  await sessionReopen.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const modelReopen = createBmWorkbench({
    session: sessionReopen,
    context: sessionReopen.context,
    storage,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: opsQueue2
  });
  await settle();

  assert.equal(listBusinessesCalls, 0, '重开自动回挂不得自动触发 listBusinesses');
  assert.equal(modelReopen.snapshot().loaded, false, '重开后 BM 页面仍保持默认留白');
  const reattached = opsQueue2.snapshot().entries.find(e => e.batch.id === started.batchId);
  assert.ok(reattached, '重开后应自动回挂未完成的 bm_add_page 批次');
  assert.equal(reattached.kind, 'bm_add_page');

  // 恢复/回查批次时对 RESULT_UNKNOWN 的 item[1] (61500002006) 执行回查，无需重复写入即确认已认领
  await reattached.queue.check(started.batchId);
  await settle();
  const afterResume = opsQueue2.snapshot().entries.find(e => e.batch.id === started.batchId);
  assert.equal(afterResume.batch.items[1].status, 'success');
  assert.match(afterResume.batch.items[1].reason, /已认领并回查确认归属 BM 20001/);

  // 2FA 恢复后的第二次写入对 61500002005 也应成功（独立会话验证首次 2FA 熔断 + 恢复后第二次写入成功）
  const storage2fa = makeMemoryStorage();
  const session2fa = new WorkbenchSession(env.adapterFor, { storage: storage2fa, now: clock.now });
  await session2fa.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  const opsQueue2fa = createOpsQueueAggregator();
  opsQueue2fa.setScope({ mode: 'fixture', accountId: '10001' });
  const model2fa = createBmWorkbench({
    session: session2fa,
    context: session2fa.context,
    storage: storage2fa,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: opsQueue2fa
  });
  const secondClaimPlan = await model2fa.reviewBmAddPages({
    bmId: '20001',
    mode: 'claim',
    rawInput: '61500002005'
  });
  const secondClaimStarted = model2fa.confirmBmAddPages(secondClaimPlan);
  await settle();
  await settle();
  const secondEntry = opsQueue2fa.snapshot().entries.find(e => e.batch.id === secondClaimStarted.batchId);
  assert.equal(secondEntry.batch.status, 'finished');
  assert.equal(secondEntry.batch.items[0].status, 'success');
  assert.match(secondEntry.batch.items[0].reason, /已认领并回查确认归属 BM 20001/);

  // 切号阻断测试：切换为账号 B 后，排队中的批次在提交前被 beforeSubmit / platformStops 熔断暂停且零发送
  const switchPlan = await modelReopen.reviewBmAddPages({
    bmId: '20001',
    mode: 'request',
    rawInput: '61500002002'
  });
  const switchStarted = modelReopen.confirmBmAddPages(switchPlan);
  await sessionReopen.verify({ mode: 'fixture', role: 'B', scenario: 'verified' });
  await clock.advanceBy(5000);
  await settle();
  const blockedEntry = opsQueue2.snapshot().entries.find(e => e.batch.id === switchStarted.batchId);
  assert.equal(blockedEntry.batch.status, 'paused');
  assert.equal(blockedEntry.batch.items[0].status, 'queued');
});

test('bm-management UI：#bm-action-add-asset 单选启用、双分支切换、双 ID 核对清单与提交进入内联执行进度', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(async () => {
    Object.defineProperty(app.document, 'hidden', { configurable: true, value: true });
    app.document.dispatchEvent(new app.window.Event('visibilitychange'));
    await new Promise(r => setTimeout(r, 20));
    await app.cleanup();
  });

  // 进入 BM 管理：留白态与零选择时「增加资产」禁用
  app.click('#nav-bm');
  await app.waitFor(() => Boolean(app.byId('bm-blank-state')), { label: 'bm blank state' });
  assert.equal(app.byId('bm-action-add-asset').disabled, true);
  assert.ok(app.byId('bm-blank-state'));

  // 拉取 BM 列表后验证 0 / 1 / 2 选中的按钮状态
  await app.openBmAndUpdate();
  await app.waitFor(() => Boolean(app.$('input[data-bm-id="20001"]')), { label: 'bm rows rendered' });

  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => app.byId('bm-action-add-asset').disabled === false, {
    label: 'add-asset enabled on single selection'
  });

  app.click('input[data-bm-id="20003"]');
  await app.waitFor(() => app.byId('bm-action-add-asset').disabled === true, {
    label: 'add-asset disabled on multi selection'
  });

  app.click('input[data-bm-id="20003"]');
  await app.waitFor(() => app.byId('bm-action-add-asset').disabled === false, {
    label: 'add-asset re-enabled on single selection'
  });

  // 打开「增加资产（增加主页）」右侧分栏
  app.click('#bm-action-add-asset');
  await app.waitFor(() => Boolean(app.byId('bm-add-page-targets')), { label: 'add-asset inspector open' });
  const pane = app.byId('right-inspector-pane');
  assert.ok(pane);
  assert.equal(pane.getAttribute('data-inspector-mode'), 'bm-add-asset');
  assert.match(app.text(pane), /目标 BM/);
  assert.match(app.text(pane), /20001/);
  assert.equal(app.$$('details').length, 0);

  // 切换至「申请访问权限」并确认不再渲染旧嵌套权限卡片
  app.click('#bm-add-page-mode-request');
  await app.waitFor(
    () => app.byId('bm-add-page-mode-request').getAttribute('aria-pressed') === 'true',
    { label: 'request mode selected' }
  );
  assert.equal(app.byId('bm-add-page-permissions'), null);

  // 切回「获取归属权」并提交双 ID 核对
  app.click('#bm-add-page-mode-claim');
  await app.waitFor(
    () => app.byId('bm-add-page-mode-claim').getAttribute('aria-pressed') === 'true',
    { label: 'claim mode selected' }
  );

  app.input('#bm-add-page-targets', '61500002001\n61500002999');
  await app.waitFor(() => app.byId('bm-add-page-review').disabled === false, {
    label: 'review button enabled'
  });
  app.click('#bm-add-page-review');
  await app.waitFor(() => Boolean(app.byId('bm-add-page-confirm')), { label: 'dual-id review rendered' });

  const reviewText = app.text('#right-inspector-pane');
  assert.match(reviewText, /61500002001/);
  assert.match(reviewText, /32001/);
  assert.match(reviewText, /61500002999/);
  assert.match(reviewText, /待提交/);
  assert.match(reviewText, /已阻断/);

  // 确认提交后在右侧分栏内展示内联执行进度
  app.click('#bm-add-page-confirm');
  await app.waitFor(
    () => Boolean(app.$('#right-inspector-pane [data-inline-execution="true"]')),
    { label: 'inline execution panel shown' }
  );
  assert.equal(app.$$('#right-inspector-pane [data-inline-execution="true"]').length, 1);
  assert.equal(app.byId('right-inspector-pane').getAttribute('data-inspector-mode'), 'bm-add-asset');
});
