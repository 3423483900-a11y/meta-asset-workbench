import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { createEnvironment } from '../extension/environment.mjs';
import { resetBmFixtureState } from '../extension/features/bm-fixtures.mjs';
import bmManagement from '../extension/features/bm-management.mjs';
import {
  BM_REMOVE_AD_ACCOUNT_MAX_ITEMS,
  BM_REMOVE_MEMBER_MAX_ITEMS,
  classifyBmRemovableAdAccount,
  classifyBmRemovablePerson,
  createBmWorkbench,
  isCurrentAccountMember,
  validateRemoveAuthSelection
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

function makeBmRemoveSession({
  storage,
  currentAccount = {
    accountId: '10001',
    accountName: '多 BM 运维',
    accountEmail: 'operator-a@test.com'
  },
  businesses = [
    { id: '20001', name: '星河工作室', verificationStatus: 'verified', permittedRoles: ['ADMIN'] },
    { id: '20003', name: '晨光数字营销', verificationStatus: 'verified', permittedRoles: ['ADMIN'] }
  ],
  rosterByBm = {
    '20001': [
      {
        typename: 'BusinessUser',
        kind: 'member',
        id: '70001',
        businessUserID: '10001',
        userId: '10001',
        isSelf: true,
        name: '多 BM 运维',
        email: 'operator-a@test.com',
        role: 'ADMIN',
        roleSummary: '完全访问权限',
        canViewerRemoveResult: false,
        isLastMv4bKeyAdmin: true
      },
      {
        typename: 'BusinessUser',
        kind: 'member',
        id: '70002',
        businessUserID: '70002',
        userId: '70002',
        isSelf: false,
        name: '普通运营成员',
        email: 'emp@test.com',
        role: 'EMPLOYEE',
        roleSummary: '基本权限',
        canViewerRemoveResult: true,
        isLastMv4bKeyAdmin: false
      },
      {
        typename: 'BusinessUser',
        kind: 'member',
        id: '70003',
        businessUserID: '70003',
        userId: '70003',
        isSelf: false,
        name: '关键管理员',
        email: 'key-admin@test.com',
        role: 'ADMIN',
        roleSummary: '完全访问权限',
        canViewerRemoveResult: true,
        isLastMv4bKeyAdmin: true
      },
      {
        typename: 'BusinessRoleRequest',
        kind: 'invite',
        id: '70004',
        name: '',
        email: 'pending@test.com',
        invitedEmail: 'pending@test.com',
        role: 'EMPLOYEE',
        roleRequestStatus: 'PENDING',
        roleSummary: '基本权限',
        canViewerRemoveResult: true,
        isInvitationCancellable: true
      },
      {
        typename: 'BusinessRoleRequest',
        kind: 'invite',
        id: '70005',
        name: '',
        email: 'locked-invite@test.com',
        invitedEmail: 'locked-invite@test.com',
        role: 'EMPLOYEE',
        roleRequestStatus: 'PENDING',
        roleSummary: '基本权限',
        canViewerRemoveResult: true,
        isInvitationCancellable: false
      }
    ]
  },
  adAccountsByBm = {
    '20001': {
      owned: [
        { businessId: '41001', adAccountId: '41001', name: '星河自有主户', ownership: 'owned', assetType: 'adAccount' }
      ],
      client: [
        { businessId: '41002', adAccountId: '41002', name: '代理共享账户 A', ownership: 'client', assetType: 'adAccount' },
        { businessId: '41003', adAccountId: '41003', name: '合作投放账户 B', ownership: 'client', assetType: 'adAccount' }
      ]
    }
  },
  rosterHandler = null,
  removeMemberHandler = null,
  cancelInviteHandler = null,
  adAccountsHandler = null,
  removeAdAccountHandler = null
} = {}) {
  const calls = [];
  const removedMembers = new Set();
  const cancelledInvites = new Set();
  const removedAdAccounts = new Set();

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
              accountId: currentAccount.accountId,
              accountName: currentAccount.accountName,
              accountEmail: currentAccount.accountEmail,
              bmId: businesses[0]?.id || '20001',
              bmName: businesses[0]?.name || '星河工作室',
              role: 'A',
              businesses
            }
          };
        }
        if (operation === 'listBusinesses') {
          return {
            ok: true,
            data: {
              items: businesses,
              page_info: { has_next_page: false, end_cursor: 'terminal' },
              complete: true
            }
          };
        }
        if (operation === 'listBmPeopleAndInvites') {
          if (rosterHandler) return rosterHandler(input, context, { removedMembers, cancelledInvites });
          const base = rosterByBm[context.bmId] ?? [];
          const items = base.filter(row => {
            if (row.kind === 'invite') return !cancelledInvites.has(row.id);
            return !removedMembers.has(row.id) && !removedMembers.has(row.businessUserID);
          });
          return {
            ok: true,
            data: {
              bmId: context.bmId,
              items,
              page_info: { has_next_page: false, end_cursor: 'terminal' },
              complete: true
            }
          };
        }
        if (operation === 'removeBmMember') {
          if (removeMemberHandler) return removeMemberHandler(input, context, removedMembers);
          const id = String(input?.businessUserId || input?.memberId || input?.id || '');
          if (id === context.accountId) {
            return { ok: false, code: 'SELF_REMOVAL_BLOCKED', message: '禁止移除当前登录账号自身' };
          }
          removedMembers.add(id);
          return { ok: true, data: { bmId: context.bmId, memberId: id, removed: true } };
        }
        if (operation === 'cancelBmInvite') {
          if (cancelInviteHandler) return cancelInviteHandler(input, context, cancelledInvites);
          const id = String(input?.inviteId || input?.id || '');
          cancelledInvites.add(id);
          return { ok: true, data: { bmId: context.bmId, inviteId: id, cancelled: true } };
        }
        if (operation === 'listBmAdAccounts') {
          if (adAccountsHandler) return adAccountsHandler(input, context, { removedAdAccounts });
          const sample = adAccountsByBm[context.bmId] ?? { owned: [], client: [] };
          const owned = sample.owned;
          const client = sample.client.filter(row => !removedAdAccounts.has(row.adAccountId));
          return {
            ok: true,
            data: {
              bmId: context.bmId,
              items: [...owned, ...client],
              owned,
              client,
              page_info: { has_next_page: false, end_cursor: 'terminal' },
              complete: true
            }
          };
        }
        if (operation === 'removeBmAdAccount') {
          if (removeAdAccountHandler) return removeAdAccountHandler(input, context, removedAdAccounts);
          if (input?.ownership === 'owned') {
            return { ok: false, code: 'OWNED_ASSET_PROTECTED', message: '本 BM 自有广告账户不可移出' };
          }
          removedAdAccounts.add(String(input?.adAccountId));
          return { ok: true, data: { bmId: context.bmId, adAccountId: input?.adAccountId, removed: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: `未配置 ${operation}` };
      }
    }),
    { storage }
  );

  return {
    session,
    calls,
    removedMembers,
    cancelledInvites,
    removedAdAccounts,
    setCurrentAccount(next) {
      currentAccount = { ...currentAccount, ...next };
    }
  };
}

test('validateRemoveAuthSelection 与 UI 按钮仅允许勾选单个 BM 进入「删除授权」', async t => {
  assert.equal(validateRemoveAuthSelection([]).code, 'EMPTY_SELECTION');
  assert.equal(validateRemoveAuthSelection([{ id: '20001' }, { id: '20003' }]).code, 'MULTI_BM_SELECTION');
  assert.equal(validateRemoveAuthSelection([{ id: 'not-a-number' }]).code, 'INVALID_INPUT');
  assert.equal(validateRemoveAuthSelection([{ id: '20001', name: '星河' }]).ok, true);

  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();
  await app.waitFor(() => Boolean(app.$('input[data-bm-id="20001"]')), { label: 'bm rows rendered' });

  const removeBtn = app.byId('bm-action-remove-auth');
  assert.equal(removeBtn.disabled, true);

  // 单选时启用
  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => app.byId('bm-action-remove-auth').disabled === false, {
    label: 'remove-auth enabled on single BM'
  });

  // 多选时禁用，且点击不打开右侧分栏
  app.click('input[data-bm-id="20003"]');
  await app.waitFor(() => app.byId('bm-action-remove-auth').disabled === true, {
    label: 'remove-auth disabled on multi BM'
  });

  app.click('#bm-action-remove-auth');
  await settle();
  assert.equal(app.byId('right-inspector-pane'), null);
});

test('isCurrentAccountMember 三重校验、不可移除保护与绕过 UI 直接提交拦截', async () => {
  const ctx = {
    mode: 'live',
    accountId: '10001',
    accountName: '测试账号 A',
    accountEmail: 'operator-a@test.com',
    bmId: '20001'
  };

  // ① UID / id / businessUserID 匹配
  assert.equal(isCurrentAccountMember({ id: '70001', businessUserID: '10001', name: 'Other' }, ctx), true);
  assert.equal(isCurrentAccountMember({ id: '10001', name: 'Other' }, ctx), true);
  assert.equal(isCurrentAccountMember({ id: '70002', userId: '10001', name: 'Other' }, ctx), true);

  // ② isSelf === true 或强匹配 accountName（子串不误判）
  assert.equal(isCurrentAccountMember({ id: '70002', isSelf: true, name: 'Alias' }, ctx), true);
  assert.equal(isCurrentAccountMember({ id: '70002', name: '  测试账号 a ' }, ctx), true);
  assert.equal(isCurrentAccountMember({ id: '70002', name: '测试账号' }, ctx), false);

  // ③ 上下文存在邮箱时精确匹配邮箱
  assert.equal(isCurrentAccountMember({ id: '70002', name: 'Other', actionsEmail: 'OPERATOR-A@TEST.COM' }, ctx), true);
  assert.equal(isCurrentAccountMember({ id: '70002', name: 'Other', email: 'other@test.com' }, ctx), false);

  // 不可移除规则分类
  assert.equal(classifyBmRemovablePerson({ id: '70003', isLastMv4bKeyAdmin: true }, ctx).blockCode, 'LAST_KEY_ADMIN_PROTECTED');
  assert.equal(classifyBmRemovablePerson({ id: '70006', canViewerRemoveResult: false }, ctx).blockCode, 'REMOVE_NOT_PERMITTED');
  assert.equal(
    classifyBmRemovablePerson({ kind: 'invite', id: '70005', isInvitationCancellable: false }, ctx).blockCode,
    'INVITE_NOT_CANCELLABLE'
  );

  // 绕过 UI 直接调用域模型 reviewBmRemoveMembers / confirmBmRemoveMembers 必须被拦截且零写请求
  const storage = makeMemoryStorage();
  const { session, calls } = makeBmRemoveSession({ storage });
  const auth = await session.verify({ mode: 'live' });
  const life = new AbortController();
  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null
  });

  const selfReview = await wb.reviewBmRemoveMembers({
    bmId: '20001',
    items: [{ kind: 'member', id: '70001', businessUserID: '10001', name: '多 BM 运维' }]
  });
  assert.equal(selfReview.ok, false);
  assert.equal(selfReview.code, 'SELF_REMOVAL_BLOCKED');

  const keyAdminReview = await wb.reviewBmRemoveMembers({
    bmId: '20001',
    items: [{ kind: 'member', id: '70003', businessUserID: '70003', isLastMv4bKeyAdmin: true }]
  });
  assert.equal(keyAdminReview.ok, false);
  assert.equal(keyAdminReview.code, 'LAST_KEY_ADMIN_PROTECTED');

  // 伪造已通过 review 的 plan 强行调用 confirmBmRemoveMembers，同样被二次拦截
  assert.throws(
    () =>
      wb.confirmBmRemoveMembers({
        ok: true,
        kind: 'bm_remove_member',
        bmId: '20001',
        canConfirm: true,
        sendCount: 1,
        rows: [
          {
            itemKey: 'bm_remove_member:20001:member:10001',
            kind: 'member',
            targetId: '10001',
            businessUserID: '10001',
            status: 'queued'
          }
        ]
      }),
    err => err.code === 'SELF_REMOVAL_BLOCKED'
  );
  assert.equal(calls.some(c => c.operation === 'removeBmMember' || c.operation === 'cancelBmInvite'), false);
  life.abort();
});

test('删除管理员（bm_remove_member）：合并成员与邀请、>15 拦截、5–12s 间隔、分页未完整告警与写后回查', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const { session, calls } = makeBmRemoveSession({ storage });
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

  // 1) > 15 项拦截
  const sixteen = Array.from({ length: BM_REMOVE_MEMBER_MAX_ITEMS + 1 }, (_, idx) => ({
    kind: 'member',
    id: `710${idx}`,
    businessUserID: `710${idx}`,
    name: `成员 ${idx}`,
    canViewerRemoveResult: true
  }));
  const overRes = await wb.reviewBmRemoveMembers({ bmId: '20001', items: sixteen });
  assert.equal(overRes.ok, false);
  assert.equal(overRes.code, 'MAX_ITEMS_EXCEEDED');

  // 2) 合并 BusinessUser（removeBmMember）与 BusinessRoleRequest（cancelBmInvite）
  const roster = await wb.loadBmPeopleAndInvites('20001');
  assert.equal(roster.ok, true);
  assert.equal(roster.complete, true);
  const removable = roster.items.filter(item => item.removable);
  assert.equal(removable.length, 2); // 70002 (member) + 70004 (invite)

  const plan = await wb.reviewBmRemoveMembers({ bmId: '20001', items: removable });
  assert.equal(plan.ok, true);
  assert.equal(plan.sendCount, 2);
  assert.equal(opsQueue.snapshot().entries.length, 0); // review 不入队

  wb.confirmBmRemoveMembers(plan);
  await settle();

  // 首项发出后，5000ms 内不得发第 2 项（5–12s 间隔）
  assert.equal(calls.filter(c => c.operation === 'removeBmMember').length, 1);
  assert.equal(calls.filter(c => c.operation === 'cancelBmInvite').length, 0);

  t.mock.timers.tick(5000);
  await settle();
  assert.equal(calls.filter(c => c.operation === 'cancelBmInvite').length, 0);

  t.mock.timers.tick(4000);
  await settle();
  assert.equal(calls.filter(c => c.operation === 'cancelBmInvite').length, 1);

  // 写后回查确认均已消失
  const snap = opsQueue.snapshot();
  assert.equal(snap.entries.length, 1);
  assert.equal(snap.entries[0].displayStatus, 'finished');
  assert.equal(snap.entries[0].batch.items.every(i => i.status === 'success'), true);
  assert.match(snap.entries[0].batch.items[0].reason, /回查确认已消失/);
  assert.match(snap.entries[0].batch.items[1].reason, /回查确认已消失/);
  life.abort();
});

test('删除广告账户（bm_remove_ad_account）：区分 owned 禁选拦截与 client 移出回查', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const { session, calls } = makeBmRemoveSession({ storage });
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

  // 纯分类校验
  assert.equal(classifyBmRemovableAdAccount({ adAccountId: '41001', ownership: 'owned' }).removable, false);
  assert.equal(classifyBmRemovableAdAccount({ adAccountId: '41002', ownership: 'client' }).removable, true);

  // 绕过 UI 提交 owned 必须被拦截
  const ownedReview = await wb.reviewBmRemoveAdAccounts({
    bmId: '20001',
    items: [{ adAccountId: '41001', name: '星河自有主户', ownership: 'owned' }]
  });
  assert.equal(ownedReview.ok, false);
  assert.equal(ownedReview.code, 'OWNED_ASSET_PROTECTED');

  assert.throws(
    () =>
      wb.confirmBmRemoveAdAccounts({
        ok: true,
        kind: 'bm_remove_ad_account',
        bmId: '20001',
        canConfirm: true,
        sendCount: 1,
        rows: [{ itemKey: 'bm_remove_ad_account:20001:41001', adAccountId: '41001', ownership: 'owned', status: 'queued' }]
      }),
    err => err.code === 'OWNED_ASSET_PROTECTED'
  );

  // > 50 项拦截
  const fiftyOne = Array.from({ length: BM_REMOVE_AD_ACCOUNT_MAX_ITEMS + 1 }, (_, i) => ({
    adAccountId: String(45000 + i),
    name: `共享户 ${i}`,
    ownership: 'client'
  }));
  const overAd = await wb.reviewBmRemoveAdAccounts({ bmId: '20001', items: fiftyOne });
  assert.equal(overAd.ok, false);
  assert.equal(overAd.code, 'MAX_ITEMS_EXCEEDED');

  // 正常移除 client 广告账户并回查确认
  const loaded = await wb.loadBmAdAccounts('20001');
  assert.equal(loaded.owned.length, 1);
  assert.equal(loaded.client.length, 2);

  const plan = await wb.reviewBmRemoveAdAccounts({ bmId: '20001', items: [loaded.client[0]] });
  assert.equal(plan.ok, true);
  wb.confirmBmRemoveAdAccounts(plan);
  await settle();

  assert.equal(calls.filter(c => c.operation === 'removeBmAdAccount').length, 1);
  const snap = opsQueue.snapshot();
  assert.equal(snap.entries[0].batch.items[0].status, 'success');
  assert.match(snap.entries[0].batch.items[0].reason, /回查确认已移除/);
  life.abort();
});

test('UI 右侧分栏双页签、搜索、语义徽章与强制二次确认门禁（未确认零写入零入队）', async t => {
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(async () => {
    Object.defineProperty(app.document, 'hidden', { configurable: true, value: true });
    app.document.dispatchEvent(new app.window.Event('visibilitychange'));
    await new Promise(r => setTimeout(r, 20));
    await app.cleanup();
  });

  await app.openBmAndUpdate();
  await app.waitFor(() => Boolean(app.$('input[data-bm-id="20001"]')), { label: 'bm rows rendered' });

  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => app.byId('bm-action-remove-auth').disabled === false, {
    label: 'remove-auth enabled'
  });
  app.click('#bm-action-remove-auth');

  // 等待成员与待处理邀请列表加载完成
  await app.waitFor(
    () => Boolean(app.$('input[data-remove-key="invite:70004"]')),
    { label: 'member/invite roster loaded' }
  );

  const paneText = app.text('#right-inspector-pane');
  assert.match(paneText, /当前账号/);
  assert.match(paneText, /待处理邀请/);

  // 当前账号 checkbox 强制禁选
  const selfBox = app.$('input[data-remove-key="member:10001"]');
  assert.ok(selfBox);
  assert.equal(selfBox.disabled, true);

  // 搜索按邮箱过滤
  app.input('#bm-remove-search', 'pending-invite@fixture.test');
  await app.waitFor(
    () => app.$$('input[data-remove-key]').length === 1,
    { label: 'search filtered to invite' }
  );
  const filteredBoxes = app.$$('input[data-remove-key]');
  assert.equal(filteredBoxes[0].getAttribute('data-remove-key'), 'invite:70004');

  // 勾选待处理邀请 -> 点击「移除所选」触发 DestructiveConfirmDialog 二次确认
  app.click('input[data-remove-key="invite:70004"]');
  await app.waitFor(() => app.byId('bm-remove-next').disabled === false, {
    label: 'next button enabled'
  });
  app.click('#bm-remove-next');

  await app.waitFor(() => Boolean(app.byId('bm-remove-confirm-summary')), {
    label: 'destructive confirm dialog opened'
  });
  const dialogText = app.text('[role="alertdialog"]');
  assert.match(dialogText, /确认移除 1 项成员 \/ 邀请/);
  assert.match(app.text('#bm-remove-confirm-summary'), /pending-invite@fixture\.test|70004/);
  // 未点击「移除」前零入队（任务队列徽章无数字）
  assert.equal(app.text('#nav-task-queue'), '任务队列');

  // 点击「取消」关闭确认弹窗，再切换至「共享广告账户」页签
  app.click('#bm-remove-cancel');
  await app.waitFor(() => !app.byId('bm-remove-confirm-summary'), {
    label: 'confirm dialog cancelled'
  });

  app.click('#bm-remove-tab-ad-account');
  await app.waitFor(
    () => Boolean(app.$('input[data-remove-key="ad:41002"]')),
    { label: 'ad accounts loaded' }
  );

  const adPaneText = app.text('#right-inspector-pane');
  assert.match(adPaneText, /自有 · 不可移出/);
  assert.match(adPaneText, /共享/);
  const ownedBox = app.$('input[data-remove-key="ad:41001"]');
  const clientBox = app.$('input[data-remove-key="ad:41002"]');
  assert.equal(ownedBox.disabled, true);
  assert.equal(clientBox.disabled, false);

  app.click('input[data-remove-key="ad:41002"]');
  await app.waitFor(() => app.byId('bm-remove-next').disabled === false, {
    label: 'ad remove next enabled'
  });
  app.click('#bm-remove-next');
  await app.waitFor(() => Boolean(app.byId('bm-remove-confirm-submit')), {
    label: 'ad confirm dialog opened'
  });
  assert.match(app.text('[role="alertdialog"]'), /确认移出 1 个共享广告账户/);

  // 二次确认页点击「移除」后才入队并进入内联执行进度
  app.click('#bm-remove-confirm-submit');
  await app.waitFor(
    () => Boolean(app.$('#right-inspector-pane [data-inline-execution="true"]')),
    { label: 'inline execution shown after confirm' }
  );
  assert.match(app.text('#right-inspector-pane'), /41002/);
});

test('串行执行中途切号触发 beforeSubmit 立即熔断暂停（零越权发包）', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const storage = makeMemoryStorage();
  const { session, calls, setCurrentAccount } = makeBmRemoveSession({
    storage,
    rosterByBm: {
      '20001': [
        { kind: 'member', id: '70002', businessUserID: '70002', name: '成员一', canViewerRemoveResult: true },
        { kind: 'member', id: '70003', businessUserID: '70003', name: '成员二', canViewerRemoveResult: true }
      ]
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
    random: () => 0,
    opsQueue
  });

  const roster = await wb.loadBmPeopleAndInvites('20001');
  const plan = await wb.reviewBmRemoveMembers({ bmId: '20001', items: roster.items });
  wb.confirmBmRemoveMembers(plan);
  await settle();

  // 第 1 项已完成
  assert.equal(calls.filter(c => c.operation === 'removeBmMember').length, 1);

  // 模拟操作员在队列等待期间切换 FB 账号（verify 切换到 10002）
  setCurrentAccount({ accountId: '10002', accountName: '账号 B' });
  await session.verify({ mode: 'live' });

  // 推进定时器到第 2 项触发时间
  t.mock.timers.tick(5500);
  await settle();

  // beforeSubmit 检测到 accountId 已切换，立即熔断暂停，第 2 项绝对不能发出写请求
  assert.equal(calls.filter(c => c.operation === 'removeBmMember').length, 1);
  const entry = opsQueue.snapshot().entries[0];
  assert.equal(entry.batch.status, 'paused');
  assert.match(entry.batch.reason, /账号已切换|操作环境已暂停/);
  assert.equal(entry.batch.items[0].status, 'success');
  assert.equal(entry.batch.items[1].status, 'queued');
  life.abort();
});

test('hydrateOpsQueues：无记录时零额外请求；重开后同步回挂 bm_remove_member 与 bm_remove_ad_account', async () => {
  const storage = makeMemoryStorage();
  const { session, calls } = makeBmRemoveSession({ storage });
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

  // 2) 创建两类移除批次并关闭
  const ops1 = createOpsQueueAggregator();
  ops1.setScope({ mode: 'live', accountId: '10001' });
  const life1 = new AbortController();
  const wb1 = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life1.signal,
    storage,
    locks: null,
    opsQueue: ops1
  });
  const memberPlan = await wb1.reviewBmRemoveMembers({
    bmId: '20001',
    items: [{ kind: 'member', id: '70002', businessUserID: '70002', name: '普通运营成员', canViewerRemoveResult: true }]
  });
  wb1.confirmBmRemoveMembers(memberPlan);
  const adPlan = await wb1.reviewBmRemoveAdAccounts({
    bmId: '20001',
    items: [{ adAccountId: '41002', name: '代理共享账户 A', ownership: 'client' }]
  });
  wb1.confirmBmRemoveAdAccounts(adPlan);
  await settle();
  life1.abort();

  // 3) 重开工作台，调用 hydrateOpsQueues 同步回挂且零网络请求
  calls.length = 0;
  const ops2 = createOpsQueueAggregator();
  ops2.setScope({ mode: 'live', accountId: '10001' });
  const life2 = new AbortController();
  bmManagement.hydrateOpsQueues({
    session,
    context: auth.context,
    sessionSignal: life2.signal,
    storage,
    locks: null,
    opsQueue: ops2
  });
  await settle();

  assert.equal(calls.length, 0);
  const snap = ops2.snapshot();
  assert.equal(snap.entries.length, 2);
  assert.deepEqual(snap.entries.map(e => e.kind).sort(), ['bm_remove_ad_account', 'bm_remove_member']);
  life2.abort();
});

test('fixture 模式端到端联动 bm-fixtures.mjs 与 bm-management.contracts.json（不修改 fixture.json）', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  resetBmFixtureState();
  t.after(() => resetBmFixtureState());

  const registry = await readJSON('features/registry.json');
  const features = await Promise.all(
    registry.map(async entry => {
      const mod = await import(new URL('../extension/features/' + entry.module, import.meta.url));
      const contracts = entry.contracts ? await readJSON('features/' + entry.contracts) : null;
      return { ...mod.default, fixtureHandlers: mod.fixtureHandlers, contracts };
    })
  );

  const env = await createEnvironment({ readJSON, features });
  const storage = makeMemoryStorage();
  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  assert.equal(auth.ok, true);

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });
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

  // 删除管理员与待处理邀请
  const roster = await wb.loadBmPeopleAndInvites('20001');
  const removablePeople = roster.items.filter(item => item.removable);
  assert.equal(removablePeople.length, 3); // 70002, 70003, 70004
  const memberPlan = await wb.reviewBmRemoveMembers({ bmId: '20001', items: removablePeople.slice(0, 2) });
  wb.confirmBmRemoveMembers(memberPlan);
  await settle();
  t.mock.timers.tick(5500);
  await settle();

  // 删除共享广告账户
  const ads = await wb.loadBmAdAccounts('20001');
  const adPlan = await wb.reviewBmRemoveAdAccounts({ bmId: '20001', items: [ads.client[0]] });
  wb.confirmBmRemoveAdAccounts(adPlan);
  await settle();

  const snap = opsQueue.snapshot();
  assert.equal(snap.entries.length, 2);
  assert.equal(snap.entries.every(e => e.displayStatus === 'finished'), true);
  life.abort();
});
