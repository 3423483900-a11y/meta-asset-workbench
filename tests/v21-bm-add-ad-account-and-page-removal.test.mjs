import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  BM_ADD_AD_ACCOUNT_MAX_ITEMS,
  createBmAddAdAccountController,
  normalizeAdAccountInput,
  parseAdAccountTargets
} from '../extension/features/bm-add-ad-account.mjs';
import {
  createPageAdminRemovalController,
  validateAdminRemovalTarget,
  validatePartnerBmRemovalTarget
} from '../extension/features/page-admin-removal.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import { clearDiagnostics } from '../extension/session-diagnostics.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(index) { return [...map.keys()][index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); }
  };
}

function makeManualClock(start = 1_700_000_000_000) {
  let nowMs = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => nowMs,
    setTimeout(fn, delay = 0) {
      const id = nextId++;
      timers.set(id, { fn, at: nowMs + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    async advance(ms) {
      nowMs += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= nowMs) {
          timers.delete(id);
          await entry.fn();
        }
      }
    }
  };
}

test.beforeEach(() => {
  clearDiagnostics();
});

test('1. parseAdAccountTargets 兼容纯数字与 act_ 前缀、去重且强制单批上限 <= 15', () => {
  const single = normalizeAdAccountInput('act_41001');
  assert.equal(single.ok, true);
  assert.equal(single.adAccountId, '41001');

  const parsed = parseAdAccountTargets('act_41001\n41002, ACT_41001\nbad_id');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.items.map(i => i.adAccountId), ['41001', '41002']);
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.invalid.length, 1);

  const tooMany = Array.from({ length: BM_ADD_AD_ACCOUNT_MAX_ITEMS + 1 }, (_, i) => `410${i}`).join('\n');
  const overflow = parseAdAccountTargets(tooMany);
  assert.equal(overflow.ok, false);
  assert.equal(overflow.code, 'MAX_ITEMS_EXCEEDED');
});

test('2. bm-session-transport 委托 bm-ad-account-write-transport：申请访问权限三档角色外置映射与认领归属权', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const captured = [];
  const transport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getRevision: () => 1,
      invalidate() {},
      getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
      getWebSession: async () => ({
        ok: true,
        data: {
          userId: '10001',
          fbDtsg: 'dtsg_test',
          fb_dtsg: 'dtsg_test',
          lsd: 'lsd_test',
          eaab: 'EAAB_TEST',
          eaai: 'EAAI_TEST'
        }
      })
    },
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      const bodyStr = String(init.body || '');
      captured.push({ url: u.href, method: init.method, body: bodyStr });
      if (u.pathname === '/api/graphql/') {
        const params = new URLSearchParams(bodyStr);
        const vars = JSON.parse(params.get('variables') || '{}');
        captured[captured.length - 1].vars = vars;
        return Response.json({
          data: {
            business_settings_request_ad_account_access: {
              success: true,
              request_status: 'PENDING'
            }
          }
        });
      }
      if (u.pathname === '/v16.0/20001/owned_ad_accounts') {
        return Response.json({ success: true, ad_account_id: 'act_41002' });
      }
      throw new Error('Unexpected URL: ' + u.href);
    }
  });

  const ctx = { mode: 'live', accountId: '10001', bmId: '20001' };

  const reqAdvertise = await transport({
    operation: 'requestBmAdAccountAccess',
    contract: contracts.writes.requestBmAdAccountAccess,
    context: ctx,
    input: { bmId: '20001', adAccountId: 'act_41001', accessLevel: 'advertise' }
  });
  assert.equal(reqAdvertise.ok, true);
  assert.equal(reqAdvertise.data.accessLevel, 'advertise');
  assert.deepEqual(
    captured[0].vars.input.permitted_roles,
    contracts.writes.requestBmAdAccountAccess.constants.roleMap.advertise
  );
  assert.equal(captured[0].vars.input.ad_account_id, '41001');

  const claimRes = await transport({
    operation: 'claimBmAdAccount',
    contract: contracts.writes.claimBmAdAccount,
    context: ctx,
    input: { bmId: '20001', adAccountId: '41002' }
  });
  assert.equal(claimRes.ok, true);
  assert.equal(claimRes.data.ownership, 'owned');
  assert.equal(claimRes.data.outcome, 'claimed');
});

test('3. bm-add-ad-account 控制器：申请访问权限与获取归属权串行提交并调用 listBmAdAccounts 写后回查', async () => {
  const storage = makeMemoryStorage();
  const clock = makeManualClock();
  const life = new AbortController();
  const existing = [];
  const execCalls = [];
  const contracts = await readJSON('config/session-contracts.json');

  const mockAdapter = {
    availability: op => ({
      ok: Boolean(contracts.reads[op] || contracts.writes[op]),
      data: contracts.reads[op] || contracts.writes[op]
    }),
    async execute(op, input) {
      execCalls.push({ op, input });
      if (op === 'listBmAdAccounts') {
        return { ok: true, data: { bmId: '20001', items: [...existing], complete: true } };
      }
      if (op === 'requestBmAdAccountAccess') {
        existing.push({ adAccountId: input.adAccountId, name: '新共享账户', ownership: 'client' });
        return { ok: true, data: { bmId: '20001', adAccountId: input.adAccountId, acknowledged: true } };
      }
      if (op === 'claimBmAdAccount') {
        existing.push({ adAccountId: input.adAccountId, name: '新自有账户', ownership: 'owned' });
        return { ok: true, data: { bmId: '20001', adAccountId: input.adAccountId, ownership: 'owned', acknowledged: true } };
      }
      throw new Error('Unexpected op: ' + op);
    }
  };

  const controller = createBmAddAdAccountController({
    resolveSingleAddAssetBm: bmId => ({ ok: true, business: { id: bmId, name: '星河工作室' } }),
    resolveBmScope: bmId => ({
      ok: true,
      adapter: mockAdapter,
      context: { mode: 'live', accountId: '10001', bmId, bmName: '星河工作室' }
    }),
    checkActiveIdentityAndPlatform: () => ({ ok: true }),
    session: { contextForBm: () => ({ accountId: '10001', bmId: '20001' }) },
    storage,
    locks: null,
    clock,
    random: () => 0.5,
    sessionSignal: life.signal
  });

  const plan = await controller.review({
    bmId: '20001',
    mode: 'claim',
    rawInput: 'act_41009'
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.canConfirm, true);
  assert.match(plan.irreversibleWarning, /不可逆/);

  const submitted = controller.confirm(plan);
  assert.equal(submitted.sendCount, 1);

  const q = controller.getQueue('20001');
  await q.ready;
  await clock.advance(0);
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
  await clock.advance(100);
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }

  const snap = q.snapshot();
  assert.equal(snap.batches[0].items[0].status, 'success');
  assert.equal(execCalls.some(c => c.op === 'claimBmAdAccount'), true);
  assert.equal(execCalls.filter(c => c.op === 'listBmAdAccounts').length >= 2, true);
  life.abort();
});

test('4. page-admin-removal 强制保护：禁止移除当前登录 FB 账号自身，禁止误把归属 BM 当合作 BM 移除', async () => {
  const selfCheck = validateAdminRemovalTarget({
    accountId: '10001',
    admin: { id: '10001', userId: '10001', name: '本人' }
  });
  assert.equal(selfCheck.ok, false);
  assert.equal(selfCheck.code, 'SELF_REMOVAL_BLOCKED');

  const ownerCheck = validatePartnerBmRemovalTarget({
    partnerBm: { id: '20001', name: '星河工作室' },
    owningBusiness: { id: '20001', name: '星河工作室' }
  });
  assert.equal(ownerCheck.ok, false);
  assert.equal(ownerCheck.code, 'OWNER_BM_REMOVAL_BLOCKED');

  let executeCount = 0;
  const controller = createPageAdminRemovalController({
    getScope: () => ({
      ok: true,
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      adapter: {
        availability: () => ({ ok: true }),
        execute: async () => {
          executeCount += 1;
          return { ok: true, data: { removed: true } };
        }
      }
    }),
    ensurePageProfileContext: async () => ({ ok: true }),
    reauthWithPassword: async () => ({ ok: true }),
    sessionSignal: new AbortController().signal
  });

  const blockedSelf = await controller.removePersonalAdmin({
    pageInternalId: '31002',
    profileId: '61500001002',
    admin: { id: '10001', userId: '10001', name: '当前登录号' },
    password: 'pw'
  });
  assert.equal(blockedSelf.ok, false);
  assert.equal(blockedSelf.code, 'SELF_REMOVAL_BLOCKED');

  const blockedOwner = await controller.removePartnerBm({
    pageInternalId: '31002',
    profileId: '61500001002',
    partnerBm: { id: '20001', name: '归属 BM' },
    owningBusiness: { id: '20001', name: '归属 BM' },
    password: 'pw'
  });
  assert.equal(blockedOwner.ok, false);
  assert.equal(blockedOwner.code, 'OWNER_BM_REMOVAL_BLOCKED');
  assert.equal(executeCount, 0);
});

test('5. page-session-transport 委托 page-admin-removal-transport 执行个人管理员移除与合作 BM 移除', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const sentMutations = [];
  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getRevision: () => 1,
      invalidate() {},
      getWebSession: async () => ({
        ok: true,
        data: { userId: '10001', fbDtsg: 'dtsg_test', fb_dtsg: 'dtsg_test', lsd: 'lsd_test', eaai: 'EAAI_TEST' }
      })
    },
    fetchImpl: async (url, init = {}) => {
      const params = new URLSearchParams(String(init.body || ''));
      const friendlyName = params.get('fb_api_req_friendly_name');
      sentMutations.push({ friendlyName, vars: JSON.parse(params.get('variables') || '{}') });
      if (friendlyName === 'ProfilePlusRemoveCoreAppAdminMutation') {
        return Response.json({ data: { core_app_admin_remove: { is_admin_removed: true } } });
      }
      if (friendlyName === 'ProfilePlusRemoveAgencyMutation') {
        return Response.json({ data: { profile_plus_remove_agency: { is_agency_removed: true } } });
      }
      throw new Error('Unexpected friendlyName: ' + friendlyName);
    }
  });

  const ctx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };
  const adminRes = await transport({
    operation: 'removePagePersonalAdmin',
    contract: contracts.writes.removePagePersonalAdmin,
    context: ctx,
    input: { profileId: '61500001002', adminUserId: '10099' }
  });
  assert.equal(adminRes.ok, true);
  assert.equal(adminRes.data.removed, true);

  const partnerRes = await transport({
    operation: 'removePagePartnerBm',
    contract: contracts.writes.removePagePartnerBm,
    context: ctx,
    input: { profileId: '61500001002', partnerBmId: '20003', ownerBmId: '20001' }
  });
  assert.equal(partnerRes.ok, true);
  assert.equal(partnerRes.data.removed, true);

  assert.deepEqual(
    sentMutations.map(m => m.friendlyName),
    ['ProfilePlusRemoveCoreAppAdminMutation', 'ProfilePlusRemoveAgencyMutation']
  );
});
