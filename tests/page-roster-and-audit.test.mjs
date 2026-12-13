import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { createEnvironment } from '../extension/environment.mjs';
import { resetPageFixtureState } from '../extension/features/page-fixtures.mjs';
import pageManagement, { fixtureHandlers as pageFixtureHandlers } from '../extension/features/page-management.mjs';
import {
  PAGE_AUDIT_LOG_KEY_PREFIX,
  createPageAuditLogStore,
  createPageWorkbench
} from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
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
    }
  };
}

async function makeFixtureEnvAndSession({
  storage,
  overrideRoster = null,
  overrideCancel = null
} = {}) {
  const contracts = await readJSON('features/page-management.contracts.json');
  const calls = [];
  const handlers = {
    ...pageFixtureHandlers,
    readPageAdminPermissions(input, context) {
      calls.push({ operation: 'readPageAdminPermissions', input: structuredClone(input), context: { ...context } });
      if (overrideRoster) return overrideRoster(input, context);
      return pageFixtureHandlers.readPageAdminPermissions(input, context);
    },
    cancelPageAdminInvite(input, context) {
      calls.push({ operation: 'cancelPageAdminInvite', input: structuredClone(input), context: { ...context } });
      if (overrideCancel) return overrideCancel(input, context);
      return pageFixtureHandlers.cancelPageAdminInvite(input, context);
    }
  };

  const env = await createEnvironment({
    readJSON,
    features: [{ ...pageManagement, fixtureHandlers: handlers, contracts }]
  });

  const fixtureAdapter = env.adapterFor('fixture');
  const session = new WorkbenchSession(
    () => ({
      availability: op => fixtureAdapter.availability(op),
      async execute(operation, input, context, opts) {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '测试账号 A',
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
        return fixtureAdapter.execute(operation, input, context, opts);
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'fixture', role: 'A', scenario: 'verified' });
  calls.length = 0;
  return { session, calls };
}

test('loadPageAdminRoster 按需读取四段名册、双轨 ID 独立保留与分页未完整显式告警', async () => {
  resetPageFixtureState();
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const { session, calls } = await makeFixtureEnvAndSession({ storage });

  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null
  });
  await model.updatePages({ scope: 'all' });
  assert.equal(calls.length, 0);

  // 1. 个人主页 31001：四段完整 + 双轨 ID 独立
  const r1 = await model.loadPageAdminRoster('31001');
  assert.equal(r1.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(r1.pageInternalId, '31001');
  assert.equal(r1.delegatePageId, '31001');
  assert.equal(r1.profileId, '61500001001');
  assert.equal(r1.profile_business_id, '61500001001');
  assert.equal(r1.admins.length, 2);
  assert.equal(r1.pendingInvites.length, 2);
  assert.equal(r1.pendingInvites[0].cancellable, true);
  assert.equal(r1.pendingInvites[1].cancellable, false);
  assert.match(r1.pendingInvites[1].cannotCancelReason, /profile_admin_invite_id|取消邀请标识/);
  assert.equal(r1.partnerBms.length, 0);
  assert.equal(r1.owningBusiness, null);
  assert.equal(r1.complete, true);
  assert.equal(r1.warning, null);

  // 2. BM 主页 31002：包含归属 BM 与合作 BM
  const r2 = await model.loadPageAdminRoster('31002');
  assert.equal(r2.ok, true);
  assert.equal(r2.owningBusiness?.id, '20001');
  assert.equal(r2.partnerBms.length, 1);
  assert.equal(r2.partnerBms[0].id, '20003');
  assert.equal(r2.complete, true);

  // 3. 分页未完整样本 31003：必须显式返回 warning，不得当作全量
  const r3 = await model.loadPageAdminRoster('31003');
  assert.equal(r3.ok, true);
  assert.equal(r3.complete, false);
  assert.ok(r3.warning);
  assert.match(r3.warning, /分页未完整/);

  // 4. 双轨 ID 错配时 fail-closed 阻断
  const mismatchEnv = await makeFixtureEnvAndSession({
    storage: makeMemoryStorage(),
    overrideRoster: () => ({
      pageInternalId: '31001',
      profileId: '61599999999',
      admins: [],
      pendingInvites: [],
      partnerBms: [],
      owningBusiness: null,
      complete: true
    })
  });
  const mismatchModel = createPageWorkbench({
    session: mismatchEnv.session,
    context: mismatchEnv.session.context,
    storage: makeMemoryStorage(),
    storageArea,
    locks: null
  });
  await mismatchModel.updatePages({ scope: 'all' });
  const mismatchRes = await mismatchModel.loadPageAdminRoster('31001');
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, 'READ_FAILED');

  resetPageFixtureState();
});

test('cancelPendingPageInvite 缺失邀请主键 fail-closed、支持 profile_admin_invite_id 撤销后写入纯本地流水并刷新名册', async () => {
  resetPageFixtureState();
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const { session, calls } = await makeFixtureEnvAndSession({ storage });

  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null,
    clock: { now: () => 1_700_000_001_000, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  });
  await model.updatePages({ scope: 'all' });

  // 1. 缺失 inviteId / profile_admin_invite_id / id，仅有 inviteeId / admin_or_invitee_id 时必须 fail-closed
  const missingIdRes = await model.cancelPendingPageInvite({
    pageInternalId: '31001',
    profileId: '61500001001',
    pageName: '星河个人严选主页',
    invite: {
      inviteId: null,
      inviteeId: '88012',
      admin_or_invitee_id: '88012',
      inviteeName: '无取消标识受权人',
      cancellable: true
    }
  });
  assert.equal(missingIdRes.ok, false);
  assert.equal(missingIdRes.code, 'INVITE_NOT_CANCELLABLE');
  assert.equal(calls.filter(c => c.operation === 'cancelPageAdminInvite').length, 0);
  assert.equal(model.listAuditLogs().length, 0);

  // 1b. 合法 profile_admin_invite_id + admin_profile 可正常撤销
  const profileInviteCancelRes = await model.cancelPendingPageInvite({
    pageInternalId: '31001',
    profileId: '61500001001',
    pageName: '星河个人严选主页',
    invite: {
      profile_admin_invite_id: '91088',
      admin_profile: { id: '88088', name: 'Profile Invite User' },
      permissions: ['FULL_CONTROL'],
      cancellable: true
    }
  });
  assert.equal(profileInviteCancelRes.ok, true);
  assert.equal(profileInviteCancelRes.cancelled, true);
  assert.equal(profileInviteCancelRes.inviteId, '91088');
  assert.equal(calls.filter(c => c.operation === 'cancelPageAdminInvite').length, 1);
  assert.equal(model.listAuditLogs()[0].targetSummary, 'Profile Invite User (88088)');

  // 2. cancellable === false 同样 fail-closed
  const blockedRes = await model.cancelPendingPageInvite({
    pageInternalId: '31001',
    profileId: '61500001001',
    invite: { inviteId: '91002', cancellable: false }
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.code, 'INVITE_NOT_CANCELLABLE');
  assert.equal(calls.filter(c => c.operation === 'cancelPageAdminInvite').length, 1);

  // 3. 合法邀请 91001 撤销成功，写流水并刷新名册
  const rosterBefore = await model.loadPageAdminRoster('31001');
  const validInvite = rosterBefore.pendingInvites.find(i => i.inviteId === '91001');
  assert.ok(validInvite);

  const cancelRes = await model.cancelPendingPageInvite({
    pageInternalId: '31001',
    profileId: '61500001001',
    pageName: '星河个人严选主页',
    invite: validInvite
  });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.inviteId, '91001');
  assert.equal(cancelRes.roster.pendingInvites.some(i => i.inviteId === '91001'), false);
  assert.equal(cancelRes.roster.pendingInvites.some(i => i.inviteeId === '88012'), true);

  const logs = model.listAuditLogs();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].action, 'cancel_page_invite');
  assert.equal(logs[0].status, 'cancelled');
  assert.equal(logs[0].pageInternalId, '31001');
  assert.equal(logs[0].profileId, '61500001001');

  // 4. 回执不明确时 fail-closed 为 RESULT_UNKNOWN
  const unknownEnv = await makeFixtureEnvAndSession({
    storage: makeMemoryStorage(),
    overrideCancel: input => ({ inviteId: input.inviteId, cancelled: null })
  });
  const unknownModel = createPageWorkbench({
    session: unknownEnv.session,
    context: unknownEnv.session.context,
    storage: makeMemoryStorage(),
    storageArea,
    locks: null
  });
  const unknownRes = await unknownModel.cancelPendingPageInvite({
    pageInternalId: '31001',
    profileId: '61500001001',
    invite: { inviteId: '91001', inviteeId: '88011', inviteeName: '待接受受权人', cancellable: true }
  });
  assert.equal(unknownRes.ok, false);
  assert.equal(unknownRes.code, 'RESULT_UNKNOWN');
  assert.equal(unknownModel.listAuditLogs()[0].status, 'unknown');

  resetPageFixtureState();
});

test('纯本地权限变更流水严格按 mode + accountId 隔离、支持多维筛选、清空及零凭证脱敏', () => {
  const storage = makeMemoryStorage();
  const s1 = createPageAuditLogStore({ storage, mode: 'fixture', accountId: '10001', clock: { now: () => 1000 } });
  const s2 = createPageAuditLogStore({ storage, mode: 'live', accountId: '10001', clock: { now: () => 2000 } });
  const s3 = createPageAuditLogStore({ storage, mode: 'fixture', accountId: '10002', clock: { now: () => 3000 } });

  assert.equal(s1.key, `${PAGE_AUDIT_LOG_KEY_PREFIX}fixture.10001`);
  assert.equal(s2.key, `${PAGE_AUDIT_LOG_KEY_PREFIX}live.10001`);
  assert.equal(s3.key, `${PAGE_AUDIT_LOG_KEY_PREFIX}fixture.10002`);

  s1.append(
    {
      action: 'page_auth',
      pageInternalId: '31001',
      profileId: '61500001001',
      pageName: '星河个人严选主页',
      targetSummary: 'Alice (88001)',
      status: 'invited',
      statusLabel: '已邀请，待接受',
      reason: 'Bearer SecretTokenValue999 password=MyPlainPassword88',
      password: 'should-be-dropped',
      cookie: 'should-be-dropped'
    },
    { sensitiveSecrets: ['MyPlainPassword88', 'SecretTokenValue999'] }
  );
  s1.append({
    action: 'cancel_page_invite',
    pageInternalId: '31002',
    profileId: '61500001002',
    pageName: '星河品牌官方主页',
    targetSummary: 'Bob (88002)',
    status: 'cancelled',
    statusLabel: '已撤销',
    reason: '已撤销邀请'
  });
  s2.append({ action: 'page_auth', pageInternalId: '31001', pageName: 'Live 主页', status: 'invited' });
  s3.append({ action: 'page_auth', pageInternalId: '32001', pageName: '账号2 主页', status: 'invited' });

  assert.equal(s1.list().length, 2);
  assert.equal(s2.list().length, 1);
  assert.equal(s3.list().length, 1);

  assert.equal(s1.list({ action: 'cancel_page_invite' }).length, 1);
  assert.equal(s1.list({ status: 'invited', action: 'page_auth' }).length, 1);
  assert.equal(s1.list({ query: '61500001002' }).length, 1);

  const rawDumped = storage.getItem(s1.key);
  assert.equal(rawDumped.includes('MyPlainPassword88'), false);
  assert.equal(rawDumped.includes('SecretTokenValue999'), false);
  assert.equal(rawDumped.includes('should-be-dropped'), false);

  s1.clear();
  assert.equal(s1.list().length, 0);
  assert.equal(s2.list().length, 1);
  assert.equal(s3.list().length, 1);
});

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

test('授权抽屉「管理员列表」页签支持多主页下拉切换、双轨 ID、状态徽章、分页告警与二次确认撤销', async t => {
  resetPageFixtureState();
  const app = await mountPageApp(t);

  await app.openPagesAndUpdate();

  // 勾选 31001、31002、31003 并打开右侧授权分栏
  app.click('input[data-page-id="31001"]');
  app.click('input[data-page-id="31002"]');
  app.click('input[data-page-id="31003"]');
  await app.waitFor(() => app.byId('page-action-auth') && !app.byId('page-action-auth').disabled, {
    label: 'page-action-auth enabled'
  });
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-auth-tab-roster')), {
    label: 'page inspector tabs mounted'
  });

  // 未进入管理员列表页签前未挂载名册节点
  assert.equal(app.byId('page-roster-section-admins'), null);

  // 切入「管理员列表」页签按需读取首颗主页 31001
  app.click('#page-auth-tab-roster');
  await app.waitFor(() => Boolean(app.byId('page-roster-section-admins')), {
    label: 'roster loaded for 31001'
  });
  assert.ok(app.text('#page-roster-internal-id').includes('31001'));
  assert.ok(app.text('#page-roster-profile-id').includes('61500001001'));
  assert.equal(app.byId('page-roster-incomplete-warning'), null);

  // 个人管理员按钮状态（当前账号禁用 / 可移除管理员）与待处理邀请（可撤销与不可撤销）
  const adminsSection = app.byId('page-roster-section-admins');
  const disabledAdminBtns = Array.from(adminsSection.querySelectorAll('button[data-action="remove-personal-admin-disabled"]'));
  assert.ok(disabledAdminBtns.some(btn => btn.disabled && btn.textContent.includes('当前账号')));
  const removableAdminBtns = Array.from(adminsSection.querySelectorAll('button[data-action="remove-personal-admin"]'));
  assert.ok(removableAdminBtns.some(btn => btn.getAttribute('data-admin-id') === '88010' && !btn.disabled));

  const invitesSection = app.byId('page-roster-section-invites');
  const disabledInviteBtn = invitesSection.querySelector('button[data-action="cancel-invite-disabled"]');
  assert.ok(disabledInviteBtn);
  assert.equal(disabledInviteBtn.disabled, true);
  assert.ok(disabledInviteBtn.textContent.includes('不可撤销'));

  // 点击「撤销」仅弹出二次确认，取消时不撤销
  app.click('button[data-invite-id="91001"]');
  await app.waitFor(() => Boolean(app.byId('page-roster-cancel-confirm')), {
    label: 'cancel confirm dialog opened'
  });
  app.click('#page-roster-cancel-abort');
  await app.waitFor(() => !app.byId('page-roster-cancel-confirm'), {
    label: 'cancel confirm dialog aborted'
  });
  assert.ok(app.$('button[data-invite-id="91001"]'));

  // 再次点击并确认撤销 -> 撤销 91001、刷新名册并写入本地审计流水
  app.click('button[data-invite-id="91001"]');
  await app.waitFor(() => Boolean(app.byId('page-roster-cancel-confirm-btn')), {
    label: 'cancel confirm button visible'
  });
  app.click('#page-roster-cancel-confirm-btn');
  await app.waitFor(() => !app.$('button[data-invite-id="91001"]'), {
    label: 'invite 91001 removed from roster'
  });
  assert.ok(app.$('button[data-action="cancel-invite-disabled"][data-invitee-id="88012"]'));

  const auditRaw = app.window.localStorage.getItem(`${PAGE_AUDIT_LOG_KEY_PREFIX}fixture.10001`);
  assert.ok(auditRaw);
  const auditLogs = JSON.parse(auditRaw);
  assert.equal(auditLogs.length, 1);
  assert.equal(auditLogs[0].action, 'cancel_page_invite');
  assert.equal(auditLogs[0].status, 'cancelled');

  // 通过下拉选择器切换到 31002（展示合作 BM 与归属 BM）
  app.input('#page-roster-page-select', '31002');
  await app.waitFor(
    () =>
      app.text('#page-roster-section-partners').includes('晨光数字营销') &&
      app.text('#page-roster-section-owner').includes('星河工作室'),
    { label: 'roster switched to 31002' }
  );

  // 切换到 31003（分页未完整告警）并手动刷新
  app.input('#page-roster-page-select', '31003');
  await app.waitFor(() => Boolean(app.byId('page-roster-incomplete-warning')), {
    label: 'incomplete warning shown for 31003'
  });
  assert.match(app.text('#page-roster-incomplete-warning'), /分页未完整/);

  app.click('#page-roster-refresh');
  await app.waitFor(
    () => app.byId('page-roster-refresh') && !app.byId('page-roster-refresh').disabled && Boolean(app.byId('page-roster-incomplete-warning')),
    { label: 'roster refreshed for 31003' }
  );
});

test('授权抽屉「权限变更记录」页签已废除且底层流水严格按作用域隔离', async t => {
  resetPageFixtureState();
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryChromeStorageArea();
  const { session } = await makeFixtureEnvAndSession({ storage });

  // 预先写入当前作用域两条与跨作用域一条记录
  const scopeStore = createPageAuditLogStore({
    storage,
    mode: 'fixture',
    accountId: '10001',
    clock: { now: () => 1_700_000_100_000 }
  });
  scopeStore.append({
    action: 'page_auth',
    pageInternalId: '31001',
    profileId: '61500001001',
    pageName: '星河个人严选主页',
    targetSummary: 'Alice Ops (88001)',
    status: 'invited',
    statusLabel: '已邀请，待接受',
    reason: '已邀请，待接受'
  });
  scopeStore.append({
    action: 'cancel_page_invite',
    pageInternalId: '31002',
    profileId: '61500001002',
    pageName: '星河品牌官方主页',
    targetSummary: 'Bob Media (88002)',
    status: 'cancelled',
    statusLabel: '已撤销',
    reason: '撤销待处理邀请'
  });

  const otherStore = createPageAuditLogStore({
    storage,
    mode: 'live',
    accountId: '10001',
    clock: { now: () => 1_700_000_200_000 }
  });
  otherStore.append({
    action: 'page_auth',
    pageInternalId: '39999',
    pageName: 'Live 隔离主页',
    targetSummary: 'Live Target',
    status: 'invited',
    statusLabel: '已邀请，待接受'
  });

  const app = await mountPageApp(t);

  await app.openPagesAndUpdate();
  app.click('input[data-page-id="31001"]');
  await app.waitFor(() => app.byId('page-action-auth') && !app.byId('page-action-auth').disabled, {
    label: 'page-action-auth enabled'
  });
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-auth-tab-bulk')), {
    label: 'page inspector opened'
  });
  assert.equal(app.byId('page-auth-tab-audit'), null, 'V2.1 废除主页窄抽屉独立审计表');

  // 底层 listAuditLogs / clearAuditLogs 接口仍严格按 mode + accountId 作用域隔离
  const model = createPageWorkbench({
    session,
    context: session.context,
    storage,
    storageArea,
    locks: null
  });
  const logs = model.listAuditLogs();
  assert.equal(logs.length, 2);
  assert.ok(logs.some(item => item.pageName === '星河个人严选主页'));
  assert.ok(logs.some(item => item.pageName === '星河品牌官方主页'));
  assert.equal(logs.some(item => item.pageName === 'Live 隔离主页'), false);
  assert.equal(model.listAuditLogs({ query: 'Alice' }).length, 1);
  assert.equal(model.listAuditLogs({ status: 'cancelled' }).length, 1);
  assert.equal(model.clearAuditLogs(), true);
  assert.equal(model.listAuditLogs().length, 0);
  assert.equal(otherStore.list().length, 1);
});
