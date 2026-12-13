import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { openBatchQueue } from '../extension/batch-queue.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { WorkbenchSession, deriveBmContext, normalizeBusinesses } from '../extension/session.mjs';
import { clearDiagnostics, recordDiagnostic } from '../extension/session-diagnostics.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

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

test.beforeEach(() => {
  clearDiagnostics();
});

test('仪表盘脱敏诊断快照仅保留白名单字段、汇总批次数并剥离凭证与明文身份', async t => {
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

  recordDiagnostic({
    operation: 'verifyIdentity',
    stage: 'verified',
    channel: 'browser-session',
    mode: 'live',
    ok: true
  });

  app.click('#copy-diagnostics');
  await app.waitFor(() => app.clipboardWrites.length > 0, {
    label: 'diagnostics copied to clipboard'
  });

  const summary = JSON.parse(app.clipboardWrites.at(-1));
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.credentialsIncluded, false);
  assert.equal(summary.runtime.mode, 'fixture');
  assert.equal(summary.runtime.channel, 'fixture');
  assert.equal(summary.runtime.identityVerified, true);
  assert.deepEqual(Object.keys(summary.runtime.loadedCounts).sort(), [
    'adAccounts',
    'businesses',
    'pages',
    'pendingAgreements',
    'pixels'
  ]);
  assert.equal(summary.runtime.loadedCounts.businesses >= 1, true);
  assert.equal(typeof summary.runtime.batchCounts.total, 'number');
  assert.equal(summary.diagnostics.totalEvents >= 1, true);

  const serialized = JSON.stringify(summary);
  for (const canary of ['10001', '20001', '星河工作室', 'c_user', 'EAAB', 'xs=']) {
    assert.equal(serialized.includes(canary), false, `诊断摘要不应泄露: ${canary}`);
  }

  // 验证 ext-bridge.ts 中 resolveDiagnosticsChannel 对 CONFIG_UNAVAILABLE 返回 null 且白名单固定
  const bridgeSrc = await readFile(new URL('../ui-src/src/lib/ext-bridge.ts', import.meta.url), 'utf8');
  assert.match(bridgeSrc, /if\s*\(lastErrorCode\s*===\s*'CONFIG_UNAVAILABLE'\)\s*return\s+null/);
  assert.match(bridgeSrc, /LOADED_COUNT_KEYS\s*=\s*\['businesses',\s*'pages',\s*'pixels',\s*'adAccounts',\s*'pendingAgreements'\]/);
});

test('ops-drawer 队列聚合器跨多 bmId 聚合批次、严格隔离账号/模式切换并支持恢复前先回查', async t => {
  const storage = makeMemoryStorage();
  const aggregator = createOpsQueueAggregator();
  aggregator.setScope({ mode: 'fixture', accountId: '10001' });

  let bm1Checks = 0;
  const qBm1 = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: '20001', bmName: '星河工作室' },
    kind: 'share',
    storage,
    locks: null,
    random: () => 0,
    submit: async item => (item.pixelId === '30001' ? { kind: 'unknown', reason: '断连待回查' } : { kind: 'success' }),
    check: async () => {
      bm1Checks += 1;
      return { kind: 'success', reason: '已回查确认' };
    }
  });

  const qBm2 = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: '20002', bmName: '远山传媒' },
    kind: 'assign',
    storage,
    locks: null,
    random: () => 0,
    submit: async () => ({ kind: 'success' }),
    check: async () => ({ kind: 'success' })
  });

  // 不同账号与不同模式严禁注册进入当前作用域
  const qOtherAccount = openBatchQueue({
    context: { mode: 'fixture', accountId: '10002', bmId: '20002', bmName: '远山传媒' },
    kind: 'assign',
    storage,
    locks: null,
    random: () => 0,
    submit: async () => ({ kind: 'success' }),
    check: async () => ({ kind: 'success' })
  });

  await Promise.all([qBm1.ready, qBm2.ready, qOtherAccount.ready]);

  aggregator.registerQueue({ context: { mode: 'fixture', accountId: '10001', bmId: '20001', bmName: '星河工作室' }, kind: 'share', queue: qBm1 });
  aggregator.registerQueue({ context: { mode: 'fixture', accountId: '10001', bmId: '20002', bmName: '远山传媒' }, kind: 'assign', queue: qBm2 });
  aggregator.registerQueue({ context: { mode: 'fixture', accountId: '10002', bmId: '20002', bmName: '远山传媒' }, kind: 'assign', queue: qOtherAccount });

  const b1 = qBm1.start([{ pixelId: '30001', targetId: '20009' }, { pixelId: '30002', targetId: '20009' }]);
  const b2 = qBm2.start([{ pixelId: '30003', targetId: '40001' }]);
  qOtherAccount.start([{ pixelId: '30009', targetId: '40009' }]);
  await settle();

  // 暂停 BM1 批次以验证暂停/运行计数与恢复前先回查
  qBm1.pause(b1, '手动暂停');
  let snap = aggregator.snapshot();
  assert.equal(snap.entries.length, 2);
  assert.deepEqual(snap.entries.map(e => e.bmId).sort(), ['20001', '20002']);
  assert.equal(snap.counts.total, 2);
  assert.equal(snap.counts.paused, 1);
  assert.equal(snap.counts.completed, 1);
  assert.equal(snap.counts.active, 1);
  assert.equal(snap.counts.unverifiedItems, 1);

  // 恢复 BM1 批次：先回查 30001（unknown），再继续发送
  await qBm1.resume(b1);
  assert.equal(bm1Checks, 1);
  assert.equal(b2.length > 0, true);

  // 切换 accountId 或 mode 后严格清空旧队列聚合状态
  aggregator.setScope({ mode: 'fixture', accountId: '10002' });
  snap = aggregator.snapshot();
  assert.equal(snap.entries.length, 0);
  assert.equal(snap.counts.total, 0);

  aggregator.setScope({ mode: 'live', accountId: '10001' });
  assert.equal(aggregator.snapshot().entries.length, 0);

  qBm1.close();
  qBm2.close();
  qOtherAccount.close();

  // 验证真实 React 任务队列分栏打开、三模块标签渲染与关闭
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(() => app.cleanup());

  app.click('#nav-task-queue');
  await app.waitFor(() => Boolean(app.byId('right-inspector-pane')), { label: 'task queue pane opened' });
  assert.ok(app.$('[data-ops-module="bm"]'));
  assert.ok(app.$('[data-ops-module="page"]'));
  assert.ok(app.$('[data-ops-module="pixel"]'));
  assert.ok(app.byId('ops-archive-toggle'));
});

test('WorkbenchSession 多 BM 上下文扩展保持对 V1 A/B 核验、单 BM 绑定与平台暂停完全向后兼容', async () => {
  const readJSON = async path => JSON.parse(await readFile(new URL('../extension/' + path, import.meta.url), 'utf8'));
  const env = await createEnvironment({ readJSON, features: [] });
  const fixtureSession = new WorkbenchSession(env.adapterFor);

  const resA = await fixtureSession.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  assert.equal(resA.ok, true);
  assert.equal(resA.context.bmId, '20001');
  assert.deepEqual(resA.context.businesses, [{ id: '20001', name: '星河工作室' }]);
  assert.equal(Number.isFinite(fixtureSession.lastVerifiedAt), true);

  // 多 BM 账号上下文派生与 fail-closed 验证
  const storage = makeMemoryStorage();
  let nextReply;
  const multiSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      execute(operation, input, context) {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '多 BM 操作员',
              bmId: '20001',
              bmName: '主 BM',
              role: 'A',
              businesses: [
                { id: '20001', name: '主 BM' },
                { id: '20002', name: '副 BM' },
                { id: '20002', name: '重复应去重' }
              ]
            }
          };
        }
        return nextReply ?? { ok: true, data: { bmId: context.bmId } };
      }
    }),
    { storage }
  );

  const verified = await multiSession.verify({ mode: 'live' });
  assert.equal(verified.ok, true);
  assert.equal(multiSession.businesses.length, 2);
  assert.deepEqual(normalizeBusinesses(verified.context), [
    { id: '20001', name: '主 BM' },
    { id: '20002', name: '副 BM' }
  ]);

  const derivedB = multiSession.contextForBm('20002', { role: 'B' });
  assert.equal(derivedB.bmId, '20002');
  assert.equal(derivedB.bmName, '副 BM');
  assert.equal(derivedB.role, 'B');
  assert.equal(Object.isFrozen(derivedB), true);
  assert.equal(verified.context.forBm('20002').bmId, '20002');
  assert.equal(deriveBmContext(verified.context, '99999'), null);

  // structuredClone / JSON.stringify 不受非枚举 helper 影响
  const cloned = structuredClone(verified.context);
  assert.equal(cloned.bmId, '20001');
  assert.equal(JSON.parse(JSON.stringify(derivedB)).bmId, '20002');

  // 既有的单 BM adapter 守卫与平台暂停语义不被破坏
  assert.equal((await multiSession.adapter.execute('listPixels', {}, derivedB)).code, 'IDENTITY_UNVERIFIED');
  nextReply = { ok: false, code: 'RATE_LIMITED', message: '平台限流' };
  const limited = await multiSession.adapter.execute('listPixels', {}, verified.context);
  assert.equal(limited.code, 'RATE_LIMITED');
  assert.equal(multiSession.adapter.availability('sharePixel').code, 'RATE_LIMITED');
});

test('V2 壳层 HTML 与样式遵守纯黑白暗黑令牌、4 入口约束与零外部请求', async t => {
  const [html, indexCss] = await Promise.all([
    readFile(new URL('../extension/workbench.html', import.meta.url), 'utf8'),
    readFile(new URL('../ui-src/src/index.css', import.meta.url), 'utf8')
  ]);

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(() => app.cleanup());

  const navButtons = app.$$('.wb-nav button[data-nav]');
  assert.deepEqual(
    navButtons.map(btn => app.text(btn)),
    ['仪表盘', 'BM 管理', '主页管理', '像素管理']
  );
  assert.equal(app.text('#copy-diagnostics'), '复制排障日志');
  assert.equal(app.text('#verify'), '刷新身份');

  for (const removedId of [
    'live-controls',
    'live-role',
    'live-bm',
    'mode-live',
    'mode-fixture',
    'diagnostics-preview',
    'channel-badge',
    'sidebar-avatar',
    'sidebar-mode-dot'
  ]) {
    assert.equal(app.byId(removedId), null, `渲染 DOM 不应再包含旧控件 #${removedId}`);
    assert.equal(html.includes(`id="${removedId}"`), false, `workbench.html 不应再包含旧控件 ${removedId}`);
  }

  for (const token of ['color-scheme: dark', '#141416', '#1c1c1e', '#f5f5f7', '#e5e5ea']) {
    assert.equal(indexCss.includes(token), true, `index.css 应包含暗黑模式令牌 ${token}`);
  }

  for (const [name, content] of [['workbench.html', html], ['index.css', indexCss]]) {
    const withoutSvgNs = content.replace(/http:\/\/www\.w3\.org\/2000\/svg/gi, '');
    assert.equal(/https?:\/\//i.test(withoutSvgNs), false, `${name} 严禁包含任何外部 HTTP(S) 请求`);
  }
});

test('从已核验 fixture 切往 live 且本地配置不可读（CONFIG_UNAVAILABLE）时清空 session.context 并禁用 3 个资产入口', async t => {
  const app = await mountWorkbenchApp({ autoVerifyFixture: false });
  t.after(() => app.cleanup());

  assert.ok(app.qa, 'React 工作台应暴露非 UI 测试控制接缝 __WB_QA__');
  assert.equal(app.qa.getState().mode, 'live', '正式环境启动默认锁定 live 模式');

  await app.switchIdentity('A', 'verified');
  await app.waitFor(
    () => app.byId('verification-status')?.dataset.state === 'verified',
    { label: 'fixture verified state settled' }
  );
  assert.equal(app.byId('verification-status').dataset.state, 'verified');
  for (const navId of ['nav-bm', 'nav-page', 'nav-pixel']) {
    assert.equal(app.byId(navId).disabled, false, `${navId} 在 fixture 核验后应可点击`);
  }

  // 注入本地 Graph 授权配置读取异常（CONFIG_UNAVAILABLE）
  const origGet = app.chrome.storage.local.get.bind(app.chrome.storage.local);
  app.chrome.storage.local.get = async key => {
    if (key === 'pixel.workbench.graph.v1') {
      throw new Error('storage corrupted');
    }
    return origGet(key);
  };

  await app.qa.setEnvironment({ mode: 'live' });
  await app.waitFor(
    () => app.byId('verification-status')?.dataset.state === 'error',
    { label: 'CONFIG_UNAVAILABLE error state' }
  );

  assert.equal(app.byId('verification-status').dataset.state, 'error');
  assert.match(app.text('#verification-message'), /CONFIG_UNAVAILABLE/);
  for (const navId of ['nav-bm', 'nav-page', 'nav-pixel']) {
    assert.equal(app.byId(navId).disabled, true, `${navId} 在 CONFIG_UNAVAILABLE 后必须禁用`);
  }

  app.click('#nav-pixel');
  assert.equal(app.byId('dashboard').hidden, false);
  assert.equal(app.qa.getState().activeNavId, 'dashboard');
});

test('WorkbenchSession.adapterForBm 按已核实 businesses 受控执行，未知 BM fail-closed 且 invalidate 清空旧上下文', async () => {
  const storage = makeMemoryStorage();
  const executed = [];
  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      execute(operation, input, context) {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '多 BM 操作员',
              bmId: '20001',
              bmName: '主 BM',
              role: 'A',
              businesses: [
                { id: '20001', name: '主 BM' },
                { id: '20002', name: '副 BM' }
              ]
            }
          };
        }
        executed.push({ operation, bmId: context.bmId, role: context.role });
        return { ok: true, data: { bmId: context.bmId, role: context.role } };
      }
    }),
    { storage }
  );

  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const ctxB = session.contextForBm('20002', { role: 'B' });
  const adapterB = session.adapterForBm('20002', { role: 'B' });
  const okRes = await adapterB.execute('listPixels', {}, ctxB);
  assert.equal(okRes.ok, true);
  assert.deepEqual(executed, [{ operation: 'listPixels', bmId: '20002', role: 'B' }]);

  // 既有单 BM adapter 仍拒绝派生上下文
  assert.equal((await session.adapter.execute('listPixels', {}, ctxB)).code, 'IDENTITY_UNVERIFIED');

  // 未在 businesses 中的 BM 一律 fail-closed 返回 IDENTITY_UNVERIFIED 且零执行
  const unknownAdapter = session.adapterForBm('99999', { role: 'A' });
  assert.equal(unknownAdapter.availability('listPixels').code, 'IDENTITY_UNVERIFIED');
  assert.equal((await unknownAdapter.execute('listPixels', {}, { ...auth.context, bmId: '99999' })).code, 'IDENTITY_UNVERIFIED');
  assert.equal(executed.length, 1);

  // invalidate() 清空 context 并使旧 adapter 失效
  session.invalidate();
  assert.equal(session.context, null);
  assert.equal((await adapterB.execute('listPixels', {}, ctxB)).code, 'IDENTITY_UNVERIFIED');
  assert.equal((await session.adapter.execute('listPixels', {}, auth.context)).code, 'IDENTITY_UNVERIFIED');
});
