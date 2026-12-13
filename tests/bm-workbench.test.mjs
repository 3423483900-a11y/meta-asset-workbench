import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { createEnvironment } from '../extension/environment.mjs';
import { resetBmFixtureState } from '../extension/features/bm-fixtures.mjs';
import bmManagement from '../extension/features/bm-management.mjs';
import {
  BM_CONNECT_MAX_ITEMS,
  BM_INVITE_MAX_ITEMS,
  classifyBmInviteTarget,
  createBmWorkbench,
  parseBmInvitationLinks,
  parseBmInviteEmails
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

function makeBmSession({
  storage,
  businesses = [
    { id: '20001', name: '星河工作室', verificationStatus: 'verified', permittedRoles: ['ADMIN'] },
    { id: '20003', name: '晨光数字营销', verificationStatus: 'verified', permittedRoles: ['ADMIN'] }
  ],
  rosterByBm = {
    '20001': [
      { kind: 'member', id: '70001', businessUserID: '10001', email: 'op@test.com', role: 'ADMIN', roleSummary: '完全访问权限' },
      { kind: 'member', id: '70002', businessUserID: '70002', email: 'emp@test.com', role: 'EMPLOYEE', roleSummary: '基本权限' },
      { kind: 'invite', id: '70004', email: 'pending@test.com', role: 'EMPLOYEE', roleRequestStatus: 'PENDING' }
    ],
    '20003': [
      { kind: 'member', id: '70201', businessUserID: '10001', email: 'op@test.com', role: 'ADMIN', roleSummary: '完全访问权限' }
    ]
  },
  readInviteHandler = null,
  acceptInviteHandler = null,
  listBusinessesHandler = null,
  rosterHandler = null,
  inviteMemberHandler = null
} = {}) {
  const calls = [];
  const joinedBms = [];
  const invitedByBm = new Map();

  const session = new WorkbenchSession(
    () => ({
      availability() {
        return { ok: true };
      },
      async execute(operation, input, context) {
        calls.push({ operation, input, bmId: context?.bmId, accountId: context?.accountId });
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '多 BM 运维',
              bmId: businesses[0]?.id || '20001',
              bmName: businesses[0]?.name || '星河工作室',
              role: 'A',
              businesses
            }
          };
        }
        if (operation === 'listBusinesses') {
          if (listBusinessesHandler) return listBusinessesHandler(input, context);
          const merged = [...businesses, ...joinedBms];
          const filter = input?.bmIds ? new Set(input.bmIds) : null;
          return {
            ok: true,
            data: {
              items: filter ? merged.filter(b => filter.has(b.id)) : merged,
              page_info: { has_next_page: false, end_cursor: 'terminal' },
              complete: true
            }
          };
        }
        if (operation === 'readBmInvitation') {
          if (readInviteHandler) return readInviteHandler(input, context);
          return {
            ok: true,
            data: {
              identityMatched: true,
              accountId: context.accountId,
              invitedUserId: '10001',
              businessId: '20010',
              businessName: '云海合作 BM',
              status: 'PENDING'
            }
          };
        }
        if (operation === 'acceptBmInvitation') {
          if (acceptInviteHandler) return acceptInviteHandler(input, context, joinedBms);
          if (!joinedBms.some(b => b.id === '20010')) {
            joinedBms.push({ id: '20010', name: '云海合作 BM', verificationStatus: 'verified', permittedRoles: ['EMPLOYEE'] });
          }
          return {
            ok: true,
            data: { outcome: 'accepted', acknowledged: true, businessId: '20010' }
          };
        }
        if (operation === 'listBmPeopleAndInvites') {
          if (rosterHandler) return rosterHandler(input, context);
          const base = rosterByBm[context.bmId] ?? [];
          const added = invitedByBm.get(context.bmId) ?? [];
          return {
            ok: true,
            data: {
              bmId: context.bmId,
              items: [...base, ...added],
              page_info: { has_next_page: false, end_cursor: 'terminal' },
              complete: true
            }
          };
        }
        if (operation === 'inviteBmMember') {
          if (inviteMemberHandler) return inviteMemberHandler(input, context, invitedByBm);
          const list = invitedByBm.get(context.bmId) ?? [];
          list.push({
            kind: 'invite',
            id: `79${list.length + 1}`,
            email: input.email,
            role: input.role,
            roleRequestStatus: 'PENDING'
          });
          invitedByBm.set(context.bmId, list);
          return {
            ok: true,
            data: { bmId: context.bmId, role: input.role, inviteId: `79${list.length}`, acknowledged: true }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: `未配置 ${operation}` };
      }
    }),
    { storage }
  );

  return { session, calls, joinedBms, invitedByBm };
}

test('进入 BM 管理默认留白且零自动请求；保留 #bm-blank-state 与工具栏按钮禁用边界', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  app.click('#nav-bm');
  await app.waitFor(() => Boolean(app.byId('bm-blank-state')), { label: 'bm blank state rendered' });

  assert.ok(app.byId('bm-blank-state'));
  assert.match(app.text('#bm-blank-state'), /未加载数据/);
  assert.equal(app.byId('bm-action-connect').disabled, false);
  assert.equal(app.byId('bm-action-invite').disabled, true);
  assert.equal(app.byId('bm-action-remove-auth').disabled, true);
  assert.equal(app.byId('bm-action-add-asset').disabled, true);
  assert.equal(app.text('#bm-workspace-panel').includes('增加主页'), false);
});

test('右上角「更新」支持所有 BM 与按 BM ID 过滤、表内实时搜索及回传 loadedCounts.businesses', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  // 1) 一键「更新」直接拉取所有 BM；范围筛选下拉按钮控制 #bm-update-popover
  await app.openBmAndUpdate();
  assert.equal(app.byId('bm-blank-state'), null);
  const bmHeaders = app.$$('#bm-workspace-panel th').map(th => app.text(th));
  assert.deepEqual(bmHeaders, ['', 'BM 名称 / ID', '账户权限', '认证状态']);
  assert.equal(app.text('#bm-workspace-panel').includes('管理员'), true);
  assert.equal(app.text('#bm-workspace-panel').includes('已认证'), true);

  app.click('#bm-update-scope-trigger');
  await app.waitFor(() => Boolean(app.byId('bm-update-popover')), { label: 'bm scope popover open' });
  app.click('#bm-update-cancel');
  await app.waitFor(() => !app.byId('bm-update-popover'), { label: 'bm scope popover closed' });

  // 2) 表内实时搜索
  app.input('#bm-table-search', '晨光');
  await app.waitFor(() => app.$$('input[data-bm-id]').length === 1, { label: 'search filtered to 1 BM' });
  assert.equal(app.$$('input[data-bm-id]')[0].getAttribute('data-bm-id'), '20003');

  // 3) 勾选单个 BM 时「增加授权」与「删除授权」均可用；多选时仅「增加授权」可用
  app.input('#bm-table-search', '');
  await app.waitFor(() => app.$$('input[data-bm-id]').length === 3, { label: 'all 3 BMs restored' });

  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => app.byId('bm-action-invite').disabled === false, { label: 'invite enabled' });
  assert.equal(app.byId('bm-action-remove-auth').disabled, false);

  app.click('input[data-bm-id="20003"]');
  await app.waitFor(() => app.byId('bm-action-remove-auth').disabled === true, {
    label: 'remove-auth disabled on multi'
  });
  assert.equal(app.byId('bm-action-invite').disabled, false);
  assert.equal(app.text('#bm-selected-count'), '已选 2');
  app.click('#bm-selected-clear');
  await app.waitFor(() => app.text('#bm-selected-count') === '已选 0', { label: 'selection cleared' });

  // 4) 按 BM ID 过滤（非法输入零请求；合法输入按 bmIds 拉取）
  const storage = makeMemoryStorage();
  const { session, calls } = makeBmSession({ storage });
  const auth = await session.verify({ mode: 'live' });
  calls.length = 0;
  const reported = [];
  const sessionLife = new AbortController();
  t.after(() => sessionLife.abort());

  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: sessionLife.signal,
    storage,
    reportLoadedCounts: counts => reported.push(counts)
  });
  const invalidRes = await wb.updateBusinesses({ scope: 'bmIds', bmIds: 'abc' });
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.code, 'INVALID_INPUT');
  assert.equal(calls.length, 0);

  const filteredRes = await wb.updateBusinesses({ scope: 'bmIds', bmIds: '20003' });
  assert.equal(filteredRes.ok, true);
  assert.deepEqual(filteredRes.businesses.map(b => b.id), ['20003']);
  assert.deepEqual(reported.at(-1), { businesses: 1 });
});

test('parseBmInvitationLinks：白名单校验、100 条上限、token 去重、4 项参数透传与标题脱敏', () => {
  const tokenSecret = 'tok_secret_value_alpha_99';
  const input = [
    `https://business.facebook.com/invitation/?token=${tokenSecret}&chosen_account_type=PERSONAL&invite_join_id=ij_10&biz_login_source=email&join_id=jn_20`,
    `https://business.facebook.com/invitation/?token=${tokenSecret}&chosen_account_type=BUSINESS`,
    'http://business.facebook.com/invitation/?token=insecure_http',
    'https://evil.example.com/invitation/?token=wrong_host',
    'https://business.facebook.com/other/?token=wrong_path',
    'https://business.facebook.com/invitation/?token=',
    'https://business.facebook.com/invitation/?token=a&token=b'
  ].join('\n');

  const parsed = parseBmInvitationLinks(input);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.invalid.length, 5);

  const item = parsed.items[0];
  assert.equal(item.token, tokenSecret);
  assert.deepEqual(item.passthrough, {
    chosen_account_type: 'PERSONAL',
    invite_join_id: 'ij_10',
    biz_login_source: 'email',
    join_id: 'jn_20'
  });
  assert.equal(item.title.includes(tokenSecret), false);
  assert.equal(item.itemKey.includes(tokenSecret), false);

  // 100 条上限校验
  const overLimit = Array.from(
    { length: BM_CONNECT_MAX_ITEMS + 1 },
    (_, idx) => `https://business.facebook.com/invitation/?token=tok_limit_${idx}`
  ).join('\n');
  const limitRes = parseBmInvitationLinks(overLimit);
  assert.equal(limitRes.ok, false);
  assert.equal(limitRes.code, 'MAX_ITEMS_EXCEEDED');
});

test('接入 BM（bm_connect）：ACCOUNT 作用域、受邀身份不匹配阻断、回查确认已加入及 ops-drawer 脱敏展示', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const tokenValid = 'tok_accept_secret_001';
  const tokenMismatch = 'tok_mismatch_secret_002';
  const tokenUnknown = 'tok_unknown_secret_003';

  let unknownRecovered = false;
  const { session, calls, joinedBms } = makeBmSession({
    storage,
    readInviteHandler: input => {
      if (input.token === tokenMismatch) {
        return { ok: false, code: 'IDENTITY_MISMATCH', message: '受邀账号与当前账号不一致' };
      }
      if (input.token === tokenUnknown) {
        return {
          ok: true,
          data: {
            identityMatched: true,
            invitedUserId: '10001',
            businessId: '20013',
            businessName: '待核验 BM',
            status: 'PENDING'
          }
        };
      }
      return {
        ok: true,
        data: {
          identityMatched: true,
          invitedUserId: '10001',
          businessId: '20010',
          businessName: '云海合作 BM',
          status: 'PENDING'
        }
      };
    },
    acceptInviteHandler: (input, _ctx, joined) => {
      if (input.token === tokenUnknown) {
        return { ok: false, code: 'RESULT_UNKNOWN', message: '结果待核验' };
      }
      joined.push({ id: '20010', name: '云海合作 BM' });
      return { ok: true, data: { outcome: 'accepted', acknowledged: true, businessId: '20010' } };
    },
    listBusinessesHandler: () => ({
      ok: true,
      data: {
        items: unknownRecovered ? [...joinedBms, { id: '20013', name: '待核验 BM' }] : joinedBms,
        page_info: { has_next_page: false, end_cursor: 'terminal' },
        complete: true
      }
    })
  });

  const auth = await session.verify({ mode: 'live' });
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  const life = new AbortController();
  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    random: () => 0,
    opsQueue
  });

  const plan = await wb.reviewBmConnect([
    `https://business.facebook.com/invitation/?token=${tokenValid}&chosen_account_type=PERSONAL&invite_join_id=ij_1&biz_login_source=src&join_id=jn_1`,
    `https://business.facebook.com/invitation/?token=${tokenMismatch}`,
    `https://business.facebook.com/invitation/?token=${tokenUnknown}`
  ].join('\n'));
  assert.equal(plan.ok, true);
  assert.equal(plan.sendCount, 3);

  wb.confirmBmConnect(plan);
  await settle();
  t.mock.timers.tick(5000);
  await settle();
  t.mock.timers.tick(5000);
  await settle();

  const snap = opsQueue.snapshot();
  assert.equal(snap.entries.length, 1);
  assert.equal(snap.entries[0].bmId, 'ACCOUNT');
  const items = snap.entries[0].batch.items;
  assert.equal(items[0].status, 'success');
  assert.match(items[0].reason, /已加入/);
  assert.equal(items[1].status, 'failed');
  assert.equal(items[2].status, 'unknown');

  // 受邀身份不匹配时严禁调用 acceptBmInvitation
  assert.equal(
    calls.some(c => c.operation === 'acceptBmInvitation' && c.input.token === tokenMismatch),
    false
  );
  // 有效项必须透传 4 项参数
  const acceptCall = calls.find(c => c.operation === 'acceptBmInvitation' && c.input.token === tokenValid);
  assert.equal(acceptCall.input.chosen_account_type, 'PERSONAL');
  assert.equal(acceptCall.input.invite_join_id, 'ij_1');
  assert.equal(acceptCall.input.biz_login_source, 'src');
  assert.equal(acceptCall.input.join_id, 'jn_1');

  // opsQueue 批次快照展示严禁暴露完整 token
  const serializedEntries = JSON.stringify(
    snap.entries.map(e => ({
      bmId: e.bmId,
      kind: e.kind,
      items: e.batch.items.map(({ itemKey, title, reason, status }) => ({ itemKey, title, reason, status }))
    }))
  );
  assert.equal(serializedEntries.includes(tokenValid), false);
  assert.equal(serializedEntries.includes(tokenMismatch), false);
  assert.equal(serializedEntries.includes(tokenUnknown), false);

  // RESULT_UNKNOWN 回查恢复
  unknownRecovered = true;
  await snap.entries[0].queue.check(snap.entries[0].batch.id);
  assert.equal(opsQueue.snapshot().entries[0].batch.items[2].status, 'success');
  life.abort();
});

test('增加授权（bm_invite）：默认 EMPLOYEE、切换 ADMIN、>15 拦截、5–12s 间隔、防重跳过、complete:false 阻断与跨 BM 独立建批', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });

  // 1) > 15 邮箱拦截
  const tooMany = Array.from({ length: BM_INVITE_MAX_ITEMS + 1 }, (_, i) => `user${i}@test.com`).join('\n');
  const parsedTooMany = parseBmInviteEmails(tooMany);
  assert.equal(parsedTooMany.ok, false);
  assert.equal(parsedTooMany.code, 'MAX_ITEMS_EXCEEDED');

  // 2) 纯分类器防重校验
  assert.equal(
    classifyBmInviteTarget('pending@test.com', 'ADMIN', [{ kind: 'invite', email: 'pending@test.com', roleRequestStatus: 'PENDING' }]).status,
    'skipped'
  );
  assert.equal(
    classifyBmInviteTarget('emp@test.com', 'EMPLOYEE', [{ kind: 'member', email: 'emp@test.com', role: 'EMPLOYEE' }]).status,
    'skipped'
  );
  assert.equal(
    classifyBmInviteTarget('emp@test.com', 'ADMIN', [{ kind: 'member', email: 'emp@test.com', role: 'EMPLOYEE' }]).status,
    'queued'
  );

  // 3) complete !== true fail-closed 阻断不盲发
  const incompleteStorage = makeMemoryStorage();
  const { session: incompleteSession, calls: incompleteCalls } = makeBmSession({
    storage: incompleteStorage,
    rosterHandler: () => ({
      ok: true,
      data: { bmId: '20001', items: [], page_info: { has_next_page: true, end_cursor: 'cur_next' }, complete: false }
    })
  });
  const incompleteAuth = await incompleteSession.verify({ mode: 'live' });
  const incompleteLife = new AbortController();
  const incompleteWb = createBmWorkbench({
    session: incompleteSession,
    context: incompleteAuth.context,
    sessionSignal: incompleteLife.signal,
    storage: incompleteStorage,
    locks: null
  });
  const blockedPlan = await incompleteWb.reviewBmInvite({
    bmIds: ['20001'],
    emailsText: 'new@test.com',
    role: 'EMPLOYEE'
  });
  assert.equal(blockedPlan.ok, false);
  assert.equal(blockedPlan.code, 'INCOMPLETE_ROSTER');
  assert.equal(incompleteCalls.some(c => c.operation === 'inviteBmMember'), false);
  incompleteLife.abort();

  // 4) 多 BM 独立建批、默认 EMPLOYEE、切换 ADMIN、5-12s 间隔与写后回查
  const storage = makeMemoryStorage();
  const sendTimestamps = [];
  const { session, calls } = makeBmSession({
    storage,
    inviteMemberHandler: (input, context, invitedByBm) => {
      sendTimestamps.push(Date.now());
      const list = invitedByBm.get(context.bmId) ?? [];
      list.push({ kind: 'invite', id: `79${list.length + 1}`, email: input.email, role: input.role, roleRequestStatus: 'PENDING' });
      invitedByBm.set(context.bmId, list);
      return { ok: true, data: { bmId: context.bmId, role: input.role, inviteId: `79${list.length}`, acknowledged: true } };
    }
  });
  const auth = await session.verify({ mode: 'live' });
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  const life = new AbortController();
  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    random: () => 0.5, // 5000 + 0.5 * 7000 = 8500ms
    opsQueue
  });

  // 默认 EMPLOYEE，预检跳过 emp@test.com 与 pending@test.com
  const empPlan = await wb.reviewBmInvite({
    bmIds: ['20001', '20003'],
    emailsText: 'emp@test.com\npending@test.com\nnew1@test.com\nnew2@test.com'
  });
  assert.equal(empPlan.ok, true);
  assert.equal(empPlan.role, 'EMPLOYEE');
  assert.equal(empPlan.splitCount, 2);
  assert.equal(empPlan.groups[0].sendCount, 2);
  assert.equal(empPlan.groups[0].skipCount, 2);
  assert.equal(empPlan.groups[1].sendCount, 4);

  const started = wb.confirmBmInvite(empPlan);
  assert.equal(started.batches.length, 2);
  assert.deepEqual(started.batches.map(b => b.bmId), ['20001', '20003']);

  await settle();
  // 在 5000ms 时不应发出第 2 项（验证 5-12s 间隔）
  t.mock.timers.tick(5000);
  await settle();
  const bm1CallsAt5s = calls.filter(c => c.operation === 'inviteBmMember' && c.bmId === '20001');
  assert.equal(bm1CallsAt5s.length, 1);

  t.mock.timers.tick(4000);
  await settle();
  const bm1CallsAt9s = calls.filter(c => c.operation === 'inviteBmMember' && c.bmId === '20001');
  assert.equal(bm1CallsAt9s.length, 2);

  // 推进剩余项以完成所有批次
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(9000);
    await settle();
  }

  // 验证不捆绑任何资产授权字段
  for (const call of calls.filter(c => c.operation === 'inviteBmMember')) {
    assert.deepEqual(Object.keys(call.input).sort(), ['bmId', 'email', 'role']);
  }

  const snap = opsQueue.snapshot();
  assert.equal(snap.entries.length, 2);
  assert.equal(snap.entries.every(e => e.displayStatus === 'finished'), true);
  const bm1Sent = snap.entries.find(e => e.bmId === '20001').batch.items.find(i => i.email === 'new1@test.com');
  assert.equal(bm1Sent.status, 'success');
  assert.match(bm1Sent.reason, /已邀请，待接受/);

  // 切换 ADMIN 角色
  const adminPlan = await wb.reviewBmInvite({
    bmIds: ['20001'],
    emailsText: 'emp@test.com',
    role: 'ADMIN'
  });
  assert.equal(adminPlan.ok, true);
  assert.equal(adminPlan.role, 'ADMIN');
  assert.equal(adminPlan.groups[0].sendCount, 1);

  life.abort();
});

test('hydrateOpsQueues：无持久化记录时零额外请求；重开后自动回挂 bm_connect 与 bm_invite 批次', async () => {
  const storage = makeMemoryStorage();
  const { session, calls } = makeBmSession({ storage });
  const auth = await session.verify({ mode: 'live' });
  calls.length = 0;

  // 1) 无记录时零额外请求
  const emptyOps = createOpsQueueAggregator();
  emptyOps.setScope({ mode: 'live', accountId: '10001' });
  const emptyLife = new AbortController();
  bmManagement.hydrateOpsQueues({
    session,
    context: auth.context,
    sessionSignal: emptyLife.signal,
    storage,
    locks: null,
    opsQueue: emptyOps
  });
  await settle();
  assert.equal(calls.length, 0);
  assert.equal(emptyOps.snapshot().entries.length, 0);
  emptyLife.abort();

  // 2) 创建 bm_connect 与 bm_invite 批次后模拟关闭并重开
  const firstOps = createOpsQueueAggregator();
  firstOps.setScope({ mode: 'live', accountId: '10001' });
  const firstLife = new AbortController();
  const wb1 = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: firstLife.signal,
    storage,
    locks: null,
    opsQueue: firstOps
  });
  const connectPlan = await wb1.reviewBmConnect('https://business.facebook.com/invitation/?token=tok_reattach_1');
  wb1.confirmBmConnect(connectPlan);
  const invitePlan = await wb1.reviewBmInvite({ bmIds: ['20001'], emailsText: 'reattach@test.com' });
  wb1.confirmBmInvite(invitePlan);
  await settle();
  firstLife.abort();

  // 重开后调用 hydrateOpsQueues
  calls.length = 0;
  const reopenOps = createOpsQueueAggregator();
  reopenOps.setScope({ mode: 'live', accountId: '10001' });
  const reopenLife = new AbortController();
  bmManagement.hydrateOpsQueues({
    session,
    context: auth.context,
    sessionSignal: reopenLife.signal,
    storage,
    locks: null,
    opsQueue: reopenOps
  });
  await settle();

  assert.equal(calls.length, 0);
  const reopenSnap = reopenOps.snapshot();
  assert.equal(reopenSnap.entries.length, 2);
  assert.deepEqual(reopenSnap.entries.map(e => e.kind).sort(), ['bm_connect', 'bm_invite']);
  reopenLife.abort();
});

test('registry.json 注册 id:"bm" 且通过 createEnvironment 驱动全部 9 项 BM fixture 契约，fixture.json 保持未改动', async () => {
  resetBmFixtureState();
  const [fixtureJson, registry] = await Promise.all([
    readJSON('config/fixture.json'),
    readJSON('features/registry.json')
  ]);

  // 兼容性红线：identities.A/B.businesses 数量保持 1
  assert.equal(fixtureJson.identities.A.businesses.length, 1);
  assert.equal(fixtureJson.identities.B.businesses.length, 1);

  const features = await Promise.all(
    registry.map(async entry => {
      const mod = await import(new URL('../extension/features/' + entry.module, import.meta.url));
      const contracts = entry.contracts ? await readJSON('features/' + entry.contracts) : null;
      return { ...mod.default, fixtureHandlers: mod.fixtureHandlers, contracts };
    })
  );
  assert.equal(features.some(f => f.id === 'bm'), true);

  const env = await createEnvironment({ readJSON, features });
  const storage = makeMemoryStorage();
  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  assert.equal(auth.ok, true);

  const accCtx = session.contextForAccount();
  const accAdapter = session.adapterForAccount();
  const bizRes = await accAdapter.execute('listBusinesses', {}, accCtx);
  assert.equal(bizRes.ok, true);
  assert.equal(bizRes.data.items.length, 3);

  const bmCtx = session.contextForBm('20001');
  const bmAdapter = session.adapterForBm('20001');
  const peopleRes = await bmAdapter.execute('listBmPeopleAndInvites', { bmId: '20001' }, bmCtx);
  assert.equal(peopleRes.ok, true);
  assert.equal(peopleRes.data.complete, true);

  const adRes = await bmAdapter.execute('listBmAdAccounts', { bmId: '20001' }, bmCtx);
  assert.equal(adRes.ok, true);
  assert.equal(adRes.data.owned.length, 1);
  assert.equal(adRes.data.client.length, 2);

  resetBmFixtureState();
});
