import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { classifyBmRemovablePerson, createBmWorkbench } from '../extension/features/bm-workbench.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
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

function makeSessionProviderStub(accountId = '10001') {
  return {
    getCurrentUserId: async () => accountId,
    getSessionRevision: () => 1,
    getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_SYNTH_TEST', fbDtsg: 'DTSG', lsd: 'LSD' } }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
    invalidate: () => {}
  };
}

test('1. handleListBmPeopleAndInvites 解析现网 edge.* 顶层列与历史 node.*，不新增 __dyn/__csr', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const capturedBodies = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionProviderStub('10001'),
    fetchImpl: async (_url, init) => {
      capturedBodies.push({
        hasDyn: init.body.has('__dyn'),
        hasCsr: init.body.has('__csr')
      });
      return Response.json({
        data: {
          node: {
            id: '20001',
            business_users_and_invitations: {
              edges: [
                {
                  node: { __typename: 'BusinessUser', id: '70001' },
                  userInfoForSelection: {
                    user_id: '10001',
                    permitted_business_account_tasks: [{ task_id: '926381894526285' }]
                  },
                  nameColumn: { firstName: 'Current', lastName: 'Operator' },
                  roleColumn: { primary_access_summary: '完全访问权限' },
                  statusColumn: { can_viewer_remove_result: { did_pass_policy: false } },
                  actionsColumn: { businessUserID: '70001', email: 'op@fixture.test' },
                  bulkUpdatePermissionsData: { permitted_business_account_tasks: [] },
                  cursor: 'cur_edge_1'
                },
                {
                  node: { __typename: 'BusinessUser', id: '70002' },
                  userInfoForSelection: { user_id: '88002' },
                  nameColumn: { firstName: 'Review', lastName: 'Member' },
                  roleColumn: { permitted_business_account_tasks_summary: '基本权限' },
                  statusColumn: {
                    can_viewer_remove_result: { did_pass_policy: false },
                    pending_business_sars: [
                      { action_type: 'BUSINESS_REMOVE_USER', review_id: '9101', review_type: 'ADDITIONAL_ADMIN_APPROVAL' }
                    ]
                  },
                  actionsColumn: { businessUserID: '70002', email: 'review@fixture.test' },
                  cursor: 'cur_edge_2'
                },
                {
                  node: {
                    __typename: 'BusinessRoleRequest',
                    id: '70003',
                    nameColumn: { invited_email: 'legacy-invite@fixture.test' },
                    roleColumn: { role_request_status: 'PENDING', primary_access_summary: '基本权限' },
                    statusColumn: { can_viewer_remove_result: true },
                    actionsColumn: { is_invitation_cancellable: true }
                  },
                  cursor: 'cur_edge_3'
                }
              ],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      });
    }
  });

  const res = await transport({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.reads.listBmPeopleAndInvites
  });

  assert.equal(res.ok, true);
  assert.equal(res.data.complete, true);
  assert.equal(res.data.items.length, 3);
  assert.deepEqual(capturedBodies, [{ hasDyn: false, hasCsr: false }]);

  const [selfRow, reviewRow, legacyInvite] = res.data.items;
  assert.equal(selfRow.id, '70001');
  assert.equal(selfRow.businessUserID, '70001');
  assert.equal(selfRow.userId, '10001');
  assert.equal(selfRow.name, 'Current Operator');
  assert.equal(selfRow.email, 'op@fixture.test');
  assert.equal(selfRow.roleSummary, '完全访问权限');
  assert.deepEqual(selfRow.permittedBusinessAccountTasks, ['926381894526285']);
  assert.deepEqual(selfRow.canViewerRemoveResult, { did_pass_policy: false });

  assert.equal(reviewRow.id, '70002');
  assert.equal(reviewRow.userId, '88002');
  assert.equal(reviewRow.name, 'Review Member');
  assert.equal(reviewRow.hasAdminRemovalUnderIntegrityReview, true);
  assert.equal(reviewRow.pendingBusinessSars.length, 1);

  assert.equal(legacyInvite.kind, 'invite');
  assert.equal(legacyInvite.email, 'legacy-invite@fixture.test');
  assert.equal(legacyInvite.isInvitationCancellable, true);
});

test('2. loadBmPeopleAndInvites -> classifyBmRemovablePerson -> reviewBmRemoveMembers -> openRemoveAuthDrawer 端到端链路', async t => {
  const contracts = await readJSON('config/session-contracts.json');
  const storage = makeMemoryStorage();

  const bmTransport = createBmSessionTransport({
    sessionProvider: makeSessionProviderStub('10001'),
    fetchImpl: async () =>
      Response.json({
        data: {
          node: {
            id: '20001',
            business_users_and_invitations: {
              edges: [
                {
                  node: { __typename: 'BusinessUser', id: '70001' },
                  userInfoForSelection: { user_id: '10001' },
                  nameColumn: { firstName: 'Self', lastName: 'Admin' },
                  roleColumn: { primary_access_summary: '完全访问权限' },
                  statusColumn: { can_viewer_remove_result: true },
                  actionsColumn: { businessUserID: '70001', email: 'self@fixture.test' }
                },
                {
                  node: { __typename: 'BusinessUser', id: '70002' },
                  userInfoForSelection: { user_id: '88002' },
                  nameColumn: { firstName: 'Integrity', lastName: 'Review' },
                  roleColumn: { primary_access_summary: '完全访问权限' },
                  statusColumn: {
                    can_viewer_remove_result: true,
                    has_admin_removal_under_integrity_review: true,
                    pending_business_sars: [{ action_type: 'BUSINESS_REMOVE_USER', review_id: '9201' }]
                  },
                  actionsColumn: { businessUserID: '70002', email: 'integrity@fixture.test' }
                },
                {
                  node: { __typename: 'BusinessUser', id: '70003' },
                  userInfoForSelection: { user_id: '88003' },
                  nameColumn: { firstName: 'Policy', lastName: 'Blocked' },
                  roleColumn: { primary_access_summary: '基本权限' },
                  statusColumn: { can_viewer_remove_result: { did_pass_policy: false } },
                  actionsColumn: { businessUserID: '70003', email: 'policy@fixture.test' }
                },
                {
                  node: { __typename: 'BusinessUser', id: '70004' },
                  userInfoForSelection: { user_id: '88004' },
                  nameColumn: { firstName: 'Normal', lastName: 'Member' },
                  roleColumn: { primary_access_summary: '基本权限' },
                  statusColumn: { can_viewer_remove_result: true },
                  actionsColumn: { businessUserID: '70004', email: 'normal@fixture.test' }
                }
              ],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      })
  });

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: {
      version: 1,
      operations: {
        verifyIdentity: contracts.reads.verifyIdentity,
        listBmPeopleAndInvites: contracts.reads.listBmPeopleAndInvites
      }
    },
    writes: { version: 1, operations: { removeBmMember: contracts.writes.removeBmMember } },
    transport: async ({ operation, input, context, contract, signal }) => {
      if (operation === 'verifyIdentity') {
        return {
          ok: true,
          data: {
            accountId: '10001',
            accountName: 'Self Admin',
            bmId: '20001',
            bmName: '星河工作室',
            role: 'A',
            businesses: [{ id: '20001', name: '星河工作室', permittedRoles: ['ADMIN'] }]
          }
        };
      }
      return bmTransport({ operation, input, context, contract, signal });
    }
  });

  const session = new WorkbenchSession(() => adapter, { storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const life = new AbortController();
  t.after(() => life.abort());

  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    opsQueue: createOpsQueueAggregator()
  });

  const loaded = await wb.loadBmPeopleAndInvites('20001');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.items.length, 4);

  const [selfItem, integrityItem, policyItem, normalItem] = loaded.items;
  assert.equal(selfItem.removable, false);
  assert.equal(selfItem.blockCode, 'SELF_REMOVAL_BLOCKED');

  assert.equal(integrityItem.hasAdminRemovalUnderIntegrityReview, true);
  assert.equal(integrityItem.pendingBusinessSars.length, 1);
  assert.equal(integrityItem.removable, false);
  assert.equal(integrityItem.blockCode, 'ADMIN_REMOVAL_UNDER_INTEGRITY_REVIEW');

  assert.equal(policyItem.removable, false);
  assert.equal(policyItem.blockCode, 'REMOVE_NOT_PERMITTED');

  assert.equal(normalItem.removable, true);
  assert.equal(normalItem.name, 'Normal Member');
  assert.equal(normalItem.email, 'normal@fixture.test');

  // Verify priority: isLastMv4bKeyAdmin > hasAdminRemovalUnderIntegrityReview, and invite policy object block
  const keyAdminFirst = classifyBmRemovablePerson(
    { id: '70009', isLastMv4bKeyAdmin: true, hasAdminRemovalUnderIntegrityReview: true },
    auth.context
  );
  assert.equal(keyAdminFirst.blockCode, 'LAST_KEY_ADMIN_PROTECTED');
  const blockedInvite = classifyBmRemovablePerson(
    { kind: 'invite', id: '70010', canViewerRemoveResult: { did_pass_policy: false } },
    auth.context
  );
  assert.equal(blockedInvite.removable, false);
  assert.equal(blockedInvite.blockCode, 'INVITE_NOT_CANCELLABLE');

  // reviewBmRemoveMembers must reject integrityItem & policyItem, and accept normalItem
  const reviewIntegrity = await wb.reviewBmRemoveMembers({ bmId: '20001', items: [integrityItem] });
  assert.equal(reviewIntegrity.ok, false);
  assert.equal(reviewIntegrity.code, 'ADMIN_REMOVAL_UNDER_INTEGRITY_REVIEW');

  const reviewPolicy = await wb.reviewBmRemoveMembers({ bmId: '20001', items: [policyItem] });
  assert.equal(reviewPolicy.ok, false);
  assert.equal(reviewPolicy.code, 'REMOVE_NOT_PERMITTED');

  const reviewNormal = await wb.reviewBmRemoveMembers({ bmId: '20001', items: [normalItem] });
  assert.equal(reviewNormal.ok, true);
  assert.equal(reviewNormal.sendCount, 1);

  // Real React BmRemoveAuthFlow UI rendering check
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();
  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => !app.byId('bm-action-remove-auth').disabled, { label: 'remove auth enabled' });
  app.click('#bm-action-remove-auth');
  await app.waitFor(() => app.$$('input[data-remove-key]').length > 0, { label: 'remove auth members loaded' });

  const selfBox = app.$$('input[data-remove-key]').find(cb => /当前账号/.test(cb.closest('label')?.textContent || ''));
  const normalBox = app.$('input[data-remove-key="member:70002"]');
  assert.ok(selfBox);
  assert.ok(normalBox);
  assert.equal(selfBox.disabled, true);
  assert.equal(normalBox.disabled, false);
  const selfLabelText = app.text(selfBox.closest('label'));
  assert.equal(selfLabelText.includes('当前账号'), true);
  assert.equal(selfLabelText.includes('不可移除'), false);
});

test('3. PROFILE_PLUS_ADVERTISE 判定、mergePageAdsEligibility 优先级与 page-management 提示文案（零速推）', async t => {
  const contracts = await readJSON('config/session-contracts.json');
  const storage = makeMemoryStorage();

  const pageTransport = createPageSessionTransport({
    sessionProvider: makeSessionProviderStub('10001'),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith('/me/accounts')) {
        return Response.json({
          data: [
            {
              id: '71001',
              additional_profile_id: '81001',
              name: 'Modern Eligible Page',
              tasks: ['PROFILE_PLUS_MODERATE', 'PROFILE_PLUS_ADVERTISE'],
              is_published: true,
              is_permanently_closed: false
            },
            {
              id: '71002',
              additional_profile_id: '81002',
              name: 'Legacy Eligible Page',
              tasks: ['MANAGE', 'ADVERTISE'],
              is_published: true,
              is_permanently_closed: false
            },
            {
              id: '71003',
              additional_profile_id: '81003',
              name: 'Moderate Only Page',
              tasks: ['PROFILE_PLUS_MODERATE', 'PROFILE_PLUS_CREATE_CONTENT'],
              is_published: true,
              is_permanently_closed: false
            },
            {
              id: '71004',
              additional_profile_id: '81004',
              name: 'Modern Restricted Page',
              tasks: ['PROFILE_PLUS_ADVERTISE'],
              is_published: true,
              is_permanently_closed: false
            },
            {
              id: '71005',
              additional_profile_id: '81005',
              name: 'No Ad But Appeal Rejected Page',
              tasks: ['PROFILE_PLUS_MODERATE'],
              is_published: true,
              is_permanently_closed: false
            },
            {
              id: '71006',
              additional_profile_id: '81006',
              name: 'Modern Unpublished Page',
              tasks: ['PROFILE_PLUS_ADVERTISE'],
              is_published: false,
              is_permanently_closed: false
            }
          ],
          paging: { cursors: {} }
        });
      }
      if (u.pathname.includes('/api/graphql/') && init?.body?.get?.('fb_api_req_friendly_name') === 'AccountQualityUserPagesWrapper_UserPageQuery') {
        return Response.json({
          data: {
            userData: {
              id: '10001',
              pages_can_administer: [
                { id: '71001', advertising_restriction_info: { is_restricted: false, status: 'NOT_RESTRICTED' } },
                { id: '71002', advertising_restriction_info: { is_restricted: false, status: 'NOT_RESTRICTED' } },
                { id: '71003', advertising_restriction_info: { is_restricted: false, status: 'NOT_RESTRICTED' } },
                {
                  id: '71004',
                  advertising_restriction_info: {
                    is_restricted: true,
                    status: 'VANILLA_RESTRICTED',
                    restriction_type: 'SOME_ISSUES'
                  }
                },
                {
                  id: '71005',
                  advertising_restriction_info: {
                    is_restricted: true,
                    status: 'APPEAL_REJECTED',
                    restriction_type: 'ALE'
                  }
                },
                { id: '71006', advertising_restriction_info: { is_restricted: false, status: 'NOT_RESTRICTED' } }
              ]
            }
          }
        });
      }
      throw new Error(`Unexpected URL: ${u.href}`);
    }
  });

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: {
      version: 1,
      operations: {
        verifyIdentity: contracts.reads.verifyIdentity,
        listPages: contracts.reads.listPages,
        readPageAdsEligibility: contracts.reads.readPageAdsEligibility
      }
    },
    writes: { version: 1, operations: {} },
    transport: async ({ operation, input, context, contract, signal }) => {
      if (operation === 'verifyIdentity') {
        return {
          ok: true,
          data: {
            accountId: '10001',
            accountName: '测试运维',
            bmId: '20001',
            bmName: '星河工作室',
            role: 'A',
            businesses: []
          }
        };
      }
      return pageTransport({ operation, input, context, contract, signal });
    }
  });

  const session = new WorkbenchSession(() => adapter, { storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const life = new AbortController();
  t.after(() => life.abort());

  const pageModel = createPageWorkbench({
    session,
    adapter: session.adapter,
    context: auth.context,
    signal: life.signal,
    sessionSignal: life.signal,
    storage,
    locks: null,
    opsQueue: createOpsQueueAggregator()
  });

  await pageModel.updatePages({ scope: 'all' });
  for (let i = 0; i < 8; i++) await settle();

  const rowByPageId = Object.fromEntries(
    pageModel.snapshot().pages.map(p => [p.pageInternalId, p])
  );

  assert.equal(rowByPageId['71001'].adsEligibility, 'eligible');
  assert.equal(rowByPageId['71002'].adsEligibility, 'eligible');
  assert.equal(rowByPageId['71003'].adsEligibility, 'no-ad-permission');
  assert.match(rowByPageId['71003'].adsEligibilityReason || '', /ADVERTISE \/ PROFILE_PLUS_ADVERTISE/);
  assert.equal(rowByPageId['71004'].adsEligibility, 'restricted');
  assert.match(rowByPageId['71004'].adsEligibilityReason || '', /VANILLA_RESTRICTED/);
  assert.equal(rowByPageId['71005'].adsEligibility, 'restricted');
  assert.match(rowByPageId['71005'].adsEligibilityReason || '', /APPEAL_REJECTED/);
  assert.equal(rowByPageId['71006'].adsEligibility, 'unpublished');

  for (const row of Object.values(rowByPageId)) {
    assert.equal(String(row.adsEligibility || '').includes('速推'), false);
    assert.equal(String(row.adsEligibilityReason || '').includes('速推'), false);
  }

  // Real React PageManagementView UI renders eligibility badges without "速推"
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());
  await app.openPagesAndUpdate();
  const tableText = app.text('table');
  assert.match(tableText, /可投放/);
  assert.match(tableText, /投放受限/);
  assert.equal(tableText.includes('速推'), false);
  for (const span of app.$$('tbody td:last-child span[title]')) {
    assert.equal((span.getAttribute('title') || '').includes('速推'), false);
  }
});
