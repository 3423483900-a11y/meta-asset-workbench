import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { Window } from 'happy-dom';
import { openBatchQueue } from '../extension/batch-queue.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import bmManagement, { fixtureHandlers as bmFixtureHandlers } from '../extension/features/bm-management.mjs';
import { resetBmFixtureState } from '../extension/features/bm-fixtures.mjs';
import { createBmWorkbench } from '../extension/features/bm-workbench.mjs';
import pageManagement, { fixtureHandlers as pageFixtureHandlers } from '../extension/features/page-management.mjs';
import { resetPageFixtureState } from '../extension/features/page-fixtures.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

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
  const intervals = new Map();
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
    setInterval(fn, intervalMs = 1000) {
      const id = nextId++;
      const step = Math.max(1, Number(intervalMs) || 1000);
      intervals.set(id, { at: now + step, step, fn });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    pendingDelays() {
      return [...timeouts.values()].map(entry => Math.max(0, entry.at - now));
    },
    activeIntervalCount() {
      return intervals.size;
    },
    async advanceBy(ms) {
      const target = now + Math.max(0, ms);
      while (true) {
        let next = null;
        for (const [id, entry] of timeouts.entries()) {
          if (entry.at <= target && (!next || entry.at < next.entry.at)) {
            next = { kind: 'timeout', id, entry };
          }
        }
        for (const [id, entry] of intervals.entries()) {
          if (entry.at <= target && (!next || entry.at < next.entry.at)) {
            next = { kind: 'interval', id, entry };
          }
        }
        if (!next) break;
        now = next.entry.at;
        if (next.kind === 'timeout') {
          timeouts.delete(next.id);
          next.entry.fn();
        } else {
          next.entry.at += next.entry.step;
          next.entry.fn();
        }
        await settle();
      }
      now = target;
    }
  };
}

async function makeFullFixtureEnvironment(clock) {
  const [pageContracts, bmContracts] = await Promise.all([
    readJSON('features/page-management.contracts.json'),
    readJSON('features/bm-management.contracts.json')
  ]);
  return createEnvironment({
    readJSON,
    now: clock?.now,
    features: [
      { ...pageManagement, fixtureHandlers: pageFixtureHandlers, contracts: pageContracts },
      { ...bmManagement, fixtureHandlers: bmFixtureHandlers, contracts: bmContracts }
    ]
  });
}

test('1. batch-queue：retryableChallenge 仅标记明确空载荷被拦项，requeueChallengeItemAndResume 立即重试并保持余项 5-12s 间隔', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  let stopped = false;
  let attempt = 0;
  const seenMeta = [];

  const q = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: 'PERSONAL' },
    kind: 'page_auth',
    storage,
    locks: null,
    clock,
    random: () => 0.5, // 8500ms
    platformStops: {
      current: () => (stopped ? { code: 'SECURITY_CHALLENGE', message: 'stopped' } : null),
      observe: () => ({ sync: () => false, close() {} })
    },
    submit: async (item, _ctx, _sc, meta) => {
      seenMeta.push({ itemKey: item.itemKey, batchId: meta?.batchId });
      attempt += 1;
      if (attempt === 1) {
        stopped = true;
        return { kind: 'global-error', reason: '2136001 拦截', retryableChallenge: true };
      }
      return { kind: 'success', reason: '已邀请' };
    },
    check: async () => ({ kind: 'unknown' })
  });
  await q.ready;

  const batchId = q.start([
    { itemKey: 'k1', title: 'item1', status: 'queued' },
    { itemKey: 'k2', title: 'item2', status: 'queued' }
  ]);
  await settle();
  await settle();

  assert.equal(seenMeta[0].batchId, batchId);
  let snap = q.snapshot().batches[0];
  assert.equal(snap.status, 'paused');
  assert.equal(snap.items[0].status, 'unknown');
  assert.equal(snap.items[0].retryableChallenge, true);
  assert.equal(snap.items[1].status, 'queued');

  // Blocked while platform stop is still active
  q.requeueChallengeItemAndResume(batchId, 'k1');
  await settle();
  assert.equal(q.snapshot().batches[0].status, 'paused');

  // Clear stop and requeue k1 -> immediate retry without waiting 8500ms, then k2 waits 8500ms
  stopped = false;
  q.requeueChallengeItemAndResume(batchId, 'k1');
  await settle();
  await settle();

  snap = q.snapshot().batches[0];
  assert.equal(snap.items[0].status, 'success');
  assert.equal(snap.items[0].retryableChallenge, undefined);
  assert.equal(snap.items[1].status, 'queued');
  assert.deepEqual(clock.pendingDelays(), [8500]);

  await clock.advanceBy(8500);
  await settle();
  await settle();
  snap = q.snapshot().batches[0];
  assert.equal(snap.status, 'finished');
  assert.equal(snap.items[1].status, 'success');

  // Non-retryable unknown item falls back to check() via resume()
  let checked = false;
  const q2 = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: '20001' },
    kind: 'bm_add_page',
    storage: makeMemoryStorage(),
    locks: null,
    clock,
    random: () => 0,
    submit: async () => ({ kind: 'global-error', reason: 'network pause' }),
    check: async () => {
      checked = true;
      return { kind: 'success', reason: 'checked ok', checked: true };
    }
  });
  await q2.ready;
  const b2 = q2.start([{ itemKey: 'k_nr', title: 'nr', status: 'queued' }]);
  await settle();
  assert.equal(q2.snapshot().batches[0].items[0].retryableChallenge, undefined);
  q2.requeueChallengeItemAndResume(b2, 'k_nr');
  await settle();
  await settle();
  assert.equal(checked, true);
  q.close();
  q2.close();
});

async function mountAppWithEventTarget(t, opts) {
  const probeWin = new Window();
  const prevEventTarget = globalThis.EventTarget;
  const prevFormEl = globalThis.HTMLFormElement;
  globalThis.EventTarget = probeWin.EventTarget;
  globalThis.HTMLFormElement = probeWin.HTMLFormElement;
  let cleaned = false;
  let app = null;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    try {
      await app?.cleanup?.();
    } finally {
      try {
        await probeWin.happyDOM.close();
      } catch {
        // ignore
      }
      if (prevEventTarget === undefined) delete globalThis.EventTarget;
      else globalThis.EventTarget = prevEventTarget;
      if (prevFormEl === undefined) delete globalThis.HTMLFormElement;
      else globalThis.HTMLFormElement = prevFormEl;
    }
  };
  t.after(cleanup);
  app = await mountWorkbenchApp(opts);
  return { ...app, cleanup };
}

test('2. TwoStepVerificationDialog：单邮箱自动发码+冷却、5位禁提/过滤截断、错3次锁死降级、Passkey切Picker选WhatsApp校验成功', async t => {
  resetPageFixtureState();
  t.after(() => resetPageFixtureState());

  const app = await mountAppWithEventTarget(t, { mode: 'fixture', identity: 'A' });

  const triggerPageBulkAuth = async (targetApp, targetUid) => {
    await targetApp.openPagesAndUpdate();
    if (!targetApp.$('input[data-page-id="31001"]')?.checked) {
      targetApp.click('input[data-page-id="31001"]');
    }
    await targetApp.waitFor(() => !targetApp.byId('page-action-auth').disabled, { label: 'page auth enabled' });
    targetApp.click('#page-action-auth');
    await targetApp.waitFor(() => Boolean(targetApp.byId('page-bulk-targets')), { label: 'bulk auth open' });
    targetApp.input('#page-bulk-targets', targetUid);
    targetApp.input('#page-bulk-password', 'ValidPass!123');
    await targetApp.waitFor(() => !targetApp.byId('page-bulk-review').disabled, { label: 'review enabled' });
    targetApp.click('#page-bulk-review');
    await targetApp.waitFor(() => Boolean(targetApp.byId('page-bulk-confirm')), { label: 'confirm shown' });
    targetApp.click('#page-bulk-confirm');
  };

  // 2a) Single EMAIL (88905): auto-send, cooldown, 5-digit disabled, non-digits filtered, 3rd wrong locks -> fallback
  await triggerPageBulkAuth(app, '88905');
  await app.waitFor(() => Boolean(app.byId('two-step-code-input')), { label: 'email 2FA code input open' });

  const resendBtn = app.byId('two-step-resend');
  assert.ok(resendBtn);
  assert.equal(resendBtn.disabled, true);
  assert.match(app.text(resendBtn), /\d+s/);

  const input1 = app.byId('two-step-code-input');
  assert.equal(input1.getAttribute('maxlength'), '8');

  app.input('#two-step-code-input', '12345');
  await app.waitFor(() => app.byId('two-step-submit').disabled === true, { label: '5-digit keeps submit disabled' });

  app.input('#two-step-code-input', '11ab2233');
  await app.waitFor(() => app.byId('two-step-code-input').value === '112233', { label: 'filtered to 6 digits' });
  assert.equal(app.byId('two-step-submit').disabled, false);

  app.click('#two-step-submit');
  await app.waitFor(() => /还可重试 2 次/.test(app.text('#two-step-status')), { label: '2 attempts left' });
  assert.equal(app.byId('two-step-code-input').value, '', '提交后应立刻清空 DOM 输入框');

  app.input('#two-step-code-input', '000001');
  await app.waitFor(() => !app.byId('two-step-submit').disabled);
  app.click('#two-step-submit');
  await app.waitFor(() => /还可重试 1 次/.test(app.text('#two-step-status')), { label: '1 attempt left' });

  app.input('#two-step-code-input', '000002');
  await app.waitFor(() => !app.byId('two-step-submit').disabled);
  app.click('#two-step-submit');
  await app.waitFor(() => Boolean(app.byId('two-step-fallback-box')), { label: 'locked -> fallback' });

  const nativeLink = app.byId('two-step-native-link');
  assert.ok(nativeLink);
  assert.match(nativeLink.getAttribute('href') || '', /^https:\/\/(www|business)\.facebook\.com\//);
  assert.equal(nativeLink.getAttribute('rel'), 'noopener noreferrer');

  app.click('#two-step-fallback-close');
  await app.waitFor(() => !app.byId('two-step-verification-dialog'), { label: 'fallback dialog closed' });
  await app.cleanup();

  // 2b) PASSKEY default + canTryAnotherWay=true (88906) -> Picker disables PASSKEY -> pick WHATSAPP -> validate 123456
  resetPageFixtureState();
  const app2 = await mountAppWithEventTarget(t, { mode: 'fixture', identity: 'A' });
  await triggerPageBulkAuth(app2, '88906');
  await app2.waitFor(() => Boolean(app2.byId('two-step-method-list')), { label: 'picker shown for PASSKEY' });

  const passkeyBtn = app2.$('button[data-two-step-method="PASSKEY"]');
  const whatsappBtn = app2.$('button[data-two-step-method="WHATSAPP"]');
  assert.ok(passkeyBtn);
  assert.ok(whatsappBtn);
  assert.equal(passkeyBtn.disabled, true);
  assert.match(app2.text(passkeyBtn), /暂不支持/);
  assert.equal(whatsappBtn.disabled, false);

  app2.click(whatsappBtn);
  await app2.waitFor(() => Boolean(app2.byId('two-step-code-input')), { label: 'whatsapp code step shown' });
  app2.input('#two-step-code-input', '123456');
  await app2.waitFor(() => !app2.byId('two-step-submit').disabled);
  app2.click('#two-step-submit');
  await app2.waitFor(() => !app2.byId('two-step-verification-dialog'), { label: '2FA verified and dialog closed' });
});

test('3. TaskQueuePanel & ops-drawer：纯内存 activeChallenges 渲染「输入验证码验证」主按钮并保留兜底控件，切号/过期自动清理', async t => {
  const clock = makeFakeClock();
  const aggregator = createOpsQueueAggregator({ now: clock.now });
  aggregator.setScope({ mode: 'fixture', accountId: '10001' });

  const q = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: 'PERSONAL' },
    kind: 'page_auth',
    storage: makeMemoryStorage(),
    locks: null,
    clock,
    submit: async () => ({ kind: 'global-error', reason: '2136001 暂停', retryableChallenge: true }),
    check: async () => ({ kind: 'unknown' })
  });
  await q.ready;
  aggregator.registerQueue({ context: { mode: 'fixture', accountId: '10001', bmId: 'PERSONAL' }, kind: 'page_auth', queue: q });
  const batchId = q.start([{ itemKey: 'k1', title: 'Page 1', status: 'queued' }]);
  await settle();

  aggregator.setActiveChallenge(batchId, {
    challengeId: 'ch-123',
    expiresAt: clock.now() + 5000
  });
  assert.equal(aggregator.getActiveChallenge(batchId)?.challengeId, 'ch-123');

  // Expired challenge is hidden automatically
  await clock.advanceBy(5000);
  assert.equal(aggregator.getActiveChallenge(batchId), null);

  // Scope change clears activeChallenges
  aggregator.setActiveChallenge(batchId, { challengeId: 'ch-456', expiresAt: clock.now() + 5000 });
  aggregator.setScope({ mode: 'fixture', accountId: '10002' });
  assert.equal(aggregator.getActiveChallenge(batchId), null);
  q.close();

  // Real React TaskQueuePanel renders verify-two-step + 恢复批次 buttons and re-opens 2FA dialog
  resetPageFixtureState();
  t.after(() => resetPageFixtureState());
  const app = await mountAppWithEventTarget(t, { mode: 'fixture', identity: 'A' });

  await app.openPagesAndUpdate();
  app.click('input[data-page-id="31001"]');
  await app.waitFor(() => !app.byId('page-action-auth').disabled);
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-bulk-targets')));
  app.input('#page-bulk-targets', '88905');
  app.input('#page-bulk-password', 'ValidPass!123');
  await app.waitFor(() => !app.byId('page-bulk-review').disabled);
  app.click('#page-bulk-review');
  await app.waitFor(() => Boolean(app.byId('page-bulk-confirm')));
  app.click('#page-bulk-confirm');
  await app.waitFor(() => Boolean(app.byId('two-step-cancel')), { label: '2FA dialog opened' });

  // Dismiss 2FA dialog so batch remains paused with activeChallenge
  app.click('#two-step-cancel');
  await app.waitFor(() => !app.byId('two-step-verification-dialog'));

  // Open task queue panel and verify verify-two-step button + 恢复批次 fallback button
  app.click('#nav-task-queue');
  await app.waitFor(() => Boolean(app.$('button[data-action="verify-two-step"]')), {
    label: 'verify-two-step button rendered in TaskQueuePanel'
  });
  assert.match(app.text('#right-inspector-pane'), /输入验证码验证/);
  assert.match(app.text('#right-inspector-pane'), /恢复批次/);

  app.click('button[data-action="verify-two-step"]');
  await app.waitFor(() => Boolean(app.byId('two-step-verification-dialog')), {
    label: 'clicking verify-two-step reopens 2FA dialog'
  });
});

test('4. page-workbench 闭环：1 项批次保活密码、验过免重切直发、防死循环、终态清密回主号，错 3 次锁死清密', async t => {
  resetPageFixtureState();
  t.after(() => resetPageFixtureState());

  const clock = makeFakeClock();
  const env = await makeFullFixtureEnvironment(clock);
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const SECRET_PASS = 'Canary-Verify-Pass-99';

  const opsQueue = createOpsQueueAggregator({ now: clock.now });
  let activeChallengeInfo = null;

  let switchCalls = [];
  let reauthCalls = 0;
  const wrappedAdapterFor = mode => {
    const base = env.adapterFor(mode);
    return {
      availability: op => base.availability(op),
      execute: (op, input, ctx, opts) => {
        if (op === 'switchPageProfile') switchCalls.push(input);
        if (op === 'reauthPagePassword') reauthCalls += 1;
        return base.execute(op, input, ctx, opts);
      }
    };
  };

  const session = new WorkbenchSession(wrappedAdapterFor, { storage, now: clock.now });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const sessionLife = new AbortController();
  t.after(() => {
    sessionLife.abort();
  });

  const model = createPageWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife.signal,
    storage,
    storageArea,
    locks: null,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => { activeChallengeInfo = info; }
  });
  await model.updatePages({ scope: 'all' });

  // 4a) 1-item batch (88905 EMAIL) -> hits 2136001 -> keeps ephemeralPassword -> enter 123456 -> skips re-switch/re-auth -> finishes & restores personal
  const plan1 = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88905',
    password: SECRET_PASS
  });
  const { batchId: b1 } = await model.confirmPageBulkAuth(plan1);
  for (let i = 0; i < 6; i += 1) await settle();

  assert.equal(switchCalls.length, 1);
  assert.equal(reauthCalls, 1);
  assert.ok(activeChallengeInfo?.challengeId);
  const read1 = await activeChallengeInfo.adapter.execute('readTwoStepChallenge', { challengeId: activeChallengeInfo.challengeId }, activeChallengeInfo.context);
  assert.equal(read1.ok, true);
  assert.equal(read1.data.defaultMethod.method, 'EMAIL');

  const entry1Paused = opsQueue.snapshot().entries.find(e => e.batch.id === b1);
  assert.equal(entry1Paused.batch.status, 'paused');
  assert.equal(entry1Paused.batch.items[0].retryableChallenge, true);
  assert.ok(entry1Paused.activeChallenge?.challengeId);

  const val1 = await activeChallengeInfo.adapter.execute(
    'validateTwoStepCode',
    { challengeId: activeChallengeInfo.challengeId, method: 'EMAIL', code: '123456' },
    activeChallengeInfo.context
  );
  assert.equal(val1.ok, true);
  activeChallengeInfo.onVerified();
  for (let i = 0; i < 8; i += 1) await settle();

  const entry1Done = opsQueue.snapshot().entries.find(e => e.batch.id === b1);
  assert.equal(entry1Done.batch.status, 'finished');
  assert.equal(entry1Done.batch.items[0].status, 'success');
  assert.match(entry1Done.batch.items[0].reason, /已邀请，待接受/);
  // Must NOT re-run switchPageProfile(page) or reauthPagePassword; only 1 additional switchPageProfile(restorePersonal)
  assert.equal(reauthCalls, 1);
  assert.equal(switchCalls.filter(c => !c.restorePersonal).length, 1);
  assert.equal(switchCalls.filter(c => c.restorePersonal === true).length, 1);

  // Zero plaintext code or password persisted anywhere
  for (let i = 0; i < storage.length; i += 1) {
    const val = storage.getItem(storage.key(i));
    assert.equal(val.includes('123456'), false);
    assert.equal(val.includes(SECRET_PASS), false);
  }

  // 4b) 2-item batch (88906 PASSKEY->WHATSAPP + 88001) -> item 2 still waits 5000ms after verification
  resetPageFixtureState();
  env.twoStepFixtureStore.reset();
  activeChallengeInfo = null;
  const plan2 = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88906\n88001',
    password: SECRET_PASS
  });
  const { batchId: b2 } = await model.confirmPageBulkAuth(plan2);
  await clock.advanceBy(5000);
  for (let i = 0; i < 6; i += 1) await settle();

  assert.ok(activeChallengeInfo?.challengeId);
  const read2 = await activeChallengeInfo.adapter.execute('readTwoStepChallenge', { challengeId: activeChallengeInfo.challengeId }, activeChallengeInfo.context);
  assert.equal(read2.data.defaultMethod.method, 'PASSKEY');
  assert.equal(read2.data.canTryAnotherWay, true);
  const val2 = await activeChallengeInfo.adapter.execute(
    'validateTwoStepCode',
    { challengeId: activeChallengeInfo.challengeId, method: 'WHATSAPP', code: '123456' },
    activeChallengeInfo.context
  );
  assert.equal(val2.ok, true);
  activeChallengeInfo.onVerified();
  for (let i = 0; i < 6; i += 1) await settle();

  let entry2 = opsQueue.snapshot().entries.find(e => e.batch.id === b2);
  assert.equal(entry2.batch.items[0].status, 'success');
  assert.equal(entry2.batch.items[1].status, 'queued');
  assert.ok(clock.pendingDelays().some(d => d >= 5000));
  await clock.advanceBy(5000);
  for (let i = 0; i < 6; i += 1) await settle();

  entry2 = opsQueue.snapshot().entries.find(e => e.batch.id === b2);
  assert.equal(entry2.batch.status, 'finished');
  assert.equal(entry2.batch.items[1].status, 'success');

  // 4c) Locked 1-item batch (wrong code 3 times) clears activeChallenge & fallback
  resetPageFixtureState();
  env.twoStepFixtureStore.reset();
  activeChallengeInfo = null;
  const plan3 = await model.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88905',
    password: SECRET_PASS
  });
  const { batchId: b3 } = await model.confirmPageBulkAuth(plan3);
  await clock.advanceBy(5000);
  for (let i = 0; i < 6; i += 1) await settle();
  let lastLockRes;
  for (let attemptIdx = 0; attemptIdx < 3; attemptIdx += 1) {
    lastLockRes = await activeChallengeInfo.adapter.execute(
      'validateTwoStepCode',
      { challengeId: activeChallengeInfo.challengeId, method: 'EMAIL', code: '000000' },
      activeChallengeInfo.context
    );
  }
  assert.equal(lastLockRes.code, 'CHALLENGE_LOCKED');
  activeChallengeInfo.onLockedOrFallback();
  assert.equal(opsQueue.getActiveChallenge(b3), null);
});

test('5. bm-workbench 闭环：bm_add_page 命中 61500002008 邮箱验证码校验后原样重试认领并回查成功', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const clock = makeFakeClock();
  const env = await makeFullFixtureEnvironment(clock);
  const storage = makeMemoryStorage();

  const opsQueue = createOpsQueueAggregator({ now: clock.now });
  let activeChallengeInfo = null;

  const session = new WorkbenchSession(env.adapterFor, { storage, now: clock.now });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const sessionLife = new AbortController();
  t.after(() => {
    sessionLife.abort();
  });

  const model = createBmWorkbench({
    session,
    context: session.context,
    sessionSignal: sessionLife.signal,
    storage,
    locks: null,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => { activeChallengeInfo = info; }
  });

  const plan = await model.reviewBmAddPages({
    bmId: '20001',
    mode: 'claim',
    rawInput: '61500002008'
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.sendCount, 1);
  const { batchId } = model.confirmBmAddPages(plan);
  for (let i = 0; i < 6; i += 1) await settle();

  assert.ok(activeChallengeInfo?.challengeId);
  const readRes = await activeChallengeInfo.adapter.execute('readTwoStepChallenge', { challengeId: activeChallengeInfo.challengeId }, activeChallengeInfo.context);
  assert.equal(readRes.data.defaultMethod.method, 'EMAIL');

  const pausedEntry = opsQueue.snapshot().entries.find(e => e.batch.id === batchId);
  assert.equal(pausedEntry.batch.status, 'paused');
  assert.equal(pausedEntry.batch.items[0].retryableChallenge, true);
  assert.ok(pausedEntry.activeChallenge?.challengeId);

  const valRes = await activeChallengeInfo.adapter.execute(
    'validateTwoStepCode',
    { challengeId: activeChallengeInfo.challengeId, method: 'EMAIL', code: '123456' },
    activeChallengeInfo.context
  );
  assert.equal(valRes.ok, true);
  activeChallengeInfo.onVerified();
  for (let i = 0; i < 8; i += 1) await settle();

  const doneEntry = opsQueue.snapshot().entries.find(e => e.batch.id === batchId);
  assert.equal(doneEntry.batch.status, 'finished');
  assert.equal(doneEntry.batch.items[0].status, 'success');
  assert.match(doneEntry.batch.items[0].reason, /已认领并回查确认归属 BM 20001/);

  for (let i = 0; i < storage.length; i += 1) {
    assert.equal(storage.getItem(storage.key(i)).includes('123456'), false);
  }
});
