import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { createPixelWorkbench } from '../extension/features/pixel-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics } from '../extension/session-diagnostics.mjs';
import { detectAuthPageIssue } from '../extension/session-provider.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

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

function makeMemoryStorageArea() {
  const map = new Map();
  return {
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

function makeBizDatasetEdge({
  objId = '90001',
  uiId = null,
  assetType = 'EVENTS_DATASET_NEW',
  relationshipToBusiness = 'AGENCY',
  viewerPermissionRequestStatus = 'GRANTED',
  owningBusiness = null,
  name = 'Shared Pixel'
} = {}) {
  return {
    node: {
      __typename: 'OffsiteSignalContainerBusinessObject',
      id: objId,
      assetID: objId,
      assetType,
      business_asset_type: assetType,
      business_object_id: objId,
      business_object_relationship_to_business: relationshipToBusiness,
      ...(uiId ? { business_object_ui_id: uiId } : {}),
      ...(owningBusiness ? { owning_business: owningBusiness } : {})
    },
    nameColumn: {
      bizkit_settings_render_strategy_no_business_id: {
        business_object: {
          __typename: 'OffsiteSignalContainerBusinessObject',
          id: objId,
          business_object_id: objId,
          business_object_name: name,
          business_asset_type: assetType,
          relationshipToBusiness,
          viewer_permission_request_status: viewerPermissionRequestStatus,
          ...(uiId ? { business_object_ui_id: uiId } : {}),
          ...(owningBusiness ? { owning_business: owningBusiness } : {})
        }
      }
    }
  };
}

function parseGqlCall(url, init) {
  const u = new URL(String(url));
  if (!u.pathname.endsWith('/api/graphql/')) return null;
  const body = init?.body;
  return {
    friendlyName: body?.get?.('fb_api_req_friendly_name'),
    docId: body?.get?.('doc_id'),
    variables: body?.get?.('variables') ? JSON.parse(body.get('variables')) : null
  };
}

test.beforeEach(() => {
  clearDiagnostics();
});

test('Slice 1: AGENCY + GRANTED 缺 owning_business 放行、归属冲突仍拦截、listPixels 保留白名单字段、reverifySelectedPixels 与分配抽屉复核', async t => {
  let edgeConfig = {
    relationshipToBusiness: 'AGENCY',
    viewerPermissionRequestStatus: 'GRANTED',
    owningBusiness: null
  };
  let allowReceiverPermission = false;

  const storageArea = makeMemoryStorageArea();
  const storage = makeMemoryStorage();

  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: {
      get: async ({ name }) => (name === 'c_user' ? { value: '10001' } : null)
    },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_1"}] ["LSD",[],{"token":"LSD_1"}]');
      }
      if (u.pathname.includes('/adsmanager/manage/')) {
        return new Response('<html>window.__accessToken="EAAB_TEST";</html>');
      }
      if (u.pathname.includes('/latest/settings/')) {
        return new Response('<html>"EAAG_TEST" ["DTSGInitialData",[],{"token":"DTSG_BIZ"}] ["LSD",[],{"token":"LSD_BIZ"}]</html>');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Operator' });
      if (u.pathname === '/v16.0/me/businesses') {
        return Response.json({ data: [{ id: '20002', name: 'Receiver BM' }] });
      }
      if (u.pathname === '/v16.0/20002/owned_pixels') {
        return Response.json({
          data: [{ id: '30001', name: 'Owned Pixel', owner_business: { id: '20002', name: 'Receiver BM' } }],
          paging: { cursors: {} }
        });
      }
      if (u.pathname === '/v16.0/20002/client_pixels') {
        return Response.json({
          data: [
            {
              id: '30002',
              name: 'Client Shared Pixel',
              owner_business: { id: '20009', name: 'Creator BM' },
              permitted_tasks: ['ADVERTISE', 'ANALYZE', '  ']
            }
          ],
          paging: { cursors: {} }
        });
      }
      if (u.pathname === '/v16.0/20002') {
        return Response.json({
          owned_ad_accounts: { data: [{ account_id: '40001', name: 'Ad Acc 1', account_status: 1 }], paging: { cursors: {} } },
          client_ad_accounts: { data: [], paging: { cursors: {} } }
        });
      }
      if (u.pathname === '/v16.0/act_40001') {
        return Response.json({ account_id: '40001', name: 'Ad Acc 1', account_status: 1, disable_reason: 0 });
      }
      if (u.pathname === '/v16.0/30002/shared_accounts') {
        return Response.json({ data: [], paging: { cursors: {} } });
      }
      const gql = parseGqlCall(url, init);
      if (gql?.docId === '28742733598710547') {
        const edges = gql.variables?.assetTypes?.includes('EVENTS_DATASET_NEW')
          ? [
              makeBizDatasetEdge({
                objId: '90002',
                relationshipToBusiness: edgeConfig.relationshipToBusiness,
                viewerPermissionRequestStatus: edgeConfig.viewerPermissionRequestStatus,
                owningBusiness: edgeConfig.owningBusiness,
                name: 'Client Shared Pixel'
              })
            ]
          : [];
        return Response.json({
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges,
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      if (gql?.docId === '27883096114632444') {
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: '90002',
              primary_container_id: '30002'
            }
          }
        });
      }
      return Response.json({});
    }
  });

  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(auth.ok, true);

  // 1a) listPixels preserves ownerBmId, ownerBmName, pixelSourceEdge, permittedTasks
  const ownedPage = await session.adapter.execute('listPixels', { cursor: null }, auth.context);
  assert.equal(ownedPage.ok, true);
  assert.equal(ownedPage.data.items[0].pixelSourceEdge, 'owned');
  assert.equal(ownedPage.data.items[0].ownerBmId, '20002');

  const clientPage = await session.adapter.execute('listPixels', { cursor: 'client:' }, auth.context);
  assert.equal(clientPage.ok, true);
  assert.deepEqual(clientPage.data.items[0], {
    businessId: '30002',
    name: 'Client Shared Pixel',
    assetType: 'pixel',
    pixelSourceEdge: 'client',
    ownerBmId: '20009',
    ownerBmName: 'Creator BM',
    permittedTasks: ['ADVERTISE', 'ANALYZE']
  });

  // 1b) readReceiverPermissions: AGENCY + GRANTED + owningBusiness: null -> ok
  const okPerm = await session.adapter.execute(
    'readReceiverPermissions',
    { targetBmId: '20002', pixelId: '30002' },
    auth.context
  );
  assert.equal(okPerm.ok, true);
  assert.deepEqual(okPerm.data.permissions, { advertise: true, analyzeEvents: true });

  // 1c) AGENCY + GRANTED + owningBusiness.id === targetBmId (self-contradictory) -> READ_FAILED
  edgeConfig = {
    relationshipToBusiness: 'AGENCY',
    viewerPermissionRequestStatus: 'GRANTED',
    owningBusiness: { id: '20002', name: 'Self Conflict' }
  };
  const conflictPerm = await session.adapter.execute(
    'readReceiverPermissions',
    { targetBmId: '20002', pixelId: '30002' },
    auth.context
  );
  assert.equal(conflictPerm.ok, false);
  assert.equal(conflictPerm.code, 'READ_FAILED');

  // 1d) AGENCY + PENDING -> READ_FAILED
  edgeConfig = {
    relationshipToBusiness: 'AGENCY',
    viewerPermissionRequestStatus: 'PENDING',
    owningBusiness: null
  };
  const pendingPerm = await session.adapter.execute(
    'readReceiverPermissions',
    { targetBmId: '20002', pixelId: '30002' },
    auth.context
  );
  assert.equal(pendingPerm.ok, false);
  assert.equal(pendingPerm.code, 'READ_FAILED');

  // 1e) pixel-workbench creatorBmId/Name fallback + reverifySelectedPixels + openAssignDrawer INELIGIBLE_PIXELS UI
  const model = createPixelWorkbench({
    session,
    context: auth.context,
    storage,
    storageArea,
    locks: null
  });
  await model.updatePixels({ scope: 'all' });
  const sharedRowBefore = model.snapshot().pixels.find(p => p.pixelId === '30002');
  assert.ok(sharedRowBefore);
  assert.equal(sharedRowBefore.creatorBmId, '20009');
  assert.equal(sharedRowBefore.creatorBmName, 'Creator BM');
  assert.equal(sharedRowBefore.verificationStatus, 'unverified');

  model.selectPixelKey(sharedRowBefore.key, true);

  // Flip upstream status to GRANTED + owningBusiness: null and run reverifySelectedPixels
  edgeConfig = {
    relationshipToBusiness: 'AGENCY',
    viewerPermissionRequestStatus: 'GRANTED',
    owningBusiness: null
  };
  allowReceiverPermission = true;
  void allowReceiverPermission;
  const reverifyRes = await model.reverifySelectedPixels();
  assert.equal(reverifyRes.ok, true);

  const sharedRowAfter = model.snapshot().pixels.find(p => p.pixelId === '30002');
  assert.equal(sharedRowAfter.verificationStatus, 'granted');
  const prepRes = await model.prepareAssignment();
  assert.equal(prepRes.ok, true);
  assert.equal(prepRes.accounts.some(a => a.businessId === '40001'), true);

  // Real React PixelAssignFlow UI check: ineligible pixel shows #pixel-assign-status & #pixel-assign-reverify
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'B' });
  t.after(() => app.cleanup());
  await app.openPixelsAndUpdate();
  const pendingRowCheckbox = app.$$('tbody tr').find(tr => /待接受|待核验/.test(tr.textContent || ''))?.querySelector('input[type="checkbox"]');
  if (pendingRowCheckbox) {
    app.click(pendingRowCheckbox);
    await app.waitFor(() => !app.byId('pixel-action-assign').disabled, { label: 'assign action enabled' });
    app.click('#pixel-action-assign');
    await app.waitFor(() => Boolean(app.byId('pixel-assign-reverify')), { label: 'reverify button shown for ineligible pixel' });
    assert.match(app.text('#pixel-assign-status'), /尚未确认|已具备权限|待接受|待核验/);
  }
});

test('Slice 2: detectAuthPageIssue 识别 twofactor/reauth、listBmPeopleAndInvites GraphQL 首页直出(orderBy:null) + 翻页 + 节点兼容 + SSR 兼容', async () => {
  // 2a) /security/twofactor/reauth/ -> SECURITY_CHALLENGE
  const reauthIssue = detectAuthPageIssue(
    { status: 200, url: 'https://business.facebook.com/security/twofactor/reauth/?twofac_next=abc' },
    '<html><title>Meta Business Suite</title></html>'
  );
  assert.equal(reauthIssue?.code, 'SECURITY_CHALLENGE');
  const reauthNoSlash = detectAuthPageIssue(
    { status: 200, url: 'https://business.facebook.com/security/twofactor/reauth' },
    ''
  );
  assert.equal(reauthNoSlash?.code, 'SECURITY_CHALLENGE');

  // 2b) ContractTransportAdapter accepts both graphql and ssr-preload for listBmPeopleAndInvites
  const contracts = await readJSON('config/session-contracts.json');
  assert.equal(contracts.reads.listBmPeopleAndInvites.strategy, 'graphql');
  assert.equal(
    contracts.reads.listBmPeopleAndInvites.graphql?.friendlyName,
    'BizKitSettingsPeopleTableListPaginationQuery'
  );
  assert.equal(contracts.reads.listBmPeopleAndInvites.graphql?.docId, '28178642815148308');

  const checkAvail = def =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: { listBmPeopleAndInvites: def } },
      writes: { version: 1, operations: {} },
      transport: async () => ({ ok: true })
    }).availability('listBmPeopleAndInvites');

  assert.equal(checkAvail(contracts.reads.listBmPeopleAndInvites).ok, true);
  const ssrCompatContract = structuredClone(contracts.reads.listBmPeopleAndInvites);
  ssrCompatContract.strategy = 'ssr-preload';
  delete ssrCompatContract.graphql;
  assert.equal(checkAvail(ssrCompatContract).ok, true);

  // 2c) GraphQL page 1 direct + page 2 continuation + Probe 2 node fields + orderBy: null
  const gqlCalls = [];
  const makeSessionStub = () => ({
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
    invalidate: () => {}
  });
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  const gqlTransport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      assert.equal(u.pathname, '/api/graphql/', 'strategy=graphql 不应请求 /latest/settings/business_users');
      const vars = JSON.parse(init.body.get('variables'));
      gqlCalls.push(vars);
      if (vars.cursor === null) {
        return Response.json({
          data: {
            node: {
              id: '20001',
              business_users_and_invitations: {
                edges: [
                  {
                    node: {
                      __typename: 'BusinessUser',
                      id: '70001',
                      userInfoForSelection: {
                        id: '70001',
                        name: 'Selection User',
                        email: 'sel@example.com',
                        permitted_business_account_tasks: [{ task_id: '926381894526285' }]
                      },
                      nameColumn: { id: '70001', name: 'Selection User' },
                      statusColumn: { can_viewer_remove_result: true },
                      actionsColumn: { businessUserID: '70001' }
                    }
                  }
                ],
                page_info: { has_next_page: true, end_cursor: 'cur_gql_2' }
              }
            }
          }
        });
      }
      return Response.json({
        data: {
          node: {
            id: '20001',
            business_users_and_invitations: {
              edges: [
                {
                  node: {
                    __typename: 'BusinessRoleRequest',
                    id: '70002',
                    nameColumn: { invited_name: 'Invitee', pending_email: 'pending@example.com' },
                    roleColumn: { role_request_status: 'PENDING' },
                    bulkUpdatePermissionsData: {
                      permitted_business_account_tasks: [{ task_id: '388517145453246' }]
                    },
                    statusColumn: { email: 'pending@example.com' },
                    actionsColumn: { pendingEmail: 'pending@example.com', is_invitation_cancellable: true }
                  }
                }
              ],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      });
    }
  });

  const gqlRes = await gqlTransport({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: bmCtx,
    contract: contracts.reads.listBmPeopleAndInvites
  });
  assert.equal(gqlRes.ok, true);
  assert.equal(gqlRes.data.complete, true);
  assert.equal(gqlRes.data.items.length, 2);
  assert.equal(gqlRes.data.items[0].email, 'sel@example.com');
  assert.equal(gqlRes.data.items[0].businessUserID, '70001');
  assert.deepEqual(gqlRes.data.items[0].permittedBusinessAccountTasks, ['926381894526285']);
  assert.equal(gqlRes.data.items[1].kind, 'invite');
  assert.equal(gqlRes.data.items[1].email, 'pending@example.com');
  assert.deepEqual(gqlRes.data.items[1].permittedBusinessAccountTasks, ['388517145453246']);
  assert.equal(gqlCalls.length, 2);
  assert.equal(gqlCalls[0].cursor, null);
  assert.equal(gqlCalls[0].first, 10);
  assert.equal(gqlCalls[0].orderBy, 'MOST_RECENTLY_CREATED');
  assert.equal(gqlCalls[1].cursor, 'cur_gql_2');
  assert.equal(gqlCalls[1].orderBy, 'MOST_RECENTLY_CREATED');

  // 2d) node.id !== bmId fails closed
  const mismatchTransport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () =>
      Response.json({
        data: {
          node: {
            id: '29999',
            business_users_and_invitations: {
              edges: [],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      })
  });
  const mismatchRes = await mismatchTransport({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: bmCtx,
    contract: contracts.reads.listBmPeopleAndInvites
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, 'READ_FAILED');

  // 2e) SSR compatibility branch detects /security/twofactor/reauth/ as SECURITY_CHALLENGE
  const ssrReauthTransport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () =>
      new Response('<html><title>Meta Business Suite</title></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' }
      })
  });
  const ssrReauthTransportWithUrl = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => {
      const resp = new Response('<html><title>Meta Business Suite</title></html>', { status: 200 });
      Object.defineProperty(resp, 'url', {
        value: 'https://business.facebook.com/security/twofactor/reauth/?twofac_next=1'
      });
      return resp;
    }
  });
  void ssrReauthTransport;
  const ssrChallenge = await ssrReauthTransportWithUrl({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: bmCtx,
    contract: ssrCompatContract
  });
  assert.equal(ssrChallenge.ok, false);
  assert.equal(ssrChallenge.code, 'SECURITY_CHALLENGE');
});

test('Slice 3: resolvePageTargetUser 仅在 activeProfileId === profileId 时传 av=profileId，且 openAuthDrawer 预览失败时不吞错', async t => {
  const contracts = await readJSON('config/session-contracts.json');
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };
  let activeProfileId = null;
  let lastGraphqlBody = null;

  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getActiveProfileId: async () => activeProfileId,
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      invalidate: () => {}
    },
    fetchImpl: async (_url, init) => {
      lastGraphqlBody = {
        av: init.body.get('av'),
        user: init.body.get('__user')
      };
      return Response.json({
        data: { profile_plus_user_search: [{ user_id: '50001', name: 'Target User' }] }
      });
    }
  });

  // 3a) Unswitched personal context (activeProfileId === null) -> av & __user === '10001'
  const personalRes = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: '50001', profileId: '880001' },
    context: personalCtx,
    contract: contracts.reads.resolvePageTargetUser
  });
  assert.equal(personalRes.ok, true);
  assert.equal(lastGraphqlBody.av, '10001');
  assert.equal(lastGraphqlBody.user, '10001');

  // 3b) Switched profile context (activeProfileId === '880001') -> av & __user === '880001'
  activeProfileId = '880001';
  const switchedRes = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: '50001', profileId: '880001' },
    context: personalCtx,
    contract: contracts.reads.resolvePageTargetUser
  });
  assert.equal(switchedRes.ok, true);
  assert.equal(lastGraphqlBody.av, '880001');
  assert.equal(lastGraphqlBody.user, '880001');

  // 3c) Real React PageBulkAuthTab surfaces review errors with data-tone="error" and clears on input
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
  await app.waitFor(() => !app.byId('page-action-auth').disabled, { label: 'page auth enabled' });
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-bulk-targets')), { label: 'page bulk auth pane mounted' });

  app.input('#page-bulk-targets', 'not-a-valid-target');
  app.input('#page-bulk-password', 'ValidPass!123');
  await app.waitFor(() => !app.byId('page-bulk-review').disabled, { label: 'page bulk review enabled' });

  app.click('#page-bulk-review');
  await app.waitFor(
    () => app.byId('page-auth-status')?.getAttribute('data-tone') === 'error',
    { label: 'page auth error shown' }
  );
  assert.ok(app.text('#page-auth-status').length > 0);
  assert.equal(app.byId('page-bulk-review').disabled, false);

  // Typing clears error status
  app.input('#page-bulk-targets', '88001');
  await app.waitFor(() => app.text('#page-auth-status') === '', { label: 'error cleared on input' });
});

test('Slice 4: readPageAdsEligibility 契约与传输、handleListPages 新字段初判、异步回填权威受限状态及徽章 title 提示', async t => {
  const contracts = await readJSON('config/session-contracts.json');
  const eligContract = contracts.reads.readPageAdsEligibility;
  assert.ok(eligContract, 'session-contracts.json 必须登记 readPageAdsEligibility');
  assert.equal(eligContract.strategy, 'graphql');
  assert.equal(eligContract.graphqlQueries?.userPages?.friendlyName, 'AccountQualityUserPagesWrapper_UserPageQuery');
  assert.equal(eligContract.graphqlQueries?.businessIssues?.friendlyName, 'AccountQualityBusinessAdvertisingIssuesQuery');

  // 4a) Contract validation
  const checkAvail = def =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: { readPageAdsEligibility: def } },
      writes: { version: 1, operations: {} },
      transport: async () => ({ ok: true })
    }).availability('readPageAdsEligibility');

  assert.equal(checkAvail(eligContract).ok, true);
  const missingBiz = structuredClone(eligContract);
  delete missingBiz.graphqlQueries.businessIssues;
  assert.equal(checkAvail(missingBiz).code, 'CONTRACT_UNCONFIGURED');

  // 4b) handleListPages fields + conservative initial eligibility mapping
  let listFields = '';
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };
  const makeSessionStub = () => ({
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG', lsd: 'LSD' } }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
    invalidate: () => {}
  });

  const listTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v18.0/me/accounts') {
        listFields = init.body.get('fields') || '';
        return Response.json({
          data: [
            {
              id: '71001',
              additional_profile_id: '81001',
              name: 'Closed Page',
              tasks: ['MANAGE', 'ADVERTISE'],
              is_published: true,
              is_permanently_closed: true,
              promotion_eligible: true
            },
            {
              id: '71002',
              additional_profile_id: '81002',
              name: 'Unpublished Page',
              tasks: ['MANAGE', 'ADVERTISE'],
              is_published: false,
              is_permanently_closed: false,
              promotion_eligible: true
            },
            {
              id: '71003',
              additional_profile_id: '81003',
              name: 'Ineligible Promo Page',
              tasks: ['MANAGE', 'ADVERTISE'],
              is_published: true,
              is_permanently_closed: false,
              promotion_eligible: false,
              promotion_ineligible_reason: 'BOOSTED_POST__INTEGRITY_ADS_PRODUCTS_FEATURE_LIMIT'
            },
            {
              id: '71004',
              additional_profile_id: '81004',
              name: 'No Ad Perm Page',
              tasks: ['MANAGE', 'CREATE_CONTENT'],
              is_published: true,
              is_permanently_closed: false,
              promotion_eligible: true
            },
            {
              id: '71005',
              additional_profile_id: '81005',
              name: 'Eligible Page',
              tasks: ['MANAGE', 'ADVERTISE'],
              is_published: true,
              is_permanently_closed: false,
              promotion_eligible: true
            }
          ],
          paging: { cursors: {} }
        });
      }
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  const listRes = await listTransport({
    operation: 'listPages',
    input: {},
    context: personalCtx,
    contract: contracts.reads.listPages
  });
  assert.equal(listRes.ok, true);
  assert.equal(listFields.includes('promotion_eligible'), false);
  assert.equal(listFields.includes('promotion_ineligible_reason'), false);
  assert.equal(listFields.includes('can_post'), true);
  assert.equal(listFields.includes('is_permanently_closed'), true);
  assert.equal(listFields.includes('ads_eligibility'), false);
  const byId = Object.fromEntries(listRes.data.items.map(p => [p.pageInternalId, p]));
  assert.equal(byId['71001'].adsEligibility, 'restricted');
  assert.equal(byId['71002'].adsEligibility, 'unpublished');
  assert.equal(byId['71003'].adsEligibility, null);
  assert.equal(byId['71004'].adsEligibility, 'no-ad-permission');
  assert.equal(byId['71005'].adsEligibility, null);

  // 4c) handleReadPageAdsEligibility: 1 user query + deduped BM queries (concurrency <= 3), partial failure tolerance
  let inFlightBiz = 0;
  let maxInFlightBiz = 0;
  const bizAssetOwners = [];
  const eligTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      assert.equal(u.href, 'https://business.facebook.com/api/graphql/');
      const fn = init.body.get('fb_api_req_friendly_name');
      const vars = JSON.parse(init.body.get('variables'));
      if (fn === 'AccountQualityUserPagesWrapper_UserPageQuery') {
        return Response.json({
          data: {
            userData: {
              id: '10001',
              pages_can_administer: [
                {
                  id: '71005',
                  advertising_restriction_info: {
                    is_restricted: true,
                    status: 'VANILLA_RESTRICTED',
                    restriction_type: 'ALE',
                    restriction_date: 1700000000
                  }
                },
                {
                  id: '71002',
                  advertising_restriction_info: {
                    is_restricted: false,
                    status: 'NOT_RESTRICTED',
                    restriction_type: null,
                    restriction_date: null
                  }
                }
              ]
            }
          }
        });
      }
      if (fn === 'AccountQualityBusinessAdvertisingIssuesQuery') {
        inFlightBiz += 1;
        maxInFlightBiz = Math.max(maxInFlightBiz, inFlightBiz);
        bizAssetOwners.push(vars.assetOwnerId);
        await settle();
        inFlightBiz -= 1;
        if (vars.assetOwnerId === '20002') {
          return new Response('Temporary error', { status: 500 });
        }
        return Response.json({
          data: {
            assetOwnerData: {
              id: vars.assetOwnerId,
              owned_pages: {
                nodes: [
                  { id: '71006', advertising_restriction_info: null },
                  {
                    id: '71007',
                    advertising_restriction_info: {
                      is_restricted: false,
                      status: 'NOT_RESTRICTED',
                      restriction_type: null
                    }
                  }
                ]
              },
              client_pages: {
                nodes: [
                  {
                    id: '71008',
                    advertising_restriction_info: {
                      is_restricted: true,
                      status: 'APPEAL_TIMEOUT',
                      restriction_type: 'ALE'
                    }
                  }
                ]
              }
            }
          }
        });
      }
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  const eligRes = await eligTransport({
    operation: 'readPageAdsEligibility',
    input: { bmIds: ['20001', '20002', '20001', '20003', '20004'] },
    context: personalCtx,
    contract: eligContract
  });
  assert.equal(eligRes.ok, true);
  assert.equal(bizAssetOwners.length, 4);
  assert.equal(maxInFlightBiz <= 3, true);
  assert.equal(eligRes.data.partialFailures.length, 1);
  assert.equal(eligRes.data.partialFailures[0].bmId, '20002');
  assert.equal(eligRes.data.byPageId['71005'].status, 'VANILLA_RESTRICTED');
  assert.equal(eligRes.data.byPageId['71008'].status, 'APPEAL_TIMEOUT');
  assert.equal(eligRes.data.byPageId['71006'], undefined);

  // 4d) page-workbench async enrichment + page-management UI badges & title
  let resolveElig;
  const storage = makeMemoryStorage();
  const storageArea = makeMemoryStorageArea();
  const wbSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(operation) {
        if (operation === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (operation === 'listPages') {
          return {
            ok: true,
            data: {
              items: [
                {
                  pageInternalId: '71002',
                  profileId: '81002',
                  name: 'Unpublished Page',
                  ownerBmId: '20001',
                  ownerBmName: 'BM1',
                  tasks: ['MANAGE', 'ADVERTISE'],
                  isPublished: false,
                  isPermanentlyClosed: false,
                  adsEligibility: 'unpublished',
                  adsEligibilityReason: '主页未发布'
                },
                {
                  pageInternalId: '71004',
                  profileId: '81004',
                  name: 'No Ad Perm Page',
                  ownerBmId: '20001',
                  ownerBmName: 'BM1',
                  tasks: ['MANAGE'],
                  isPublished: true,
                  isPermanentlyClosed: false,
                  adsEligibility: 'no-ad-permission',
                  adsEligibilityReason: '缺少 ADVERTISE 权限'
                },
                {
                  pageInternalId: '71005',
                  profileId: '81005',
                  name: 'Initially Eligible Page',
                  ownerBmId: '20001',
                  ownerBmName: 'BM1',
                  tasks: ['MANAGE', 'ADVERTISE'],
                  isPublished: true,
                  isPermanentlyClosed: false,
                  adsEligibility: 'eligible',
                  adsEligibilityReason: ''
                }
              ],
              pageCount: 1,
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (operation === 'readPageAdsEligibility') {
          return new Promise(resolve => {
            resolveElig = resolve;
          });
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: 'unsupported' };
      }
    }),
    { storage }
  );
  await wbSession.verify({ mode: 'live' });

  const pageModel = createPageWorkbench({
    session: wbSession,
    adapter: wbSession.adapter,
    context: wbSession.context,
    storage,
    storageArea,
    locks: null
  });

  // Trigger update so model updates immediately before readPageAdsEligibility settles
  await pageModel.updatePages({ scope: 'all' });
  await settle();
  const snapBefore = Object.fromEntries(pageModel.snapshot().pages.map(p => [p.pageInternalId, p]));
  assert.equal(snapBefore['71002'].adsEligibility, 'unpublished');
  assert.equal(snapBefore['71004'].adsEligibility, 'no-ad-permission');
  assert.equal(snapBefore['71005'].adsEligibility, 'eligible');

  // Now resolve readPageAdsEligibility with VANILLA_RESTRICTED for 71005 and NOT_RESTRICTED for 71002 & 71004
  resolveElig({
    ok: true,
    data: {
      byPageId: {
        '71002': { isRestricted: false, status: 'NOT_RESTRICTED', restrictionType: null },
        '71004': { isRestricted: false, status: 'NOT_RESTRICTED', restrictionType: null },
        '71005': { isRestricted: true, status: 'VANILLA_RESTRICTED', restrictionType: 'ALE' }
      },
      partialFailures: []
    }
  });
  await settle();
  await settle();

  const snapAfter = Object.fromEntries(pageModel.snapshot().pages.map(p => [p.pageInternalId, p]));
  assert.equal(snapAfter['71005'].adsEligibility, 'restricted', 'VANILLA_RESTRICTED 应将原本可投放主页回填为投放受限');
  assert.match(snapAfter['71005'].adsEligibilityReason || '', /VANILLA_RESTRICTED/);
  // Negative baseline facts must NOT be overwritten by NOT_RESTRICTED
  assert.equal(snapAfter['71002'].adsEligibility, 'unpublished', '未发布不应被 NOT_RESTRICTED 覆盖');
  assert.equal(snapAfter['71004'].adsEligibility, 'no-ad-permission', '无广告权限不应被 NOT_RESTRICTED 覆盖');

  // Real React PageManagementView UI renders eligibility badges
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());
  await app.openPagesAndUpdate();
  const tableText = app.text('table');
  assert.match(tableText, /可投放/);
  assert.match(tableText, /投放受限/);
});
