import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { openBatchQueue } from '../extension/batch-queue.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { createBmWorkbench, parseBmAddPageTargets } from '../extension/features/bm-workbench.mjs';
import bmManagement, { fixtureHandlers as bmFixtureHandlers } from '../extension/features/bm-management.mjs';
import { resetPageFixtureState } from '../extension/features/page-fixtures.mjs';
import { createPageWorkbench, parsePageAuthTargets } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics, getDiagnosticEvents } from '../extension/session-diagnostics.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

test.beforeEach(() => {
  clearDiagnostics();
});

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

function makeMemorySessionArea() {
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
    dump() {
      return Object.fromEntries([...map.entries()].map(([k, v]) => [k, structuredClone(v)]));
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

function makeFakeClock(start = 1_760_000_000_000) {
  let now = start;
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
    async advanceBy(ms) {
      now += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= now) {
          timers.delete(id);
          entry.fn();
          await settle();
        }
      }
    }
  };
}

function makeSessionStub(overrides = {}) {
  return {
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_SYNTH', fbDtsg: 'DTSG_SYNTH', lsd: 'LSD_SYNTH' } }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_SYNTH' }),
    getEaagToken: async () => ({ ok: true, data: 'EAAG_SYNTH' }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_SYNTH', lsd: 'LSD_SYNTH' } }),
    invalidate: () => {},
    ...overrides
  };
}

test('1. ensureAddPageQueue.check 禁止凭 acknowledged && accessStatus===undefined 伪造回查成功', async () => {
  const storage = makeMemoryStorage();
  let readbackData = {
    dualIdVerified: true,
    profileId: '61500002002',
    pageInternalId: '32002',
    ownerBusiness: null,
    accessStatus: undefined,
    hasTargetBmAccess: false
  };

  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'verifyIdentity') {
          return {
            ok: true,
            data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] }
          };
        }
        if (op === 'resolveBmPage') {
          return { ok: true, data: readbackData };
        }
        if (op === 'requestBmPageAccess') {
          return { ok: true, data: { outcome: 'approved', acknowledged: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage }
  );
  await session.verify({ mode: 'live' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  const model = createBmWorkbench({ session, context: session.context, storage, locks: null, opsQueue });

  readbackData = {
    dualIdVerified: true,
    profileId: '61500002002',
    pageInternalId: '32002',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: { id: '29002', name: 'Other BM' },
    accessStatus: null
  };
  const plan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'request',
    rawInput: '61500002002'
  });
  assert.equal(plan.canConfirm, true);

  // Switch readback response to undefined accessStatus (no real evidence of access)
  readbackData = {
    dualIdVerified: true,
    profileId: '61500002002',
    pageInternalId: '32002',
    ownerBusiness: null,
    accessStatus: undefined,
    hasTargetBmAccess: false
  };
  const { batchId } = model.confirmBmAddPages(plan);
  await settle();
  await settle();

  const entry = opsQueue.snapshot().entries.find(e => e.batch.id === batchId);
  assert.equal(entry.batch.items[0].status, 'unknown');
  assert.match(entry.batch.items[0].reason, /尚未确认主页访问权限状态/);
});

test('2. bm_connect 邀请 token 仅存于 chrome.storage.session 与内存 Map，零落盘、支持重开衔接、终态清除与缺失阻断', async () => {
  const storage = makeMemoryStorage();
  const sessionArea = makeMemorySessionArea();
  const secretToken1 = 'bm_connect_secret_tok_alpha';
  const secretToken2 = 'bm_connect_secret_tok_beta';

  const makeSession = () =>
    new WorkbenchSession(
      () => ({
        availability: () => ({ ok: true }),
        async execute(op, input, ctx) {
          if (op === 'verifyIdentity') {
            return {
              ok: true,
              data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] }
            };
          }
          if (op === 'readBmInvitation') {
            return {
              ok: true,
              data: {
                identityMatched: true,
                invitedUserId: ctx.accountId,
                businessId: input.token === secretToken1 ? '20010' : '20011',
                status: 'PENDING'
              }
            };
          }
          if (op === 'acceptBmInvitation') {
            return {
              ok: true,
              data: {
                outcome: 'accepted',
                acknowledged: true,
                businessId: input.token === secretToken1 ? '20010' : '20011'
              }
            };
          }
          if (op === 'listBusinesses') {
            return {
              ok: true,
              data: {
                items: [{ id: '20010' }, { id: '20011' }],
                page_info: { has_next_page: false, end_cursor: null },
                complete: true
              }
            };
          }
          return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
        }
      }),
      { storage }
    );

  const session1 = makeSession();
  await session1.verify({ mode: 'live' });
  const ops1 = createOpsQueueAggregator();
  ops1.setScope({ mode: 'live', accountId: '10001' });
  const clock = makeFakeClock();
  const life1 = new AbortController();

  const wb1 = createBmWorkbench({
    session: session1,
    context: session1.context,
    sessionSignal: life1.signal,
    storage,
    sessionStorageArea: sessionArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: ops1
  });

  const plan = await wb1.reviewBmConnect(
    `https://business.facebook.com/invitation/?token=${secretToken1}\nhttps://business.facebook.com/invitation/?token=${secretToken2}`
  );
  assert.equal(plan.ok, true);
  assert.equal(JSON.stringify(plan.rows).includes(secretToken1), false);
  assert.equal(JSON.stringify(plan.rows).includes(secretToken2), false);

  const { batchId } = wb1.confirmBmConnect(plan);
  await settle();
  await settle();

  // Check localStorage has zero plaintext tokens
  for (let i = 0; i < storage.length; i += 1) {
    const val = storage.getItem(storage.key(i));
    assert.equal(val.includes(secretToken1), false);
    assert.equal(val.includes(secretToken2), false);
  }

  // Pause before item 2 runs, close workbench, verify token 1 was purged and token 2 remains in sessionArea
  const queue1 = ops1.snapshot().entries.find(e => e.batch.id === batchId).queue;
  queue1.pause(batchId);
  await settle();
  life1.abort();

  const sessionDumpMid = sessionArea.dump()['bm.connect.session-tokens.v1.10001'];
  assert.equal(Object.values(sessionDumpMid).includes(secretToken1), false, '已完成项 token 应立即清除');
  assert.equal(Object.values(sessionDumpMid).includes(secretToken2), true, '未完成项 token 应保留于 sessionStorage');

  // Reopen workbench in same browser session -> auto-reattach and resume using chrome.storage.session token
  const session2 = makeSession();
  await session2.verify({ mode: 'live' });
  const ops2 = createOpsQueueAggregator();
  ops2.setScope({ mode: 'live', accountId: '10001' });
  const life2 = new AbortController();
  createBmWorkbench({
    session: session2,
    context: session2.context,
    sessionSignal: life2.signal,
    storage,
    sessionStorageArea: sessionArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: ops2
  });
  await settle();

  const reattached = ops2.snapshot().entries.find(e => e.batch.id === batchId);
  assert.ok(reattached);
  reattached.queue.resume(batchId);
  await clock.advanceBy(2000);
  await settle();
  await settle();

  const afterResume = ops2.snapshot().entries.find(e => e.batch.id === batchId);
  assert.equal(afterResume.batch.status, 'finished');
  assert.equal(afterResume.batch.items[1].status, 'success');
  assert.equal(sessionArea.dump()['bm.connect.session-tokens.v1.10001'], undefined, '批次结束后 session token 应彻底清空');
  life2.abort();

  // Missing session token on reopen -> fail-closed AUTH_MISSING
  const storageMissing = makeMemoryStorage();
  const emptySessionArea = makeMemorySessionArea();
  const sMissing = makeSession();
  await sMissing.verify({ mode: 'live' });
  const opsMissing = createOpsQueueAggregator();
  opsMissing.setScope({ mode: 'live', accountId: '10001' });
  const lifeMissing = new AbortController();
  storageMissing.setItem(
    'pixel.batch.v1.live.10001.ACCOUNT.bm_connect.b-missing',
    JSON.stringify({
      id: 'b-missing',
      kind: 'bm_connect',
      status: 'paused',
      reason: '工作台已关闭',
      nextAt: 0,
      items: [{ itemKey: 'bm_connect:deadbeef1234', title: '邀请链接 #1', status: 'queued', reason: '' }]
    })
  );
  createBmWorkbench({
    session: sMissing,
    context: sMissing.context,
    sessionSignal: lifeMissing.signal,
    storage: storageMissing,
    sessionStorageArea: emptySessionArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: opsMissing
  });
  await settle();
  const missingEntry = opsMissing.snapshot().entries.find(e => e.batch.id === 'b-missing');
  missingEntry.queue.resume('b-missing');
  await settle();
  const pausedMissing = opsMissing.snapshot().entries.find(e => e.batch.id === 'b-missing');
  assert.equal(pausedMissing.batch.status, 'paused');
  assert.match(pausedMissing.batch.reason, /AUTH_MISSING/);
  lifeMissing.abort();
});

test('3. session.mjs 账号级安全/登录熔断联动与 RATE_LIMITED 单 BM 隔离；ops-drawer 白名单外链与继续提示', async t => {
  const storage = makeMemoryStorage();
  let nextReply;
  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      execute(op) {
        if (op === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              bmId: '20001',
              role: 'A',
              businesses: [
                { id: '20001', name: 'BM1' },
                { id: '20002', name: 'BM2' }
              ]
            }
          };
        }
        return nextReply ?? { ok: true, data: {} };
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'live' });
  const bm1 = session.adapterForBm('20001');
  const bm2 = session.adapterForBm('20002');
  const acc = session.adapterForAccount();
  const per = session.adapterForPersonal();

  // RATE_LIMITED stays isolated to BM 20001
  nextReply = { ok: false, code: 'RATE_LIMITED', message: '限流', retryAt: Date.now() + 60_000 };
  const rlRes = await bm1.execute('listBmPeopleAndInvites', {}, session.contextForBm('20001'));
  assert.equal(rlRes.code, 'RATE_LIMITED');
  assert.equal(bm1.platformStops.current().code, 'RATE_LIMITED');
  assert.equal(bm2.platformStops.current(), null);
  assert.equal(acc.platformStops.current(), null);
  assert.equal(per.platformStops.current(), null);

  // SECURITY_CHALLENGE / AUTH_EXPIRED / LOGIN_REQUIRED propagate across same mode + accountId
  const observedBm2 = [];
  const obs = bm2.platformStops.observe(stop => observedBm2.push(stop));
  nextReply = { ok: false, code: 'SECURITY_CHALLENGE', message: '触发 2136001' };
  await per.execute('invitePagePersonalAdmin', {}, session.contextForPersonal());
  assert.equal(per.platformStops.current().code, 'SECURITY_CHALLENGE');
  assert.equal(bm2.platformStops.current().code, 'SECURITY_CHALLENGE');
  assert.equal(acc.platformStops.current().code, 'SECURITY_CHALLENGE');
  assert.equal(observedBm2.length, 1);
  assert.equal(observedBm2[0].code, 'SECURITY_CHALLENGE');
  obs.close();

  // verify() clears account-level stop
  nextReply = { ok: true, data: {} };
  await session.verify({ mode: 'live' });
  assert.equal(session.adapterForBm('20002').platformStops.current(), null);
  assert.equal(session.adapterForAccount().platformStops.current(), null);
  assert.equal(session.adapterForPersonal().platformStops.current(), null);

  // TaskQueuePanel: whitelisted Meta URLs become <a>, non-whitelisted stay text, clicking 恢复批次 during platform stop shows explicit feedback
  resetPageFixtureState();
  const app = await mountPageApp(t);
  app.window.localStorage.setItem(
    'pixel.batch.v1.fixture.10001.PERSONAL.page_auth.b-safe-links',
    JSON.stringify({
      id: 'b-safe-links',
      kind: 'page_auth',
      status: 'paused',
      platformPaused: true,
      reason: '请前往 https://www.facebook.com/settings?tab=profile_access 或 https://business.facebook.com/latest/settings/pages?business_id=20001 验证；忽略 https://evil.example.com/phish',
      nextAt: 0,
      items: [
        {
          itemKey: 'page_auth:31001:88001',
          title: '测试主页',
          pageInternalId: '31001',
          profileId: '61500001001',
          targetUserId: '88001',
          status: 'queued',
          reason: ''
        }
      ]
    })
  );
  await app.qa.verify(false);
  await app.waitFor(() => Boolean(app.byId('nav-task-queue')), { label: 'sidebar ready after verify' });
  app.click('#nav-page');
  await app.waitFor(() => Boolean(app.byId('page-update-trigger')), { label: 'page view mounted' });
  app.click('#nav-task-queue');
  await app.waitFor(() => Boolean(app.$('article[data-batch-id="b-safe-links"]')), {
    label: 'hydrated batch card rendered in TaskQueuePanel'
  });

  const card = app.$('article[data-batch-id="b-safe-links"]');
  const links = Array.from(card.querySelectorAll('a.ops-external-link'));
  assert.equal(links.length >= 2, true);
  assert.equal(links.some(a => a.getAttribute('href') === 'https://www.facebook.com/settings?tab=profile_access'), true);
  assert.equal(links.some(a => a.getAttribute('href') === 'https://business.facebook.com/latest/settings/pages?business_id=20001'), true);
  assert.equal(links.some(a => String(a.getAttribute('href')).includes('evil.example.com')), false);
  assert.equal(links.every(a => a.getAttribute('target') === '_blank' && a.getAttribute('rel') === 'noopener noreferrer'), true);
  assert.equal(card.textContent.includes('https://evil.example.com/phish'), true);
  await app.cleanup();

  // 独立实例触发真实 SECURITY_CHALLENGE (trigger-2136001) 后点击「恢复批次」显示平台暂停提示
  resetPageFixtureState();
  const app2 = await mountPageApp(t);
  await app2.openPagesAndUpdate();
  app2.click('input[data-page-id="31001"]');
  await app2.waitFor(() => app2.byId('page-action-auth') && !app2.byId('page-action-auth').disabled, {
    label: 'page-action-auth enabled'
  });
  app2.click('#page-action-auth');
  await app2.waitFor(() => Boolean(app2.byId('page-bulk-targets')), { label: 'bulk auth form mounted' });
  app2.input('#page-bulk-targets', '88001');
  app2.input('#page-bulk-password', 'trigger-2136001');
  await app2.waitFor(() => app2.byId('page-bulk-review') && !app2.byId('page-bulk-review').disabled, {
    label: 'page-bulk-review enabled'
  });
  app2.click('#page-bulk-review');
  await app2.waitFor(() => Boolean(app2.byId('page-bulk-confirm')) && !app2.byId('page-bulk-confirm').disabled, {
    label: 'review step ready'
  });
  app2.click('#page-bulk-confirm');
  await app2.waitFor(() => !app2.byId('page-bulk-confirm') && app2.text('#root').includes('已暂停'), {
    label: 'challenge batch paused in inline execution panel'
  });
  if (app2.byId('nav-task-queue')?.getAttribute('aria-expanded') !== 'true') {
    app2.click('#nav-task-queue');
  }
  await app2.waitFor(
    () => app2.$$('article.ops-batch-card').some(c => c.textContent.includes('已暂停')),
    { label: 'challenge batch paused in TaskQueuePanel' }
  );
  const pausedCard = app2.$$('article.ops-batch-card').find(c => c.textContent.includes('已暂停'));
  const resumeBtn = Array.from(pausedCard.querySelectorAll('button')).find(b => b.textContent.includes('恢复批次'));
  assert.ok(resumeBtn);
  app2.click(resumeBtn);
  await app2.waitFor(() => /平台安全验证或登录暂停生效中/.test(pausedCard.textContent), {
    label: 'platform stop feedback shown on resume click'
  });
});

test('4. 主页管理：双轨 ID 缺失 fail-closed、五项互证阻断缺 profileId、ephemeralPasswords 即清、手动暂停重置重验、CONFIG_UNAVAILABLE 显式停用与数字路径链接', async t => {
  // 4a) parsePageAuthTargets supports https://www.facebook.com/<numeric-uid>
  const parsed = parsePageAuthTargets('https://www.facebook.com/88001\n88001\nhttps://m.facebook.com/88002/');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.targets.length, 2);
  assert.equal(parsed.duplicateCount, 1);
  assert.deepEqual(parsed.targets.map(x => x.uid), ['88001', '88002']);

  // 4b) handleReadPageAdminPermissions fail-closed when profile_business_id or delegate_page.pageID is missing
  const contracts = await readJSON('config/session-contracts.json');
  const pageTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          data: {
            viewer: {
              actor: {
                id: '99001',
                profile_business_id: '880001',
                delegate_page: { pageName: 'Missing Delegate ID' },
                core_app_direct_admins_and_invites: { edges: [], page_info: { has_next_page: false } }
              }
            }
          }
        }),
        { status: 200 }
      )
  });
  const missingDualRes = await pageTransport({
    operation: 'readPageAdminPermissions',
    input: { profileId: '880001' },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.reads.readPageAdminPermissions
  });
  assert.equal(missingDualRes.ok, false);
  assert.equal(missingDualRes.code, 'READ_FAILED');

  // 4c) loadPageAdminRoster fail-closed when dual IDs missing
  const storage = makeMemoryStorage();
  const areaData = new Map();
  const brokenMemoryArea = {
    get: async (keys) => {
      const list = Array.isArray(keys) ? keys : (keys == null ? [] : [keys]);
      if (list.some(k => String(k).startsWith('page.auth.remembered-password.v1.'))) {
        throw new Error('storage down');
      }
      const out = {};
      for (const k of list) {
        if (areaData.has(k)) out[k] = areaData.get(k);
      }
      return out;
    },
    set: async (items) => {
      for (const [k, v] of Object.entries(items || {})) {
        areaData.set(k, v);
      }
    },
    remove: async (keys) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) areaData.delete(k);
    }
  };
  let switchCount = 0;
  let restorePersonalCount = 0;
  let reauthCount = 0;
  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(op, input) {
        if (op === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (op === 'listPages') {
          return {
            ok: true,
            data: {
              items: [
                { pageInternalId: '31001', profileId: '61500001001', name: '完整双ID主页' },
                { pageInternalId: '31004', profileId: null, name: '缺少ProfileId主页' }
              ],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'readPageAdminPermissions') {
          return { ok: true, data: { profileId: null, pageInternalId: '31001', admins: [], pendingInvites: [], complete: true } };
        }
        if (op === 'resolvePageTargetUser') {
          return { ok: true, data: { userId: input.uid || '88001', name: 'Target' } };
        }
        if (op === 'switchPageProfile') {
          if (input?.restorePersonal) restorePersonalCount += 1;
          else switchCount += 1;
          return { ok: true, data: { profileId: input.profileId, switched: true } };
        }
        if (op === 'reauthPagePassword') {
          reauthCount += 1;
          return { ok: true, data: { reauthIsSuccessful: true, reauth_is_successful: true } };
        }
        if (op === 'invitePagePersonalAdmin') {
          return { ok: true, data: { is_invite_sent: true, isInviteSent: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage }
  );
  await session.verify({ mode: 'live' });

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  const clock = makeFakeClock();
  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea: brokenMemoryArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });
  await model.updatePages({ scope: 'all' });

  const rosterFail = await model.loadPageAdminRoster('31001');
  assert.equal(rosterFail.ok, false);
  assert.equal(rosterFail.code, 'READ_FAILED');

  // 4d) assertFiveWayAssetIdentity blocks page missing profileId (31004)
  const blockedPlan = await model.reviewPageBulkAuth({
    pageIds: ['31004'],
    targetsText: '88001',
    password: 'pass-word-1'
  });
  assert.equal(blockedPlan.ok, false);
  assert.equal(blockedPlan.code, 'READ_FAILED');

  // 4e) Manual pause resets activeReauthedPageKey -> resume re-runs switchPageProfile & reauthPagePassword;
  //     and after batch finishes, ephemeralPasswords is cleared so broken rememberedStore surfaces CONFIG_UNAVAILABLE
  const okPlan = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001\n88002',
    password: 'pass-word-1'
  });
  assert.equal(okPlan.ok, true);
  const { batchId } = await model.confirmPageBulkAuth(okPlan);
  await settle();
  await settle();
  assert.equal(switchCount, 1);
  assert.equal(reauthCount, 1);

  const queue = opsQueue.snapshot().entries.find(e => e.batch.id === batchId).queue;
  queue.pause(batchId);
  await settle();
  queue.resume(batchId);
  await clock.advanceBy(5000);
  await settle();
  await settle();

  assert.equal(switchCount, 2, '手动暂停恢复后必须重新执行 switchPageProfile');
  assert.equal(restorePersonalCount, 1, '批次完成后必须自动切回个人主号');
  assert.equal(reauthCount, 2, '手动暂停恢复后必须重新执行 reauthPagePassword');
  assert.equal(opsQueue.snapshot().entries.find(e => e.batch.id === batchId).batch.status, 'finished');

  // 4f) loadRememberedPassword surfaces CONFIG_UNAVAILABLE when storage fails, and PageInspectorFlows degrades safely without crashing
  const rememberedErr = await model.loadRememberedPassword();
  assert.equal(rememberedErr.ok, false);
  assert.equal(rememberedErr.code, 'CONFIG_UNAVAILABLE');

  resetPageFixtureState();
  const app = await mountPageApp(t);
  const origGet = app.chrome.storage.local.get;
  app.chrome.storage.local.get = async keys => {
    const list = Array.isArray(keys) ? keys : keys == null ? [] : [keys];
    if (list.some(k => String(k).startsWith('page.auth.remembered-password.v1.'))) {
      throw new Error('storage down');
    }
    return origGet.call(app.chrome.storage.local, keys);
  };
  await app.openPagesAndUpdate();
  app.click('input[data-page-id="31001"]');
  await app.waitFor(() => app.byId('page-action-auth') && !app.byId('page-action-auth').disabled, {
    label: 'page-action-auth enabled'
  });
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-bulk-password')), { label: 'bulk auth form mounted under broken storage' });
  await settle();
  assert.equal(app.byId('page-bulk-password').value, '');
  assert.equal(app.byId('page-bulk-clear-remembered').disabled, true);
});

test('5. BM 裸数字内部 pageInternalId、Hop 3 vanity URL、邀请角色升级回查、invitedUserId 强校验与诊断去重', async () => {
  // 5a) parseBmAddPageTargets + bm-fixtures bare numeric pageInternalId (32001 -> 61500002001)
  const parsedIds = parseBmAddPageTargets('32001\n61500002001');
  assert.equal(parsedIds.ok, true);
  assert.equal(parsedIds.items.length, 2);
  const env = await createEnvironment({
    readJSON,
    features: [{ ...bmManagement, fixtureHandlers: bmFixtureHandlers, contracts: await readJSON('features/bm-management.contracts.json') }]
  });
  const fixSession = new WorkbenchSession(env.adapterFor, { storage: makeMemoryStorage() });
  await fixSession.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  const fixModel = createBmWorkbench({ session: fixSession, context: fixSession.context, storage: makeMemoryStorage(), locks: null });
  const dedupPlan = await fixModel.reviewBmAddPages({ bmId: '20001', mode: 'claim', rawInput: '32001\n61500002001' });
  assert.equal(dedupPlan.ok, true);
  assert.equal(dedupPlan.rows.length, 1, '同一主页的内部 ID 与 Profile ID 应在解析后去重');
  assert.equal(dedupPlan.rows[0].profileId, '61500002001');
  assert.equal(dedupPlan.rows[0].pageInternalId, '32001');

  // 5b) bm-session-transport resolveBmPage bare internal ID & Hop 3 vanity URL + diagnostic deduplication
  const contracts = await readJSON('config/session-contracts.json');
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  let hop3Url = 'https://www.facebook.com/DemoVanityPage';
  const bmTransport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname === '/pages/typeahead/ajax/') {
        return Response.json({ payload: { entries: [{ uid: '88001' }] } });
      }
      if (u.pathname === '/ajax/typeahead/search.php') {
        return Response.json({
          payload: { entries: [{ uid: '88001', id: '88001', path: 'https://business.facebook.com/615500001' }] }
        });
      }
      if (u.pathname === '/api/graphql/') {
        return Response.json({
          data: {
            page: {
              id: '88001',
              url: hop3Url,
              name: 'Vanity Demo Page',
              ownerBusiness: null,
              permission_to_claim_to_business: 'APPROVED',
              business_object_asset_type_variant: 'PROFILE_PLUS_DELEGATE_PAGE'
            }
          }
        });
      }
      return Response.json({});
    }
  });

  const vanityOk = await bmTransport({
    operation: 'resolveBmPage',
    input: { bmId: '20001', query: '88001', rawId: '88001' },
    context: bmCtx,
    contract: contracts.reads.resolveBmPage
  });
  assert.equal(vanityOk.ok, true);
  assert.equal(vanityOk.data.profileId, '615500001');
  assert.equal(vanityOk.data.pageInternalId, '88001');
  assert.equal(vanityOk.data.vanityUrlFallback, true);

  hop3Url = 'https://evil.example.com/DemoVanityPage';
  const evilUrlBlocked = await bmTransport({
    operation: 'resolveBmPage',
    input: { bmId: '20001', query: '88001', rawId: '88001' },
    context: bmCtx,
    contract: contracts.reads.resolveBmPage
  });
  assert.equal(evilUrlBlocked.ok, false);
  assert.equal(evilUrlBlocked.code, 'READ_FAILED');

  // 5c) handleReadBmInvitation requires invitedUserId (viewerId alone must fail-closed READ_FAILED)
  const inviteTransport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => Response.json({ viewer_id: '10001', business_id: '20002', status: 'PENDING' })
  });
  const missingInvitee = await inviteTransport({
    operation: 'readBmInvitation',
    input: { token: 'tok_no_invitee' },
    context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' },
    contract: { channel: 'browser-session', operation: 'readBmInvitation', method: 'GET', path: ['invitation'] }
  });
  assert.equal(missingInvitee.ok, false);
  assert.equal(missingInvitee.code, 'READ_FAILED');

  // 5d) Diagnostic deduplication: single 401 failure records exactly 1 diagnostic event
  clearDiagnostics();
  const diagBmTransport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => new Response('unauthorized', { status: 401 })
  });
  await diagBmTransport({
    operation: 'listBusinesses',
    input: {},
    context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' },
    contract: contracts.reads.listBusinesses
  });
  assert.equal(getDiagnosticEvents().filter(e => e.operation === 'listBusinesses').length, 1);

  clearDiagnostics();
  const diagPageTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => new Response('unauthorized', { status: 401 })
  });
  await diagPageTransport({
    operation: 'listPages',
    input: {},
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.reads.listPages
  });
  assert.equal(getDiagnosticEvents().filter(e => e.operation === 'listPages').length, 1);

  // 5e) ensureInviteQueue.check verifies member role matches expected role (EMPLOYEE -> ADMIN upgrade not completed stays unknown)
  const inviteStorage = makeMemoryStorage();
  const inviteSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (op === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: [{ kind: 'member', id: '70002', businessUserID: '70002', email: 'emp@test.com', role: 'EMPLOYEE' }],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'inviteBmMember') {
          return { ok: true, data: { bmId: '20001', role: 'ADMIN', inviteId: '79001', acknowledged: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage: inviteStorage }
  );
  await inviteSession.verify({ mode: 'live' });
  const inviteOps = createOpsQueueAggregator();
  inviteOps.setScope({ mode: 'live', accountId: '10001' });
  const inviteWb = createBmWorkbench({ session: inviteSession, context: inviteSession.context, storage: inviteStorage, locks: null, opsQueue: inviteOps });
  const upgradePlan = await inviteWb.reviewBmInvite({ bmIds: ['20001'], emailsText: 'emp@test.com', role: 'ADMIN' });
  assert.equal(upgradePlan.canConfirm, true);
  const { batches } = inviteWb.confirmBmInvite(upgradePlan);
  await settle();
  await settle();
  const inviteEntry = inviteOps.snapshot().entries.find(e => e.batch.id === batches[0].batchId);
  assert.equal(inviteEntry.batch.items[0].status, 'unknown');
  assert.match(inviteEntry.batch.items[0].reason, /尚未升级为/);

  // 5f) React runtime entry has no stale PLACEHOLDER_META
  const wbSource = await readFile(new URL('../ui-src/src/runtime/useWorkbenchRuntime.ts', import.meta.url), 'utf8');
  assert.equal(wbSource.includes('PLACEHOLDER_META'), false);
});
