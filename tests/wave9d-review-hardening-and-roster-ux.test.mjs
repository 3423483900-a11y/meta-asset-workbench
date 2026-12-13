import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { openBatchQueue } from '../extension/batch-queue.mjs';
import { TWO_STEP_SESSION_OPERATIONS, failure } from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import bmManagement, { fixtureHandlers as bmFixtureHandlers } from '../extension/features/bm-management.mjs';
import { createBmWorkbench } from '../extension/features/bm-workbench.mjs';
import pageManagement, {
  fixtureHandlers as pageFixtureHandlers
} from '../extension/features/page-management.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';
import { resetPageFixtureState } from '../extension/features/page-fixtures.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics, getDiagnosticEvents } from '../extension/session-diagnostics.mjs';
import { createSessionProvider } from '../extension/session-provider.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import {
  createTwoStepChallengeVault,
  createTwoStepVerificationTransport
} from '../extension/transports/two-step-verification.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  };
}

function makeMemoryChromeStorageArea() {
  const map = new Map();
  return {
    get: async keys => {
      const list = Array.isArray(keys) ? keys : keys == null ? [...map.keys()] : [keys];
      const out = {};
      for (const k of list) {
        if (map.has(k)) out[k] = structuredClone(map.get(k));
      }
      return out;
    },
    set: async items => {
      for (const [k, v] of Object.entries(items || {})) {
        map.set(k, structuredClone(v));
      }
    },
    remove: async keys => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) map.delete(k);
    }
  };
}

function makeFakeClock(initialNow = 1_760_000_000_000) {
  let now = initialNow;
  let nextId = 1;
  const timeouts = new Map();
  return {
    now: () => now,
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timeouts.set(id, { at: now + Math.max(0, Number(delay) || 0), fn });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    async advanceBy(ms) {
      const target = now + Math.max(0, ms);
      while (true) {
        let next = null;
        for (const [id, entry] of timeouts.entries()) {
          if (entry.at <= target && (!next || entry.at < next.entry.at)) {
            next = { id, entry };
          }
        }
        if (!next) break;
        now = Math.max(now, next.entry.at);
        timeouts.delete(next.id);
        next.entry.fn();
        await settle();
      }
      now = target;
    }
  };
}

async function makeFullFixtureEnvironment(clock, { adapterWrapper } = {}) {
  const [pageContracts, bmContracts] = await Promise.all([
    readJSON('features/page-management.contracts.json'),
    readJSON('features/bm-management.contracts.json')
  ]);
  const env = await createEnvironment({
    readJSON,
    now: clock?.now,
    features: [
      { ...pageManagement, fixtureHandlers: pageFixtureHandlers, contracts: pageContracts },
      { ...bmManagement, fixtureHandlers: bmFixtureHandlers, contracts: bmContracts }
    ]
  });
  return {
    env,
    adapterFor: mode => {
      const base = env.adapterFor(mode);
      return adapterWrapper ? adapterWrapper(base, mode) : base;
    }
  };
}

test('1. _resolveVerificationStop：局部 SECURITY_CHALLENGE 不得掩盖账号级 AUTH_EXPIRED / LOGIN_REQUIRED（主/BM/个人适配器）', async () => {
  const storage = makeMemoryStorage();
  const baseAdapter = {
    availability: () => ({ ok: true }),
    execute: async op => {
      if (op === 'verifyIdentity') {
        return {
          ok: true,
          data: {
            accountId: '10001',
            accountName: 'Tester',
            role: 'A',
            bmId: '20001',
            bmName: 'BM-1',
            businesses: [{ id: '20001', name: 'BM-1' }]
          }
        };
      }
      return { ok: true, data: {} };
    }
  };
  const session = new WorkbenchSession(() => baseAdapter, { storage });
  const verifyRes = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(verifyRes.ok, true);

  const localKey = 'pixel.session-stop.v1.live.10001.20001';
  const personalKey = 'pixel.session-stop.v1.live.10001.PERSONAL';
  const accountKey = 'pixel.session-stop.v1.live.10001.__ACCOUNT_GLOBAL__';

  // Case A: local SECURITY_CHALLENGE + account AUTH_EXPIRED -> 2FA operations must still be blocked by AUTH_EXPIRED
  session.stops.set(`${localKey}.verification`, failure('SECURITY_CHALLENGE', '局部安全验证'));
  session.stops.set(`${personalKey}.verification`, failure('SECURITY_CHALLENGE', '个人安全验证'));
  session.stops.set(`${accountKey}.verification`, failure('AUTH_EXPIRED', '账号登录已过期'));

  for (const op of TWO_STEP_SESSION_OPERATIONS) {
    assert.equal(session.adapter.availability(op)?.code, 'AUTH_EXPIRED');
    assert.equal(session.adapterForBm('20001').availability(op)?.code, 'AUTH_EXPIRED');
    assert.equal(session.adapterForPersonal().availability(op)?.code, 'AUTH_EXPIRED');
    const res = await session.adapterForPersonal().execute(op, {}, session.contextForPersonal());
    assert.equal(res.code, 'AUTH_EXPIRED');
  }

  // Case B: local SECURITY_CHALLENGE + account LOGIN_REQUIRED -> LOGIN_REQUIRED wins
  session.stops.set(`${accountKey}.verification`, failure('LOGIN_REQUIRED', '需要重新登录'));
  for (const op of TWO_STEP_SESSION_OPERATIONS) {
    assert.equal(session.adapter.availability(op)?.code, 'LOGIN_REQUIRED');
    assert.equal(session.adapterForBm('20001').availability(op)?.code, 'LOGIN_REQUIRED');
    assert.equal(session.adapterForPersonal().availability(op)?.code, 'LOGIN_REQUIRED');
  }

  // Case C: only local SECURITY_CHALLENGE -> 4 two-step ops allowed
  session.stops.delete(`${accountKey}.verification`);
  for (const op of TWO_STEP_SESSION_OPERATIONS) {
    assert.equal(session.adapter.availability(op)?.ok, true);
    assert.equal(session.adapterForBm('20001').availability(op)?.ok, true);
    assert.equal(session.adapterForPersonal().availability(op)?.ok, true);
  }
});

test('2. batch-queue：requeueChallengeItemAndResume 在同批存在其他 unknown 项时先走 verify(id) 回查', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  let stopped = false;
  let submitCount = 0;
  const checkedKeys = [];

  const q = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: 'PERSONAL' },
    kind: 'page_auth',
    storage,
    locks: null,
    clock,
    random: () => 0,
    platformStops: {
      current: () => (stopped ? { code: 'SECURITY_CHALLENGE', message: 'stopped' } : null),
      observe: () => ({ sync: () => false, close() {} })
    },
    submit: async item => {
      submitCount += 1;
      if (item.itemKey === 'k1') {
        return { kind: 'unknown', reason: '第 1 项断连待回查', checked: true };
      }
      if (item.itemKey === 'k2' && submitCount === 2) {
        stopped = true;
        return { kind: 'global-error', reason: '2136001', retryableChallenge: true };
      }
      return { kind: 'success', reason: '完成' };
    },
    check: async item => {
      checkedKeys.push(item.itemKey);
      return { kind: 'success', reason: '回查确认成功', checked: true };
    }
  });
  await q.ready;

  const batchId = q.start([
    { itemKey: 'k1', title: 'item1', status: 'queued' },
    { itemKey: 'k2', title: 'item2', status: 'queued' }
  ]);
  await settle();
  await clock.advanceBy(5000);
  await settle();
  await settle();

  const paused = q.snapshot().batches.find(b => b.id === batchId);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.items[0].status, 'unknown');
  assert.equal(paused.items[1].status, 'unknown');
  assert.equal(paused.items[1].retryableChallenge, true);

  stopped = false;
  const work = q.requeueChallengeItemAndResume(batchId, 'k2');
  assert.ok(work && typeof work.then === 'function', '存在其他 unknown 项时应先返回 verify(id) 的 Promise');
  await work;
  await settle();
  await settle();

  assert.deepEqual(checkedKeys, ['k1']);
  const done = q.snapshot().batches.find(b => b.id === batchId);
  assert.equal(done.status, 'finished');
  assert.equal(done.items[0].status, 'success');
  assert.equal(done.items[1].status, 'success');
});

test('3. page-workbench：共享 runtimeBag 按 batchId 隔离 pendingVerifiedPageKey（历史 finished 不清在途 2FA，免重切直发）与非 2FA 暂停立即清密', async () => {
  resetPageFixtureState();
  const clock = makeFakeClock();
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();

  let switchPageCalls = 0;
  let reauthCalls = 0;
  let forcePauseNextSubmit = false;
  const { adapterFor } = await makeFullFixtureEnvironment(clock, {
    adapterWrapper: base => ({
      availability: op => base.availability(op),
      execute: async (op, input, ctx, opts) => {
        if (op === 'switchPageProfile' && !input?.restorePersonal) switchPageCalls += 1;
        if (op === 'reauthPagePassword') reauthCalls += 1;
        if (op === 'invitePagePersonalAdmin' && forcePauseNextSubmit) {
          forcePauseNextSubmit = false;
          return { ok: false, code: 'RATE_LIMITED', message: '触发限流暂停', retryAt: clock.now() + 60_000 };
        }
        return base.execute(op, input, ctx, opts);
      }
    })
  });

  const session = new WorkbenchSession(adapterFor, { storage, now: clock.now });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  const opsQueue = createOpsQueueAggregator({ now: clock.now });
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const sessionLife = new AbortController();
  const challenges = [];
  // Two models sharing the same sessionSignal (like hydrateOpsQueues + mount)
  const bgModel = createPageWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife.signal,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => challenges.push(info)
  });
  const fgModel = createPageWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife.signal,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => challenges.push(info)
  });
  await bgModel.updatePages({ scope: 'all' });
  await fgModel.updatePages({ scope: 'all' });

  // Historical finished batch B0
  const plan0 = await fgModel.reviewPageBulkAuth({ pageIds: ['31001'], targetsText: '88001', password: 'Pass-Word-1' });
  const { batchId: b0 } = await fgModel.confirmPageBulkAuth(plan0);
  for (let i = 0; i < 6; i += 1) await settle();
  assert.equal(opsQueue.snapshot().entries.find(e => e.batch.id === b0).batch.status, 'finished');

  // Reset counters to observe B1 cleanly
  switchPageCalls = 0;
  reauthCalls = 0;

  // Batch B1 hits 2136001 on 88905; bgModel + fgModel share runtime bag & deduplicated queue.subscribe
  const plan1 = await fgModel.reviewPageBulkAuth({ pageIds: ['31001'], targetsText: '88905', password: 'Pass-Word-1' });
  const { batchId: b1 } = await fgModel.confirmPageBulkAuth(plan1);
  await clock.advanceBy(5000);
  for (let i = 0; i < 6; i += 1) await settle();

  assert.equal(switchPageCalls, 1);
  assert.equal(reauthCalls, 1);
  const c1 = challenges[0];
  assert.ok(c1?.challengeId);

  // Trigger a refresh/reattach on bgModel while B1 is paused (simulating another finished batch event)
  bgModel.reattachPersistedQueues();
  const valRes = await c1.adapter.execute(
    'validateTwoStepCode',
    { challengeId: c1.challengeId, method: 'EMAIL', code: '123456' },
    c1.context
  );
  assert.equal(valRes.ok, true);
  c1.onVerified();
  for (let i = 0; i < 8; i += 1) await settle();

  const b1Done = opsQueue.snapshot().entries.find(e => e.batch.id === b1).batch;
  assert.equal(b1Done.status, 'finished');
  assert.equal(b1Done.items[0].status, 'success');
  // Must NOT re-run switchPageProfile or reauthPagePassword
  assert.equal(switchPageCalls, 1);
  assert.equal(reauthCalls, 1);

  // Multi-item batch paused by RATE_LIMITED -> must immediately clear ephemeralPasswords despite queued item
  forcePauseNextSubmit = true;
  const plan2 = await fgModel.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88002\n88003',
    password: 'Pass-Word-2'
  });
  const { batchId: b2 } = await fgModel.confirmPageBulkAuth(plan2);
  await clock.advanceBy(5000);
  for (let i = 0; i < 6; i += 1) await settle();
  assert.equal(opsQueue.snapshot().entries.find(e => e.batch.id === b2).batch.status, 'paused');

  // Clear platform wait and resume -> must pause with REAUTH_REQUIRED because ephemeralPasswords was wiped
  await clock.advanceBy(61_000);
  const q2 = opsQueue.snapshot().entries.find(e => e.batch.id === b2).queue;
  q2.resume(b2);
  for (let i = 0; i < 6; i += 1) await settle();
  const b2After = opsQueue.snapshot().entries.find(e => e.batch.id === b2).batch;
  assert.equal(b2After.status, 'paused');
  assert.match(b2After.reason, /未检测到内存密码/);

  sessionLife.abort();
});

test('4. loadPageAdminRoster 视角自愈与 restorePersonalProfileAfterRoster（含边界与安全锁）', async t => {
  const clock = makeFakeClock();
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();

  const switchCalls = [];
  let readBehavior = 'dual-id-missing-then-ok';
  let switchBehavior = 'ok';
  let readAttempt = 0;

  const sessionAdapter = {
    availability: () => ({ ok: true }),
    execute: async (op, input) => {
      if (op === 'verifyIdentity') {
        return {
          ok: true,
          data: {
            accountId: '10001',
            accountName: 'Tester',
            role: 'A',
            bmId: '20001',
            bmName: 'BM-1',
            businesses: [{ id: '20001', name: 'BM-1' }]
          }
        };
      }
      if (op === 'listPages') {
        return {
          ok: true,
          data: {
            items: [{ pageInternalId: '31001', profileId: '61500001001', name: 'Page One' }],
            complete: true,
            page_info: { has_next_page: false }
          }
        };
      }
      if (op === 'switchPageProfile') {
        switchCalls.push(input);
        if (switchBehavior === 'unclear') return { ok: true, data: { switched: false } };
        return { ok: true, data: { switched: true, activeProfileId: input.profileId } };
      }
      if (op === 'readPageAdminPermissions') {
        readAttempt += 1;
        if (readBehavior === 'dual-id-missing-then-ok' && readAttempt === 1) {
          const err = failure('READ_FAILED', '缺少双轨 ID');
          err.diagnostic = { stage: 'dual-id-missing' };
          return err;
        }
        if (readBehavior === 'http-500') {
          const err = failure('READ_FAILED', 'HTTP 500');
          err.diagnostic = { stage: 'http', status: 500 };
          return err;
        }
        if (readBehavior === 'rate-limited') return failure('RATE_LIMITED', '限流');
        if (readBehavior === 'auth-expired') return failure('AUTH_EXPIRED', '登录失效');
        if (readBehavior === 'security-challenge') return failure('SECURITY_CHALLENGE', '安全验证');
        return {
          ok: true,
          data: {
            profileId: '61500001001',
            pageInternalId: '31001',
            pageName: 'Page One',
            admins: [{ id: '10001', userId: '10001', name: 'Tester' }],
            pendingInvites: [],
            partnerBms: [],
            complete: true
          }
        };
      }
      if (op === 'resolvePageTargetUser') {
        return { ok: true, data: { userId: input?.uid || '88001', name: 'Target' } };
      }
      if (op === 'reauthPagePassword') return { ok: true, data: { reauthIsSuccessful: true } };
      if (op === 'invitePagePersonalAdmin') {
        return { ok: false, code: 'SECURITY_CHALLENGE', challenge: { challengeId: 'ch-1', serverConfirmedNotApplied: true } };
      }
      return { ok: true, data: {} };
    }
  };

  const session = new WorkbenchSession(() => sessionAdapter, { storage, now: clock.now });
  const v4 = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(v4.ok, true);
  const opsQueue = createOpsQueueAggregator({ now: clock.now });
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  const sessionLife = new AbortController();
  t.after(() => sessionLife.abort());
  const model = createPageWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife.signal,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });
  await model.updatePages({ scope: 'all' });

  // 4a) dual-id-missing -> auto switchPageProfile -> retry once -> ok, then restorePersonalProfileAfterRoster restores personal
  const r1 = await model.loadPageAdminRoster('31001');
  assert.equal(r1.ok, true);
  assert.equal(readAttempt, 2);
  assert.equal(switchCalls.length, 1);
  assert.equal(switchCalls[0].profileId, '61500001001');

  const restored1 = await model.restorePersonalProfileAfterRoster();
  assert.equal(restored1, true);
  assert.equal(switchCalls.length, 2);
  assert.equal(switchCalls[1].restorePersonal, true);

  // 4b) First-try success / http 500 / RATE_LIMITED / AUTH_EXPIRED / SECURITY_CHALLENGE must NOT auto-switch
  for (const modeCase of ['ok-direct', 'http-500', 'rate-limited', 'auth-expired', 'security-challenge']) {
    const beforeSw = switchCalls.length;
    readBehavior = modeCase;
    readAttempt = 0;
    await model.loadPageAdminRoster('31001');
    assert.equal(switchCalls.length, beforeSw, `${modeCase} 不应触发自动切号`);
    session.stops.delete('pixel.session-stop.v1.live.10001.PERSONAL.verification');
    session.stops.delete('pixel.session-stop.v1.live.10001.__ACCOUNT_GLOBAL__.verification');
  }

  // 4c) switchPageProfile switched !== true -> RESULT_UNKNOWN
  readBehavior = 'dual-id-missing-then-ok';
  switchBehavior = 'unclear';
  readAttempt = 0;
  const rUnclear = await model.loadPageAdminRoster('31001');
  assert.equal(rUnclear.ok, false);
  assert.equal(rUnclear.code, 'RESULT_UNKNOWN');
  switchBehavior = 'ok';

  // 4d) Active 2136001 paused batch blocks restorePersonalProfileAfterRoster
  readBehavior = 'dual-id-missing-then-ok';
  readAttempt = 0;
  await model.loadPageAdminRoster('31001'); // sets switchedForRoster = true
  const plan = await model.reviewPageBulkAuth({ pageIds: ['31001'], targetsText: '88001', password: 'Pass' });
  await model.confirmPageBulkAuth(plan);
  for (let i = 0; i < 6; i += 1) await settle();
  const beforeCloseSw = switchCalls.length;
  const restored = await model.restorePersonalProfileAfterRoster();
  assert.equal(restored, false);
  assert.equal(switchCalls.length, beforeCloseSw);

  // 4e) fixture mode never auto-switches even on dual-id-missing
  const fxStorage = makeMemoryStorage();
  const fxSession = new WorkbenchSession(() => ({
    availability: () => ({ ok: true }),
    execute: async op => {
      if (op === 'verifyIdentity') {
        return {
          ok: true,
          data: {
            accountId: '10001',
            accountName: 'Fx',
            role: 'A',
            bmId: '20001',
            bmName: 'BM-1',
            businesses: [{ id: '20001', name: 'BM-1' }]
          }
        };
      }
      if (op === 'switchPageProfile') {
        throw new Error('fixture mode should not auto-switch');
      }
      if (op === 'readPageAdminPermissions') {
        const err = failure('READ_FAILED', 'missing');
        err.diagnostic = { stage: 'dual-id-missing' };
        return err;
      }
      return { ok: true, data: { items: [], complete: true, page_info: { has_next_page: false } } };
    }
  }), { storage: fxStorage });
  await fxSession.verify({ mode: 'fixture', role: 'A' });
  const fxModel = createPageWorkbench({ session: fxSession, context: fxSession.context, storage: fxStorage, locks: null });
  const fxRes = await fxModel.loadPageAdminRoster('31001');
  assert.equal(fxRes.ok, false);
  assert.equal(fxRes.code, 'READ_FAILED');

  // 4f) Real React PageInspectorFlows roster tab renders admin roster
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  const prevFormEl = globalThis.HTMLFormElement;
  globalThis.HTMLFormElement = app.window.HTMLFormElement;
  t.after(() => {
    if (prevFormEl === undefined) delete globalThis.HTMLFormElement;
    else globalThis.HTMLFormElement = prevFormEl;
    return app.cleanup();
  });
  await app.openPagesAndUpdate();
  app.click('input[data-page-id="31001"]');
  await app.waitFor(() => !app.byId('page-action-auth').disabled);
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-auth-tab-roster')), { label: 'page auth tabs mounted' });
  app.click('#page-auth-tab-roster');
  await app.waitFor(
    () => /管理员|归属 BM/.test(app.text('#right-inspector-pane')),
    { label: 'page roster rendered' }
  );
});

test('5. two-step-verification：1348092/1348131/1348029/1348075 错 3 次锁死、请求后身份复核与 Vault 主动清理', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const validateContract = contracts.writes.validateTwoStepCode;
  const ctx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  // 5a) 4 Meta error codes preserve diagnostic.code, increment failed attempts, and lock on 3rd attempt
  for (const metaCode of [1348092, 1348131, 1348029, 1348075]) {
    let currentUser = '10001';
    const provider = createSessionProvider({
      cookiesApi: { get: async () => ({ value: currentUser }) },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            fb_dtsg: 'dtsg_1',
            lsd: 'lsd_1',
            dtsg: { token: 'dtsg_1' },
            LSD: { token: 'lsd_1' }
          }),
          { status: 200, url: 'https://www.facebook.com/' }
        )
    });
    // Populate dtsg cache directly via fetch
    const vault = createTwoStepChallengeVault();
    const reg = vault.registerChallenge({
      accountId: '10001',
      revision: provider.getSessionRevision(),
      encryptedContext: 'enc_ctx',
      origin: 'www'
    });
    const transport = createTwoStepVerificationTransport({
      sessionProvider: {
        getCurrentUserId: () => provider.getCurrentUserId(),
        getSessionRevision: () => provider.getSessionRevision(),
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'dtsg', lsd: 'lsd' } })
      },
      challengeVault: vault,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ errors: [{ code: metaCode, message: 'Invalid code' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    });

    const r1 = await transport({
      operation: 'validateTwoStepCode',
      input: { challengeId: reg.challengeId, method: 'EMAIL', code: '111111' },
      context: ctx,
      contract: validateContract
    });
    assert.equal(r1.code, 'INVALID_CODE');
    assert.equal(r1.remainingAttempts, 2);

    const r2 = await transport({
      operation: 'validateTwoStepCode',
      input: { challengeId: reg.challengeId, method: 'EMAIL', code: '222222' },
      context: ctx,
      contract: validateContract
    });
    assert.equal(r2.code, 'INVALID_CODE');
    assert.equal(r2.remainingAttempts, 1);

    const r3 = await transport({
      operation: 'validateTwoStepCode',
      input: { challengeId: reg.challengeId, method: 'EMAIL', code: '333333' },
      context: ctx,
      contract: validateContract
    });
    assert.equal(r3.code, 'CHALLENGE_LOCKED');
    assert.equal(vault.getChallenge(reg.challengeId), null);
  }

  // 5b) Post-fetch identity/revision/beforeSend re-check rejects stale response without consuming challenge
  {
    let currentUser = '10001';
    let rev = 1;
    let triggerBeforeSendStop = false;
    const vault = createTwoStepChallengeVault();
    const reg = vault.registerChallenge({
      accountId: '10001',
      revision: 1,
      encryptedContext: 'enc_ctx',
      origin: 'www'
    });
    const transport = createTwoStepVerificationTransport({
      sessionProvider: {
        getCurrentUserId: async () => currentUser,
        getSessionRevision: () => rev,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'dtsg', lsd: 'lsd' } })
      },
      challengeVault: vault,
      fetchImpl: async () => {
        currentUser = '20002'; // account switched mid-flight
        return new Response(
          JSON.stringify({ data: { xfb_two_step_verification_validate_code: { is_code_valid: true } } }),
          { status: 200 }
        );
      }
    });
    const midSwitch = await transport({
      operation: 'validateTwoStepCode',
      input: { challengeId: reg.challengeId, method: 'EMAIL', code: '123456' },
      context: ctx,
      contract: validateContract
    });
    assert.equal(midSwitch.code, 'IDENTITY_UNVERIFIED');
    assert.ok(vault.getChallenge(reg.challengeId), '身份变更时不得消费挑战记录');

    currentUser = '10001';
    const transportStop = createTwoStepVerificationTransport({
      sessionProvider: {
        getCurrentUserId: async () => currentUser,
        getSessionRevision: () => rev,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'dtsg', lsd: 'lsd' } })
      },
      challengeVault: vault,
      fetchImpl: async () => {
        triggerBeforeSendStop = true;
        return new Response(
          JSON.stringify({ data: { xfb_two_step_verification_validate_code: { is_code_valid: true } } }),
          { status: 200 }
        );
      }
    });
    const postStopped = await transportStop({
      operation: 'validateTwoStepCode',
      input: { challengeId: reg.challengeId, method: 'EMAIL', code: '123456' },
      context: ctx,
      contract: validateContract,
      beforeSend: () => (triggerBeforeSendStop ? failure('AUTH_EXPIRED', '并发失效') : null)
    });
    assert.equal(postStopped.code, 'AUTH_EXPIRED');
    assert.ok(vault.getChallenge(reg.challengeId));
  }

  // 5c) sessionProvider onSessionChange + registerChallenge purgeStale
  {
    const changes = [];
    let cookieUser = '10001';
    const listeners = [];
    const provider = createSessionProvider({
      cookiesApi: {
        get: async () => ({ value: cookieUser }),
        onChanged: { addListener: fn => listeners.push(fn) }
      },
      onSessionChange: evt => changes.push(evt)
    });
    assert.equal(await provider.getCurrentUserId(), '10001');
    cookieUser = '10002';
    assert.equal(await provider.getCurrentUserId(), '10002');
    assert.equal(changes.length, 1);
    assert.equal(changes[0].previousAccountId, '10001');

    // bmId invalidate does NOT trigger onSessionChange; account-level invalidate DOES
    provider.invalidate('10002', '20001');
    assert.equal(changes.length, 1);
    provider.invalidate('10002');
    assert.equal(changes.length, 2);

    const vault = createTwoStepChallengeVault();
    const oldReg = vault.registerChallenge({ accountId: '10001', revision: 0, encryptedContext: 'old' });
    const newReg = vault.registerChallenge({ accountId: '10002', revision: 1, encryptedContext: 'new' });
    assert.equal(vault.getChallenge(oldReg.challengeId), null);
    assert.ok(vault.getChallenge(newReg.challengeId));
  }
});

test('6. page-session-transport：handleReadPageAdsEligibility 作用域失配补齐白名单诊断记录', async () => {
  clearDiagnostics();
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.reads.readPageAdsEligibility;

  let mode = 'user-mismatch';
  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 0,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'dtsg', lsd: 'lsd' } })
    },
    fetchImpl: async () => {
      if (mode === 'user-mismatch') {
        return new Response(
          JSON.stringify({ data: { userData: { id: '99999', pages_can_administer: [] } } }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({ data: { assetOwnerData: { id: '88888', owned_pages: { nodes: [] }, client_pages: { nodes: [] } } } }),
        { status: 200 }
      );
    }
  });

  const r1 = await transport({
    operation: 'readPageAdsEligibility',
    input: { bmIds: [] },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.data.partialFailures.length, 1);

  mode = 'biz-mismatch';
  const r2 = await transport({
    operation: 'readPageAdsEligibility',
    input: { bmIds: ['20001'] },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.data.partialFailures.length, 1);

  const diags = getDiagnosticEvents().filter(d => d.operation === 'readPageAdsEligibility' && d.stage === 'scope-mismatch');
  assert.equal(diags.length, 2);
  assert.equal(diags[0].errorCode, 'READ_FAILED');
  assert.equal(diags[1].errorCode, 'READ_FAILED');
});

test('7. bm-session-transport：listBmPeopleAndInvites SSR 预载缺失 businessId 或非纯数字严格 fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const ssrContract = { ...contracts.reads.listBmPeopleAndInvites, strategy: 'ssr-preload' };
  delete ssrContract.graphql;

  const makeHtml = bid => {
    const payload = {
      require: [
        [
          'RelayPrefetchedStreamCache',
          'next',
          [],
          [
            {
              __bbox: {
                result: {
                  data: {
                    business: {
                      ...(bid !== undefined ? { id: bid } : {}),
                      business_users_and_invitations: {
                        edges: [],
                        page_info: { has_next_page: false, end_cursor: null }
                      }
                    }
                  }
                }
              }
            }
          ]
        ]
      ]
    };
    return `<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`;
  };

  for (const badBid of [undefined, '', 'non-numeric']) {
    clearDiagnostics();
    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 0,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'dtsg', lsd: 'lsd' } })
      },
      fetchImpl: async () => new Response(makeHtml(badBid), { status: 200 })
    });
    const res = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      contract: ssrContract
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
    const diags = getDiagnosticEvents().filter(d => d.operation === 'listBmPeopleAndInvites' && d.stage === 'scope-mismatch');
    assert.equal(diags.length, 1);
  }
});

test('8. bm-workbench & ops-drawer：非挑战队列不冗余订阅 clearActiveChallenge 且 ops-drawer 终态自动兜底清理', async () => {
  // 8a) ops-drawer aggregator cleans up activeChallenges when a registered batch reaches finished/abandoned
  const agg = createOpsQueueAggregator();
  agg.setScope({ mode: 'fixture', accountId: '10001' });
  let batchStatus = 'paused';
  const listeners = new Set();
  const fakeQueue = {
    snapshot: () => ({
      batches: [
        {
          id: 'b-term',
          kind: 'bm_add_page',
          status: batchStatus,
          items: [{ itemKey: 'k1', status: batchStatus === 'paused' ? 'unknown' : 'success' }]
        }
      ]
    }),
    subscribe: fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }
  };
  agg.registerQueue({ context: { mode: 'fixture', accountId: '10001', bmId: '20001' }, kind: 'bm_add_page', queue: fakeQueue });
  agg.setActiveChallenge('b-term', { challengeId: 'ch-term', batchId: 'b-term' });
  assert.ok(agg.getActiveChallenge('b-term'));

  batchStatus = 'finished';
  for (const fn of listeners) fn();
  assert.equal(agg.getActiveChallenge('b-term'), null);

  // 8b) bm-workbench delegates shared challenge cleanup to two-step-queue-helper and avoids redundant per-queue clearActiveChallenge subscriptions
  const bmSource = await readFile(new URL('../extension/features/bm-workbench.mjs', import.meta.url), 'utf8');
  const clearMatches = bmSource.match(/clearActiveChallenge/g) ?? [];
  assert.equal(clearMatches.length, 1, 'bm-workbench 不应为各队列冗余订阅 clearActiveChallenge（共享清理已收口至 two-step-queue-helper 与 ops-drawer）');
});
