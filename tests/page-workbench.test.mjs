import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { createEnvironment } from '../extension/environment.mjs';
import { resetPageFixtureState } from '../extension/features/page-fixtures.mjs';
import pageManagement, { fixtureHandlers as pageFixtureHandlers } from '../extension/features/page-management.mjs';
import {
  PAGE_AUDIT_LOG_KEY_PREFIX,
  PAGE_AUTH_DEFAULT_PERMISSION_LABEL,
  PAGE_AUTH_MAX_ITEMS,
  PAGE_AUTH_MAX_TARGETS,
  createPageAuditLogStore,
  createPageWorkbench,
  parsePageAuthTargets
} from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { buildSanitizedDiagnosticsSummary } from '../extension/session-diagnostics.mjs';
import { REMEMBERED_PASSWORD_KEY_PREFIX } from '../extension/transports/password-envelope.mjs';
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

function makeMemoryChromeStorageArea() {
  const map = new Map();
  return {
    accessLevel: null,
    async setAccessLevel({ accessLevel }) {
      this.accessLevel = accessLevel;
    },
    async get(keys) {
      if (typeof keys === 'string') {
        return map.has(keys) ? { [keys]: structuredClone(map.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) {
          if (map.has(k)) out[k] = structuredClone(map.get(k));
        }
        return out;
      }
      const out = {};
      for (const [k, v] of map.entries()) out[k] = structuredClone(v);
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) map.set(k, structuredClone(v));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k);
    },
    entries() {
      return [...map.entries()];
    }
  };
}

function makeFakeClock(start = 1_700_000_000_000) {
  let nowMs = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => nowMs,
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, runAt: nowMs + Math.max(0, delay), delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    pendingDelays() {
      return [...timers.values()].map(t => t.delay);
    },
    async advanceBy(ms) {
      nowMs += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.runAt <= nowMs) {
          timers.delete(id);
          entry.fn();
          await settle();
        }
      }
    }
  };
}

async function mountPageApp(t, opts = {}) {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified', ...opts });
  const prevFormEl = globalThis.HTMLFormElement;
  if (!globalThis.HTMLFormElement && app.window?.HTMLFormElement) {
    globalThis.HTMLFormElement = app.window.HTMLFormElement;
  }
  t.after(async () => {
    if (prevFormEl === undefined) delete globalThis.HTMLFormElement;
    else globalThis.HTMLFormElement = prevFormEl;
    await app.cleanup();
    resetPageFixtureState();
  });
  return app;
}

function makePageSession({
  storage,
  pages = [
    {
      pageInternalId: '31001',
      profileId: '61500001001',
      name: '星河个人严选主页',
      ownerBmId: null,
      ownerBmName: '',
      adsEligibility: 'eligible',
      access_token: 'secret-page-token-should-strip'
    },
    {
      pageInternalId: '31002',
      profileId: '61500001002',
      name: '星河品牌官方主页',
      ownerBmId: '20001',
      ownerBmName: '星河工作室',
      adsEligibility: 'eligible'
    },
    {
      pageInternalId: '31003',
      profileId: '61500001003',
      name: '晨光测试投放主页',
      ownerBmId: '20003',
      ownerBmName: '晨光数字营销',
      adsEligibility: 'restricted'
    }
  ],
  listPagesHandler = null,
  resolveHandler = null,
  switchHandler = null,
  reauthHandler = null,
  inviteHandler = null,
  rosterHandler = null
} = {}) {
  const calls = [];
  const session = new WorkbenchSession(
    () => ({
      availability: op =>
        op === 'readPageAdsEligibility'
          ? { ok: false, code: 'CONTRACT_UNCONFIGURED', message: '未配置 readPageAdsEligibility' }
          : { ok: true },
      async execute(operation, input, context) {
        calls.push({ operation, input: structuredClone(input), bmId: context?.bmId, accountId: context?.accountId });
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '主页运维账号',
              bmId: '20001',
              bmName: '星河工作室',
              role: 'A',
              businesses: [
                { id: '20001', name: '星河工作室' },
                { id: '20003', name: '晨光数字营销' }
              ]
            }
          };
        }
        if (operation === 'listPages') {
          if (listPagesHandler) return listPagesHandler(input, context);
          const pageSet = input?.pageIds ? new Set(input.pageIds) : null;
          const bmSet = input?.bmIds ? new Set(input.bmIds) : null;
          const items = pages.filter(p => {
            if (pageSet && !pageSet.has(p.pageInternalId) && (!p.profileId || !pageSet.has(p.profileId))) return false;
            if (bmSet && (!p.ownerBmId || !bmSet.has(p.ownerBmId))) return false;
            return true;
          });
          return {
            ok: true,
            data: {
              items,
              pageCount: 2,
              page_info: { has_next_page: false, end_cursor: 'cur_end' },
              complete: true
            }
          };
        }
        if (operation === 'resolvePageTargetUser') {
          if (resolveHandler) return resolveHandler(input, context);
          const target = String(input?.target ?? '').trim();
          const map = {
            'https://www.facebook.com/alice.ops': { userId: '88001', name: 'Alice Ops' },
            'https://www.facebook.com/bob.media': { userId: '88002', name: 'Bob Media' },
            'https://www.facebook.com/carol.ads': { userId: '88003', name: 'Carol Ads' },
            '88001': { userId: '88001', name: 'Alice Ops' },
            '88002': { userId: '88002', name: 'Bob Media' }
          };
          if (map[target]) return { ok: true, data: map[target] };
          if (/^\d+$/.test(target)) return { ok: true, data: { userId: target, name: `User ${target}` } };
          return { ok: false, code: 'ITEM_FAILED', message: '无法解析目标用户' };
        }
        if (operation === 'switchPageProfile') {
          if (switchHandler) return switchHandler(input, context);
          return { ok: true, data: { profileId: input.profileId, switched: true } };
        }
        if (operation === 'reauthPagePassword') {
          if (reauthHandler) return reauthHandler(input, context);
          return { ok: true, data: { reauthIsSuccessful: true, reauth_is_successful: true, profileId: input.profileId } };
        }
        if (operation === 'invitePagePersonalAdmin') {
          if (inviteHandler) return inviteHandler(input, context);
          return {
            ok: true,
            data: {
              profileId: input.profileId,
              targetUserId: input.targetUserId,
              is_invite_sent: true,
              isInviteSent: true,
              acknowledged: true
            }
          };
        }
        if (operation === 'readPageAdminPermissions') {
          if (rosterHandler) return rosterHandler(input, context);
          return {
            ok: true,
            data: {
              profileId: input.profileId ?? null,
              pageInternalId: input.pageInternalId ?? null,
              admins: [],
              pendingInvites: [],
              partnerBms: [],
              owningBusiness: null,
              complete: true
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: `未配置 ${operation}` };
      }
    }),
    { storage }
  );

  return { session, calls };
}

test('主页管理初次进入默认留白且零自动请求，支持 3 范围更新、表内搜索、双 ID 分列与 reportLoadedCounts', async t => {
  // 1. 纯模型验证：零自动请求、PERSONAL 作用域、剥离 access_token 与 reportLoadedCounts
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const { session, calls } = makePageSession({ storage });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  calls.length = 0;

  const reported = [];
  const model = createPageWorkbench({
    session,
    adapter: session.adapter,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    reportLoadedCounts: counts => reported.push(counts)
  });
  assert.equal(calls.length, 0);
  await model.updatePages({ scope: 'all' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, 'listPages');
  assert.equal(calls[0].bmId, 'PERSONAL');
  assert.deepEqual(reported.at(-1), { pages: 3 });
  assert.equal(JSON.stringify(model.snapshot().pages).includes('secret-page-token-should-strip'), false);

  await model.updatePages({ scope: 'pageIds', pageIds: '61500001002' });
  assert.deepEqual(calls.at(-1).input, { pageIds: ['61500001002'] });
  assert.deepEqual(reported.at(-1), { pages: 1 });

  await model.updatePages({ scope: 'bmIds', bmIds: '20003' });
  assert.deepEqual(calls.at(-1).input, { bmIds: ['20003'] });
  assert.deepEqual(reported.at(-1), { pages: 1 });

  // 2. 真实 React PageManagementView 行为验证
  resetPageFixtureState();
  const app = await mountPageApp(t);
  app.click('#nav-page');
  await app.waitFor(() => Boolean(app.byId('page-update-trigger')), {
    label: 'page view mounted'
  });

  // 初次进入默认留白且零自动请求，授权按钮禁用
  assert.ok(app.byId('page-blank-state'));
  assert.ok(app.text('#page-blank-state').includes('未加载数据'));
  assert.equal(app.byId('page-update-trigger').getAttribute('data-updated-seq'), '0');
  assert.equal(app.byId('page-action-auth').disabled, true);

  // 打开右上角范围筛选浮层并验证 3 范围选项
  app.click('#page-update-scope-trigger');
  await app.waitFor(() => Boolean(app.byId('page-update-popover')), {
    label: 'page update popover opened'
  });
  const scopeValues = app.$$('#page-update-popover [data-scope]').map(el => el.getAttribute('data-scope'));
  assert.deepEqual(scopeValues, ['all', 'pageIds', 'bmIds']);

  // 范围 1：全部主页
  app.click('#page-update-confirm');
  await app.waitFor(() => !app.byId('page-blank-state') && app.$$('input[data-page-id]').length === 4, {
    label: 'all 4 fixture pages loaded'
  });
  const workspaceText = app.text('#page-workspace-panel');
  assert.equal(workspaceText.includes('个人主页（无归属 BM）'), false);
  assert.ok(workspaceText.includes('个人主页'));
  assert.ok(workspaceText.includes('61500001001'));
  const copyBtn = app.$('button[aria-label="复制主页 ID 61500001001"]');
  assert.ok(copyBtn);
  assert.equal(copyBtn.disabled, false);

  // 范围 2：按主页 ID 过滤（支持 Profile ID）
  app.click('#page-update-scope-trigger');
  await app.waitFor(() => Boolean(app.byId('page-update-popover')), { label: 'popover reopened for pageIds' });
  app.click('#page-update-popover [data-scope="pageIds"]');
  await app.waitFor(() => Boolean(app.byId('page-update-page-ids')), { label: 'pageIds input visible' });
  app.input('#page-update-page-ids', '61500001002');
  app.click('#page-update-confirm');
  await app.waitFor(() => app.$$('input[data-page-id]').length === 1, {
    label: 'filtered to 1 page by pageIds'
  });
  assert.ok(app.text('#page-workspace-panel').includes('星河品牌官方主页'));

  // 无效主页 ID 拦截并在浮层内展示错误提示
  app.click('#page-update-scope-trigger');
  await app.waitFor(() => Boolean(app.byId('page-update-page-ids')), { label: 'popover reopened for invalid id' });
  app.input('#page-update-page-ids', 'abc');
  app.click('#page-update-confirm');
  await app.waitFor(() => Boolean(app.byId('page-update-popover')) && /无效|数字/.test(app.text('#page-update-popover')), {
    label: 'invalid page id error shown in popover'
  });

  // 范围 3：按 BM ID 过滤
  app.click('#page-update-popover [data-scope="bmIds"]');
  await app.waitFor(() => Boolean(app.byId('page-update-bm-ids')), { label: 'bmIds input visible' });
  app.input('#page-update-bm-ids', '20003');
  app.click('#page-update-confirm');
  await app.waitFor(
    () => app.$$('input[data-page-id]').length === 1 && app.text('#page-workspace-panel').includes('晨光测试投放主页'),
    { label: 'filtered to 1 page by bmIds' }
  );

  // 切回全部主页并验证表内实时搜索
  app.click('#page-update-trigger');
  await app.waitFor(() => app.$$('input[data-page-id]').length === 4, {
    label: 'reloaded all 4 pages'
  });
  app.input('#page-table-search', '61500001002');
  await app.waitFor(
    () =>
      app.text('#page-workspace-panel').includes('星河品牌官方主页') &&
      !app.text('#page-workspace-panel').includes('晨光测试投放主页'),
    { label: 'table search filtered to 61500001002' }
  );
});

test('parsePageAuthTargets 支持 UID / profile.php?id= / 用户名链接，去重且单次严格上限 5 人', () => {
  const valid = parsePageAuthTargets(
    [
      '88001',
      'https://www.facebook.com/profile.php?id=88001',
      'https://www.facebook.com/alice.ops',
      'https://m.facebook.com/ALICE.OPS',
      'https://www.facebook.com/bob.media',
      'https://www.facebook.com/login',
      'http://www.facebook.com/insecure',
      'https://evil.example/alice'
    ].join('\n')
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.targets.length, 3);
  assert.equal(valid.duplicateCount, 2);
  assert.equal(valid.invalid.length, 3);
  assert.deepEqual(
    valid.targets.map(t => t.canonicalKey),
    ['uid:88001', 'username:alice.ops', 'username:bob.media']
  );

  const sixTargets = parsePageAuthTargets('88001\n88002\n88003\n88004\n88005\n88006');
  assert.equal(sixTargets.ok, false);
  assert.equal(sixTargets.code, 'MAX_TARGETS_EXCEEDED');
  assert.equal(PAGE_AUTH_MAX_TARGETS, 5);
});

test('page_auth 校验所选主页 × 受权人总任务 > 15 拦截，并按 5–12 秒串行间隔执行', async () => {
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const clock = makeFakeClock();
  const { session } = makePageSession({
    storage,
    pages: [
      { pageInternalId: '31001', profileId: '61500001001', name: '主页 1' },
      { pageInternalId: '31002', profileId: '61500001002', name: '主页 2' },
      { pageInternalId: '31003', profileId: '61500001003', name: '主页 3' },
      { pageInternalId: '31004', profileId: '61500001004', name: '主页 4' }
    ]
  });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  let randomVal = 0;
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => randomVal,
    opsQueue
  });
  await model.updatePages({ scope: 'all' });

  // 4 主页 × 4 受权人 = 16 > 15，必须拦截
  const exceeded = await model.reviewPageBulkAuth({
    pageIds: ['31001', '31002', '31003', '31004'],
    targetsText: '88001\n88002\n88003\n88004',
    password: 'fixture-pass-word'
  });
  assert.equal(exceeded.ok, false);
  assert.equal(exceeded.code, 'MAX_ITEMS_EXCEEDED');
  assert.equal(PAGE_AUTH_MAX_ITEMS, 15);

  // 1 主页 × 3 受权人验证 5000ms 与 12000ms 间隔
  const plan = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001\n88002\n88003',
    password: 'fixture-pass-word'
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.permissionLabel, PAGE_AUTH_DEFAULT_PERMISSION_LABEL);

  await model.confirmPageBulkAuth(plan);
  for (let i = 0; i < 6; i += 1) await settle();
  assert.deepEqual(clock.pendingDelays(), [5000]);

  randomVal = 1;
  await clock.advanceBy(5000);
  for (let i = 0; i < 6; i += 1) await settle();
  assert.deepEqual(clock.pendingDelays(), [12000]);
});

test('每颗主页身份切换后独立完成 switchPageProfile -> reauthPagePassword，密码错误立即暂停不续发', async () => {
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const clock = makeFakeClock();
  const { session, calls } = makePageSession({ storage });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });
  await model.updatePages({ scope: 'all' });
  calls.length = 0;

  const plan = await model.reviewPageBulkAuth({
    pageIds: ['31001', '31002'],
    targetsText: 'https://www.facebook.com/alice.ops\nhttps://www.facebook.com/bob.media',
    password: 'valid-password'
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.sendCount, 4);

  const submitted = await model.confirmPageBulkAuth(plan);
  await settle();
  await clock.advanceBy(5000);
  await clock.advanceBy(5000);
  await clock.advanceBy(5000);

  const sequence = calls
    .filter(c => ['switchPageProfile', 'reauthPagePassword', 'invitePagePersonalAdmin'].includes(c.operation))
    .map(c => `${c.operation}:${c.input.profileId}${c.input.targetUserId ? `:${c.input.targetUserId}` : ''}`);

  // 主页 1 切换+重验一次后发送 2 人；主页 2 独立再次切换+重验一次后发送 2 人；整批完成后自动切回个人主号
  assert.deepEqual(sequence, [
    'switchPageProfile:61500001001',
    'reauthPagePassword:61500001001',
    'invitePagePersonalAdmin:61500001001:88001',
    'invitePagePersonalAdmin:61500001001:88002',
    'switchPageProfile:61500001002',
    'reauthPagePassword:61500001002',
    'invitePagePersonalAdmin:61500001002:88001',
    'invitePagePersonalAdmin:61500001002:88002',
    'switchPageProfile:10001'
  ]);
  assert.equal(opsQueue.snapshot().entries[0].batch.id, submitted.batchId);
  assert.equal(opsQueue.snapshot().entries[0].batch.status, 'finished');

  // 密码错误场景：REAUTH_FAILED 立即暂停，零邀请发出
  const storage2 = makeMemoryStorage();
  const { session: wrongSession, calls: wrongCalls } = makePageSession({
    storage: storage2,
    reauthHandler: () => ({ ok: false, code: 'REAUTH_FAILED', message: '登录密码校验未通过' })
  });
  await wrongSession.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  const opsQueue2 = createOpsQueueAggregator();
  opsQueue2.setScope({ mode: 'fixture', accountId: '10001' });

  const wrongModel = createPageWorkbench({
    session: wrongSession,
    context: wrongSession.context,
    storage: storage2,
    storageArea: makeMemoryChromeStorageArea(),
    locks: null,
    clock: makeFakeClock(),
    random: () => 0,
    opsQueue: opsQueue2
  });
  await wrongModel.updatePages({ scope: 'all' });
  const wrongPlan = await wrongModel.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001',
    password: 'wrong-password'
  });
  await wrongModel.confirmPageBulkAuth(wrongPlan);
  await settle();

  assert.equal(wrongCalls.some(c => c.operation === 'invitePagePersonalAdmin'), false);
  const wrongBatch = opsQueue2.snapshot().entries[0].batch;
  assert.equal(wrongBatch.status, 'paused');
  assert.match(wrongBatch.reason, /密码校验未通过/);
});

test('is_invite_sent === true 才记为已邀请待接受，未知回执不伪造成功，2136001 立即熔断暂停', async () => {
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const clock = makeFakeClock();
  const { session } = makePageSession({
    storage,
    inviteHandler: input => {
      if (input.targetUserId === '88001') {
        return { ok: true, data: { profileId: input.profileId, targetUserId: '88001', is_invite_sent: true } };
      }
      if (input.targetUserId === '88002') {
        // 仅外层 acknowledged: true 但缺少 is_invite_sent === true：严禁伪造成功
        return { ok: true, data: { profileId: input.profileId, targetUserId: '88002', acknowledged: true } };
      }
      if (input.targetUserId === '88003') {
        return { ok: true, data: { profileId: input.profileId, targetUserId: '88003', is_invite_sent: false } };
      }
      return {
        ok: false,
        code: 'SECURITY_CHALLENGE',
        message: '触发 Meta 安全验证（2136001），请前往原生页验证'
      };
    }
  });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });
  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });
  await model.updatePages({ scope: 'all' });

  const plan = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001\n88002\n88003\n88902',
    password: 'valid-password'
  });
  await model.confirmPageBulkAuth(plan);
  await settle();
  await clock.advanceBy(5000);
  await clock.advanceBy(5000);
  await clock.advanceBy(5000);

  const entry = opsQueue.snapshot().entries[0];
  assert.equal(entry.batch.items[0].status, 'success');
  assert.match(entry.batch.items[0].reason, /已邀请，待接受/);
  assert.equal(entry.batch.items[1].status, 'unknown');
  assert.equal(entry.batch.items[2].status, 'failed');
  assert.equal(entry.batch.items[3].status, 'unknown');
  assert.equal(entry.batch.status, 'paused');
  assert.match(entry.batch.reason, /安全验证/);
  assert.doesNotMatch(entry.batch.reason, /2136001|facebook\.com/);

  // 同身份作用域已记录平台安全熔断暂停
  assert.equal(session.adapterForPersonal().platformStops.current()?.code, 'SECURITY_CHALLENGE');
});

test('受控记住密码/清除已记住密码隔离于私有键，batch-queue、本地流水与诊断摘要零明文密码泄漏', async () => {
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const clock = makeFakeClock();
  const secretPassword = 'Canary-Secret-Password-9911';
  const { session } = makePageSession({ storage });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });
  await model.updatePages({ scope: 'all' });

  const plan = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001',
    password: secretPassword,
    rememberPassword: true
  });
  assert.equal(JSON.stringify(plan).includes(secretPassword), false);

  await model.confirmPageBulkAuth(plan);
  await settle();

  // 1. 仅独立私有键保存已记住密码
  const rememberedKey = `${REMEMBERED_PASSWORD_KEY_PREFIX}10001`;
  const rememberedLoaded = await model.loadRememberedPassword();
  assert.equal(rememberedLoaded.ok, true);
  assert.equal(rememberedLoaded.data.hasPassword, true);
  assert.equal(rememberedLoaded.data.password, secretPassword);

  for (const [key, val] of storageArea.entries()) {
    if (key === rememberedKey) continue;
    assert.equal(JSON.stringify(val).includes(secretPassword), false, `非记住密码存储键 ${key} 不得含明文密码`);
  }

  // 2. localStorage 全部键（batch-queue 持久化项与本地流水）零明文密码
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    assert.equal(storage.getItem(key).includes(secretPassword), false, `localStorage 键 ${key} 不得含明文密码`);
  }

  // 3. 脱敏诊断摘要零明文密码
  const diag = buildSanitizedDiagnosticsSummary({
    mode: 'fixture',
    channel: 'fixture',
    identityVerified: true,
    opsAggregator: opsQueue
  });
  assert.equal(JSON.stringify(diag).includes(secretPassword), false);

  // 4. 一键清除已记住密码
  const clearRes = await model.clearRememberedPassword();
  assert.equal(clearRes.ok, true);
  const afterClear = await model.loadRememberedPassword();
  assert.equal(afterClear.data.hasPassword, false);
  assert.equal(afterClear.data.password, null);
});

test('纯本地脱敏权限变更流水按 mode + accountId 隔离、支持搜索筛选与清空且零凭证', () => {
  const storage = makeMemoryStorage();
  const storeA = createPageAuditLogStore({ storage, mode: 'fixture', accountId: '10001', clock: { now: () => 1000 } });
  const storeB = createPageAuditLogStore({ storage, mode: 'live', accountId: '10001', clock: { now: () => 2000 } });
  const storeC = createPageAuditLogStore({ storage, mode: 'fixture', accountId: '10002', clock: { now: () => 3000 } });

  assert.equal(storeA.key, `${PAGE_AUDIT_LOG_KEY_PREFIX}fixture.10001`);
  storeA.append(
    {
      pageInternalId: '31001',
      profileId: '61500001001',
      pageName: '星河严选主页',
      targetSummary: 'Alice (88001)',
      status: 'invited',
      statusLabel: '已邀请，待接受',
      reason: '包含测试密语 MyPass123 与 xs=abcdef123456'
    },
    { sensitiveSecrets: ['MyPass123'] }
  );
  storeA.append({
    pageInternalId: '31002',
    pageName: '星河品牌主页',
    targetSummary: 'Bob (88002)',
    status: 'failed',
    statusLabel: '失败',
    reason: '目标受权人拒绝'
  });
  storeB.append({ pageInternalId: '31001', pageName: 'Live Page', targetSummary: 'UID 88001', status: 'invited' });

  assert.equal(storeA.list().length, 2);
  assert.equal(storeB.list().length, 1);
  assert.equal(storeC.list().length, 0);
  assert.equal(storeA.list({ status: 'invited' }).length, 1);
  assert.equal(storeA.list({ query: '品牌' }).length, 1);

  const dumped = JSON.stringify(storeA.list());
  assert.equal(dumped.includes('MyPass123'), false);
  assert.equal(dumped.includes('abcdef123456'), false);

  storeA.clear();
  assert.equal(storeA.list().length, 0);
  assert.equal(storeB.list().length, 1);
});

test('授权抽屉提供三步批量授权引导与「管理员列表」「权限变更记录」预留挂载点', async t => {
  resetPageFixtureState();
  const app = await mountPageApp(t);
  await app.openPagesAndUpdate();

  app.click('input[data-page-id="31001"]');
  await app.waitFor(() => app.byId('page-action-auth') && !app.byId('page-action-auth').disabled, {
    label: 'page-action-auth enabled'
  });
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-bulk-form')), {
    label: 'page bulk auth form mounted'
  });

  // 页签 1：单屏紧凑授权表单与默认全部管理权限标注
  assert.ok(app.text('#page-bulk-form').includes('全部管理权限'));
  assert.ok(app.byId('page-bulk-targets'));
  assert.ok(app.byId('page-bulk-password'));
  assert.ok(app.byId('page-bulk-remember'));
  assert.ok(app.byId('page-bulk-clear-remembered'));

  // 页签 2：管理员列表挂载点
  app.click('#page-auth-tab-roster');
  await app.waitFor(() => Boolean(app.byId('page-roster-mount')) && Boolean(app.byId('page-roster-section-admins')), {
    label: 'page roster tab mounted'
  });

  // V2.1 已废除「权限变更记录」窄抽屉独立表，仅保留批量授权与管理员列表页签
  assert.equal(app.byId('page-auth-tab-audit'), null);
});

test('hydrateOpsQueues 在启动时自动回挂持久化 page_auth 批次，无记录时保持零请求', async () => {
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const { session, calls } = makePageSession({ storage });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  calls.length = 0;

  // 1. 无持久化记录时零请求且不注册空队列
  const opsEmpty = createOpsQueueAggregator();
  opsEmpty.setScope({ mode: 'fixture', accountId: '10001' });
  pageManagement.hydrateOpsQueues({
    session,
    adapter: session.adapter,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    opsQueue: opsEmpty
  });
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(opsEmpty.snapshot().entries.length, 0);

  // 2. 写入一条持久化 page_auth 批次后重新 hydrate
  const prefix = 'pixel.batch.v1.fixture.10001.PERSONAL.page_auth.';
  const batchId = 'batch-page-persisted-1';
  storage.setItem(
    `${prefix}${batchId}`,
    JSON.stringify({
      id: batchId,
      kind: 'page_auth',
      status: 'paused',
      reason: '工作台已关闭',
      nextAt: 0,
      items: [
        {
          itemKey: 'page_auth:31001:88001',
          title: '星河个人严选主页 (31001) → Alice (88001)',
          pageInternalId: '31001',
          profileId: '61500001001',
          targetUserId: '88001',
          status: 'queued',
          reason: ''
        }
      ]
    })
  );

  const opsHydrated = createOpsQueueAggregator();
  opsHydrated.setScope({ mode: 'fixture', accountId: '10001' });
  pageManagement.hydrateOpsQueues({
    session,
    adapter: session.adapter,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    opsQueue: opsHydrated
  });
  await settle();

  const snap = opsHydrated.snapshot();
  assert.equal(snap.entries.length, 1);
  assert.equal(snap.entries[0].kind, 'page_auth');
  assert.equal(snap.entries[0].bmId, 'PERSONAL');
  assert.equal(snap.entries[0].batch.id, batchId);
  assert.equal(calls.length, 0);
});

test('page-management.contracts.json 与 page-fixtures 集成 createEnvironment 覆盖多页、四段名册与撤销邀请', async () => {
  resetPageFixtureState();
  const contracts = await readJSON('features/page-management.contracts.json');
  const env = await createEnvironment({
    readJSON,
    features: [{ ...pageManagement, fixtureHandlers: pageFixtureHandlers, contracts }]
  });

  const fixtureAdapter = env.adapterFor('fixture');
  const liveAdapter = env.adapterFor('live');
  const ctx = { mode: 'fixture', accountId: '10001', bmId: 'PERSONAL' };

  const pagesRes = await fixtureAdapter.execute('listPages', {}, ctx);
  assert.equal(pagesRes.ok, true);
  assert.equal(pagesRes.data.items.length, 4);
  assert.equal(pagesRes.data.pageCount, 2);
  assert.equal(pagesRes.data.complete, true);

  // 撤销待处理邀请后在四段名册中消失
  const beforeRoster = await fixtureAdapter.execute('readPageAdminPermissions', { pageInternalId: '31001' }, ctx);
  assert.equal(beforeRoster.ok, true);
  assert.equal(beforeRoster.data.pendingInvites.some(i => i.inviteId === '91001'), true);

  const cancelRes = await fixtureAdapter.execute('cancelPageAdminInvite', { pageInternalId: '31001', inviteId: '91001' }, ctx);
  assert.equal(cancelRes.ok, true);

  const afterRoster = await fixtureAdapter.execute('readPageAdminPermissions', { pageInternalId: '31001' }, ctx);
  assert.equal(afterRoster.data.pendingInvites.some(i => i.inviteId === '91001'), false);

  // 31003 为分页未完整夹具
  const incompleteRoster = await fixtureAdapter.execute('readPageAdminPermissions', { pageInternalId: '31003' }, ctx);
  assert.equal(incompleteRoster.data.complete, false);

  // 真实模式不采用测试契约
  assert.equal(liveAdapter.availability('invitePagePersonalAdmin').code, 'CONTRACT_UNCONFIGURED');
  resetPageFixtureState();
});
