import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createBmWorkbench } from '../extension/features/bm-workbench.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import { createTwoStepChallengeVault } from '../extension/transports/two-step-verification.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';

const readJSON = rel => readFile(new URL('../extension/' + rel, import.meta.url), 'utf8').then(JSON.parse);
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

function makeMemoryStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key: idx => [...data.keys()][idx] ?? null,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  };
}

function makeFakeClock() {
  let now = 1_700_000_000_000;
  return {
    now: () => now,
    setTimeout: fn => setTimeout(fn, 0),
    clearTimeout: id => clearTimeout(id),
    advance: ms => { now += ms; }
  };
}

test('Slice 1: callBizGraphql 与 callWwwGraphql 在 2136001 且业务载荷为 {} / null / {key:null} 时稳定标记 serverConfirmedNotApplied: true', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const vault = createTwoStepChallengeVault();

  const makePayload = dataField => ({
    ...(dataField !== undefined ? { data: dataField } : {}),
    errors: [
      {
        code: 2136001,
        error_data: {
          encrypted_context: 'ENC_CTX_SLICE_1',
          sensitive_action: 'TEST_ACTION'
        }
      }
    ]
  });

  // 1) BM GraphQL with data: {} -> serverConfirmedNotApplied MUST be true
  const bmTransportEmptyObj = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getWebSession: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD', eaai: 'EAAI' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getSessionRevision: () => 1
    },
    challengeVault: vault,
    fetchImpl: async () => Response.json(makePayload({}))
  });

  const bmEmptyRes = await bmTransportEmptyObj({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'member@example.com', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(bmEmptyRes.ok, false);
  assert.equal(bmEmptyRes.code, 'SECURITY_CHALLENGE');
  assert.equal(bmEmptyRes.challenge?.serverConfirmedNotApplied, true, 'BM data: {} should confirm not applied');

  // 2) Page GraphQL with data: {} -> serverConfirmedNotApplied MUST be true
  const pageTransportEmptyObj = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getWebSession: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD', eaai: 'EAAI' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getSessionRevision: () => 1
    },
    challengeVault: vault,
    fetchImpl: async () => Response.json(makePayload({}))
  });

  const pageEmptyRes = await pageTransportEmptyObj({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '615000001', pageInternalId: '100000001', targetUserId: '90001' },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.writes.invitePagePersonalAdmin
  });
  assert.equal(pageEmptyRes.ok, false);
  assert.equal(pageEmptyRes.code, 'SECURITY_CHALLENGE');
  assert.equal(pageEmptyRes.challenge?.serverConfirmedNotApplied, true, 'Page data: {} should confirm not applied');

  // 3) Non-empty payload -> serverConfirmedNotApplied MUST stay false (fail-closed)
  const bmTransportNonEmpty = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getWebSession: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD', eaai: 'EAAI' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getSessionRevision: () => 1
    },
    challengeVault: vault,
    fetchImpl: async () => Response.json(makePayload({ business_invite: { id: '999' } }))
  });

  const bmNonEmptyRes = await bmTransportNonEmpty({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'member@example.com', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(bmNonEmptyRes.ok, false);
  assert.equal(bmNonEmptyRes.code, 'SECURITY_CHALLENGE');
  assert.equal(bmNonEmptyRes.challenge?.serverConfirmedNotApplied, false, 'non-empty data must NOT confirm not applied');
});


test('Slice 2: bm_invite / bm_remove_member / bm_remove_ad_account / bm_connect / bm_add_page(check) 全部接入插件内 2FA 闭环且无硬编码原生链接', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  const openedDrawers = [];
  const challengeOnce = new Set([
    'inviteBmMember',
    'removeBmMember',
    'removeBmAdAccount',
    'acceptBmInvitation',
    'resolveBmPage:readback'
  ]);
  let memberRemoved = false;
  let adAccountRemoved = false;
  let bmInvited = false;
  let bmConnected = false;

  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      execute: async (operation, input) => {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: 'Tester',
              bmId: '20001',
              bmName: 'BM1',
              role: 'A',
              businesses: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'listBusinesses') {
          return {
            ok: true,
            data: {
              items: [
                { id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] },
                ...(bmConnected ? [{ id: '20002', name: 'BM2', permittedRoles: ['EMPLOYEE'] }] : [])
              ],
              complete: true,
              page_info: { has_next_page: false }
            }
          };
        }
        if (operation === 'readSelfBusinessUsers') {
          return { ok: true, data: { byBmId: { '20001': { businessUserId: '70001', email: 'self@example.com' } } } };
        }
        if (operation === 'validateTwoStepCode') {
          return { ok: true, data: { isCodeValid: true } };
        }
        if (operation === 'inviteBmMember') {
          if (challengeOnce.delete('inviteBmMember')) {
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_invite', origin: 'biz', serverConfirmedNotApplied: true }
            };
          }
          bmInvited = true;
          return { ok: true, data: { acknowledged: true, inviteId: '88001' } };
        }
        if (operation === 'listBmPeopleAndInvites') {
          const items = [
            { id: '70001', businessUserId: '70001', kind: 'member', email: 'self@example.com', role: 'ADMIN' },
            ...(bmInvited ? [{ id: '88001', kind: 'invite', email: 'new@example.com', role: 'EMPLOYEE', roleRequestStatus: 'PENDING' }] : []),
            ...(!memberRemoved ? [{ id: '70002', businessUserId: '70002', kind: 'member', email: 'other@example.com', role: 'ADMIN' }] : [])
          ];
          return { ok: true, data: { items, complete: true, page_info: { has_next_page: false } } };
        }
        if (operation === 'removeBmMember') {
          if (challengeOnce.delete('removeBmMember')) {
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_rm_member', origin: 'biz', serverConfirmedNotApplied: true }
            };
          }
          memberRemoved = true;
          return { ok: true, data: { removed: true } };
        }
        if (operation === 'listBmAdAccounts') {
          const items = adAccountRemoved
            ? []
            : [{ adAccountId: '30001', businessId: '30001', name: 'Client Ad 1', ownership: 'client' }];
          return { ok: true, data: { items, complete: true, page_info: { has_next_page: false } } };
        }
        if (operation === 'removeBmAdAccount') {
          if (challengeOnce.delete('removeBmAdAccount')) {
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_rm_ad', origin: 'biz', serverConfirmedNotApplied: true }
            };
          }
          adAccountRemoved = true;
          return { ok: true, data: { removed: true } };
        }
        if (operation === 'readBmInvitation') {
          return {
            ok: true,
            data: {
              identityVerificationMode: 'ssr-viewer-session',
              identityMatched: true,
              viewerId: '10001',
              businessId: '20002',
              status: 'PENDING'
            }
          };
        }
        if (operation === 'acceptBmInvitation') {
          if (challengeOnce.delete('acceptBmInvitation')) {
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_connect', origin: 'biz', serverConfirmedNotApplied: true }
            };
          }
          bmConnected = true;
          return { ok: true, data: { outcome: 'accepted', businessId: '20002', acknowledged: true } };
        }
        if (operation === 'claimBmPage') {
          return { ok: true, data: { outcome: 'claimed' } };
        }
        if (operation === 'resolveBmPage') {
          if (input?.readback && challengeOnce.delete('resolveBmPage:readback')) {
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_page_check', origin: 'biz', serverConfirmedNotApplied: false }
            };
          }
          return {
            ok: true,
            data: {
              dualIdVerified: true,
              profileId: '615100001',
              pageInternalId: '100100001',
              pageName: 'Page 1',
              ownerBusiness: input?.readback ? { id: '20001', name: 'BM1' } : null,
              hasTargetBmAccess: Boolean(input?.readback)
            }
          };
        }
        return { ok: true, data: {} };
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  const wb = createBmWorkbench({
    session,
    storage,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => openedDrawers.push(info)
  });

  await wb.updateBusinesses({ scope: 'all' });
  wb.selectBm('20001', true);

  async function verifyAndFinish(expectedChallengeId, kind) {
    await settle(40);
    const entry = opsQueue.snapshot().entries.find(e => e.kind === kind);
    assert.ok(entry, `entry for ${kind} should exist`);
    assert.equal(entry.batch.status, 'paused', `${kind} should pause on SECURITY_CHALLENGE`);
    assert.equal(entry.activeChallenge?.challengeId, expectedChallengeId, `${kind} should register activeChallenge`);
    assert.equal(
      String(entry.batch.reason || '').includes('https://business.facebook.com'),
      false,
      `${kind} pause reason must not embed hardcoded native URL`
    );
    const opened = openedDrawers.find(d => d.challengeId === expectedChallengeId);
    assert.ok(opened, `${kind} should trigger openVerificationDrawer`);

    // Simulate successful 2FA validation clearing SECURITY_CHALLENGE stop
    const valRes = await opened.adapter.execute('validateTwoStepCode', { challengeId: expectedChallengeId, code: '123456' }, opened.context);
    assert.equal(valRes.ok, true);
    opened.onVerified();
    await settle(40);
    const after = opsQueue.snapshot().entries.find(e => e.batch.id === entry.batch.id);
    assert.equal(after.batch.status, 'finished', `${kind} should resume and finish after verification`);
    assert.equal(after.batch.items[0].status, 'success', `${kind} item should succeed after verification`);
  }

  // 1) bm_invite
  const invitePlan = await wb.reviewBmInvite({ bmIds: ['20001'], role: 'EMPLOYEE', emailsText: 'new@example.com' });
  assert.equal(invitePlan.ok, true, invitePlan.message);
  wb.confirmBmInvite(invitePlan);
  await verifyAndFinish('ch_invite', 'bm_invite');

  // 2) bm_remove_member
  const roster = await wb.loadBmPeopleAndInvites('20001');
  assert.equal(roster.ok, true);
  const targetMember = (roster.items ?? roster.data?.items).find(r => r.id === '70002');
  const rmMemberPlan = await wb.reviewBmRemoveMembers({ bmId: '20001', items: [targetMember] });
  assert.equal(rmMemberPlan.ok, true, rmMemberPlan.message);
  wb.confirmBmRemoveMembers(rmMemberPlan);
  await verifyAndFinish('ch_rm_member', 'bm_remove_member');

  // 3) bm_remove_ad_account
  const adList = await wb.loadBmAdAccounts('20001');
  assert.equal(adList.ok, true);
  const targetAd = (adList.items ?? adList.data?.items).find(r => r.adAccountId === '30001');
  const rmAdPlan = await wb.reviewBmRemoveAdAccounts({ bmId: '20001', items: [targetAd] });
  assert.equal(rmAdPlan.ok, true, rmAdPlan.message);
  wb.confirmBmRemoveAdAccounts(rmAdPlan);
  await verifyAndFinish('ch_rm_ad', 'bm_remove_ad_account');

  // 4) bm_connect
  const connectPlan = await wb.reviewBmConnect('https://business.facebook.com/invitation/?token=inv_test_token_123456');
  assert.equal(connectPlan.ok, true, connectPlan.message);
  await wb.confirmBmConnect(connectPlan);
  await verifyAndFinish('ch_connect', 'bm_connect');

  // 5) bm_add_page (check / readback branch)
  const addPagePlan = await wb.reviewBmAddPages({ bmId: '20001', mode: 'claim', rawInput: '615100001' });
  assert.equal(addPagePlan.ok, true, addPagePlan.message);
  wb.confirmBmAddPages(addPagePlan);
  await verifyAndFinish('ch_page_check', 'bm_add_page');
});


test('Slice 3: bm_add_ad_account(submit/check)、page_auth(check) 与 page-admin-removal 全部接入插件内 2FA 闭环并支持验过重试', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  const openedDrawers = [];
  let addAdChallenge = true;
  let adAccountAdded = false;
  let pageCheckChallenge = true;
  let pageAdminRemoveChallenge = true;
  let pageAdminRemoved = false;

  const session = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      execute: async (operation, input) => {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: 'Tester',
              bmId: '20001',
              bmName: 'BM1',
              role: 'A',
              businesses: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'validateTwoStepCode') {
          return { ok: true, data: { isCodeValid: true } };
        }
        if (operation === 'listBusinesses') {
          return { ok: true, data: { items: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }], complete: true, page_info: { has_next_page: false } } };
        }
        if (operation === 'listBmAdAccounts') {
          return {
            ok: true,
            data: {
              items: adAccountAdded ? [{ adAccountId: '40001', businessId: '40001', name: 'New Ad', ownership: 'client' }] : [],
              complete: true,
              page_info: { has_next_page: false }
            }
          };
        }
        if (operation === 'requestBmAdAccountAccess') {
          if (addAdChallenge) {
            addAdChallenge = false;
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_add_ad', origin: 'biz', serverConfirmedNotApplied: true }
            };
          }
          adAccountAdded = true;
          return { ok: true, data: { acknowledged: true, outcome: 'approved' } };
        }
        if (operation === 'listPages') {
          return {
            ok: true,
            data: {
              items: [{ profileId: '615200001', pageInternalId: '100200001', name: 'My Page', dualIdVerified: true }],
              complete: true,
              page_info: { has_next_page: false }
            }
          };
        }
        if (operation === 'resolvePageTargetUser') {
          return { ok: true, data: { userId: '90001', name: 'Target User' } };
        }
        if (operation === 'switchPageProfile') {
          return { ok: true, data: { switched: true } };
        }
        if (operation === 'reauthPagePassword') {
          return { ok: true, data: { reauthIsSuccessful: true } };
        }
        if (operation === 'invitePagePersonalAdmin') {
          // Return ambiguous receipt to trigger check() branch
          return { ok: true, data: {} };
        }
        if (operation === 'readPageAdminPermissions') {
          if (pageCheckChallenge) {
            pageCheckChallenge = false;
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_page_roster_check', origin: 'www', serverConfirmedNotApplied: false }
            };
          }
          return {
            ok: true,
            data: {
              admins: [],
              pendingInvites: [{ inviteeId: '90001', name: 'Target User' }],
              complete: true
            }
          };
        }
        if (operation === 'removePagePersonalAdmin') {
          if (pageAdminRemoveChallenge) {
            pageAdminRemoveChallenge = false;
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: { challengeId: 'ch_rm_page_admin', origin: 'www', serverConfirmedNotApplied: true }
            };
          }
          pageAdminRemoved = true;
          return { ok: true, data: { removed: true, outcome: 'removed' } };
        }
        return { ok: true, data: {} };
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  // 1) bm_add_ad_account
  const bmWb = createBmWorkbench({
    session,
    storage,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => openedDrawers.push(info)
  });
  await bmWb.updateBusinesses({ scope: 'all' });
  bmWb.selectBm('20001', true);

  const addAdPlan = await bmWb.reviewBmAddAdAccounts({ bmId: '20001', mode: 'request', accessLevel: 'full', rawInput: '40001' });
  assert.equal(addAdPlan.ok, true);
  bmWb.confirmBmAddAdAccounts(addAdPlan);
  await settle(40);

  const addAdEntry = opsQueue.snapshot().entries.find(e => e.kind === 'bm_add_ad_account');
  assert.equal(addAdEntry?.batch.status, 'paused');
  assert.equal(addAdEntry?.activeChallenge?.challengeId, 'ch_add_ad');
  const addAdDrawer = openedDrawers.find(d => d.challengeId === 'ch_add_ad');
  assert.ok(addAdDrawer, 'bm_add_ad_account should open verification drawer');
  await addAdDrawer.adapter.execute('validateTwoStepCode', { challengeId: 'ch_add_ad', code: '123456' }, addAdDrawer.context);
  addAdDrawer.onVerified();
  await settle(40);
  assert.equal(opsQueue.snapshot().entries.find(e => e.batch.id === addAdEntry.batch.id)?.batch.status, 'finished');

  // 2) page_auth check() branch
  const pageWb = createPageWorkbench({
    session,
    storage,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => openedDrawers.push(info)
  });
  await pageWb.updatePages({ scope: 'all' });
  pageWb.selectPage('100200001', true);
  const authPlan = await pageWb.reviewPageBulkAuth({
    pageIds: ['100200001'],
    targetsText: '90001',
    password: 'fixture-password'
  });
  assert.equal(authPlan.ok, true, authPlan.message);
  const authBatch = await pageWb.confirmPageBulkAuth(authPlan, { password: 'fixture-password' });
  assert.ok(authBatch?.batchId);
  await settle(40);
  // Trigger check() on unknown item
  const pageEntry = opsQueue.snapshot().entries.find(e => e.kind === 'page_auth');
  assert.ok(pageEntry);
  await pageEntry.queue.check(pageEntry.batch.id);
  await settle(40);

  const pausedPageEntry = opsQueue.snapshot().entries.find(e => e.batch.id === pageEntry.batch.id);
  assert.equal(pausedPageEntry.batch.status, 'paused');
  assert.equal(pausedPageEntry.activeChallenge?.challengeId, 'ch_page_roster_check');
  const pageCheckDrawer = openedDrawers.find(d => d.challengeId === 'ch_page_roster_check');
  assert.ok(pageCheckDrawer, 'page_auth check should open verification drawer');
  await pageCheckDrawer.adapter.execute('validateTwoStepCode', { challengeId: 'ch_page_roster_check', code: '123456' }, pageCheckDrawer.context);
  pageCheckDrawer.onVerified();
  await settle(40);
  const finishedPageEntry = opsQueue.snapshot().entries.find(e => e.batch.id === pageEntry.batch.id);
  assert.equal(finishedPageEntry.batch.items[0].status, 'success');

  // 3) page-admin-removal single-shot 2FA + verified retry
  let retriedResult = null;
  const rmRes = await pageWb.removePagePersonalAdmin({
    pageInternalId: '100200001',
    profileId: '615200001',
    pageName: 'My Page',
    admin: { userId: '90002', name: 'Other Admin' },
    password: 'fixture-password',
    onChallengeVerified: res => { retriedResult = res; }
  });
  assert.equal(rmRes.ok, false);
  assert.equal(rmRes.code, 'SECURITY_CHALLENGE');
  assert.equal(rmRes.challenge?.challengeId, 'ch_rm_page_admin');
  await settle(20);
  const rmDrawer = openedDrawers.find(d => d.challengeId === 'ch_rm_page_admin');
  assert.ok(rmDrawer, 'page-admin-removal should open verification drawer');
  await rmDrawer.adapter.execute('validateTwoStepCode', { challengeId: 'ch_rm_page_admin', code: '123456' }, rmDrawer.context);
  await rmDrawer.onVerified();
  assert.equal(pageAdminRemoved, true);
  assert.equal(retriedResult?.ok, true);
});


test('Slice 4: 内存挑战 5 分钟 TTL 过期或重开后可通过 opsQueue.retriggerChallenge 受控重触发并遵守 fail-closed 边界', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  const openedDrawers = [];
  let inviteCalls = 0;
  let inviteApplied = false;
  let nextInviteMode = 'challenge_1'; // challenge_1 -> challenge_2 -> success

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
              businesses: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'listBusinesses') {
          return { ok: true, data: { items: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }], complete: true, page_info: { has_next_page: false } } };
        }
        if (operation === 'validateTwoStepCode') {
          return { ok: true, data: { isCodeValid: true } };
        }
        if (operation === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              items: inviteApplied
                ? [{ id: '88002', kind: 'invite', email: 'retrigger@example.com', role: 'EMPLOYEE', roleRequestStatus: 'PENDING' }]
                : [],
              complete: true,
              page_info: { has_next_page: false }
            }
          };
        }
        if (operation === 'inviteBmMember') {
          inviteCalls += 1;
          if (nextInviteMode === 'challenge_1') {
            nextInviteMode = 'challenge_2';
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: {
                challengeId: 'ch_expired_1',
                origin: 'biz',
                expiresAt: clock.now() + 300_000,
                serverConfirmedNotApplied: true
              }
            };
          }
          if (nextInviteMode === 'challenge_2') {
            nextInviteMode = 'success';
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: {
                challengeId: 'ch_fresh_2',
                origin: 'biz',
                expiresAt: clock.now() + 300_000,
                serverConfirmedNotApplied: true
              }
            };
          }
          inviteApplied = true;
          return { ok: true, data: { acknowledged: true, inviteId: '88002' } };
        }
        return { ok: true, data: {} };
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const opsQueue = createOpsQueueAggregator({ now: () => clock.now() });
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  const wb = createBmWorkbench({
    session,
    storage,
    clock,
    random: () => 0,
    opsQueue,
    openVerificationDrawer: info => openedDrawers.push(info)
  });

  await wb.updateBusinesses({ scope: 'all' });
  wb.selectBm('20001', true);

  const plan = await wb.reviewBmInvite({ bmIds: ['20001'], role: 'EMPLOYEE', emailsText: 'retrigger@example.com' });
  assert.equal(plan.ok, true);
  wb.confirmBmInvite(plan);
  await settle(40);

  let entry = opsQueue.snapshot().entries.find(e => e.kind === 'bm_invite');
  assert.equal(entry.batch.status, 'paused');
  assert.equal(entry.activeChallenge?.challengeId, 'ch_expired_1');
  assert.equal(entry.canRetriggerChallenge, false, 'active non-expired challenge should not show retrigger');

  // 1) Advance clock past 5-minute TTL -> activeChallenge expires, canRetriggerChallenge becomes true
  clock.advance(301_000);
  entry = opsQueue.snapshot().entries.find(e => e.batch.id === entry.batch.id);
  assert.equal(entry.activeChallenge, null);
  assert.equal(entry.canRetriggerChallenge, true, 'expired challenge should expose canRetriggerChallenge');

  // 2) Call opsQueue.retriggerChallenge(batchId) -> gets fresh challenge ch_fresh_2
  const retriggerRes = await opsQueue.retriggerChallenge(entry.batch.id);
  assert.equal(retriggerRes.ok, true, retriggerRes.message);
  assert.equal(retriggerRes.challenge?.challengeId, 'ch_fresh_2');
  await settle(20);

  entry = opsQueue.snapshot().entries.find(e => e.batch.id === entry.batch.id);
  assert.equal(entry.activeChallenge?.challengeId, 'ch_fresh_2');
  const freshDrawer = openedDrawers.find(d => d.challengeId === 'ch_fresh_2');
  assert.ok(freshDrawer, 'retriggerChallenge should open verification drawer with fresh challenge');

  // 3) Locked/fallback boundary: if onLockedOrFallback triggers, canRetriggerChallenge must be false and refuse network calls
  freshDrawer.onLockedOrFallback('累计输入错误达到 3 次，请前往 Meta 原生页完成验证');
  entry = opsQueue.snapshot().entries.find(e => e.batch.id === entry.batch.id);
  assert.equal(entry.canRetriggerChallenge, false);
  assert.ok(entry.challengeFallback?.nativeUrl?.startsWith('https://business.facebook.com/'));
  const callsBeforeLocked = inviteCalls;
  const lockedRetrigger = await opsQueue.retriggerChallenge(entry.batch.id);
  assert.equal(lockedRetrigger.ok, false);
  assert.equal(lockedRetrigger.code, 'CHALLENGE_FALLBACK_REQUIRED');
  assert.equal(inviteCalls, callsBeforeLocked, 'locked challenge must NOT send any network call');
});


test('Slice 4b: allowSecurityChallengeRetrigger 严禁绕过 AUTH_EXPIRED，且非 retryableChallenge 项在回查已生效时禁止重复写入', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  let inviteCalls = 0;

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
              businesses: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'listBusinesses') {
          return { ok: true, data: { items: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }], complete: true, page_info: { has_next_page: false } } };
        }
        if (operation === 'inviteBmMember') {
          inviteCalls += 1;
          if (inviteCalls === 1) {
            return {
              ok: false,
              code: 'SECURITY_CHALLENGE',
              message: '需要完成账号安全验证',
              challenge: {
                challengeId: 'ch_unknown_1',
                origin: 'biz',
                expiresAt: clock.now() + 300_000,
                serverConfirmedNotApplied: false
              }
            };
          }
          return { ok: true, data: { acknowledged: true, inviteId: '88003' } };
        }
        if (operation === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              items: inviteCalls >= 1
                ? [{ id: '88003', kind: 'invite', email: 'already@example.com', role: 'EMPLOYEE', roleRequestStatus: 'PENDING' }]
                : [],
              complete: true,
              page_info: { has_next_page: false }
            }
          };
        }
        if (operation === 'removeBmAdAccount') {
          return { ok: false, code: 'AUTH_EXPIRED', message: '登录已过期' };
        }
        return { ok: true, data: {} };
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const opsQueue = createOpsQueueAggregator({ now: () => clock.now() });
  opsQueue.setScope({ mode: 'live', accountId: '10001' });

  const wb = createBmWorkbench({
    session,
    storage,
    clock,
    random: () => 0,
    opsQueue
  });
  await wb.updateBusinesses({ scope: 'all' });
  wb.selectBm('20001', true);

  const plan = await wb.reviewBmInvite({ bmIds: ['20001'], role: 'EMPLOYEE', emailsText: 'already@example.com' });
  assert.equal(plan.ok, true);
  wb.confirmBmInvite(plan);
  await settle(40);

  clock.advance(301_000);
  const entry = opsQueue.snapshot().entries.find(e => e.kind === 'bm_invite');
  assert.equal(entry.canRetriggerChallenge, true);
  assert.equal(inviteCalls, 1);

  // Check detects already applied -> returns resolved: true WITHOUT re-calling inviteBmMember and marks batch finished
  const res = await opsQueue.retriggerChallenge(entry.batch.id);
  assert.equal(res.ok, true);
  assert.equal(res.resolved, true);
  assert.equal(inviteCalls, 1, 'must NOT double-write when readback confirms already applied');
  const resolvedEntry = opsQueue.snapshot().entries.find(e => e.batch.id === entry.batch.id);
  assert.equal(resolvedEntry.batch.status, 'finished');
  assert.equal(resolvedEntry.batch.items[0].status, 'success');

  // Trigger AUTH_EXPIRED -> allowSecurityChallengeRetrigger MUST still be blocked!
  const bmAdapter = session.adapterForBm('20001');
  const bmCtx = session.contextForBm('20001');
  const authStop = await bmAdapter.execute('removeBmAdAccount', {}, bmCtx, { allowSecurityChallengeRetrigger: true });
  assert.equal(authStop.code, 'AUTH_EXPIRED');

  const bypassAttempt = await bmAdapter.execute('inviteBmMember', {}, bmCtx, { allowSecurityChallengeRetrigger: true });
  assert.equal(bypassAttempt.ok, false);
  assert.equal(bypassAttempt.code, 'AUTH_EXPIRED', 'allowSecurityChallengeRetrigger must never bypass AUTH_EXPIRED');
});


test('Slice 4c: 预检/只读操作携带 allowSecurityChallengeRetrigger 时绝不提前清除 SECURITY_CHALLENGE 停止位（dsh 冷审回归）', async () => {
  const storage = makeMemoryStorage();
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
              businesses: [{ id: '20001', name: 'BM1', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'invitePagePersonalAdmin') {
          return { ok: false, code: 'SECURITY_CHALLENGE', message: '需要完成账号安全验证' };
        }
        if (operation === 'switchPageProfile' || operation === 'reauthPagePassword') {
          return { ok: true, data: { switched: true, reauthIsSuccessful: true } };
        }
        return { ok: true, data: {} };
      }
    }),
    { storage }
  );

  await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const personalAdapter = session.adapterForPersonal();
  const personalCtx = session.contextForPersonal();

  const stopRes = await personalAdapter.execute('invitePagePersonalAdmin', {}, personalCtx);
  assert.equal(stopRes.code, 'SECURITY_CHALLENGE');
  assert.equal(personalAdapter.availability('invitePagePersonalAdmin').code, 'SECURITY_CHALLENGE');

  // Preflight switchPageProfile with allowSecurityChallengeRetrigger (NO clearSecurityChallengeOnSuccess) succeeds
  const preflight = await personalAdapter.execute('switchPageProfile', {}, personalCtx, {
    allowSecurityChallengeRetrigger: true
  });
  assert.equal(preflight.ok, true);

  // SECURITY_CHALLENGE stop MUST remain intact after preflight succeeds!
  assert.equal(
    personalAdapter.availability('invitePagePersonalAdmin').code,
    'SECURITY_CHALLENGE',
    'preflight success must NOT clear SECURITY_CHALLENGE stop'
  );
});
