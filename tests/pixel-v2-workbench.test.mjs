import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { createMetaSessionTransport } from '../extension/meta-session-transport.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import {
  buildNativeTermsGuidance,
  classifyShareEvidenceStatus,
  createPixelWorkbench,
  splitPixelSelectionBySourceBm,
  validateAssignSelection
} from '../extension/features/pixel-workbench.mjs';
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

function makeMultiBmFixtureSession({
  storage,
  pixelsByBm = {
    '20001': [
      { businessId: '30001', name: '主站结账' },
      { businessId: '30002', name: '加购转化' }
    ],
    '20002': [
      { businessId: '30003', name: '会员注册' },
      { businessId: '30004', name: '线索提交' }
    ]
  },
  agreementsByBm = { '20001': [], '20002': [] },
  permissionsByBmPixel = {
    '20001:30001': { advertise: true, analyzeEvents: true },
    '20001:30002': { advertise: false, analyzeEvents: false },
    '20002:30003': { advertise: true, analyzeEvents: true },
    '20002:30004': { advertise: true, analyzeEvents: null }
  },
  accountsByBm = {
    '20002': [
      { businessId: '40001', name: '品牌主户', operable: true },
      { businessId: '40002', name: '投放子户', operable: true },
      { businessId: '40003', name: '停用账户', operable: false, reason: '账户已停用' }
    ]
  },
  shareEvidenceHandler = null,
  sharePixelHandler = null,
  acceptHandler = null,
  assignHandler = null,
  checkShareSourceHandler = null,
  nativeAcceptRequired = false
} = {}) {
  const calls = [];
  const linkedPairs = new Set(['20002:30003:40001']);
  const session = new WorkbenchSession(
    () => ({
      availability(operation) {
        if (nativeAcceptRequired && operation === 'acceptAgreement') {
          return {
            ok: false,
            code: 'NATIVE_ACCEPT_REQUIRED',
            message: '请前往 Meta 原生 BM 设置页确认 /legal/technology_terms 条款'
          };
        }
        const writeOps = new Set(['sharePixel', 'acceptAgreement', 'assignPixel']);
        return { ok: true, data: { method: writeOps.has(operation) ? 'POST' : 'GET' } };
      },
      async execute(operation, input, context) {
        calls.push({ operation, input, bmId: context?.bmId, role: context?.role });
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '跨 BM 运维',
              bmId: '20001',
              bmName: '星河工作室',
              role: 'A',
              businesses: [
                { id: '20001', name: '星河工作室' },
                { id: '20002', name: '远山传媒' }
              ]
            }
          };
        }
        if (operation === 'listPixels') {
          const rows = pixelsByBm[context.bmId] ?? [];
          const filtered = input?.businessId ? rows.filter(r => r.businessId === input.businessId) : rows;
          return { ok: true, data: { items: filtered, page_info: { has_next_page: false, end_cursor: 'end' } } };
        }
        if (operation === 'listPendingAgreements') {
          const rows = agreementsByBm[context.bmId] ?? [];
          const filtered = rows.filter(
            row => (!input?.sourceBmId || row.sourceBmId === input.sourceBmId) &&
              (!input?.pixelId || row.pixelIds.includes(input.pixelId))
          );
          return { ok: true, data: { items: filtered, page_info: { has_next_page: false, end_cursor: 'end' } } };
        }
        if (operation === 'readReceiverPermissions') {
          const perms = permissionsByBmPixel[`${input.targetBmId}:${input.pixelId}`];
          if (!perms) return { ok: false, code: 'READ_FAILED', message: '权限明细缺失' };
          return { ok: true, data: { targetBmId: input.targetBmId, pixelId: input.pixelId, permissions: perms } };
        }
        if (operation === 'checkShareTarget') {
          return { ok: true, data: { scope: 'cross-business', sourceBmId: input.sourceBmId, targetBmId: input.targetBmId, exists: true } };
        }
        if (operation === 'checkShareSource') {
          if (checkShareSourceHandler) return checkShareSourceHandler(input, context);
          return { ok: true, data: { sourceBmId: input.sourceBmId, allowed: true } };
        }
        if (operation === 'readShareEvidence') {
          if (shareEvidenceHandler) return shareEvidenceHandler(input, context);
          return {
            ok: true,
            data: {
              sourceBmId: input.sourceBmId,
              targetBmId: input.targetBmId,
              pixelId: input.pixelId,
              permissions: { advertise: false, analyzeEvents: false },
              pendingAgreement: null
            }
          };
        }
        if (operation === 'sharePixel') {
          if (sharePixelHandler) return sharePixelHandler(input, context);
          return {
            ok: true,
            data: {
              sourceBmId: input.sourceBmId,
              targetBmId: input.targetBmId,
              pixelId: input.pixelId,
              acknowledged: true,
              outcome: 'new-pending'
            }
          };
        }
        if (operation === 'listAdAccounts') {
          return {
            ok: true,
            data: { items: accountsByBm[context.bmId] ?? [], page_info: { has_next_page: false, end_cursor: 'end' } }
          };
        }
        if (operation === 'readAssignmentAccount') {
          const acc = (accountsByBm[input.targetBmId] ?? []).find(a => a.businessId === input.adAccountId);
          if (!acc) return { ok: false, code: 'ACCOUNT_UNAVAILABLE', message: '账户不存在' };
          return { ok: true, data: { targetBmId: input.targetBmId, adAccountId: acc.businessId, operable: acc.operable, reason: acc.reason || '' } };
        }
        if (operation === 'readAssignmentRelation') {
          return {
            ok: true,
            data: {
              targetBmId: input.targetBmId,
              pixelId: input.pixelId,
              adAccountId: input.adAccountId,
              scope: 'pair',
              linked: linkedPairs.has(`${input.targetBmId}:${input.pixelId}:${input.adAccountId}`)
            }
          };
        }
        if (operation === 'assignPixel') {
          if (assignHandler) return assignHandler(input, context, linkedPairs);
          linkedPairs.add(`${input.targetBmId}:${input.pixelId}:${input.adAccountId}`);
          return {
            ok: true,
            data: { targetBmId: input.targetBmId, pixelId: input.pixelId, adAccountId: input.adAccountId, acknowledged: true }
          };
        }
        if (operation === 'acceptAgreement') {
          if (acceptHandler) return acceptHandler(input, context);
          return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: '未配置' };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: `未配置 ${operation}` };
      }
    }),
    { storage }
  );

  return { session, calls, linkedPairs };
}

test('进入像素管理页面默认留白且零自动网络请求；右上角更新支持 3 种范围与未授权 BM fail-closed', async t => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  // 默认留白：未加载数据，工具栏操作禁用
  app.click('#nav-pixel');
  await app.waitFor(() => Boolean(app.byId('pixel-blank-state')), { label: 'pixel blank state' });
  assert.ok(app.byId('pixel-blank-state'));
  assert.equal(app.byId('pixel-action-share').disabled, true);
  assert.equal(app.byId('pixel-action-assign').disabled, true);

  // 点击范围筛选展开浮层 -> 验证 3 种范围 -> 确认更新所有像素
  app.click('#pixel-update-scope-trigger');
  await app.waitFor(() => Boolean(app.byId('pixel-update-popover')), { label: 'pixel scope popover open' });
  assert.ok(app.$('#pixel-update-popover [data-scope="all"]'));
  assert.ok(app.$('#pixel-update-popover [data-scope="pixelIds"]'));
  assert.ok(app.$('#pixel-update-popover [data-scope="bmIds"]'));

  app.click('#pixel-update-confirm');
  await app.waitFor(
    () => !app.byId('pixel-blank-state') && !app.byId('pixel-update-popover') && app.$$('input[data-pixel-id]').length > 0,
    { label: 'pixels loaded via popover confirm' }
  );

  // 直接点击一键更新触发刷新
  const beforeSeq = Number(app.byId('pixel-update-trigger').getAttribute('data-updated-seq') || 0);
  app.click('#pixel-update-trigger');
  await app.waitFor(
    () =>
      Number(app.byId('pixel-update-trigger').getAttribute('data-updated-seq') || 0) > beforeSeq &&
      app.byId('pixel-update-trigger').getAttribute('aria-busy') !== 'true',
    { label: 'pixels refreshed via update trigger' }
  );

  // 纯模型层验证：按像素 ID / 按 BM ID / 未授权 BM fail-closed
  const storage = makeMemoryStorage();
  const { session, calls } = makeMultiBmFixtureSession({ storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);
  const sessionLife = new AbortController();
  t.after(() => sessionLife.abort());

  // 按像素 ID 过滤（逗号分隔）
  calls.length = 0;
  const workbench = createPixelWorkbench({ session, context: auth.context, sessionSignal: sessionLife.signal, storage });
  const byPixel = await workbench.updatePixels({ scope: 'pixelIds', pixelIds: '30001, 30003' });
  assert.equal(byPixel.ok, true);
  assert.deepEqual(byPixel.pixels.map(p => p.pixelId), ['30001', '30003']);

  // 按 BM ID 过滤
  calls.length = 0;
  const byBm = await workbench.updatePixels({ scope: 'bmIds', bmIds: '20002' });
  assert.equal(byBm.ok, true);
  assert.deepEqual(byBm.pixels.map(p => p.linkedBmId), ['20002', '20002']);

  // 未在 context.businesses 中的 BM 一律 fail-closed 返回 IDENTITY_UNVERIFIED 且零请求
  calls.length = 0;
  const deniedBm = await workbench.updatePixels({ scope: 'bmIds', bmIds: '99999' });
  assert.equal(deniedBm.ok, false);
  assert.equal(deniedBm.code, 'IDENTITY_UNVERIFIED');
  assert.equal(calls.length, 0);
});

test('跨 2 个来源 BM 选择 4 颗像素自动拆分为 2 个独立批次并注册至 opsQueue，支持 4 态预检、目标修正与来源核实', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  let sourceAllowed = false;
  const { session } = makeMultiBmFixtureSession({
    storage,
    checkShareSourceHandler: input => ({ ok: true, data: { sourceBmId: input.sourceBmId, allowed: sourceAllowed } }),
    shareEvidenceHandler: input => {
      if (input.pixelId === '30001') {
        return {
          ok: true,
          data: { ...input, permissions: { advertise: true, analyzeEvents: true }, pendingAgreement: null }
        };
      }
      if (input.pixelId === '30002') {
        return {
          ok: true,
          data: {
            ...input,
            permissions: { advertise: false, analyzeEvents: false },
            pendingAgreement: {
              agreementId: '50001',
              sourceBmId: input.sourceBmId,
              targetBmId: input.targetBmId,
              status: 'pending',
              pixelIds: ['30002']
            }
          }
        };
      }
      if (input.pixelId === '30003') {
        return {
          ok: true,
          data: { ...input, permissions: { advertise: true, analyzeEvents: null }, pendingAgreement: null }
        };
      }
      return {
        ok: true,
        data: { ...input, permissions: { advertise: false, analyzeEvents: false }, pendingAgreement: null }
      };
    },
    sharePixelHandler: input => {
      if (input.targetBmId === '20099' && input.sourceBmId === '20002') {
        return { ok: false, code: 'TARGET_BM_NOT_FOUND', message: '查询不到对应的 BM ID' };
      }
      if (input.sourceBmId === '20001') {
        return { ok: false, code: 'SOURCE_RESTRICTED', message: '来源 BM 分享受限' };
      }
      return {
        ok: true,
        data: { ...input, acknowledged: true, outcome: 'new-pending' }
      };
    }
  });

  const auth = await session.verify({ mode: 'live' });
  const life = new AbortController();
  const wb = createPixelWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    random: () => 0,
    opsQueue
  });

  await wb.updatePixels({ scope: 'all' });
  const all = wb.snapshot().pixels;
  assert.equal(all.length, 4);
  for (const row of all) wb.selectPixelKey(row.key, true);

  // 1) 验证 splitPixelSelectionBySourceBm 按来源 BM 分组
  const split = splitPixelSelectionBySourceBm(wb.getSelectedPixels());
  assert.equal(split.length, 2);
  assert.equal(split[0].sourceBmId, '20001');
  assert.equal(split[1].sourceBmId, '20002');

  // 2) 验证 4 态预检纯函数 classifyShareEvidenceStatus
  assert.equal(
    classifyShareEvidenceStatus(
      { sourceBmId: '20001', targetBmId: '20009', pixelId: '30001', permissions: { advertise: true, analyzeEvents: true }, pendingAgreement: null },
      { sourceBmId: '20001', targetBmId: '20009', pixelId: '30001' }
    ).label,
    '已具备权限·跳过'
  );
  assert.equal(
    classifyShareEvidenceStatus(
      {
        sourceBmId: '20001',
        targetBmId: '20009',
        pixelId: '30002',
        permissions: { advertise: false, analyzeEvents: false },
        pendingAgreement: { agreementId: '50001', sourceBmId: '20001', targetBmId: '20009', status: 'pending', pixelIds: ['30002'] }
      },
      { sourceBmId: '20001', targetBmId: '20009', pixelId: '30002' }
    ).label,
    '待 B 接受·跳过'
  );
  assert.equal(
    classifyShareEvidenceStatus(
      { sourceBmId: '20002', targetBmId: '20009', pixelId: '30003', permissions: { advertise: true }, pendingAgreement: null },
      { sourceBmId: '20002', targetBmId: '20009', pixelId: '30003' }
    ).label,
    '权限待核验·暂缓'
  );
  assert.equal(
    classifyShareEvidenceStatus(
      { sourceBmId: '20002', targetBmId: '20009', pixelId: '30004', permissions: { advertise: false, analyzeEvents: false }, pendingAgreement: null },
      { sourceBmId: '20002', targetBmId: '20009', pixelId: '30004' }
    ).label,
    '可提交'
  );

  // 3) 若 20001 含 1 颗可提交、20002 含 1 颗可提交，验证自动拆分为 2 个独立批次并注册 opsQueue
  const { session: splitSession } = makeMultiBmFixtureSession({
    storage: makeMemoryStorage(),
    shareEvidenceHandler: input => ({
      ok: true,
      data: { ...input, permissions: { advertise: false, analyzeEvents: false }, pendingAgreement: null }
    }),
    sharePixelHandler: input =>
      input.targetBmId === '20099' && input.sourceBmId === '20002'
        ? { ok: false, code: 'TARGET_BM_NOT_FOUND', message: '查询不到对应的 BM ID' }
        : input.sourceBmId === '20001'
          ? { ok: false, code: 'SOURCE_RESTRICTED', message: '来源 BM 分享受限' }
          : { ok: true, data: { ...input, acknowledged: true, outcome: 'new-pending' } }
  });
  const splitAuth = await splitSession.verify({ mode: 'live' });
  const splitOps = createOpsQueueAggregator();
  splitOps.setScope({ mode: 'live', accountId: '10001' });
  const splitWb = createPixelWorkbench({
    session: splitSession,
    context: splitAuth.context,
    sessionSignal: life.signal,
    storage: makeMemoryStorage(),
    locks: null,
    random: () => 0,
    opsQueue: splitOps
  });
  await splitWb.updatePixels({ scope: 'all' });
  for (const row of splitWb.snapshot().pixels) splitWb.selectPixelKey(row.key, true);

  const plan = await splitWb.reviewCrossBmShare('20099');
  assert.equal(plan.ok, true);
  assert.equal(plan.splitCount, 2);
  assert.equal(plan.totalSendCount, 4);

  const started = splitWb.confirmCrossBmShare(plan);
  assert.equal(started.batches.length, 2);
  assert.deepEqual(started.batches.map(b => b.sourceBmId), ['20001', '20002']);

  for (let i = 0; i < 12; i++) await settle();
  const opsSnap = splitOps.snapshot();
  assert.equal(opsSnap.entries.length, 2);
  const bm1Entry = opsSnap.entries.find(e => e.bmId === '20001');
  const bm2Entry = opsSnap.entries.find(e => e.bmId === '20002');
  assert.equal(bm1Entry.displayStatus, 'source-restricted');
  assert.equal(bm2Entry.displayStatus, 'target-missing');

  // 修正 BM 20002 目标 BM，BM 20001 独立重新核实来源限制
  const correction = splitWb.beginTargetCorrection('20002', bm2Entry.batch.id);
  const rev2 = await correction.review('20088');
  assert.equal(rev2.ok, true);
  correction.confirm(rev2);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(splitOps.snapshot().entries.find(e => e.bmId === '20002').displayStatus, 'finished');

  sourceAllowed = true;
  const recheck = await splitWb.recheckSourceRestriction('20001');
  assert.equal(recheck.ok, true);
  life.abort();
});

test('分配像素强制拦截非「已具备权限」像素与跨 BM 勾选，单 BM 分配执行至已关联并注册 opsQueue', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  const { session } = makeMultiBmFixtureSession({ storage });
  const auth = await session.verify({ mode: 'live' });
  const life = new AbortController();
  const wb = createPixelWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    random: () => 0,
    opsQueue
  });
  await wb.updatePixels({ scope: 'all' });

  const pixels = wb.snapshot().pixels;
  const pGranted1 = pixels.find(p => p.linkedBmId === '20001' && p.pixelId === '30001');
  const pMissing = pixels.find(p => p.linkedBmId === '20001' && p.pixelId === '30002');
  const pGranted2 = pixels.find(p => p.linkedBmId === '20002' && p.pixelId === '30003');
  const pUnverified = pixels.find(p => p.linkedBmId === '20002' && p.pixelId === '30004');

  // 1) 非「已具备权限」禁止进入分配
  for (const bad of [pMissing, pUnverified]) {
    const check = validateAssignSelection([bad]);
    assert.equal(check.ok, false);
    assert.equal(check.code, 'INELIGIBLE_PIXELS');
  }

  // 2) 跨多 BM 勾选「已具备权限」像素被阻断
  const multiCheck = validateAssignSelection([pGranted1, pGranted2]);
  assert.equal(multiCheck.ok, false);
  assert.equal(multiCheck.code, 'MULTI_BM_SELECTION');

  // 3) 单 BM（20002）下正常准备、过滤不可用账户、跳过已关联并串行执行到已关联
  wb.selectPixelKey(pGranted2.key, true);
  const prep = await wb.prepareAssignment();
  assert.equal(prep.ok, true);
  assert.equal(prep.accounts.find(a => a.businessId === '40003').eligible, false);

  const review = await wb.reviewAssignment({ targetBmId: '20002', accountIds: ['40001', '40002'] });
  assert.equal(review.ok, true);
  assert.equal(review.linkedCount, 1);
  assert.equal(review.sendCount, 1);

  const batchId = wb.confirmAssignment({ targetBmId: '20002', review });
  assert.ok(batchId);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  const snap = opsQueue.snapshot();
  assert.equal(snap.entries.length, 1);
  assert.equal(snap.entries[0].displayStatus, 'finished');
  assert.equal(snap.entries[0].batch.items.find(i => i.targetId === '40002').status, 'success');
  life.abort();
});

test('待接受核验：Browser Session 遵守 ADR-0005 原生条款引导与刷新核验，Fixture 拦截混合资产并完成逐像素回查', async () => {
  // 1) Browser Session 通道：NATIVE_ACCEPT_REQUIRED 零写入 + 原生条款引导 + 刷新核验
  const storage = makeMemoryStorage();
  const perms = { '20002:30002': { advertise: true, analyzeEvents: null } };
  const { session, calls } = makeMultiBmFixtureSession({
    storage,
    nativeAcceptRequired: true,
    pixelsByBm: {
      '20001': [],
      '20002': [{ businessId: '30002', name: '新品转化' }]
    },
    agreementsByBm: {
      '20001': [],
      '20002': [{ agreementId: '30002', sourceBmId: '20001', sourceBmName: '星河工作室', pixelIds: ['30002'] }]
    },
    permissionsByBmPixel: perms
  });
  const auth = await session.verify({ mode: 'live' });
  const life = new AbortController();
  const wb = createPixelWorkbench({ session, context: auth.context, sessionSignal: life.signal, storage, locks: null });
  await wb.updatePixels({ scope: 'bmIds', bmIds: '20002' });
  assert.equal(wb.snapshot().pixels.find(p => p.pixelId === '30002').verificationStatus, 'pending-accept');

  assert.equal(wb.getAcceptAvailability('20002').code, 'NATIVE_ACCEPT_REQUIRED');
  const guide = buildNativeTermsGuidance('20002');
  assert.ok(guide.url.includes('business_id=20002'));
  assert.ok(guide.message.includes('/legal/technology_terms'));

  // 模拟操作员在 Meta 原生页面同意条款后点击「刷新核验」
  perms['20002:30002'] = { advertise: true, analyzeEvents: true };
  await wb.refreshPendingVerification({ bmId: '20002', pixelIds: ['30002'] });
  assert.equal(calls.filter(c => c.operation === 'acceptAgreement').length, 0);
  assert.equal(wb.snapshot().pixels.find(p => p.pixelId === '30002').verificationStatus, 'granted');
  life.abort();

  // 2) Fixture 通道：混合资产（50002 含主页）禁用接受，纯像素协议（50001）确认接受并回查完成
  const fixtureStorage = makeMemoryStorage();
  const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: fixtureStorage, configurable: true });
  try {
    const registry = await readJSON('features/registry.json');
    const features = await Promise.all(
      registry.map(async entry => {
        const mod = await import(new URL('../extension/features/' + entry.module, import.meta.url));
        const contracts = entry.contracts ? await readJSON('features/' + entry.contracts) : null;
        return { ...mod.default, fixtureHandlers: mod.fixtureHandlers, contracts };
      })
    );
    const env = await createEnvironment({ readJSON, features });
    const fixtureSession = new WorkbenchSession(env.adapterFor, { storage: fixtureStorage });
    const bAuth = await fixtureSession.verify({ mode: 'fixture', role: 'B', scenario: 'verified' });
    const bLife = new AbortController();
    const bWb = createPixelWorkbench({
      session: fixtureSession,
      context: bAuth.context,
      sessionSignal: bLife.signal,
      storage: fixtureStorage,
      locks: null
    });

    const pending = await bWb.listPendingAgreements({ bmId: '20002' });
    const mixed = pending.items.find(a => a.agreementId === '50002');
    const mixedInspect = await bWb.inspectAgreement({ bmId: '20002', item: mixed });
    assert.equal(mixedInspect.eligible, false);
    assert.match(mixedInspect.message, /Meta 后台/);

    const pure = pending.items.find(a => a.agreementId === '50001');
    const pureInspect = await bWb.inspectAgreement({ bmId: '20002', item: pure });
    assert.equal(pureInspect.eligible, true);
    assert.equal(bWb.armAgreement({ bmId: '20002', review: pureInspect }), true);
    const sent = await bWb.confirmAgreement({ bmId: '20002', review: pureInspect });
    assert.equal(sent.kind, 'sent');
    assert.equal(sent.record.state, 'accepted');
    bLife.abort();
  } finally {
    if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
    else delete globalThis.localStorage;
  }
});

test('只读分享查询：权限字段缺失或伙伴读取失败时保守保留「权限待核验」，不误判无权限', async () => {
  const storage = makeMemoryStorage();
  const { session } = makeMultiBmFixtureSession({
    storage,
    shareEvidenceHandler: input => {
      if (input.pixelId === '30005') {
        return { ok: false, code: 'READ_FAILED', message: '伙伴分页不完整' };
      }
      return {
        ok: true,
        data: {
          ...input,
          permissions: { advertise: true },
          pendingAgreement: null
        }
      };
    }
  });
  const auth = await session.verify({ mode: 'live' });
  const life = new AbortController();
  const wb = createPixelWorkbench({ session, context: auth.context, sessionSignal: life.signal, storage });

  const incomplete = await wb.queryShareEvidence({ sourceBmId: '20001', targetBmId: '20002', pixelId: '30005' });
  assert.equal(incomplete.state, 'unverified');
  assert.equal(incomplete.label, '权限待核验·暂缓');

  const partial = await wb.queryShareEvidence({ sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' });
  assert.equal(partial.state, 'unverified');
  assert.equal(partial.label, '权限待核验·暂缓');

  const unverifiedBm = await wb.queryShareEvidence({ sourceBmId: '99999', targetBmId: '20002', pixelId: '30001' });
  assert.equal(unverifiedBm.code, 'IDENTITY_UNVERIFIED');
  life.abort();
});

test('Browser Session 多 BM 最小兼容：无锁定核验多 BM 后可按 businesses 作用域执行，未授权 BM fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const calls = [];
  const transport = createMetaSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      invalidate() {},
      getWebSession: async () => ({ ok: true, data: { accountId: '10001', eaai: 'EAAI_SAMPLE' } }),
      getEaagToken: async () => ({ ok: true, data: 'EAAG_SAMPLE' }),
      getEaabToken: async () => ({ ok: true, data: 'EAAB_SAMPLE' })
    },
    fetchImpl: async url => {
      const u = new URL(url);
      calls.push(u.pathname);
      if (u.pathname.endsWith('/me')) return Response.json({ id: '10001', name: 'MultiBM' });
      if (u.pathname.endsWith('/me/businesses')) {
        return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
      }
      if (u.pathname.endsWith('/20002')) {
        return Response.json({
          owned_ad_accounts: { data: [{ id: 'act_40001', account_id: '40001', name: 'AdAcc1' }] },
          client_ad_accounts: { data: [] }
        });
      }
      return Response.json({ data: [] });
    }
  });
  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: contracts.version, operations: contracts.reads },
    writes: { version: contracts.version, operations: contracts.writes },
    transport
  });
  const session = new WorkbenchSession(() => adapter, { storage: makeMemoryStorage() });

  // 无锁定核验（不传 bmId / role）
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);
  assert.equal(auth.context.businesses.length, 2);

  // 通过 adapterForBm 在第 2 个 BM（20002）上以 B 角色读取广告账户
  const bm2Ctx = session.contextForBm('20002', { role: 'B' });
  const bm2Adapter = session.adapterForBm('20002', { role: 'B' });
  const accRes = await bm2Adapter.execute('listAdAccounts', {}, bm2Ctx);
  assert.equal(accRes.ok, true);
  assert.equal(accRes.data.items[0].businessId, '40001');

  // 未在 businesses 中的 BM 一律 fail-closed 返回 IDENTITY_UNVERIFIED 且零网络请求
  const beforeCalls = calls.length;
  const badRes = await transport({
    operation: 'listAdAccounts',
    contract: contracts.reads.listAdAccounts,
    input: {},
    context: { mode: 'live', accountId: '10001', bmId: '99999', role: 'B' }
  });
  assert.equal(badRes.code, 'IDENTITY_UNVERIFIED');
  assert.equal(calls.length, beforeCalls);
});

test('重开工作台时自动回挂持久化分享/分配批次至 opsQueue，且不触发 listPixels 请求', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const { session, calls } = makeMultiBmFixtureSession({ storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const firstOps = createOpsQueueAggregator();
  firstOps.setScope({ mode: 'live', accountId: '10001' });
  const firstLife = new AbortController();
  const wb1 = createPixelWorkbench({
    session,
    context: auth.context,
    sessionSignal: firstLife.signal,
    storage,
    locks: null,
    random: () => 0,
    opsQueue: firstOps
  });
  await wb1.updatePixels({ scope: 'all' });
  for (const row of wb1.snapshot().pixels) wb1.selectPixelKey(row.key, true);
  const plan = await wb1.reviewCrossBmShare('20099');
  assert.equal(plan.ok, true);
  wb1.confirmCrossBmShare(plan);
  await settle();
  firstLife.abort();

  // 模拟关闭重开：全新 opsQueue + 全新 createPixelWorkbench
  calls.length = 0;
  const reopenOps = createOpsQueueAggregator();
  reopenOps.setScope({ mode: 'live', accountId: '10001' });
  const reopenLife = new AbortController();
  createPixelWorkbench({
    session,
    context: auth.context,
    sessionSignal: reopenLife.signal,
    storage,
    locks: null,
    random: () => 0,
    opsQueue: reopenOps
  });
  await settle();
  await settle();

  assert.equal(calls.some(c => c.operation === 'listPixels'), false);
  const snap = reopenOps.snapshot();
  assert.equal(snap.entries.length, 2);
  assert.equal(snap.counts.paused, 2);
  reopenLife.abort();
});
