import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { createEnvironment } from '../extension/environment.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics } from '../extension/session-diagnostics.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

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

test.beforeEach(() => {
  clearDiagnostics();
});

test('Slice 1: fetchVisibleBusinesses 与 listBusinesses 移除 partner_relationships 重字段并保留多页分页去重', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const seenFields = [];
  const seenAfters = [];

  const mockFetch = async (url, init) => {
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
    if (u.pathname === '/v16.0/me') {
      return Response.json({ id: '10001', name: 'Operator' });
    }
    if (u.pathname === '/v16.0/me/businesses') {
      const fields = init?.body?.get?.('fields') || '';
      const after = init?.body?.get?.('after') || null;
      seenFields.push(fields);
      seenAfters.push(after);
      if (!after) {
        return Response.json({
          data: [
            { id: '20001', name: 'BM One', verification_status: 'verified', sharing_eligibility_status: 'enabled', permitted_roles: ['ADMIN'] },
            { id: '20002', name: 'BM Two', verification_status: 'verified', sharing_eligibility_status: 'enabled', permitted_roles: ['EMPLOYEE'] }
          ],
          paging: { cursors: { after: 'cur_2' }, next: `${u.origin}/v16.0/me/businesses?after=cur_2` }
        });
      }
      return Response.json({
        data: [
          { id: '20002', name: 'BM Two Duplicate' },
          { id: '20003', name: 'BM Three', verification_status: 'not_verified', sharing_eligibility_status: 'disabled', permitted_roles: ['ADMIN'] }
        ],
        paging: { cursors: {} }
      });
    }
    throw new Error('Unexpected URL: ' + u.href);
  };

  // 1a) fetchVisibleBusinesses via verifyIdentity
  const env = await createEnvironment({
    readJSON,
    storageArea: makeMemoryStorageArea(),
    cookiesApi: { get: async ({ name }) => (name === 'c_user' ? { value: '10001' } : null) },
    fetchImpl: mockFetch
  });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true, JSON.stringify(auth));
  assert.deepEqual(auth.context.businesses.map(b => b.id), ['20001', '20002', '20003']);

  // 1b) listBusinesses via createBmSessionTransport
  const bmTransport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
      getEaagToken: async () => ({ ok: true, data: 'EAAG_TEST' }),
      invalidate: () => {}
    },
    fetchImpl: mockFetch
  });
  const listRes = await bmTransport({
    operation: 'listBusinesses',
    input: {},
    context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' },
    contract: contracts.reads.listBusinesses
  });
  assert.equal(listRes.ok, true);
  assert.deepEqual(listRes.data.items.map(b => b.id), ['20001', '20002', '20003']);
  assert.equal(seenFields.length, 4);
  for (const fields of seenFields) {
    assert.equal(fields.includes('partner_relationships'), false, 'fields 不应包含 partner_relationships');
    assert.equal(fields, 'name,id,verification_status,sharing_eligibility_status,permitted_roles');
  }
  assert.deepEqual(seenAfters, [null, 'cur_2', null, 'cur_2']);
});

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    keys: () => [...map.keys()]
  };
}

function makeBizDatasetEdge({
  objId,
  uiId = null,
  assetType = 'EVENTS_DATASET_NEW',
  relationshipToBusiness = 'AGENCY',
  viewerPermissionRequestStatus = 'GRANTED',
  owningBusiness = null,
  name = 'Pixel'
}) {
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

test('Slice 2a: 7 像素 BM 仅触发 1 次 collectBizDatasets 与 7 次 banner（并发度 <= 3），且支持并发去重与 globalStops 熔断', async () => {
  const pixelPairs = Array.from({ length: 7 }, (_, i) => ({
    pixelId: String(30001 + i),
    objId: String(90001 + i),
    name: `Pixel ${i + 1}`
  }));
  let datasetQueries = 0;
  let bannerQueries = 0;
  let inFlightBanners = 0;
  let maxBannerConcurrency = 0;
  let rateLimitBanner = false;

  const storageArea = makeMemoryStorageArea();
  const storage = makeMemoryStorage();

  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async ({ name }) => (name === 'c_user' ? { value: '10001' } : null) },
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
      const gql = parseGqlCall(url, init);
      if (gql?.friendlyName === 'BizKitSettingsBusinessAssetsListPaginationQuery') {
        datasetQueries += 1;
        await settle();
        return Response.json({
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: pixelPairs.map(p =>
                  makeBizDatasetEdge({
                    objId: p.objId,
                    uiId: null,
                    relationshipToBusiness: 'AGENCY',
                    viewerPermissionRequestStatus: 'GRANTED',
                    name: p.name
                  })
                ),
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      if (gql?.friendlyName === 'BizKitSettingsAssetStatusBannerQuery') {
        bannerQueries += 1;
        inFlightBanners += 1;
        maxBannerConcurrency = Math.max(maxBannerConcurrency, inFlightBanners);
        await settle();
        inFlightBanners -= 1;
        if (rateLimitBanner) {
          return new Response('Rate limited', { status: 429 });
        }
        const matched = pixelPairs.find(p => p.objId === gql.variables?.assetID);
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: matched.objId,
              primary_container_id: matched.pixelId
            }
          }
        });
      }
      throw new Error('Unexpected URL: ' + u.href);
    }
  });

  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(auth.ok, true);

  // 1) listPendingAgreements + 7 sequential readReceiverPermissions -> 1 dataset query + 7 banner queries
  const pendingRes = await session.adapter.execute('listPendingAgreements', { cursor: null }, auth.context);
  assert.equal(pendingRes.ok, true);
  assert.deepEqual(pendingRes.data.items, []);

  for (const pair of pixelPairs) {
    const res = await session.adapter.execute(
      'readReceiverPermissions',
      { targetBmId: '20002', pixelId: pair.pixelId },
      auth.context
    );
    assert.equal(res.ok, true);
    assert.deepEqual(res.data.permissions, { advertise: true, analyzeEvents: true });
  }

  assert.equal(datasetQueries, 1, '7 像素 BM 仅应触发 1 次 collectBizDatasets');
  assert.equal(bannerQueries, 7, '7 像素 BM 仅应触发 7 次 verifyDatasetBanner（而非 49 次）');
  assert.equal(maxBannerConcurrency <= 3, true, 'verifyDatasetBanner 并发度必须 <= 3');

  // 2) Verify zero cache keys persisted in storage or storageArea
  assert.equal(storage.keys().some(k => k.includes('dataset') || k.includes('banner')), false);
  const storedAll = await storageArea.get(null);
  assert.equal(Object.keys(storedAll).some(k => k.includes('dataset') || k.includes('banner')), false);

  // 3) Inflight dedup when concurrent readReceiverPermissions hit fresh session
  const auth2 = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(auth2.ok, true);
  datasetQueries = 0;
  bannerQueries = 0;
  const concurrentResults = await Promise.all([
    session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, auth2.context),
    session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30002' }, auth2.context),
    session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30003' }, auth2.context)
  ]);
  for (const res of concurrentResults) {
    assert.equal(res.ok, true);
  }
  assert.equal(datasetQueries, 1, '并发 readReceiverPermissions 必须合并同 BM 的 inflight collectBizDatasets');
  assert.equal(bannerQueries, 7);

  // 4) globalStops on verifyDatasetBanner stops dispatching remaining banners
  const auth3 = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(auth3.ok, true);
  rateLimitBanner = true;
  bannerQueries = 0;
  const stopRes = await session.adapter.execute(
    'readReceiverPermissions',
    { targetBmId: '20002', pixelId: '30001' },
    auth3.context
  );
  assert.equal(stopRes.ok, false);
  assert.equal(stopRes.code, 'RATE_LIMITED');
  assert.equal(bannerQueries <= 3, true, '遇 globalStops 后应立即停止派发剩余 banner 查询');
});

test('Slice 2b: sharePixel / assignPixel 写后、TTL 超时、onAuthFailure 与切号/revision 变更均立即失效缓存', async () => {
  let currentTime = 1_000_000;
  let currentUser = '10001';
  let datasetQueries = 0;
  let bannerQueries = 0;
  let shouldExpireNext = false;

  const env = await createEnvironment({
    readJSON,
    storageArea: makeMemoryStorageArea(),
    cookiesApi: { get: async ({ name }) => (name === 'c_user' ? { value: currentUser } : null) },
    now: () => currentTime,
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
      if (u.pathname === '/v16.0/me') return Response.json({ id: currentUser, name: 'Operator' });
      if (u.pathname === '/v16.0/me/businesses') {
        return Response.json({
          data: [
            { id: '20001', name: 'Source BM' },
            { id: '20002', name: 'Receiver BM' }
          ]
        });
      }
      if (u.pathname === '/v16.0/30001/shared_accounts' && init?.body?.get?.('method') === 'POST') {
        return Response.json({ success: true });
      }
      const gql = parseGqlCall(url, init);
      if (gql?.friendlyName === 'BizKitSettingsBusinessAssetsListPaginationQuery') {
        datasetQueries += 1;
        return Response.json({
          data: {
            node: {
              id: gql.variables.businessID,
              connected_objects: {
                edges: [
                  makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: gql.variables.businessID } }),
                  makeBizDatasetEdge({ objId: '90002', uiId: '30002', relationshipToBusiness: 'OWNER', owningBusiness: { id: gql.variables.businessID } })
                ],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      if (gql?.friendlyName === 'BizKitSettingsAssetStatusBannerQuery') {
        bannerQueries += 1;
        if (shouldExpireNext) {
          shouldExpireNext = false;
          return new Response('Unauthorized', { status: 401 });
        }
        const pixelId = gql.variables.assetID === '90001' ? '30001' : '30002';
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: gql.variables.assetID,
              primary_container_id: pixelId
            }
          }
        });
      }
      if (gql?.friendlyName === 'BizKitSettingsAddPartnerToAssetMutation') {
        return Response.json({
          data: {
            business_settings_add_partner_to_asset_connection: {
              results: [{ result_type: 'SUCCESS', asset_id: '90001', partner_business_id: '20002' }]
            }
          }
        });
      }
      throw new Error('Unexpected URL: ' + u.href);
    }
  });

  const session = new WorkbenchSession(env.adapterFor);

  // 1) TTL > 30s invalidates cache
  const authB = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(authB.ok, true);
  await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, authB.context);
  await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30002' }, authB.context);
  assert.equal(datasetQueries, 1);

  currentTime += 31_000;
  await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, authB.context);
  assert.equal(datasetQueries, 2, '超过 30s TTL 后缓存必须失效');

  // 2) assignPixel invalidates BM cache
  await session.adapter.execute('assignPixel', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, authB.context);
  await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30002' }, authB.context);
  assert.equal(datasetQueries, 3, 'assignPixel 写入后必须立即清空对应 BM 缓存');

  // 3) sharePixel invalidates source & target BM cache
  const authA = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(authA.ok, true);
  datasetQueries = 0;
  await session.adapter.execute('sharePixel', {
    sourceBmId: '20001',
    targetBmId: '20002',
    pixelId: '30001',
    permissions: ['advertise', 'analyzeEvents']
  }, authA.context);
  assert.equal(datasetQueries, 1);

  // Re-verify B without advancing clock, or check same session after sharePixel:
  // Wait: verifyIdentity itself clears session caches; let's verify sharePixel on A invalidates A's cache too
  await session.adapter.execute('sharePixel', {
    sourceBmId: '20001',
    targetBmId: '20002',
    pixelId: '30001',
    permissions: ['advertise', 'analyzeEvents']
  }, authA.context);
  assert.equal(datasetQueries, 2, 'sharePixel 写入后必须立即失效缓存，下一次写前核验不能读脏缓存');

  // 4) onAuthFailure clears cache
  const authB2 = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  datasetQueries = 0;
  bannerQueries = 0;
  shouldExpireNext = true;
  const authFailRes = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, authB2.context);
  assert.equal(authFailRes.ok, false);
  assert.equal(authFailRes.code, 'AUTH_EXPIRED');

  const authB3 = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(authB3.ok, true);
  await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, authB3.context);
  assert.equal(datasetQueries, 2, 'onAuthFailure 后再次核验必须重新拉取');
});

test('Slice 3: updatePixels 跨 BM 受控并发（<= 3）、输出顺序稳定、实时进度推送与 globalStops / AbortSignal 立即停发', async () => {
  const { createPixelWorkbench } = await import('../extension/features/pixel-workbench.mjs');
  const bmIds = ['20001', '20002', '20003', '20004', '20005', '20006', '20007'];
  const businesses = bmIds.map((id, idx) => ({ id, name: `BM ${idx + 1}` }));

  // 3a) Concurrency <= 3, > 1, output order matches input targetBmIds even with reversed latency, live progress updates
  let inFlightBms = 0;
  let maxBmConcurrency = 0;
  const snapshots = [];

  const makeMockSession = ({ onListPixels }) => ({
    contextForBm(bmId, { role } = {}) {
      return {
        mode: 'live',
        accountId: '10001',
        accountName: 'Operator',
        bmId,
        bmName: `BM ${bmIds.indexOf(bmId) + 1}`,
        role: role || 'B'
      };
    },
    adapterForBm(bmId) {
      return {
        availability: () => ({ ok: true }),
        async execute(operation, input, context, { signal } = {}) {
          if (operation === 'listPixels') {
            return onListPixels(bmId, signal);
          }
          if (operation === 'listPendingAgreements') {
            return { ok: true, data: { items: [], page_info: { has_next_page: false, end_cursor: null } } };
          }
          if (operation === 'readReceiverPermissions') {
            return {
              ok: true,
              data: { targetBmId: input.targetBmId, pixelId: input.pixelId, permissions: { advertise: true, analyzeEvents: true } }
            };
          }
          return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: 'unsupported' };
        }
      };
    }
  });

  const wb1 = createPixelWorkbench({
    session: makeMockSession({
      async onListPixels(bmId) {
        inFlightBms += 1;
        maxBmConcurrency = Math.max(maxBmConcurrency, inFlightBms);
        const idx = bmIds.indexOf(bmId);
        // Reversed latency: earlier BMs take longer than later BMs
        await new Promise(resolve => setTimeout(resolve, (bmIds.length - idx) * 6));
        inFlightBms -= 1;
        return {
          ok: true,
          data: {
            items: [{ businessId: String(30001 + idx), name: `Pixel ${idx + 1}`, assetType: 'pixel' }],
            page_info: { has_next_page: false, end_cursor: null }
          }
        };
      }
    }),
    context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B', businesses },
    storage: makeMemoryStorage(),
    locks: null
  });
  wb1.subscribe(snap => snapshots.push(snap));

  const res1 = await wb1.updatePixels({ scope: 'all' });
  assert.equal(res1.ok, true);
  assert.equal(maxBmConcurrency <= 3 && maxBmConcurrency > 1, true, `期望并发度在 2..3，实际为 ${maxBmConcurrency}`);
  assert.deepEqual(res1.bmReports.map(r => r.bmId), bmIds, 'bmReports 必须严格保持输入 BM 顺序');
  assert.deepEqual(res1.pixels.map(p => p.linkedBmId), bmIds, 'pixels 必须严格保持输入 BM 顺序');
  assert.equal(
    snapshots.some(s => /已完成 \d+ \/ 7 个 BM/.test(s.statusMessage) && s.progress?.total === 7),
    true,
    '必须实时更新已完成 X / Y 个 BM 文案与结构化 progress'
  );

  // 3b) Global stop halts dispatching remaining BMs immediately
  let dispatchedForStop = 0;
  const wb2 = createPixelWorkbench({
    session: makeMockSession({
      async onListPixels(bmId) {
        dispatchedForStop += 1;
        await settle();
        if (bmId === '20001') {
          return { ok: false, code: 'RATE_LIMITED', message: '平台限流', retryAt: Date.now() + 60_000 };
        }
        return {
          ok: true,
          data: { items: [], page_info: { has_next_page: false, end_cursor: null } }
        };
      }
    }),
    context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B', businesses },
    storage: makeMemoryStorage(),
    locks: null
  });
  const res2 = await wb2.updatePixels({ scope: 'all' });
  assert.equal(res2.ok, true);
  assert.equal(res2.stopped?.code, 'RATE_LIMITED');
  assert.equal(dispatchedForStop < bmIds.length, true, `遇 globalStops 后应停止派发剩余 BM（已派发 ${dispatchedForStop}）`);

  // 3c) AbortSignal stops dispatching remaining BMs immediately
  let dispatchedForAbort = 0;
  const ac = new AbortController();
  const wb3 = createPixelWorkbench({
    session: makeMockSession({
      async onListPixels() {
        dispatchedForAbort += 1;
        await new Promise(resolve => setTimeout(resolve, 10));
        ac.abort();
        return { ok: true, data: { items: [], page_info: { has_next_page: false, end_cursor: null } } };
      }
    }),
    context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B', businesses },
    storage: makeMemoryStorage(),
    locks: null
  });
  const res3 = await wb3.updatePixels({ scope: 'all', signal: ac.signal });
  assert.equal(res3.ok, false);
  assert.equal(res3.code, 'IDENTITY_UNVERIFIED');
  assert.equal(dispatchedForAbort < bmIds.length, true, 'AbortSignal 触发后应停止派发剩余 BM');
});

test('Slice 4a: Modern Web Guidance 调度让出、后台回填 priority:low、BM/主页分页进度与 page_auth 子步骤进度', async t => {
  // 1) yieldToMain & createBudgetYielder
  const { yieldToMain, createBudgetYielder } = await import('../extension/task-scheduler.mjs');
  const prevScheduler = globalThis.scheduler;
  let schedulerYieldCalls = 0;
  globalThis.scheduler = {
    yield: async () => {
      schedulerYieldCalls += 1;
    }
  };
  t.after(() => {
    globalThis.scheduler = prevScheduler;
  });
  await yieldToMain();
  assert.equal(schedulerYieldCalls, 1, '存在 scheduler.yield() 时优先调用');

  globalThis.scheduler = undefined;
  await yieldToMain(); // setTimeout(0) fallback must resolve cleanly

  let fakeNow = 0;
  let customYields = 0;
  const maybeYield = createBudgetYielder({
    budgetMs: 45,
    now: () => fakeNow,
    yieldFn: async () => {
      customYields += 1;
    }
  });
  fakeNow = 20;
  assert.equal(await maybeYield(), false);
  fakeNow = 50;
  assert.equal(await maybeYield(), true);
  assert.equal(customYields, 1);

  // 2) readPageAdsEligibility passes priority: 'low' + listBusinesses / listPages per-page progress
  const contracts = await readJSON('config/session-contracts.json');
  const { createPageSessionTransport } = await import('../extension/transports/page-session-transport.mjs');
  const { createBmWorkbench } = await import('../extension/features/bm-workbench.mjs');
  const { createPageWorkbench } = await import('../extension/features/page-workbench.mjs');
  const { createOpsQueueAggregator } = await import('../extension/ui/ops-drawer.mjs');

  const seenEligPriorities = [];
  const pageTransport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
      invalidate: () => {}
    },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v18.0/me/accounts') {
        const after = init?.body?.get?.('after') || null;
        if (!after) {
          return Response.json({
            data: [{ id: '71001', additional_profile_id: '81001', name: 'Page 1', tasks: ['MANAGE', 'ADVERTISE'], is_published: true }],
            paging: { cursors: { after: 'p2' }, next: `${u.origin}/v18.0/me/accounts?after=p2` }
          });
        }
        return Response.json({
          data: [{ id: '71002', additional_profile_id: '81002', name: 'Page 2', tasks: ['MANAGE', 'ADVERTISE'], is_published: true }],
          paging: { cursors: {} }
        });
      }
      if (u.pathname === '/api/graphql/') {
        seenEligPriorities.push(init?.priority ?? null);
        const fn = init?.body?.get?.('fb_api_req_friendly_name');
        if (fn === 'AccountQualityUserPagesWrapper_UserPageQuery') {
          return Response.json({
            data: { userData: { id: '10001', pages_can_administer: [] } }
          });
        }
        return Response.json({
          data: {
            assetOwnerData: {
              id: '20001',
              owned_pages: { nodes: [] },
              client_pages: { nodes: [] }
            }
          }
        });
      }
      throw new Error('Unexpected URL: ' + u.href);
    }
  });

  const eligRes = await pageTransport({
    operation: 'readPageAdsEligibility',
    input: { bmIds: ['20001'] },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.reads.readPageAdsEligibility
  });
  assert.equal(eligRes.ok, true);
  assert.deepEqual(seenEligPriorities, ['low', 'low']);

  // 3) bm-workbench & page-workbench per-page progress + page-workbench priority: 'low' on enrichPageAdsEligibility
  const bmSnapshots = [];
  const bmWb = createBmWorkbench({
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op, input, ctx, options) {
        if (op === 'listBusinesses') {
          options?.onProgress?.({ completed: 1, total: null, itemCount: 2, hasNextPage: true });
          options?.onProgress?.({ completed: 2, total: null, itemCount: 3, hasNextPage: false });
          return {
            ok: true,
            data: {
              items: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }, { id: '20003', name: 'BM3' }],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: 'unsupported' };
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: '20001', businesses: [{ id: '20001', name: 'BM1' }] },
    storage: makeMemoryStorage(),
    locks: null
  });
  bmWb.subscribe(s => bmSnapshots.push(s));
  const bmRes = await bmWb.updateBusinesses();
  assert.equal(bmRes.ok, true);
  assert.equal(
    bmSnapshots.some(s => s.statusMessage.includes('第 1 页') && s.progress?.completed === 1),
    true,
    'BM 拉取必须实时透出分页进度'
  );

  const pageSnapshots = [];
  const seenEnrichInputs = [];
  const pageWb = createPageWorkbench({
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op, input, ctx, options) {
        if (op === 'listPages') {
          options?.onProgress?.({ completed: 1, total: null, itemCount: 1, hasNextPage: true });
          options?.onProgress?.({ completed: 2, total: null, itemCount: 2, hasNextPage: false });
          return {
            ok: true,
            data: {
              items: [
                { pageInternalId: '71001', profileId: '81001', name: 'P1', ownerBmId: '20001', ownerBmName: 'BM1' },
                { pageInternalId: '71002', profileId: '81002', name: 'P2', ownerBmId: '20001', ownerBmName: 'BM1' }
              ],
              pageCount: 2,
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'readPageAdsEligibility') {
          seenEnrichInputs.push(input);
          return { ok: true, data: { byPageId: {}, partialFailures: [] } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: 'unsupported' };
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: '20001', businesses: [{ id: '20001', name: 'BM1' }] },
    storage: makeMemoryStorage(),
    locks: null
  });
  pageWb.subscribe(s => pageSnapshots.push(s));
  const pageRes = await pageWb.updatePages();
  assert.equal(pageRes.ok, true);
  await settle();
  assert.equal(seenEnrichInputs[0]?.priority, 'low');
  assert.equal(
    pageSnapshots.some(s => s.statusMessage.includes('第 1 页') && s.progress?.completed === 1),
    true,
    '主页拉取必须实时透出分页进度'
  );

  // 4) page_auth sub-step progress: 切换主页身份 -> 本地重验密码 -> 提交主页授权
  const observedStageLabels = [];
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'fixture', accountId: '10001' });

  const authStorage = makeMemoryStorage();
  const authModel = createPageWorkbench({
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'listPages') {
          return {
            ok: true,
            data: {
              items: [{ pageInternalId: '71001', profileId: '81001', name: 'Page 1', ownerBmId: '20001' }],
              pageCount: 1,
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'resolvePageTargetUser') return { ok: true, data: { userId: '88001', name: 'Target User' } };
        if (op === 'switchPageProfile') {
          await settle();
          return { ok: true, data: { profileId: '81001', switched: true } };
        }
        if (op === 'reauthPagePassword') {
          await settle();
          return { ok: true, data: { reauthIsSuccessful: true, profileId: '81001' } };
        }
        if (op === 'invitePagePersonalAdmin') {
          await settle();
          return { ok: true, data: { is_invite_sent: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: 'unsupported' };
      }
    },
    context: { mode: 'fixture', accountId: '10001', bmId: '20001', businesses: [{ id: '20001', name: 'BM1' }] },
    storage: authStorage,
    storageArea: makeMemoryStorageArea(),
    locks: null,
    opsQueue
  });
  await authModel.updatePages();
  opsQueue.subscribe(() => {
    const entry = opsQueue.snapshot().entries[0];
    const row = entry?.batch?.items?.[0];
    if (row?.stageProgress?.stageLabel && !observedStageLabels.includes(row.stageProgress.stageLabel)) {
      observedStageLabels.push(row.stageProgress.stageLabel);
    }
  });
  const plan = await authModel.reviewPageBulkAuth({
    pageIds: ['71001'],
    targetsText: '88001',
    password: 'SecretPassword123!'
  });
  assert.equal(plan.ok, true);
  await authModel.confirmPageBulkAuth(plan);
  for (let i = 0; i < 15; i += 1) {
    if (opsQueue.snapshot().entries[0]?.batch?.status === 'finished') break;
    await settle();
  }
  assert.deepEqual(observedStageLabels, [
    '正在切换主页身份…',
    '正在本地重验密码…',
    '正在提交主页授权…'
  ]);
});

test('Slice 4b: workbench.mjs verify() 核验阶段提示与写队列防风控间隔未被削弱', async t => {
  // 1) Write queue throttling intervals & maxItems untouched
  const { QUEUE_POLICIES } = await import('../extension/batch-queue.mjs');
  assert.deepEqual(QUEUE_POLICIES.share, { delayRange: [2000, 5000], maxItems: Infinity });
  assert.deepEqual(QUEUE_POLICIES.assign, { delayRange: [2000, 5000], maxItems: Infinity });
  assert.deepEqual(QUEUE_POLICIES.bm_connect, { delayRange: [2000, 5000], maxItems: 100 });
  assert.deepEqual(QUEUE_POLICIES.bm_remove_ad_account, { delayRange: [2000, 5000], maxItems: 50 });
  assert.deepEqual(QUEUE_POLICIES.bm_invite, { delayRange: [5000, 12000], maxItems: 15 });
  assert.deepEqual(QUEUE_POLICIES.bm_remove_member, { delayRange: [5000, 12000], maxItems: 15 });
  assert.deepEqual(QUEUE_POLICIES.bm_add_page, { delayRange: [5000, 12000], maxItems: 15 });
  assert.deepEqual(QUEUE_POLICIES.page_auth, { delayRange: [5000, 12000], maxItems: 15 });

  // 2) React runtime verify() stage state & DashboardView pending status prompt
  const runtimeSrc = await readFile(new URL('../ui-src/src/runtime/useWorkbenchRuntime.ts', import.meta.url), 'utf8');
  const dashboardSrc = await readFile(new URL('../ui-src/src/components/DashboardView.tsx', import.meta.url), 'utf8');
  assert.match(runtimeSrc, /setVerificationState\('pending'\)/);
  assert.match(runtimeSrc, /session\.verify\(/);
  assert.match(dashboardSrc, /pending:\s*'核验中'/);
});
