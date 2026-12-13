import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createEnvironment } from '../extension/environment.mjs';
import { fixtureHandlers } from '../extension/features/bm-management.mjs';
import {
  BM_INVITE_ROLE_LABELS,
  createBmWorkbench
} from '../extension/features/bm-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics, getDiagnosticEvents } from '../extension/session-diagnostics.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 15));
const readJSON = rel => readFile(new URL('../extension/' + rel, import.meta.url), 'utf8').then(JSON.parse);

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  };
}

test('2136001 只读不连坐：SECURITY_CHALLENGE 仅暂停写操作，不阻断只读查询；AUTH_EXPIRED/LOGIN_REQUIRED 阻断全量读写', async () => {
  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      execute: async operation => {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: 'Tester',
              bmId: '20001',
              bmName: 'BM1',
              role: 'A',
              businesses: [{ id: '20001', name: 'BM1' }]
            }
          };
        }
        if (operation === 'inviteBmMember') {
          return { ok: false, code: 'SECURITY_CHALLENGE', message: '需要完成账号安全验证' };
        }
        if (operation === 'invitePagePersonalAdmin') {
          return { ok: false, code: 'AUTH_EXPIRED', message: '登录已过期' };
        }
        return { ok: true, data: { items: [] } };
      }
    }),
    { storage: makeMemoryStorage() }
  );

  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const bmAdapter = session.adapterForBm('20001');
  const bmContext = session.contextForBm('20001');
  const personalAdapter = session.adapterForPersonal();

  // 触发 2136001
  const writeStop = await bmAdapter.execute('inviteBmMember', {}, bmContext);
  assert.equal(writeStop.code, 'SECURITY_CHALLENGE');

  // 所有核心只读查询均不得被 2136001 阻断
  for (const readOp of [
    'listBusinesses',
    'listPages',
    'listPixels',
    'listBmPeopleAndInvites',
    'listBmAdAccounts'
  ]) {
    assert.equal(session.adapter.availability(readOp).ok, true, `main ${readOp}`);
    assert.equal(bmAdapter.availability(readOp).ok, true, `bm ${readOp}`);
    assert.equal((await bmAdapter.execute(readOp, {}, bmContext)).ok, true, `exec ${readOp}`);
  }

  // 写操作必须被阻断
  assert.equal(bmAdapter.availability('inviteBmMember').code, 'SECURITY_CHALLENGE');
  assert.equal(bmAdapter.availability('claimBmPage').code, 'SECURITY_CHALLENGE');
  assert.equal(personalAdapter.availability('invitePagePersonalAdmin').code, 'SECURITY_CHALLENGE');

  // 2FA 核验成功后，写操作恢复
  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const refreshedBmAdapter = session.adapterForBm('20001');
  const refreshedPersonalAdapter = session.adapterForPersonal();
  assert.equal(refreshedBmAdapter.availability('inviteBmMember').ok, true);

  // AUTH_EXPIRED 仍阻断全量读写
  const authFail = await refreshedPersonalAdapter.execute('invitePagePersonalAdmin', {}, session.contextForPersonal());
  assert.equal(authFail.code, 'AUTH_EXPIRED');
  assert.equal(refreshedBmAdapter.availability('listBusinesses').code, 'AUTH_EXPIRED');
  assert.equal(refreshedBmAdapter.availability('listPages').code, 'AUTH_EXPIRED');
  assert.equal(refreshedBmAdapter.availability('inviteBmMember').code, 'AUTH_EXPIRED');
});

test('UI 报错彻底去协议化：message 不含工程技术后缀，同时保留 .diagnostic 与白名单诊断事件', async () => {
  clearDiagnostics();
  const sessionContracts = await readJSON('config/session-contracts.json');
  const fetchImpl = async () =>
    Response.json({
      errors: [{ code: 2136001, message: 'Internal checkpoint debug string' }]
    });

  const transport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getWebSession: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD', eaai: 'EAAI' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getSessionRevision: () => 1
    },
    fetchImpl
  });

  const res = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'member@example.com', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: sessionContracts.writes.inviteBmMember
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'SECURITY_CHALLENGE');
  assert.doesNotMatch(res.message, /inviteBmMember|HTTP 200|2136001|response/);
  assert.deepEqual(res.diagnostic, {
    operation: 'inviteBmMember',
    stage: 'response',
    status: 200,
    code: 2136001
  });
  const events = getDiagnosticEvents();
  assert.ok(events.some(e => e.operation === 'inviteBmMember' && e.code === 2136001 && e.errorCode === 'SECURITY_CHALLENGE'));
});

test('授权权限极简收口：BM 角色纯中文、BM 增加主页无 4 张权限大卡且自动匹配任务集、主页批量授权单屏紧凑表单', async t => {
  assert.equal(BM_INVITE_ROLE_LABELS.EMPLOYEE, '基本权限（普通成员）');
  assert.equal(BM_INVITE_ROLE_LABELS.ADMIN, '完全控制（管理员）');
  assert.doesNotMatch(BM_INVITE_ROLE_LABELS.EMPLOYEE, /EMPLOYEE/);
  assert.doesNotMatch(BM_INVITE_ROLE_LABELS.ADMIN, /ADMIN/);

  const contracts = await readJSON('features/bm-management.contracts.json');
  const env = await createEnvironment({
    readJSON,
    features: [{ contracts, fixtureHandlers }]
  });
  const storage = makeMemoryStorage();
  const session = new WorkbenchSession(env.adapterFor, { storage });
  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });

  const openedChallenges = [];
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const bmModel = createBmWorkbench({
    session,
    context: session.context,
    storage,
    opsQueue,
    openVerificationDrawer: info => openedChallenges.push(info)
  });

  // 1) request 模式不传 permissionKeys 时按变体自动匹配完整可用任务集
  const reqPlan = await bmModel.reviewBmAddPages({
    bmId: '20001',
    mode: 'request',
    rawInput: '61500002003'
  });
  assert.equal(reqPlan.ok, true);
  assert.deepEqual(reqPlan.rows[0].permissionKeys, ['FULL_CONTROL']);

  // 2) 2136001 带 challengeId 时直接平滑打开验证码窗口，不附带原生页引导文案
  const challengePlan = await bmModel.reviewBmAddPages({
    bmId: '20001',
    mode: 'claim',
    rawInput: '61500002008'
  });
  bmModel.confirmBmAddPages(challengePlan);
  await settle();
  assert.equal(openedChallenges.length, 1);
  const pausedEntry = opsQueue.snapshot().entries[0];
  assert.equal(pausedEntry.batch.status, 'paused');
  assert.doesNotMatch(pausedEntry.batch.reason, /2136001|前往原生页面|business\.facebook\.com/);

  // 3) 真实 React 视图验证：BM 增加主页右侧分栏 & 主页个人批量授权单屏紧凑表单
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();
  app.click('input[data-bm-id="20001"]');
  app.click('#bm-action-add-asset');
  await app.waitFor(() => Boolean(app.byId('bm-add-page-mode-claim')), {
    label: 'bm add asset inspector open'
  });
  assert.ok(app.byId('bm-add-page-mode-claim'));
  assert.ok(app.byId('bm-add-page-mode-request'));
  assert.equal(app.byId('bm-add-page-permissions'), null);
  assert.doesNotMatch(app.text('#right-inspector-pane'), /PROFILE_PLUS_DELEGATE_PAGE/);

  // 4) 主页个人批量授权单屏紧凑表单（无松散 3 步卡片）
  const hadHTMLFormElement = 'HTMLFormElement' in globalThis;
  const prevHTMLFormElement = globalThis.HTMLFormElement;
  globalThis.HTMLFormElement = app.window.HTMLFormElement;
  t.after(() => {
    if (!hadHTMLFormElement) delete globalThis.HTMLFormElement;
    else globalThis.HTMLFormElement = prevHTMLFormElement;
  });

  await app.openPagesAndUpdate();
  const firstPageBox = app.$('input[data-page-id]');
  assert.ok(firstPageBox, '主页列表应渲染至少 1 条可勾选记录');
  app.click(firstPageBox);
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-bulk-form')), {
    label: 'page bulk auth form open'
  });
  assert.ok(app.byId('page-bulk-form'));
  assert.equal(app.byId('page-bulk-step-1'), null);
  assert.equal(app.byId('page-bulk-step-2'), null);
  assert.equal(app.byId('page-bulk-step-3'), null);
});
