import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createEnvironment } from '../extension/environment.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { CONNECTION_KEY } from '../extension/runtime-config.mjs';
import { openAcceptWorkbench } from '../extension/features/accept-workbench.mjs';
import { openShareWorkbench } from '../extension/features/share-workbench.mjs';
import { readAssetList } from '../extension/features/asset-list.mjs';
import { readReceiverPermissions } from '../extension/features/receiver-permissions.mjs';
import { buildBizGraphqlRequest, createMetaSessionTransport } from '../extension/meta-session-transport.mjs';
import { computeJazoest } from '../extension/session-provider.mjs';
import { isGraphWrite, readGraphParam } from './helpers/graph-request.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

test('业务响应在正文解析前识别 401 / 429，同一身份停发且保留限流期限', async () => {
  for (const status of [401, 429]) {
    for (const body of ['', '<html>please wait</html>', '{"error":{"message":"denied"}}']) {
      const { storageArea } = makeStorage();
      const { calls, fetchImpl } = makeMockFetch([
        url => {
          if (url.pathname.endsWith('/me')) return Response.json({ id: '101' });
          if (url.pathname.endsWith('/me/businesses')) return Response.json({ data: [{ id: '201' }] });
          return new Response(body, { status, headers: { 'Retry-After': '60' } });
        }
      ]);
      const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '101' }) }, fetchImpl });
      const session = new WorkbenchSession(env.adapterFor);
      const auth = await session.verify({ mode: 'live', role: 'B', bmId: '201' });
      assert.equal(auth.ok, true);
      const result = await session.adapter.execute('assignPixel', { pixelId: '301', adAccountId: '401', targetBmId: '201' }, auth.context);
      assert.equal(result.code, status === 401 ? 'AUTH_EXPIRED' : 'RATE_LIMITED');
      if (status === 429) assert.ok(result.retryAt > Date.now());
      const next = await session.adapter.execute('assignPixel', { pixelId: '302', adAccountId: '401', targetBmId: '201' }, auth.context);
      assert.equal(next.code, result.code);
      assert.equal(calls.filter(call => call.isWrite).length, 1);
    }
  }
});

function makeStorage(initial = {}) {
  const values = { ...initial };
  return {
    values,
    storageArea: {
      get: async key => ({ [key]: values[key] }),
      set: async entries => Object.assign(values, entries),
      setAccessLevel: async () => {},
      remove: async key => { delete values[key]; }
    }
  };
}

for (const code of [1, 2, 104, 2500, 999999, '1']) {
  test('身份读取返回 HTTP 200 业务错误，诊断按白名单记录 ' + JSON.stringify(code), async t => {
    const reports = [];
    t.mock.method(console, 'warn', (...args) => reports.push(args));
    const { calls, fetchImpl } = makeMockFetch([url => url.pathname.endsWith('/me') &&
      Response.json({error:{type:'OAuthException', message:'Invalid request.', code, error_subcode:999999}})]);
    const { storageArea, values } = makeStorage();
    const env = await createEnvironment({readJSON, storageArea, cookiesApi:{get:async () => ({value:'101'})}, fetchImpl});
    const session = new WorkbenchSession(env.adapterFor);
    const result = await session.verify({mode:'live', role:'A', bmId:'201'});
    const expected = {operation:'verifyIdentity.EAAI.me', stage:'response', status:200};
    if ([1, 2, 104, 2500].includes(code)) expected.code = code;

    assert.equal(result.code, 'READ_FAILED');
    assert.equal(session.context, null);
    assert.deepEqual(result.diagnostic, expected);
    const {operation, ...logFields} = expected;
    const identityReports = reports.filter(([, name]) => name === operation);
    assert.deepEqual(identityReports.map(([, , fields]) => fields), [logFields]);
    if (expected.code !== undefined) assert.equal(result.diagnostic.code, code);
    assert.doesNotMatch(result.message, /HTTP 200/);
    assert.equal((await session.adapter.execute('listPixels', {}, {})).code, 'IDENTITY_UNVERIFIED');
    const firstIdentityRead = calls.findIndex(call => call.url.pathname.endsWith('/me'));
    assert.ok(firstIdentityRead >= 0);
    assert.equal(firstIdentityRead, calls.length - 1);
    const urls = calls.map(call => call.url.href);
    assert.doesNotMatch(JSON.stringify(urls), /[?&]access_token=/i);
    assert.doesNotMatch(JSON.stringify([urls, reports, result, values]), /EAAI_TEST|DTSG_TEST|LSD_TEST|Invalid request\./);
  });
}

test('同一响应内的安全验证错误即使排在普通错误之后，也必须暂停后续操作', async () => {
  const { calls, fetchImpl } = makeMockFetch([url => {
    if (url.pathname.endsWith('/me')) return Response.json({ id: '101' });
    if (url.pathname.endsWith('/me/businesses')) return Response.json({ data: [{ id: '201' }] });
    return Response.json({ errors: [{ code: 100 }, { code: 190, error_subcode: 459 }] });
  }]);
  const env = await createEnvironment({ readJSON, storageArea: makeStorage().storageArea,
    cookiesApi: { get: async () => ({ value: '101' }) }, fetchImpl });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'B', bmId: '201' });
  const input = { pixelId: '301', adAccountId: '401', targetBmId: '201' };
  const result = await session.adapter.execute('assignPixel', input, auth.context);
  assert.equal(result.code, 'SECURITY_CHALLENGE');
  assert.equal(result.diagnostic.subcode, 459);
  assert.equal((await session.adapter.execute('assignPixel', input, auth.context)).code, 'SECURITY_CHALLENGE');
  assert.equal(calls.filter(item => item.isWrite).length, 1);
});

test('分配写入被拒与接受原生引导阻断后，URL、控制台和本地记录只含安全的诊断字段', async t => {
  const marker = 'LOCAL_ONLY_SECRET_CANARY';
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  const { storageArea, values } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([(url, request) => {
    if (url.pathname.endsWith('/me')) return Response.json({ id: '101' });
    if (url.pathname.endsWith('/me/businesses')) return Response.json({ data: [{ id: '201' }] });
    if (request.isWrite && url.pathname.endsWith('/301/shared_accounts')) {
      return Response.json({ error: { code: 100, error_subcode: marker, message: marker }, debug: marker });
    }
    const gql = parseGqlCall(url, request.init);
    if (gql?.docId === '28742733598710547') {
      return Response.json({
        data: {
          node: {
            id: '201',
            connected_objects: {
              edges: [makeBizDatasetEdge({
                objId: '90001',
                uiId: '301',
                relationshipToBusiness: 'AGENCY',
                viewerPermissionRequestStatus: null,
                owningBusiness: { id: '202', name: '分享方' }
              })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      });
    }
    if (gql?.docId === '28652392467728708') {
      return Response.json({
        data: { asset: { business_object_id: '90001', assetType: 'EVENTS_DATASET_NEW', owningBusiness: { id: '202', name: '分享方' } } }
      });
    }
    if (gql?.docId === '27883096114632444') {
      return Response.json({
        data: {
          business_object_rendered_in_ui: {
            __typename: 'OffsiteSignalContainerBusinessObject',
            id: '90001',
            primary_container_id: '301'
          }
        }
      });
    }
    return null;
  }]);
  const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '101' }) }, fetchImpl });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'B', bmId: '201' });
  assert.equal(auth.ok, true);
  const records = new Map();
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  const workbench = openAcceptWorkbench({ adapter: session.adapter, context: auth.context, storage });
  const review = await workbench.inspect({ agreementId: '301', sourceBmId: '202', sourceBmName: '分享方' });
  assert.equal(review.eligible, true);
  assert.equal(workbench.arm(review), true);

  const assignRes = await session.adapter.execute('assignPixel', { targetBmId: '201', pixelId: '301', adAccountId: '401' }, auth.context);
  assert.equal(assignRes.code, 'ITEM_FAILED');
  assert.ok(calls.every(call => !call.url.searchParams.has('access_token')));
  assert.ok(calls.every(call => !/[?&]access_token=|EAA[A-Z]_TEST/.test(call.url.href)));
  const graphCalls = calls.filter(call => call.url.hostname === 'adsmanager-graph.facebook.com');
  assert.ok(graphCalls.length);
  assert.ok(graphCalls.every(call =>
    call.method === 'POST' &&
    call.credentials === 'include' &&
    call.authorization === undefined &&
    call.contentType === 'application/x-www-form-urlencoded;charset=UTF-8' &&
    typeof call.params.access_token === 'string' &&
    call.params.access_token.length > 0
  ));
  const writeCalls = graphCalls.filter(call => call.url.pathname.endsWith('/301/shared_accounts') && call.isWrite);
  assert.equal(writeCalls.length, 1);
  assert.ok(!JSON.stringify([...records.values(), reports, values, assignRes, review]).includes(marker));
  assert.doesNotMatch(JSON.stringify([...records.values(), reports, values, assignRes, review]), /EAA[A-Z]_TEST|DTSG_TEST|LSD_TEST/);
  assert.ok(reports.some(([, operation, diagnostic]) =>
    operation === 'assignPixel' && diagnostic.stage === 'response' && diagnostic.status === 200 && diagnostic.code === 100));
  assert.match(assignRes.message, /100/);
});

function makeMockFetch(routes, tokens = {}) {
  const {
    eaai = 'EAAI_TEST',
    eaab = 'EAAB_TEST',
    eaag = 'EAAG_TEST',
    dtsg = 'DTSG_TEST',
    lsd = 'LSD_TEST'
  } = tokens;
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const bodyParams = init.body instanceof URLSearchParams ? init.body : null;
    const params = {
      ...Object.fromEntries(u.searchParams),
      ...(bodyParams ? Object.fromEntries(bodyParams) : {})
    };
    const method = init.method || 'GET';
    const isWrite = isGraphWrite(init);
    const contentType = init.headers?.['Content-Type'];
    calls.push({ url: u, method, isWrite, params, bodyParams, headers: init.headers, credentials: init.credentials, authorization: init.headers?.Authorization, contentType });
    if (u.pathname.includes('bootloader-endpoint')) {
      return new Response(`"access_token":"${eaai}" ["DTSGInitialData",[],{"token":"${dtsg}"}] ["LSD",[],{"token":"${lsd}"}]`);
    }
    if (u.hostname === 'adsmanager.facebook.com') {
      return new Response(`__accessToken="${eaab}"`);
    }
    if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') {
      const resolvedEaag = typeof eaag === 'function' ? eaag(u) : eaag;
      return new Response(resolvedEaag ? `,"accessToken":"${resolvedEaag}","context"` : '<html>no eaag</html>');
    }
    for (const handler of routes) {
      const res = await handler(u, { isWrite, params, bodyParams, init });
      if (res) return res;
    }
    throw new Error('Unhandled URL in mock fetch: ' + u.href);
  };
  return { calls, fetchImpl };
}

async function evidenceSession(role, readResponse, tokens = {}) {
  const { storageArea } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([
    url => url.pathname.endsWith('/me') && Response.json({ id: '101' }),
    url => url.pathname.endsWith('/me/businesses') && Response.json({ data: [{ id: '21' }, { id: '22' }] }),
    readResponse
  ], tokens);
  const env = await createEnvironment({
    readJSON, storageArea, cookiesApi: { get: async () => ({ value: '101' }) }, fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const verified = await session.verify({ mode: 'live', role, bmId: role === 'A' ? '21' : '22' });
  assert.equal(verified.ok, true);
  return { adapter: session.adapter, context: verified.context, calls };
}

test('伙伴未命中时，仅三分区 has_next_page=false 完整空命中才可判缺少权限，缺失分区保持 READ_FAILED', async () => {
  for (const complete of [false, true]) {
    const { adapter, context } = await evidenceSession('A', (url, req) => {
      const gql = parseGqlCall(url, req.init);
      if (gql?.docId === '28742733598710547') {
        return Response.json({
          data: {
            node: {
              id: '21',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '31', relationshipToBusiness: 'OWNER', owningBusiness: { id: '21' } })],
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
              id: '90001',
              primary_container_id: '31'
            }
          }
        });
      }
      if (url.hostname === 'business.facebook.com' && url.pathname === '/latest/settings/events_dataset_and_pixel') {
        return new Response(
          makePartnersHtml({
            sourceBmId: '21',
            objId: '90001',
            ...(complete ? {} : { pending: null })
          }),
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
      return null;
    });
    const evidence = await adapter.execute('readShareEvidence', { sourceBmId: '21', targetBmId: '22', pixelId: '31' }, context);
    if (complete) {
      assert.equal(evidence.ok, true);
      assert.equal(evidence.data.agencyListed, false);
      assert.equal(evidence.data.pendingAgreement, null);
      assert.deepEqual(evidence.data.permissions, { advertise: false, analyzeEvents: false });
    } else {
      assert.equal(evidence.ok, false);
      assert.equal(evidence.code, 'READ_FAILED');
    }
  }
});

test('整份资产清单的每页均须能核实所属协议', async () => {
  for (const response of [{ id: '52' }, {}]) {
    const { adapter, context } = await evidenceSession('B', () => Response.json({
      ...response, assets: { data: [{ asset_type: 'PIXEL', asset_id: '31' }] }
    }));
    const result = await readAssetList({adapter,context,kind:'agreementAssets',filters:{agreementId:'51'}});
    assert.equal(result.fullAgreement, false);
    assert.deepEqual(result.items, []);
  }
});

test('协议资产的未知类型阻断确认并屏蔽上游自由文本', async () => {
  const canary = 'untrusted-asset-type-canary';
  const { adapter, context } = await evidenceSession('B', (url, req) => {
    const gql = parseGqlCall(url, req.init);
    if (gql?.docId === '28742733598710547') {
      return Response.json({
        data: {
          node: {
            id: '22',
            connected_objects: {
              edges: [makeBizDatasetEdge({
                objId: '90001',
                uiId: '31',
                assetType: canary,
                relationshipToBusiness: 'AGENCY',
                viewerPermissionRequestStatus: null,
                owningBusiness: { id: '21' }
              })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      });
    }
    return null;
  });
  const result = await readAssetList({ adapter, context, kind: 'agreementAssets', filters: { agreementId: '31' } });
  assert.equal(result.fullAgreement, false);
  assert.deepEqual(result.items, []);
  assert.equal(JSON.stringify(result).includes(canary), false);
});

test('已配置的权限回查仅采信匹配该接收方与像素的两项明确授权', async () => {
  const context = {role:'B',accountId:'101',bmId:'22'};
  for (const identity of [{pixelId:'32',targetBmId:'22'}, {}, {pixelId:'31'}, {pixelId:'31',targetBmId:'23'}, {pixelId:'31',targetBmId:'22'}]) {
    const adapter = {execute: async () => ({ok:true,data:{...identity,permissions:{advertise:true,analyzeEvents:true}}})};
    const result = await readReceiverPermissions({adapter,context,pixelId:'31'});
    assert.equal(result.granted, identity.pixelId === '31' && identity.targetBmId === '22');
  }
});

test('浏览器通道缺少经核实的接收方逐像素权限子查询契约时，保持待核验且零网络读取', async () => {
  const { storageArea } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([
    u => u.pathname.endsWith('/me') && Response.json({ id: '101' }),
    u => u.pathname.endsWith('/me/businesses') && Response.json({ data: [{ id: '22' }] })
  ]);
  const env = await createEnvironment({
    readJSON: async file => {
      const data = await readJSON(file);
      if (file.endsWith('session-contracts.json')) {
        delete data.reads.readReceiverPermissions.graphqlQueries.statusBanner;
      }
      return data;
    },
    storageArea,
    cookiesApi: { get: async () => ({ value: '101' }) },
    fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'B', bmId: '22' });
  const previousCalls = calls.length;
  const result = await readReceiverPermissions({ adapter: session.adapter, context: auth.context, pixelId: '31' });
  assert.equal(result.granted, false);
  assert.deepEqual(result.permissions, {});
  assert.match(result.reason, /契约/);
  assert.equal(calls.length, previousCalls);
});

test('账户关联直连节点必须回显所选像素与请求来源，其他像素命中或空边均不得作为证据', async () => {
  for (const [bodyId, urlPath] of [['32', '/v16.0/31/shared_accounts'], ['31', '/v16.0/32/shared_accounts'], [undefined, undefined]]) {
    for (const data of [[{ account_id: '41' }], []]) {
      const { adapter, context } = await evidenceSession('B', url => {
        const r = Response.json({ ...(bodyId ? { id: bodyId } : {}), data });
        if (urlPath) {
          const finalUrl = new URL(url);
          finalUrl.pathname = urlPath;
          Object.defineProperty(r, 'url', { value: finalUrl.href });
        }
        return r;
      });
      const result = await adapter.execute('readAssignmentRelation', {
        targetBmId: '22', pixelId: '31', adAccountId: '41'
      }, context);
      assert.equal(result.ok, false);
    }
  }
});

test('账户关联续页缺少游标、跨像素或游标矛盾时，保持未知且不发续页请求', async () => {
  for (const metadata of [
    { page_info: { has_next_page: true, end_cursor: null } },
    { paging: { cursors: { after: 'p2' }, next: 'https://adsmanager-graph.facebook.com/v16.0/32/shared_accounts?after=p2' } },
    { paging: { cursors: { after: 'p2' }, next: 'https://adsmanager-graph.facebook.com/v16.0/31/shared_accounts?after=p2&business=23' } },
    { paging: { cursors: { after: 'p2' }, next: 'https://adsmanager-graph.facebook.com/v16.0/31/shared_accounts?after=p3' } }
  ]) {
    const { adapter, context, calls } = await evidenceSession('B', url => {
      const r = Response.json({ data: [], ...metadata });
      Object.defineProperty(r, 'url', { value: url.href });
      return r;
    });
    const result = await adapter.execute('readAssignmentRelation', {
      targetBmId: '22', pixelId: '31', adAccountId: '41'
    }, context);
    assert.equal(result.ok, false);
    assert.equal(calls.filter(call => call.url.pathname.endsWith('/shared_accounts') && call.url.searchParams.has('after')).length, 0);
  }
});

test('账户关联续页以同一像素、BM 和游标为据，正文与该页归属冲突或响应缺来源均保留未知', async () => {
  for (const outcome of ['命中', '读毕未命中', '正文冲突', '缺响应来源', '游标不符']) {
    const { adapter, context, calls } = await evidenceSession('B', url => {
      if (!url.searchParams.has('after')) {
        const first = Response.json({
          data: [],
          paging: {
            cursors: { after: 'p2' },
            next: 'https://adsmanager-graph.facebook.com/v16.0/31/shared_accounts?after=p2'
          }
        });
        Object.defineProperty(first, 'url', { value: url.href });
        return first;
      }
      const response = Response.json({
        ...(outcome === '正文冲突' ? { id: '32' } : {}),
        data: outcome === '读毕未命中' ? [] : [{ account_id: '41' }]
      });
      const finalUrl = new URL(url);
      if (outcome === '游标不符') finalUrl.searchParams.set('after', 'p3');
      if (outcome !== '缺响应来源') Object.defineProperty(response, 'url', { value: finalUrl.href });
      return response;
    });
    const result = await adapter.execute('readAssignmentRelation', {
      targetBmId: '22', pixelId: '31', adAccountId: '41'
    }, context);
    assert.equal(result.ok, ['命中', '读毕未命中'].includes(outcome));
    if (result.ok) {
      assert.equal(result.data.linked, outcome === '命中');
      const nextCall = calls.find(c => c.url.pathname.endsWith('/31/shared_accounts') && c.url.searchParams.has('after'));
      assert.equal(nextCall.url.searchParams.get('after'), 'p2');
      assert.equal(nextCall.url.searchParams.get('business'), '22');
      assert.equal(nextCall.bodyParams.has('after'), false);
      assert.equal(nextCall.bodyParams.has('business'), false);
      assert.equal(nextCall.bodyParams.get('method'), 'get');
      assert.equal(nextCall.url.searchParams.has('access_token'), false);
      assert.equal(nextCall.params.method, 'get');
      assert.ok(nextCall.params.access_token);
    }
  }
});

test('伙伴列表明确回显另一像素时，即使命中伙伴也不能确认本像素已获权', async () => {
  const { adapter, context } = await evidenceSession('A', () => Response.json({
    id:'32', assigned_partners:{data:[{account_id:'22',permitted_tasks:['ADVERTISE','ANALYZE']}]}
  }));
  const result = await adapter.execute('readShareEvidence',{sourceBmId:'21',targetBmId:'22',pixelId:'31'},context);
  assert.equal(result.ok,false);
});

test('协议状态缺少协议或接收方编号时，不能核实已接受', async () => {
  for (const identity of [{ id: '51' }, { to: {id:'22'} }, {id:'52',to:{id:'22'}}, {id:'51',to:{id:'23'}}]) {
    const { adapter, context } = await evidenceSession('B', () => Response.json({
      ...identity, from: {id:'21'}, request_status: 'APPROVED'
    }));
    const result = await adapter.execute('readAgreementStatus', {agreementId:'51',targetBmId:'22'}, context);
    assert.equal(result.ok, false);
  }
});

for (const outcome of ['第二页命中', '全部读毕未命中', '续页失败', '续页归属不符', '续页游标不符', '续页缺少游标', '首页缺少续页游标', '正文BM不符', '横幅互证不符']) {
  test('按像素筛选单资产待接受列表，BizKit 多页遍历时' + outcome, async () => {
    const { adapter, context, calls } = await evidenceSession('B', (url, req) => {
      const gql = parseGqlCall(url, req.init);
      if (!gql) return null;
      if (gql.docId === '28742733598710547') {
        if (!gql.variables.cursor) {
          return Response.json({
            data: {
              node: {
                id: outcome === '正文BM不符' ? '99' : '22',
                connected_objects: {
                  edges: [makeBizDatasetEdge({
                    objId: '90001',
                    uiId: '30',
                    relationshipToBusiness: 'OWNER',
                    owningBusiness: { id: '22' }
                  })],
                  page_info: { has_next_page: true, end_cursor: outcome === '首页缺少续页游标' ? null : 'page-2' }
                }
              }
            }
          });
        }
        if (outcome === '续页失败') return Response.json({}, { status: 500 });
        const cursor = outcome === '续页游标不符' ? 'page-2' : (outcome === '续页缺少游标' ? null : 'terminal');
        const hasNext = ['续页游标不符', '续页缺少游标'].includes(outcome);
        return Response.json({
          data: {
            node: {
              id: outcome === '续页归属不符' ? '99' : '22',
              connected_objects: {
                edges: [makeBizDatasetEdge({
                  objId: '90002',
                  uiId: outcome === '第二页命中' || outcome === '横幅互证不符' ? '31' : '32',
                  relationshipToBusiness: 'AGENCY',
                  viewerPermissionRequestStatus: null,
                  owningBusiness: { id: '21', name: '分享方' }
                })],
                page_info: { has_next_page: hasNext, end_cursor: cursor }
              }
            }
          }
        });
      }
      if (gql.docId === '28652392467728708') {
        return Response.json({
          data: {
            asset: {
              business_object_id: gql.variables.assetID,
              assetType: 'EVENTS_DATASET_NEW',
              owningBusiness: { id: '21', name: '分享方' }
            }
          }
        });
      }
      if (gql.docId === '27883096114632444') {
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: gql.variables.assetID,
              primary_container_id: outcome === '横幅互证不符' ? '39' : (gql.variables.assetID === '90002' && ['第二页命中', '续页游标不符', '续页缺少游标'].includes(outcome) ? '31' : '32')
            }
          }
        });
      }
      return null;
    });
    const result = await readAssetList({ adapter, context, kind: 'agreements', filters: { pixelId: '31' } });
    assert.deepEqual(result.items.map(item => item.agreementId), outcome === '第二页命中' ? ['31'] : []);
    assert.equal(result.complete, ['第二页命中', '全部读毕未命中'].includes(outcome));
    const listCalls = calls.filter(call => parseGqlCall(call.url, { body: call.bodyParams })?.docId === '28742733598710547');
    assert.equal(listCalls.length, ['首页缺少续页游标', '正文BM不符'].includes(outcome) ? 1 : 2);
    if (!result.complete) assert.match(result.message, /完整性未知|所属|接收方 BM/);
  });
}

test('真实模式自动探测 c_user 启用浏览器会话通道；无连接且无 c_user 时零网络返回 AUTH_MISSING', async () => {
  const { storageArea } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([]);
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => null },
    fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const res = await session.verify({ mode: 'live' });
  assert.equal(res.code, 'AUTH_MISSING');
  assert.equal(res.message, '缺少当前身份的 Graph 授权配置');
  assert.equal(calls.length, 0);
});

test('存在本地 Graph 连接配置时优先走官方 Graph 通道', async () => {
  const { storageArea } = makeStorage({
    [CONNECTION_KEY]: {
      graphBaseUrl: 'https://graph.facebook.com/v24.0',
      accessToken: 'official-token',
      accountId: '101',
      bmId: '201',
      role: 'A'
    }
  });
  const { calls, fetchImpl } = makeMockFetch([
    u => u.hostname === 'graph.facebook.com' && u.pathname === '/v24.0/me' && Response.json({ id: '101', name: 'Official' }),
    u => u.hostname === 'graph.facebook.com' && u.pathname === '/v24.0/me/businesses' && Response.json({ data: [{ id: '201', name: 'Official BM' }] })
  ]);
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '99999' }) },
    fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const res = await session.verify({ mode: 'live' });
  assert.equal(res.ok, true);
  assert.equal(res.context.accountId, '101');
  assert.ok(calls.every(c => c.url.hostname === 'graph.facebook.com'));
});

test('浏览器会话真实模式覆盖 A 端与 B 端完整业务接口及分页/业务编号铁律', async t => {
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  const { storageArea, values } = makeStorage();
  let shared = false;
  let accepted = false;
  let assigned = false;
  const { calls, fetchImpl } = makeMockFetch([
    (u, req) => {
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: '测试员' });
      if (u.pathname === '/v16.0/me/businesses') {
        return Response.json({
          data: [
            { id: '20001', name: '分享方 BM', sharing_eligibility_status: 'ENABLED' },
            { id: '20002', name: '接收方 BM', sharing_eligibility_status: 'ENABLED' }
          ]
        });
      }
      if (u.pathname === '/v16.0/20001/owned_pixels') {
        return Response.json({
          data: [{ id: '30001', name: '核心像素' }],
          paging: { cursors: { after: 'non_empty_cursor_on_last_page' } }
        });
      }
      if (u.pathname === '/v16.0/20001/client_pixels') {
        return Response.json({ data: [] });
      }
      if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/events_dataset_and_pixel') {
        return new Response(makePartnersHtml({
          sourceBmId: '20001',
          objId: '90001',
          pending: shared ? makePartnerPartition([makePartnerEdge('20002', { pending: true })]) : makePartnerPartition()
        }), { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      if (u.pathname === '/api/graphql/') {
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '28742733598710547') {
          const isSender = gql.variables.businessID === '20001';
          return Response.json({
            data: {
              node: {
                id: gql.variables.businessID,
                connected_objects: {
                  edges: [makeBizDatasetEdge({
                    objId: '90001',
                    uiId: '30001',
                    relationshipToBusiness: isSender ? 'OWNER' : 'AGENCY',
                    viewerPermissionRequestStatus: isSender ? null : (accepted ? 'GRANTED' : null),
                    owningBusiness: { id: '20001', name: '分享方 BM' },
                    name: '核心像素'
                  })],
                  page_info: { has_next_page: false, end_cursor: 'stale_cursor_must_stop' }
                }
              }
            }
          });
        }
        if (gql?.docId === '28652392467728708') {
          return Response.json({
            data: {
              asset: accepted ? null : {
                business_object_id: '90001',
                assetType: 'EVENTS_DATASET_NEW',
                owningBusiness: { id: '20001', name: '分享方 BM' }
              }
            }
          });
        }
        if (gql?.docId === '27883096114632444') {
          return Response.json({
            data: {
              business_object_rendered_in_ui: {
                __typename: 'OffsiteSignalContainerBusinessObject',
                id: '90001',
                primary_container_id: '30001'
              }
            }
          });
        }
        if (gql?.docId === '27839253259098711') {
          shared = true;
          return Response.json({
            data: {
              business_settings_add_partner_to_asset_connection: {
                results: [{ result_type: 'SUCCESS' }]
              }
            }
          });
        }
      }
      if (u.pathname === '/v16.0/20002' && req.params.fields?.includes('owned_ad_accounts')) {
        return Response.json({
          owned_ad_accounts: { data: [{ id: 'act_40001', account_id: '40001', name: '投放户1', account_status: 1 }] },
          client_ad_accounts: { data: [{ id: 'act_40002', account_id: '40002', name: '停用户2', account_status: 2 }] }
        });
      }
      if (u.pathname === '/v16.0/act_40001') {
        return Response.json({ account_id: '40001', name: '投放户1', account_status: 1 });
      }
      if (u.pathname === '/v16.0/act_40002') {
        return Response.json({ account_id: '40002', name: '停用户2', account_status: 2 });
      }
      if (u.pathname === '/v16.0/30001/shared_accounts' && !req.isWrite) {
        const response = Response.json({ data: assigned ? [{ account_id: '40001', name: '投放户1' }] : [] });
        Object.defineProperty(response, 'url', { value: u.href });
        return response;
      }
      if (u.pathname === '/v16.0/30001/shared_accounts' && req.isWrite) {
        assigned = true;
        return Response.json({ success: true });
      }
      return null;
    }
  ], {
    eaai: 'EAAI_CANARY_OK',
    eaab: 'EAAB_CANARY_OK',
    eaag: 'EAAG_CANARY_OK',
    dtsg: 'DTSG_CANARY_OK',
    lsd: 'LSD_CANARY_OK'
  });

  const env = await createEnvironment({
    readJSON,
    features: [{ contracts: await readJSON('features/accept.contracts.json') }],
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);

  // A 端核验与分享
  const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(aAuth.ok, true);
  assert.equal(aAuth.context.businesses.length, 2);

  const ownedPixels = await session.adapter.execute('listPixels', { cursor: null, businessId: '99999' }, aAuth.context);
  assert.equal(ownedPixels.data.page_info.end_cursor, 'client:');
  const clientPixels = await session.adapter.execute('listPixels', { cursor: 'client:', businessId: '99999' }, aAuth.context);
  assert.equal(clientPixels.data.page_info.has_next_page, false);
  assert.equal(clientPixels.data.confirmedAbsent.businessId, '99999');

  const sourceCheck = await session.adapter.execute('checkShareSource', { sourceBmId: '20001' }, aAuth.context);
  assert.equal(sourceCheck.data.allowed, true);

  // 铁律 #4：checkShareTarget 不允许判外部 BM 不存在
  const targetCheck = await session.adapter.execute('checkShareTarget', { sourceBmId: '20001', targetBmId: '20002' }, aAuth.context);
  assert.deepEqual(targetCheck.data, { sourceBmId: '20001', targetBmId: '20002', scope: 'partners', exists: null });

  const preShare = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
  assert.equal(preShare.data.agencyListed, false);
  assert.deepEqual(preShare.data.permissions, { advertise: false, analyzeEvents: false });
  assert.equal(preShare.data.pendingAgreement, null);

  const sharedRes = await session.adapter.execute('sharePixel', {
    sourceBmId: '20001',
    targetBmId: '20002',
    pixelId: '30001',
    permissions: ['advertise', 'analyzeEvents'],
    priorRelationship: { sourceBmId: '20001', targetBmId: '20002', status: 'none' }
  }, aAuth.context);
  assert.equal(sharedRes.ok, true);
  assert.equal(sharedRes.data.acknowledged, true);
  assert.equal(sharedRes.data.outcome, 'direct');

  // 切换 B 端接收与分配
  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(bAuth.ok, true);

  const pending = await session.adapter.execute('listPendingAgreements', { cursor: null }, bAuth.context);
  assert.equal(pending.data.items[0].agreementId, '30001');
  assert.deepEqual(pending.data.items[0].pixelIds, ['30001']);
  assert.equal(pending.data.items[0].statusLabel, '待 B 接受');

  const assets = await session.adapter.execute('listAgreementAssets', { agreementId: '30001', cursor: null }, bAuth.context);
  assert.equal(assets.data.items[0].businessId, '30001'); // P1 而非 OBJ1
  assert.equal(assets.data.page_info.has_next_page, false); // 即使 end_cursor 非空也停止

  const statusBefore = await session.adapter.execute('readAgreementStatus', { agreementId: '30001', targetBmId: '20002' }, bAuth.context);
  assert.equal(statusBefore.data.status, 'pending');

  const permsBefore = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
  assert.equal(permsBefore.code, 'READ_FAILED');
  assert.match(permsBefore.message, /权限待核验/);

  const acceptRes = await session.adapter.execute('acceptAgreement', {
    agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001']
  }, bAuth.context);
  // 模拟尚未实际在平台侧生效时（写后回查仍为 pending），严格返回 RESULT_UNKNOWN 而非伪造成功
  assert.equal(acceptRes.ok, false);
  assert.equal(acceptRes.code, 'RESULT_UNKNOWN');

  // 模拟接受生效后回查转为 accepted 且可读取投放权限
  accepted = true;
  const statusAfter = await session.adapter.execute('readAgreementStatus', { agreementId: '30001', targetBmId: '20002' }, bAuth.context);
  assert.equal(statusAfter.data.status, 'accepted');

  const perms = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
  assert.equal(perms.ok, true);
  assert.deepEqual(perms.data.permissions, { advertise: true, analyzeEvents: true });

  const accounts = await session.adapter.execute('listAdAccounts', { cursor: null }, bAuth.context);
  assert.deepEqual(accounts.data.items.map(i => i.businessId), ['40001', '40002']);

  const operableAccount = await session.adapter.execute('readAssignmentAccount', { targetBmId: '20002', adAccountId: '40001' }, bAuth.context);
  const disabledAccount = await session.adapter.execute('readAssignmentAccount', { targetBmId: '20002', adAccountId: '40002' }, bAuth.context);
  assert.equal(operableAccount.data.operable, true);
  assert.equal(disabledAccount.data.operable, false);

  const relBefore = await session.adapter.execute('readAssignmentRelation', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context);
  assert.equal(relBefore.data.linked, false);

  const assignRes = await session.adapter.execute('assignPixel', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context);
  assert.equal(assignRes.data.acknowledged, true);
  const assignCall = calls.find(c => c.url.pathname === '/v16.0/30001/shared_accounts' && c.isWrite);
  assert.equal(assignCall.method, 'POST');
  assert.equal(assignCall.authorization, undefined);
  assert.equal(assignCall.params.access_token, 'EAAB_CANARY_OK');
  assert.equal(assignCall.params.method, 'POST');
  assert.equal(assignCall.url.searchParams.has('access_token'), false);
  assert.equal(assignCall.params.business, '20002');
  assert.equal(assignCall.params.account_id, '40001');

  const relAfter = await session.adapter.execute('readAssignmentRelation', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context);
  assert.equal(relAfter.data.linked, true);

  const outputs = [
    aAuth, ownedPixels, clientPixels, sourceCheck, targetCheck, preShare, sharedRes,
    bAuth, pending, assets, statusBefore, acceptRes, permsBefore, statusAfter, perms, accounts,
    operableAccount, disabledAccount, relBefore, assignRes, relAfter
  ];
  assert.ok(calls.every(call => !/[?&]access_token=/i.test(call.url.href)));
  assert.doesNotMatch(
    JSON.stringify([calls.map(c => c.url.href), values, reports, outputs]),
    /EAA[A-Z]_CANARY_OK|DTSG_CANARY_OK|LSD_CANARY_OK/
  );
});

test('旧分享配置选择未经验证的写分支时，适配器禁用操作且没有业务写请求', async () => {
  const { calls, fetchImpl } = makeMockFetch([u => {
    if (u.pathname === '/v16.0/me') return Response.json({ id: '10001' });
    if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001' }] });
    return null;
  }]);
  const env = await createEnvironment({
    readJSON: async file => {
      const config = await readJSON(file);
      if (file.endsWith('session-contracts.json')) config.writes.sharePixel.strategy = 'graph';
      return config;
    },
    storageArea: makeStorage().storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(auth.ok, true);
  const gate = session.adapter.availability('sharePixel');
  assert.equal(gate.ok, false);
  const response = await session.adapter.execute('sharePixel', {
    sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
  }, auth.context);
  assert.equal(response.code, gate.code);
  assert.equal(calls.filter(call => call.isWrite).length, 0);
});

test('verifyIdentity 仅接受同一身份下独立核实的账号与 BM 清单', async () => {
  // 场景 1：bootloader-endpoint 无 EAAI（且含 checkpoint 模块字符串），自动回退到 EAAB 完成 verifyIdentity 与 listAdAccounts
  {
    const { storageArea } = makeStorage();
    const tokensSeen = [];
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        const body = init.body instanceof URLSearchParams ? init.body : null;
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('for (;;);{"modules":["checkpoint_data","two_step_verification"]}');
        }
        if (u.hostname === 'adsmanager.facebook.com') {
          return new Response('window.__accessToken="EAAB_FALLBACK";');
        }
        if (u.pathname === '/v16.0/me') {
          assert.equal(init.headers?.Authorization, undefined);
          tokensSeen.push(body?.get('access_token'));
          return Response.json({ id: '10001', name: '回退用户' });
        }
        if (u.pathname === '/v16.0/me/businesses') {
          return Response.json({ data: [{ id: '20001', name: '回退 BM' }] });
        }
        if (u.pathname === '/v16.0/20001') {
          assert.equal(init.headers?.Authorization, undefined);
          tokensSeen.push(body?.get('access_token'));
          return Response.json({
            owned_ad_accounts: { data: [{ account_id: '40001', name: '账户1', account_status: 1 }] },
            client_ad_accounts: { data: [] }
          });
        }
        throw new Error('Unexpected URL ' + u.href + ' ' + init.method);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'B' });
    assert.equal(auth.ok, true);
    assert.equal(auth.context.bmId, '20001');
    const accounts = await session.adapter.execute('listAdAccounts', { cursor: null }, auth.context);
    assert.deepEqual(accounts.data.items.map(i => i.businessId), ['40001']);
    assert.deepEqual(tokensSeen, ['EAAB_FALLBACK', 'EAAB_FALLBACK']);
  }

  // 场景 2：EAAI 与 EAAB 均不可用，回退到 business.facebook.com/settings/ 提取 EAAG
  {
    const { storageArea } = makeStorage();
    let seenToken = '';
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        const body = init.body instanceof URLSearchParams ? init.body : null;
        if (u.pathname.includes('bootloader-endpoint')) return new Response('for (;;);{}');
        if (u.hostname === 'adsmanager.facebook.com') return new Response('<html>no token</html>');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/') {
          return new Response(',"accessToken":"EAAG_FALLBACK","context"');
        }
        if (u.pathname === '/v16.0/me') {
          assert.equal(init.headers?.Authorization, undefined);
          seenToken = body?.get('access_token') ?? '';
          return Response.json({ id: '10001', name: 'EAAG 用户' });
        }
        if (u.pathname === '/v16.0/me/businesses') {
          return Response.json({ data: [{ id: '20002', name: 'EAAG BM' }] });
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A' });
    assert.equal(auth.ok, true);
    assert.equal(seenToken, 'EAAG_FALLBACK');
    assert.equal(auth.context.bmId, '20002');
  }

  // 缺乏账号证据时，BM 列表不能核实账号。
  {
    const { storageArea } = makeStorage();
    let gqlPayload = null;
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) return new Response('for (;;);{}');
        if (u.hostname === 'adsmanager.facebook.com') return new Response('<html>no token</html>');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') {
          return new Response('["DTSGInitialData",[],{"token":"DTSG_BIZ_ONLY"},258]');
        }
        if (u.pathname === '/api/graphql/') {
          gqlPayload = Object.fromEntries(init.body);
          return Response.json({
            data: {
              viewer: {
                meta_business_scoping: {
                  business_scopes: {
                    edges: [{ node: { scope_id: '20009', scope_name: 'GraphQL BM' } }]
                  }
                }
              }
            }
          });
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'B' });
    assert.equal(auth.ok, false);
    assert.equal(session.context, null);
    assert.equal(gqlPayload, null);
  }
});

test('活跃写入收到 HTTP 200 错误时保留允许的数值错误码和本地说明，acceptAgreement 保持原生引导零发送', async () => {
  {
    const { storageArea } = makeStorage();
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
        }
        if (u.hostname === 'adsmanager.facebook.com') return new Response('__accessToken="EAAB_TEST"');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') {
          return new Response(',"accessToken":"EAAG_TEST","context"');
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'A' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
        const isWrite = isGraphWrite(init);
        if (u.pathname === '/api/graphql/') {
          const gql = parseGqlCall(u, init);
          if (gql?.docId === '28742733598710547') {
            return Response.json({
              data: {
                node: {
                  id: '20001',
                  connected_objects: {
                    edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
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
                  id: '90001',
                  primary_container_id: '30001'
                }
              }
            });
          }
          if (gql?.docId === '27839253259098711') {
            return Response.json({
              error: {
                code: 2635,
                error_subcode: 1815001,
                message: 'raw meta message',
                error_user_msg: '该来源 BM 暂不可分享此像素'
              }
            });
          }
        }
        if (u.pathname === '/v16.0/30001' && isWrite) {
          return Response.json({ error: { code: 2635, error_subcode: 99, message: '账户受限' } });
        }
        if (u.pathname === '/v16.0/30001/shared_accounts' && isWrite) {
          return Response.json({ error: { code: 2635, error_subcode: 99, message: '账户受限' } });
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const shareFail = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, aAuth.context);
    assert.equal(shareFail.code, 'ITEM_FAILED');
    assert.equal(shareFail.diagnostic?.code, 2635);
    assert.doesNotMatch(shareFail.message, /HTTP 200/);
    assert.ok(!shareFail.message.includes('该来源 BM 暂不可分享此像素'));

    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const acceptFail = await session.adapter.execute('acceptAgreement', {
      agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001']
    }, bAuth.context);
    assert.equal(acceptFail.code, 'ITEM_FAILED');
    assert.equal(acceptFail.diagnostic?.code, 2635);
    assert.doesNotMatch(acceptFail.message, /HTTP 200/);

    const assignFail = await session.adapter.execute('assignPixel', {
      targetBmId: '20002', pixelId: '30001', adAccountId: '40001'
    }, bAuth.context);
    assert.equal(assignFail.code, 'ITEM_FAILED');
    assert.equal(assignFail.diagnostic?.code, 2635);
    assert.doesNotMatch(assignFail.message, /HTTP 200/);
    assert.ok(!assignFail.message.includes('账户受限'));
  }

});

test('分享收到 HTTP 200 中的身份失效、安全验证或限流信号时，同一身份后续操作停发', async () => {
  for (const [error, expected] of [
    [{code:190}, 'AUTH_EXPIRED'],
    [{code:190, error_subcode:459}, 'SECURITY_CHALLENGE'],
    [{code:613}, 'RATE_LIMITED']
  ]) {
    const baseRoutes = makeShareEvidenceRoutes();
    const { calls, fetchImpl } = makeMockFetch([
      (url, req) => {
        const gql = parseGqlCall(url, req.init);
        if (gql?.docId === '27839253259098711') return Response.json({ error });
        return null;
      },
      ...baseRoutes
    ]);
    const env = await createEnvironment({
      readJSON, storageArea:makeStorage().storageArea,
      cookiesApi:{get:async () => ({value:'10001'})}, fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode:'live', role:'A', bmId:'20001' });
    const input = {sourceBmId:'20001',targetBmId:'20002',pixelId:'30001',permissions:['advertise','analyzeEvents']};
    assert.equal(auth.ok, true);
    const first = await session.adapter.execute('sharePixel', input, auth.context);
    assert.equal(first.code, expected);
    const next = await session.adapter.execute('sharePixel', {...input,pixelId:'30002'}, auth.context);
    assert.equal(next.code, expected);
    assert.equal(calls.filter(call => parseGqlCall(call.url, { body: call.bodyParams })?.docId === '27839253259098711').length, 1);
  }
});

test('人工确认分享后，平台拒绝权限会终止本项且只发送一次业务写入', async () => {
  const baseRoutes = makeShareEvidenceRoutes();
  const { calls, fetchImpl } = makeMockFetch([
    (url, req) => {
      const gql = parseGqlCall(url, req.init);
      if (gql?.docId === '27839253259098711') {
        return Response.json({ error: { code: 200, message: 'Permission denied' } });
      }
      return null;
    },
    ...baseRoutes
  ]);
  const env = await createEnvironment({
    readJSON, storageArea: makeStorage().storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(auth.ok, true);
  const result = await session.adapter.execute('sharePixel', {
    sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
  }, auth.context);
  assert.equal(result.code, 'ITEM_FAILED');
  assert.equal(calls.filter(call => parseGqlCall(call.url, { body: call.bodyParams })?.docId === '27839253259098711').length, 1);
});

test('落实 V1-RETRO 4 项边界加固：字段缺失不判否、GraphQL 须有正例确认、存储异常不切换通道、分页与包装 ID 严格校验', async () => {
  // 1) environment.mjs: storageArea.get 抛错时返回 CONFIG_UNAVAILABLE，不回退到浏览器会话
  {
    let fetches = 0;
    const brokenStorage = {
      get: async () => { throw new Error('storage corrupted'); }
    };
    const env = await createEnvironment({
      readJSON,
      storageArea: brokenStorage,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async () => { fetches++; return new Response(''); }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const res = await session.verify({ mode: 'live' });
    assert.equal(res.code, 'CONFIG_UNAVAILABLE');
    assert.equal(fetches, 0);
  }

  // 2) readShareEvidence / readAssignmentRelation 字段缺失或分页损坏返回 READ_FAILED；
  //    listAgreementAssets 包装对象 ID 不回退到 row.id；损坏 paging 标为未知末页
  {
    const { storageArea } = makeStorage();
    let mode = 'missing-fields';
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        const fields = readGraphParam(u, init, 'fields');
        if (u.pathname.includes('bootloader-endpoint')) return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
        if (u.hostname === 'adsmanager.facebook.com') return new Response('__accessToken="EAAB_TEST"');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') return new Response(',"accessToken":"EAAG_TEST","context"');
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'U' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
        if (u.pathname === '/v16.0/30001' && fields?.includes('assigned_partners')) {
          if (mode === 'missing-fields') return Response.json({ id: '30001' });
          return Response.json({ assigned_partners: { data: [], paging: { next: 'https://adsmanager-graph.facebook.com/v16.0/next' } } });
        }
        if (u.pathname === '/v16.0/30001/agencies') {
          const response = Response.json({});
          Object.defineProperty(response, 'url', { value: u.href });
          return response;
        }
        if (u.pathname === '/v16.0/30001/shared_accounts') {
          const response = Response.json(mode === 'missing-fields' ? {} : { data: [], paging: null });
          Object.defineProperty(response, 'url', { value: u.href });
          return response;
        }
        if (u.pathname === '/api/graphql/') {
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges: [{ node: { id: '999999', assetType: 'EVENTS_DATASET_NEW', relationshipToBusiness: 'AGENCY' } }],
                  page_info: { has_next_page: 'false' }
                }
              }
            }
          });
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    assert.equal((await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context)).code, 'READ_FAILED');
    mode = 'corrupt-paging';
    assert.equal((await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context)).code, 'READ_FAILED');

    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    mode = 'missing-fields';
    assert.equal((await session.adapter.execute('readAssignmentRelation', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context)).code, 'READ_FAILED');
    mode = 'corrupt-paging';
    assert.equal((await session.adapter.execute('readAssignmentRelation', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context)).code, 'READ_FAILED');

    const assets = await session.adapter.execute('listAgreementAssets', { agreementId: '30001', cursor: null }, bAuth.context);
    assert.equal(assets.ok, false);
    assert.equal(assets.code, 'AGREEMENT_UNVERIFIED');
  }

});

test('B 端单资产待接受在工作台保持零写入引导，原生条款确认后刷新转为 accepted 且可读取投放权限', async () => {
  const { storageArea } = makeStorage();
  let nativeAccepted = false;
  let postWrites = 0;
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
      const gql = parseGqlCall(u, init);
      if (gql?.docId === '28742733598710547') {
        return Response.json({
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [makeBizDatasetEdge({
                  objId: '90001',
                  uiId: '30001',
                  relationshipToBusiness: 'AGENCY',
                  viewerPermissionRequestStatus: nativeAccepted ? 'GRANTED' : null,
                  owningBusiness: { id: '20001', name: 'BM1' }
                })],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      if (gql?.docId === '28652392467728708') {
        return Response.json({
          data: {
            asset: nativeAccepted ? null : {
              business_object_id: '90001',
              assetType: 'EVENTS_DATASET_NEW',
              owningBusiness: { id: '20001', name: 'BM1' }
            }
          }
        });
      }
      if (gql?.docId === '27883096114632444') {
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: '90001',
              primary_container_id: '30001'
            }
          }
        });
      }
      if (isGraphWrite(init)) {
        postWrites++;
      }
      throw new Error('Unexpected URL ' + u.href);
    }
  });
  const session = new WorkbenchSession(env.adapterFor);
  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  const records = new Map();
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  const workbench = openAcceptWorkbench({ adapter: session.adapter, context: bAuth.context, storage });
  const review = await workbench.inspect({ agreementId: '30001', sourceBmId: '20001', sourceBmName: 'BM1' });
  assert.equal(review.eligible, true);
  assert.equal(workbench.arm(review), true);

  nativeAccepted = true;
  const refreshedStatus = await session.adapter.execute('readAgreementStatus', { agreementId: '30001', targetBmId: '20002' }, bAuth.context);
  assert.equal(refreshedStatus.ok, true);
  assert.equal(refreshedStatus.data.status, 'accepted');
  const perms = await readReceiverPermissions({ adapter: session.adapter, context: bAuth.context, pixelId: '30001' });
  assert.equal(perms.granted, true);
});

test('readShareEvidence 切至 BizKit 伙伴分区只读，readAssignmentRelation 仍支持省略空嵌套边补查直连边', async () => {
  const { storageArea } = makeStorage();
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      const fields = readGraphParam(u, init, 'fields');
      if (u.pathname.includes('bootloader-endpoint')) return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      if (u.hostname === 'adsmanager.facebook.com') return new Response('__accessToken="EAAB_TEST"');
      if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') return new Response(',"accessToken":"EAAG_BM_20001","context"');
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'U' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
      const gql = parseGqlCall(u, init);
      if (gql?.docId === '28742733598710547') {
        return Response.json({
          data: {
            node: {
              id: '20001',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } })],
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
              id: '90001',
              primary_container_id: '30001'
            }
          }
        });
      }
      if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/events_dataset_and_pixel') {
        return new Response(makePartnersHtml({
          sourceBmId: '20001',
          objId: '90001',
          partialAccess: makePartnerPartition([makePartnerEdge('20002')])
        }), { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      if (u.pathname === '/v16.0/30001/shared_accounts') {
        const response = Response.json({ data: [] });
        Object.defineProperty(response,'url',{value:u.href});
        return response;
      }
      throw new Error('Unexpected URL ' + u.href);
    }
  });
  const session = new WorkbenchSession(env.adapterFor);
  const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const shareEvidence = await session.adapter.execute('readShareEvidence', {
    sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
  }, aAuth.context);
  assert.equal(shareEvidence.ok, true);
  assert.equal(shareEvidence.data.agencyListed, true);
  assert.deepEqual(shareEvidence.data.permissions, {});
  assert.equal(shareEvidence.data.pendingAgreement, undefined);

  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  const relation = await session.adapter.execute('readAssignmentRelation', {
    targetBmId: '20002', pixelId: '30001', adAccountId: '40001'
  }, bAuth.context);
  assert.equal(relation.ok, true);
  assert.equal(relation.data.linked, false);
});

test('readShareEvidence 在 Step1 多页列表识别无 uiId 资产并经 statusBanner 互证后读取伙伴分区', async () => {
  const { storageArea } = makeStorage();
  let htmlCalls = 0;
  const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
    listPages: [
      {
        data: {
          node: {
            id: '20001',
            connected_objects: {
              edges: [makeBizDatasetEdge({ objId: '90002', uiId: '30002', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } })],
              page_info: { has_next_page: true, end_cursor: 'p2' }
            }
          }
        }
      },
      {
        data: {
          node: {
            id: '20001',
            connected_objects: {
              edges: [makeBizDatasetEdge({ objId: '90001', uiId: undefined, relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      }
    ],
    partnersResponse: () => {
      htmlCalls++;
      return makePartnersHtml({
        pending: makePartnerPartition([makePartnerEdge('20002', { pending: true })])
      });
    }
  }));
  const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
  const session = new WorkbenchSession(env.adapterFor);
  const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  const res = await session.adapter.execute('readShareEvidence', {
    sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
  }, aAuth.context);
  assert.equal(res.ok, true);
  assert.equal(htmlCalls, 1);
  assert.equal(res.data.pendingAgreement.agreementId, '30001');
});

test('readShareEvidence 缺少 fb_dtsg 或 HTML 拉取期间 c_user 切换时 fail-closed', async () => {
  // 1) 缺 fb_dtsg -> AUTH_EXPIRED 且零 HTML 拉取
  {
    const { storageArea } = makeStorage();
    let htmlCalls = 0;
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) return new Response('"access_token":"EAAI_TEST" ["LSD",[],{"token":"LSD_ONLY"}]');
        if (u.hostname === 'adsmanager.facebook.com') return new Response('<html>no dtsg</html>');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/') return new Response('<html>no dtsg</html>');
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001' }] });
        if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/events_dataset_and_pixel') {
          htmlCalls++;
          return new Response('');
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
    assert.equal(res.code, 'AUTH_EXPIRED');
    assert.equal(htmlCalls, 0);
  }

  // 2) HTML 拉取返回期间 c_user 切换 -> IDENTITY_UNVERIFIED
  {
    let currentUser = '10001';
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: () => {
        currentUser = '10002';
        return makePartnersHtml();
      }
    }));
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: currentUser }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
    assert.equal(res.code, 'IDENTITY_UNVERIFIED');
  }
});

test('session-contracts.json 已移除 V2 accept_invitation 错配标识与失效 doc_id，且误配或缺失 graphql 契约时拒发', async () => {
  const raw = await readFile(new URL('../extension/config/session-contracts.json', import.meta.url), 'utf8');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.writes.acceptAgreement.strategy, 'graph');
  assert.equal(parsed.writes.acceptAgreement.constants?.request_status, 'APPROVE');
  assert.equal(parsed.writes.acceptAgreement.graphql, undefined);
  assert.equal(raw.includes('6857625997606127'), false);
  assert.equal(raw.includes('accept_invitation'), false);
  assert.equal(raw.includes('24040566188906095'), false);

  for (const mutate of [
    data => { delete data.reads.readReceiverPermissions.graphqlQueries.assetList; },
    data => { data.reads.readReceiverPermissions.graphqlQueries.assetList = { friendlyName: 'accept_invitation', docId: '24040566188906095' }; }
  ]) {
    const { storageArea } = makeStorage();
    const { calls, fetchImpl } = makeMockFetch([
      url => url.pathname === '/v16.0/me' && Response.json({ id: '10001', name: 'B' }),
      url => url.pathname === '/v16.0/me/businesses' && Response.json({ data: [{ id: '20002', name: 'BM2' }] })
    ]);
    const env = await createEnvironment({
      readJSON: async file => {
        const data = await readJSON(file);
        if (file.endsWith('session-contracts.json')) mutate(data);
        return data;
      },
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    assert.equal(bAuth.ok, true);
    const res = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(res.code, 'CONTRACT_UNCONFIGURED');
    assert.equal(calls.filter(c => c.url.pathname === '/api/graphql/').length, 0);
  }
});

test('callBizGraphql 按现网 HAR 补齐请求头、现算 jazoest、身份基座与可选参数并防 undefined 注入', async () => {
  for (const withOptional of [true, false]) {
    const { storageArea } = makeStorage();
    const gqlCalls = [];
    const env = await createEnvironment({
      readJSON: async file => {
        const data = await readJSON(file);
        if (file.endsWith('session-contracts.json') && withOptional) {
          data.reads.readReceiverPermissions.graphqlQueries.assetList.crn = 'comet.fbweb.BizWebTestRoute';
          data.reads.readReceiverPermissions.graphqlQueries.statusBanner.crn = 'comet.fbweb.BizWebTestRoute';
        }
        return data;
      },
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) {
          const siteData = withOptional
            ? '{"haste_session":"HS_CANARY","client_revision":1018765432,"__spin_r":1018765432,"__spin_b":"trunk","__spin_t":1732800000}'
            : '{"haste_session":"undefined","__spin_b":""}';
          return new Response(
            `"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_CANARY"}] ["LSD",[],{"token":"LSD_CANARY"}] "jazoest":"299999" ${siteData}`
          );
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        if (u.pathname === '/api/graphql/') {
          gqlCalls.push({ url: u, headers: init.headers, bodyParams: init.body });
          const gql = parseGqlCall(u, init);
          if (gql.docId === '28742733598710547') {
            return Response.json({
              data: {
                node: {
                  id: '20002',
                  connected_objects: {
                    edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                    page_info: { has_next_page: false, end_cursor: null }
                  }
                }
              }
            });
          }
          if (gql.docId === '27883096114632444') {
            return Response.json({
              data: {
                business_object_rendered_in_ui: {
                  __typename: 'OffsiteSignalContainerBusinessObject',
                  id: '90001',
                  primary_container_id: '30001'
                }
              }
            });
          }
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });

    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    assert.equal(bAuth.ok, true);

    const first = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(first.ok, true);
    assert.equal(gqlCalls.length, 2);

    const [c1, c2] = gqlCalls;
    assert.equal(c1.headers['X-FB-LSD'], 'LSD_CANARY');
    assert.equal(c1.headers['X-FB-LSD'], c1.bodyParams.get('lsd'));
    assert.equal(c1.headers['X-FB-Friendly-Name'], 'BizKitSettingsBusinessAssetsListPaginationQuery');
    assert.equal(c1.bodyParams.get('fb_dtsg'), 'DTSG_CANARY');
    assert.equal(c1.bodyParams.get('jazoest'), computeJazoest('DTSG_CANARY'));
    assert.notEqual(c1.bodyParams.get('jazoest'), '299999');
    assert.equal(c1.bodyParams.get('av'), '10001');
    assert.equal(c1.bodyParams.get('__user'), '10001');
    assert.equal(c1.bodyParams.get('__a'), '1');
    assert.equal(c1.bodyParams.get('__comet_req'), '1');
    assert.equal(c1.bodyParams.get('server_timestamps'), 'true');
    assert.equal(c1.bodyParams.get('__bid'), '20002');
    assert.ok(/^[0-9a-z]+$/.test(c1.bodyParams.get('__req')));
    assert.notEqual(c1.bodyParams.get('__req'), c2.bodyParams.get('__req'));

    if (withOptional) {
      assert.equal(c1.bodyParams.get('__crn'), 'comet.fbweb.BizWebTestRoute');
      assert.equal(c1.bodyParams.get('__hs'), 'HS_CANARY');
      assert.equal(c1.bodyParams.get('__rev'), '1018765432');
      assert.equal(c1.bodyParams.get('__spin_r'), '1018765432');
      assert.equal(c1.bodyParams.get('__spin_b'), 'trunk');
      assert.equal(c1.bodyParams.get('__spin_t'), '1732800000');
    } else {
      for (const key of ['__crn', '__hs', '__rev', '__spin_r', '__spin_b', '__spin_t']) {
        assert.equal(c1.bodyParams.has(key), false);
      }
    }

    for (const val of [...Object.values(c1.headers), ...c1.bodyParams.values()]) {
      assert.equal(String(val).includes('undefined'), false);
    }
  }
});

test('callBizGraphql 缺少 fb_dtsg 或 lsd、非数字 bmId 或缺 friendlyName 时 fail-closed 零发送', async () => {
  // 1) 缺失 fbDtsg 或 lsd -> AUTH_EXPIRED 且零请求
  for (const html of [
    '"access_token":"EAAI_TEST" ["LSD",[],{"token":"LSD_ONLY"}]',
    '"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_ONLY"}]'
  ]) {
    const { storageArea } = makeStorage();
    let gqlRequests = 0;
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) return new Response(html);
        if (u.hostname === 'adsmanager.facebook.com') return new Response('<html>no token</html>');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/') return new Response('<html>no token</html>');
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        if (u.pathname === '/api/graphql/') { gqlRequests++; return Response.json({}); }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const res = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(res.code, 'AUTH_EXPIRED');
    assert.equal(gqlRequests, 0);
  }

  // 2) 非空但非数字 bmId -> INVALID_INPUT；缺 friendlyName -> CONTRACT_UNCONFIGURED（均零发送）
  const badBm = buildBizGraphqlRequest({
    friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
    docId: '28742733598710547',
    accountId: '10001',
    bmId: 'bm_invalid',
    dtsg: { fbDtsg: 'DTSG_1', lsd: 'LSD_1' },
    reqSeq: '1'
  });
  assert.equal(badBm.code, 'INVALID_INPUT');

  const noBm = buildBizGraphqlRequest({
    friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
    docId: '28742733598710547',
    accountId: '10001',
    dtsg: { fbDtsg: 'DTSG_1', lsd: 'LSD_1' },
    reqSeq: '1'
  });
  assert.equal(noBm.ok, true);
  assert.equal(noBm.data.body.has('__bid'), false);

  const contracts = await readJSON('config/session-contracts.json');
  let gqlCalls = 0;
  const transport = createMetaSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      invalidate() {},
      getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_1', fbDtsg: 'DTSG_1', lsd: 'LSD_1' } }),
      getDtsgTokens: async () => ({ ok: true, data: { accountId: '10001', fbDtsg: 'DTSG_1', lsd: 'LSD_1' } })
    },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
      if (u.pathname === '/api/graphql/') { gqlCalls++; return Response.json({}); }
      throw new Error('Unexpected URL ' + u.href);
    }
  });
  const verified = await transport({ operation: 'verifyIdentity', contract: contracts.reads.verifyIdentity, input: { role: 'B', bmId: '20002' } });
  assert.equal(verified.ok, true);
  const brokenContract = structuredClone(contracts.reads.readReceiverPermissions);
  brokenContract.graphqlQueries.assetList.friendlyName = '';
  const missingFriendly = await transport({
    operation: 'readReceiverPermissions',
    contract: brokenContract,
    context: { accountId: '10001', bmId: '20002', mode: 'live', role: 'B' },
    input: { targetBmId: '20002', pixelId: '30001' }
  });
  assert.equal(missingFriendly.code, 'CONTRACT_UNCONFIGURED');
  assert.equal(gqlCalls, 0);
});

test('callBizGraphql 兼容 text/html 纯 JSON，但真实 HTML 登录/验证页仍触发身份级熔断', async () => {
  // 正例：text/html 包装的纯 JSON（带与不带 for (;;); 前缀）均正常解析
  for (const prefix of ['for (;;);', '']) {
    const { storageArea } = makeStorage();
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        if (u.pathname === '/api/graphql/') {
          const gql = parseGqlCall(u, init);
          const bodyObj = gql.docId === '28742733598710547'
            ? {
                data: {
                  node: {
                    id: '20002',
                    connected_objects: {
                      edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                      page_info: { has_next_page: false, end_cursor: null }
                    }
                  }
                }
              }
            : {
                data: {
                  business_object_rendered_in_ui: {
                    __typename: 'OffsiteSignalContainerBusinessObject',
                    id: '90001',
                    primary_container_id: '30001'
                  }
                }
              };
          return new Response(prefix + JSON.stringify(bodyObj), { status: 200, headers: { 'Content-Type': 'text/html; charset="utf-8"' } });
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const res = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(res.ok, true);
    assert.deepEqual(res.data.permissions, { advertise: true, analyzeEvents: true });
  }

  // 反例：text/html 返回真实 HTML 登录页或安全验证页，必须触发身份级熔断并阻止后续同身份请求
  for (const [htmlBody, expectedCode] of [
    ['<html><body><form id="login_form" action="/login.php"></form></body></html>', 'LOGIN_REQUIRED'],
    ['<html><body><form action="/checkpoint/block" method="post"></form></body></html>', 'SECURITY_CHALLENGE']
  ]) {
    const { storageArea } = makeStorage();
    let gqlCalls = 0;
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        if (u.pathname === '/api/graphql/') {
          gqlCalls++;
          return new Response(htmlBody, { status: 200, headers: { 'Content-Type': 'text/html; charset="utf-8"' } });
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const first = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(first.code, expectedCode);
    assert.equal(session.adapter.availability('sharePixel').code, expectedCode);
    if (expectedCode === 'SECURITY_CHALLENGE') {
      assert.equal(session.adapter.availability('readReceiverPermissions').ok, true);
    } else {
      assert.equal(session.adapter.availability('readReceiverPermissions').code, expectedCode);
      const followUp = await session.adapter.execute('listPendingAgreements', { cursor: null }, bAuth.context);
      assert.equal(followUp.code, expectedCode);
    }
    assert.equal(gqlCalls, 1);
  }
});

test('fb_dtsg、lsd、jazoest 与 __hs 等会话基座合成敏感标记在 URL、storageArea、console.warn 与返回值中零泄露', async t => {
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  const dtsgCanary = 'DTSG_GQL_CANARY_99';
  const lsdCanary = 'LSD_GQL_CANARY_99';
  const jazoestCanary = computeJazoest(dtsgCanary);
  const hsCanary = 'HS_GQL_CANARY_99';
  const revCanary = '9876543210';
  const spinBCanary = 'SPINB_GQL_CANARY_99';
  const spinTCanary = '1799999999';

  for (const isError of [false, true]) {
    const { storageArea, values } = makeStorage();
    const requestUrls = [];
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        requestUrls.push(u.href);
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response(
            `"access_token":"EAAI_GQL_CANARY_99" ["DTSGInitialData",[],{"token":"${dtsgCanary}"}] ["LSD",[],{"token":"${lsdCanary}"}] ` +
            `{"haste_session":"${hsCanary}","client_revision":${revCanary},"__spin_r":${revCanary},"__spin_b":"${spinBCanary}","__spin_t":${spinTCanary}}`
          );
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        if (u.pathname === '/api/graphql/') {
          if (isError) return Response.json({ error: { code: 100, message: dtsgCanary } });
          const gql = parseGqlCall(u, init);
          if (gql.docId === '28742733598710547') {
            return Response.json({
              data: {
                node: {
                  id: '20002',
                  connected_objects: {
                    edges: [makeBizDatasetEdge({
                      objId: '90001',
                      uiId: '30001',
                      relationshipToBusiness: 'AGENCY',
                      viewerPermissionRequestStatus: null,
                      owningBusiness: { id: '20001', name: 'BM1' }
                    })],
                    page_info: { has_next_page: false, end_cursor: null }
                  }
                }
              }
            });
          }
          if (gql.docId === '28652392467728708') {
            return Response.json({
              data: { asset: { business_object_id: '90001', assetType: 'EVENTS_DATASET_NEW', owningBusiness: { id: '20001', name: 'BM1' } } }
            });
          }
          if (gql.docId === '27883096114632444') {
            return Response.json({
              data: {
                business_object_rendered_in_ui: {
                  __typename: 'OffsiteSignalContainerBusinessObject',
                  id: '90001',
                  primary_container_id: '30001'
                }
              }
            });
          }
        }
        throw new Error('Unexpected URL ' + u.href);
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const pendingRes = await session.adapter.execute('listPendingAgreements', { cursor: null }, bAuth.context);
    const statusRes = await session.adapter.execute('readAgreementStatus', { agreementId: '30001', targetBmId: '20002' }, bAuth.context);
    const permRes = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(pendingRes.ok, !isError);
    assert.equal(statusRes.ok, !isError);
    assert.equal(permRes.ok, false);

    const serialized = JSON.stringify([requestUrls, values, reports, pendingRes, statusRes, permRes]);
    for (const canary of [dtsgCanary, lsdCanary, jazoestCanary, hsCanary, revCanary, spinBCanary, spinTCanary, 'EAAI_GQL_CANARY_99']) {
      assert.equal(serialized.includes(canary), false, `Canary leaked: ${canary}`);
    }
  }
});

test('Slice 2B-1 契约准入：仅接入 3 个实锤 BizKit doc_id、禁用失效 24040566188906095 且传输层零硬编码', async () => {
  const contractsRaw = await readFile(new URL('../extension/config/session-contracts.json', import.meta.url), 'utf8');
  const contracts = JSON.parse(contractsRaw);
  const transportSource = await readFile(new URL('../extension/meta-session-transport.mjs', import.meta.url), 'utf8');

  assert.equal(contractsRaw.includes('24040566188906095'), false);
  for (const docId of ['28742733598710547', '27883096114632444', '28652392467728708', '24040566188906095']) {
    assert.equal(transportSource.includes(docId), false, `transport must not hardcode doc_id ${docId}`);
  }

  for (const op of ['readReceiverPermissions', 'listPendingAgreements', 'listAgreementAssets', 'readAgreementStatus']) {
    const entry = contracts.reads[op];
    assert.equal(entry.strategy, 'graphql');
    assert.equal(entry.graphql?.friendlyName, 'BizKitSettingsBusinessAssetsListPaginationQuery');
    assert.equal(entry.graphql?.docId, '28742733598710547');
    assert.deepEqual(entry.graphqlQueries?.assetList, {
      friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
      docId: '28742733598710547'
    });
    assert.deepEqual(entry.graphqlQueries?.statusBanner, {
      friendlyName: 'BizKitSettingsAssetStatusBannerQuery',
      docId: '27883096114632444'
    });
    if (op !== 'readReceiverPermissions') {
      assert.deepEqual(entry.graphqlQueries?.pendingNotice, {
        friendlyName: 'BizKitSettingsPendingAssetNoticeQuery',
        docId: '28652392467728708'
      });
    }
  }

  // 注入失效 doc_id 或缺失子查询时，adapter.availability 返回 CONTRACT_UNCONFIGURED 且零发送
  for (const [op, mutate] of [
    ['readReceiverPermissions', data => { data.reads.readReceiverPermissions.graphqlQueries.assetList.docId = '24040566188906095'; }],
    ['readReceiverPermissions', data => { delete data.reads.readReceiverPermissions.graphqlQueries.statusBanner; }],
    ['listPendingAgreements', data => { delete data.reads.listPendingAgreements.graphqlQueries.pendingNotice; }]
  ]) {
    const { storageArea } = makeStorage();
    const { calls, fetchImpl } = makeMockFetch([
      u => u.pathname === '/v16.0/me' && Response.json({ id: '10001' }),
      u => u.pathname === '/v16.0/me/businesses' && Response.json({ data: [{ id: '20002' }] })
    ]);
    const env = await createEnvironment({
      readJSON: async file => {
        const data = await readJSON(file);
        if (file.endsWith('session-contracts.json')) mutate(data);
        return data;
      },
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    assert.equal(bAuth.ok, true);
    const prevCalls = calls.length;
    assert.equal(session.adapter.availability(op).code, 'CONTRACT_UNCONFIGURED');
    const res = await session.adapter.execute(op, op === 'readReceiverPermissions' ? { targetBmId: '20002', pixelId: '30001' } : { cursor: null }, bAuth.context);
    assert.equal(res.code, 'CONTRACT_UNCONFIGURED');
    assert.equal(calls.length, prevCalls);
  }
});

test('Slice 2B-1 acceptAgreement 在 Browser Session 直接提交并执行写后回查（未生效保守返回 RESULT_UNKNOWN，生效后返回 accepted）', async () => {
  const { storageArea } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([
    u => u.pathname === '/v16.0/me' && Response.json({ id: '10001' }),
    u => u.pathname === '/v16.0/me/businesses' && Response.json({ data: [{ id: '20002' }] })
  ]);
  const env = await createEnvironment({
    readJSON,
    features: [{ contracts: await readJSON('features/accept.contracts.json') }],
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(bAuth.ok, true);
  const beforeCalls = calls.length;

  const avail = session.adapter.availability('acceptAgreement');
  assert.equal(avail.ok, true);
  assert.equal(avail.data.strategy, 'graph');

  const contracts = await readJSON('config/session-contracts.json');
  const directTransport = createMetaSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      invalidate() {},
      getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', eaab: 'EAAB_TEST' } })
    },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002' }] });
      if (u.pathname === '/v16.0/30001') return Response.json({ success: false });
      throw new Error('Unexpected URL: ' + u.href);
    }
  });
  const verified = await directTransport({ operation: 'verifyIdentity', contract: contracts.reads.verifyIdentity, input: { role: 'B', bmId: '20002' } });
  assert.equal(verified.ok, true);
  const directAccept = await directTransport({
    operation: 'acceptAgreement',
    contract: contracts.writes.acceptAgreement,
    context: verified.data && { ...verified.data, mode: 'live', role: 'B' },
    input: { agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001'] }
  });
  assert.equal(directAccept.ok, false);
  assert.equal(directAccept.code, 'RESULT_UNKNOWN');

  const fixtureAdapter = env.adapterFor('fixture');
  assert.equal(fixtureAdapter.availability('acceptAgreement').ok, true);
  assert.equal(calls.length, beforeCalls);
});

function parseGqlCall(url, init) {
  if (new URL(String(url)).pathname !== '/api/graphql/') return null;
  const body = init.body instanceof URLSearchParams ? init.body : new URLSearchParams(init.body || '');
  return {
    friendlyName: body.get('fb_api_req_friendly_name'),
    docId: body.get('doc_id'),
    variables: JSON.parse(body.get('variables') || '{}'),
    body
  };
}

function makeBizDatasetEdge({
  objId,
  uiId,
  assetType = 'EVENTS_DATASET_NEW',
  relationshipToBusiness = 'OWNER',
  viewerPermissionRequestStatus = null,
  owningBusiness = { id: '20002', name: 'BM2' },
  name = '测试像素',
  extraNode = {}
}) {
  return {
    node: {
      __typename: 'OffsiteSignalContainerBusinessObject',
      id: objId,
      business_object_id: objId,
      ...(uiId !== undefined ? { business_object_ui_id: uiId } : {}),
      assetType,
      relationshipToBusiness,
      viewer_permission_request_status: viewerPermissionRequestStatus,
      owning_business: owningBusiness,
      ...extraNode
    },
    nameColumn: {
      bizkit_settings_render_strategy_no_business_id: {
        business_object: {
          business_object_id: objId,
          ...(uiId !== undefined ? { business_object_ui_id: uiId } : {}),
          business_object_name: name,
          business_asset_type: assetType,
          owning_business: owningBusiness
        }
      }
    }
  };
}

test('Slice 2B-1 readReceiverPermissions 正例：OWNER 与 AGENCY+GRANTED 经五项互证及完整分页判定具备投放权限', async () => {
  for (const scenario of ['owner-single', 'agency-granted-multipage']) {
    const { storageArea } = makeStorage();
    const gqlCalls = [];
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: '接收方 BM' }] });
        const gql = parseGqlCall(u, req.init);
        if (!gql) return null;
        gqlCalls.push(gql);
        if (gql.docId === '28742733598710547') {
          assert.equal(gql.friendlyName, 'BizKitSettingsBusinessAssetsListPaginationQuery');
          assert.equal(gql.variables.searchTerm, '');
          assert.equal(gql.variables.businessID, '20002');
          if (scenario === 'owner-single') {
            return Response.json({
              data: {
                node: {
                  id: '20002',
                  connected_objects: {
                    edges: [makeBizDatasetEdge({
                      objId: '90001',
                      uiId: '30001',
                      assetType: 'PIXEL',
                      relationshipToBusiness: 'OWNER',
                      owningBusiness: { id: '20002', name: '接收方 BM' }
                    })],
                    page_info: { has_next_page: false, end_cursor: 'stale_cursor_must_stop' }
                  }
                }
              }
            });
          }
          if (!gql.variables.cursor) {
            return Response.json({
              data: {
                node: {
                  id: '20002',
                  connected_objects: {
                    edges: [makeBizDatasetEdge({
                      objId: '90002',
                      uiId: '30002',
                      relationshipToBusiness: 'OWNER',
                      owningBusiness: { id: '20002', name: '接收方 BM' }
                    })],
                    page_info: { has_next_page: true, end_cursor: 'page-2' }
                  }
                }
              }
            });
          }
          assert.equal(gql.variables.cursor, 'page-2');
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges: [makeBizDatasetEdge({
                    objId: '90001',
                    uiId: undefined,
                    assetType: 'EVENTS_DATASET_NEW',
                    relationshipToBusiness: 'AGENCY',
                    viewerPermissionRequestStatus: 'GRANTED',
                    owningBusiness: { id: '20001', name: '分享方 BM' }
                  })],
                  page_info: { has_next_page: false, end_cursor: 'stale_end' }
                }
              }
            }
          });
        }
        if (gql.docId === '27883096114632444') {
          assert.equal(gql.friendlyName, 'BizKitSettingsAssetStatusBannerQuery');
          assert.equal(gql.variables.businessID, '20002');
          return Response.json({
            data: {
              business_object_rendered_in_ui: {
                __typename: 'OffsiteSignalContainerBusinessObject',
                id: gql.variables.assetID,
                primary_container_id: gql.variables.assetID === '90001' ? '30001' : '30002'
              }
            }
          });
        }
        throw new Error('Unexpected doc_id: ' + gql.docId);
      }
    ]);

    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    assert.equal(bAuth.ok, true);

    const res = await readReceiverPermissions({ adapter: session.adapter, context: bAuth.context, pixelId: '30001' });
    assert.equal(res.granted, true);
    assert.deepEqual(res.permissions, { advertise: true, analyzeEvents: true });
    assert.equal(gqlCalls.filter(c => c.docId === '28742733598710547').length, scenario === 'owner-single' ? 1 : 2);
    assert.equal(gqlCalls.some(c => c.docId === '27883096114632444' && c.variables.assetID === '90001'), true);
  }
});

test('Slice 2B-1 readReceiverPermissions 反例：归属不符、一对多歧义、人员级 assignedUsers 伪装与分页中断一律阻断', async () => {
  const cases = [
    {
      name: 'data.node.id !== bmId',
      listPages: () => [{
        data: {
          node: {
            id: '29999',
            connected_objects: {
              edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      }]
    },
    {
      name: 'primary_container_id !== P1',
      listPages: () => [{
        data: {
          node: {
            id: '20002',
            connected_objects: {
              edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      }],
      banner: () => ({
        data: {
          business_object_rendered_in_ui: {
            __typename: 'OffsiteSignalContainerBusinessObject',
            id: '90001',
            primary_container_id: '39999'
          }
        }
      })
    },
    {
      name: '一对多 OBJ1 歧义',
      listPages: () => [
        {
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                page_info: { has_next_page: true, end_cursor: 'p2' }
              }
            }
          }
        },
        {
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90002', uiId: undefined, relationshipToBusiness: 'AGENCY', viewerPermissionRequestStatus: 'GRANTED', owningBusiness: { id: '20001' } })],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        }
      ],
      banner: assetID => ({
        data: {
          business_object_rendered_in_ui: {
            __typename: 'OffsiteSignalContainerBusinessObject',
            id: assetID,
            primary_container_id: '30001'
          }
        }
      })
    },
    {
      name: 'OWNER 但 owning_business.id !== bmId',
      listPages: () => [{
        data: {
          node: {
            id: '20002',
            connected_objects: {
              edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      }]
    },
    {
      name: '人员级 assignedUsers 权限伪装（AGENCY 非 GRANTED）',
      listPages: () => [{
        data: {
          node: {
            id: '20002',
            connected_objects: {
              edges: [makeBizDatasetEdge({
                objId: '90001',
                uiId: '30001',
                relationshipToBusiness: 'AGENCY',
                viewerPermissionRequestStatus: null,
                owningBusiness: { id: '20001' },
                extraNode: {
                  assignedUsers: { edges: [{ node: { id: '10001' }, tasks: ['ADVERTISE', 'ANALYZE'] }] },
                  assigned_users: [{ id: '10001', permitted_tasks: ['ADVERTISE', 'ANALYZE'] }]
                }
              })],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      }]
    },
    {
      name: '分页缺少 has_next_page',
      listPages: () => [{
        data: {
          node: {
            id: '20002',
            connected_objects: {
              edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
              page_info: { end_cursor: null }
            }
          }
        }
      }]
    },
    {
      name: '分页游标重复（第一页已命中仍必须阻断）',
      listPages: () => [
        {
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                page_info: { has_next_page: true, end_cursor: 'dup-cursor' }
              }
            }
          }
        },
        {
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [],
                page_info: { has_next_page: true, end_cursor: 'dup-cursor' }
              }
            }
          }
        }
      ]
    },
    {
      name: '第二页失败（第一页已命中仍必须阻断）',
      listPages: () => [
        {
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                page_info: { has_next_page: true, end_cursor: 'p2' }
              }
            }
          }
        },
        new Response('server error', { status: 500 })
      ]
    }
  ];

  for (const c of cases) {
    const { storageArea } = makeStorage();
    let pageIndex = 0;
    const pages = c.listPages();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        const gql = parseGqlCall(u, req.init);
        if (!gql) return null;
        if (gql.docId === '28742733598710547') {
          const next = pages[pageIndex++];
          return next instanceof Response ? next : Response.json(next);
        }
        if (gql.docId === '27883096114632444') {
          const payload = c.banner ? c.banner(gql.variables.assetID) : {
            data: {
              business_object_rendered_in_ui: {
                __typename: 'OffsiteSignalContainerBusinessObject',
                id: gql.variables.assetID,
                primary_container_id: '30001'
              }
            }
          };
          return Response.json(payload);
        }
        throw new Error('Unexpected doc_id: ' + gql.docId);
      }
    ]);
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const raw = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
    assert.equal(raw.ok, false, c.name);
    assert.equal(raw.code, 'READ_FAILED', c.name);
  }
});

test('Slice 2B-1 listPendingAgreements 正反例：仅对 AGENCY 非 GRANTED 调 28652392467728708 正面核实，不猜未实测枚举', async () => {
  // 正例：多页包含 OWNER、AGENCY+GRANTED、AGENCY+未实测非GRANTED(asset:null)、以及 AGENCY+非GRANTED(正面核实为待接受)
  {
    const { storageArea } = makeStorage();
    const noticeCalls = [];
    const listVariables = [];
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: '接收方 BM' }] });
        const gql = parseGqlCall(u, req.init);
        if (!gql) return null;
        if (gql.docId === '28742733598710547') {
          listVariables.push(gql.variables);
          if (!gql.variables.cursor) {
            return Response.json({
              data: {
                node: {
                  id: '20002',
                  connected_objects: {
                    edges: [
                      makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20002' } }),
                      makeBizDatasetEdge({ objId: '90002', uiId: '30002', relationshipToBusiness: 'AGENCY', viewerPermissionRequestStatus: 'GRANTED', owningBusiness: { id: '20001' } })
                    ],
                    page_info: { has_next_page: true, end_cursor: 'p2' }
                  }
                }
              }
            });
          }
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges: [
                    makeBizDatasetEdge({ objId: '90003', uiId: '30003', relationshipToBusiness: 'AGENCY', viewerPermissionRequestStatus: null, owningBusiness: { id: '20001' } }),
                    makeBizDatasetEdge({ objId: '90004', uiId: undefined, relationshipToBusiness: 'AGENCY', viewerPermissionRequestStatus: 'UNVERIFIED_FUTURE_ENUM', owningBusiness: { id: '20001', name: '分享方 BM' }, name: '待接受像素' })
                  ],
                  page_info: { has_next_page: false, end_cursor: null }
                }
              }
            }
          });
        }
        if (gql.docId === '28652392467728708') {
          assert.equal(gql.friendlyName, 'BizKitSettingsPendingAssetNoticeQuery');
          noticeCalls.push(gql.variables.assetID);
          if (gql.variables.assetID === '90003') return Response.json({ data: { asset: null } });
          if (gql.variables.assetID === '90004') {
            return Response.json({
              data: {
                asset: {
                  business_object_id: '90004',
                  assetType: 'EVENTS_DATASET_NEW',
                  owningBusiness: { id: '20001', name: '分享方 BM' }
                }
              }
            });
          }
          throw new Error('Unexpected notice assetID: ' + gql.variables.assetID);
        }
        if (gql.docId === '27883096114632444') {
          const map = { '90001': '30001', '90002': '30002', '90003': '30003', '90004': '30004' };
          return Response.json({
            data: {
              business_object_rendered_in_ui: {
                __typename: 'OffsiteSignalContainerBusinessObject',
                id: gql.variables.assetID,
                primary_container_id: map[gql.variables.assetID]
              }
            }
          });
        }
        throw new Error('Unexpected doc_id: ' + gql.docId);
      }
    ]);
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const rawPending = await session.adapter.execute('listPendingAgreements', { cursor: null }, bAuth.context);
    assert.equal(rawPending.ok, true);
    assert.deepEqual(rawPending.data.items, [{
      agreementId: '30004',
      sourceBmId: '20001',
      sourceBmName: '分享方 BM',
      pixelIds: ['30004'],
      pixelIdsComplete: true,
      status: 'pending',
      statusLabel: '待 B 接受',
      pendingKind: 'single-asset'
    }]);
    const list = await readAssetList({ adapter: session.adapter, context: bAuth.context, kind: 'agreements', filters: { pixelId: '30004' } });
    assert.equal(list.complete, true);
    assert.equal(list.items.length, 1);
    assert.deepEqual(list.items[0], {
      agreementId: '30004',
      sourceBmId: '20001',
      sourceBmName: '分享方 BM',
      pixelIds: ['30004']
    });
    assert.deepEqual([...new Set(noticeCalls)].sort(), ['90003', '90004']);
    assert.equal(listVariables.every(v => v.searchTerm === ''), true);
  }

  // 反例：28652392467728708 校验失败/owningBusiness===bmId/一对多OBJ1歧义/分页中断 -> 忽略并标为完整性未知
  for (const kind of ['notice-id-mismatch', 'notice-owner-self', 'notice-wrong-type', 'one-to-many-ambiguity', 'paging-broken']) {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        const gql = parseGqlCall(u, req.init);
        if (!gql) return null;
        if (gql.docId === '28742733598710547') {
          const edges = [
            makeBizDatasetEdge({
              objId: '90004',
              uiId: '30004',
              relationshipToBusiness: 'AGENCY',
              viewerPermissionRequestStatus: null,
              owningBusiness: kind === 'notice-owner-self' ? { id: '20002' } : { id: '20001' }
            })
          ];
          if (kind === 'one-to-many-ambiguity') {
            edges.push(makeBizDatasetEdge({
              objId: '90005',
              uiId: undefined,
              relationshipToBusiness: 'OWNER',
              owningBusiness: { id: '20002' }
            }));
          }
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges,
                  page_info: kind === 'paging-broken' ? { end_cursor: null } : { has_next_page: false, end_cursor: null }
                }
              }
            }
          });
        }
        if (gql.docId === '28652392467728708') {
          return Response.json({
            data: {
              asset: {
                business_object_id: kind === 'notice-id-mismatch' ? '99999' : '90004',
                assetType: kind === 'notice-wrong-type' ? 'PAGE' : 'EVENTS_DATASET_NEW',
                owningBusiness: { id: kind === 'notice-owner-self' ? '20002' : '20001', name: 'BM1' }
              }
            }
          });
        }
        if (gql.docId === '27883096114632444') {
          return Response.json({
            data: {
              business_object_rendered_in_ui: {
                __typename: 'OffsiteSignalContainerBusinessObject',
                id: gql.variables.assetID,
                primary_container_id: '30004'
              }
            }
          });
        }
        throw new Error('Unexpected doc_id: ' + gql.docId);
      }
    ]);
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const list = await readAssetList({ adapter: session.adapter, context: bAuth.context, kind: 'agreements' });
    assert.equal(list.complete, false, kind);
    if (kind !== 'paging-broken') assert.deepEqual(list.items, [], kind);
    assert.match(list.message, /完整性未知/, kind);
  }
});

test('Slice 2B-1 listAgreementAssets 与 readAgreementStatus：待接受、原生接受后刷新转 accepted 与 OWNER/缺归属阻断', async () => {
  for (const mode of ['pending', 'accepted-after-native', 'owner-blocked', 'missing-owner-blocked']) {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        const gql = parseGqlCall(u, req.init);
        if (!gql) return null;
        if (gql.docId === '28742733598710547') {
          const edge = mode === 'owner-blocked'
            ? makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20002' } })
            : mode === 'missing-owner-blocked'
              ? makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'AGENCY', viewerPermissionRequestStatus: 'GRANTED', owningBusiness: null })
              : makeBizDatasetEdge({
                  objId: '90001',
                  uiId: '30001',
                  relationshipToBusiness: 'AGENCY',
                  viewerPermissionRequestStatus: mode === 'accepted-after-native' ? 'GRANTED' : null,
                  owningBusiness: { id: '20001', name: 'BM1' },
                  name: '跨BM像素'
                });
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: { edges: [edge], page_info: { has_next_page: false, end_cursor: null } }
              }
            }
          });
        }
        if (gql.docId === '28652392467728708') {
          return Response.json({
            data: {
              asset: {
                business_object_id: '90001',
                assetType: 'EVENTS_DATASET_NEW',
                owningBusiness: { id: '20001', name: 'BM1' }
              }
            }
          });
        }
        if (gql.docId === '27883096114632444') {
          return Response.json({
            data: {
              business_object_rendered_in_ui: {
                __typename: 'OffsiteSignalContainerBusinessObject',
                id: '90001',
                primary_container_id: '30001'
              }
            }
          });
        }
        throw new Error('Unexpected doc_id: ' + gql.docId);
      }
    ]);
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });

    const status = await session.adapter.execute('readAgreementStatus', { agreementId: '30001', targetBmId: '20002' }, bAuth.context);
    const assets = await readAssetList({ adapter: session.adapter, context: bAuth.context, kind: 'agreementAssets', filters: { agreementId: '30001' } });
    if (mode === 'pending') {
      assert.equal(status.ok, true);
      assert.equal(status.data.status, 'pending');
      assert.equal(status.data.statusLabel, '待 B 接受');
      assert.equal(status.data.sourceBmId, '20001');
      assert.equal(assets.fullAgreement, true);
      assert.deepEqual(assets.items.map(i => [i.assetType, i.businessId]), [['pixel', '30001']]);
    } else if (mode === 'accepted-after-native') {
      assert.equal(status.ok, true);
      assert.equal(status.data.status, 'accepted');
      assert.equal(status.data.sourceBmId, '20001');
      assert.equal(assets.fullAgreement, true);
    } else {
      assert.equal(status.ok, false, mode);
      assert.equal(status.code, 'AGREEMENT_UNVERIFIED', mode);
      assert.equal(assets.fullAgreement, false, mode);
    }
  }
});

test('Slice 2B-2 B 端两项加固：collectBizDatasets 变量对齐现网 HAR，readReceiverPermissions 校验 BM 范围与跨 BM 归属', async () => {
  const { storageArea } = makeStorage();
  const seenVariables = [];
  const { calls, fetchImpl } = makeMockFetch([
    (u, req) => {
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
      const gql = parseGqlCall(u, req.init);
      if (!gql) return null;
      if (gql.docId === '28742733598710547') {
        seenVariables.push(gql.variables);
        return Response.json({
          data: {
            node: {
              id: '20002',
              connected_objects: {
                edges: [makeBizDatasetEdge({
                  objId: '90001',
                  uiId: '30001',
                  relationshipToBusiness: 'AGENCY',
                  viewerPermissionRequestStatus: 'GRANTED',
                  owningBusiness: { id: '20002', name: 'BM2' }
                })],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      if (gql.docId === '27883096114632444') {
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: '90001',
              primary_container_id: '30001'
            }
          }
        });
      }
      throw new Error('Unexpected doc_id: ' + gql.docId);
    }
  ]);

  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(bAuth.ok, true);
  const prevCalls = calls.length;

  // 1) 跨 BM 调用 readReceiverPermissions 零网络阻断
  const crossBm = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20001', pixelId: '30001' }, bAuth.context);
  assert.equal(crossBm.ok, false);
  assert.equal(crossBm.code, 'SCOPE_DENIED');
  assert.equal(calls.length, prevCalls);

  // 2) AGENCY + GRANTED 但 owning_business.id === targetBmId（自归属矛盾）阻断，且检查 HAR 变量键结构
  const selfOwnedAgency = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
  assert.equal(selfOwnedAgency.ok, false);
  assert.equal(selfOwnedAgency.code, 'READ_FAILED');
  assert.equal(seenVariables.length, 1);
  assert.deepEqual(seenVariables[0].assetFilters, {});
  assert.deepEqual(seenVariables[0].globalFilters, {});
  assert.equal(seenVariables[0].includeDiscoveryAssets, false);
  assert.equal(seenVariables[0].searchTerm, '');
  assert.equal(Object.hasOwn(seenVariables[0], 'shouldCountAdmin'), false);
});

test('Slice 2B-2 readShareEvidence 契约准入：外置 BizKit 查询与合作伙伴页签路径，禁止硬编码与失效 doc_id', async () => {
  const contractsRaw = await readFile(new URL('../extension/config/session-contracts.json', import.meta.url), 'utf8');
  const contracts = JSON.parse(contractsRaw);
  const transportSource = await readFile(new URL('../extension/meta-session-transport.mjs', import.meta.url), 'utf8');

  for (const docId of ['28742733598710547', '27883096114632444', '28652392467728708', '24040566188906095']) {
    assert.equal(transportSource.includes(docId), false, `transport must not hardcode doc_id ${docId}`);
  }
  const entry = contracts.reads.readShareEvidence;
  assert.equal(entry.strategy, 'graphql');
  assert.deepEqual(entry.path, ['latest', 'settings', 'events_dataset_and_pixel']);
  assert.deepEqual(entry.graphqlQueries?.assetList, {
    friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
    docId: '28742733598710547'
  });
  assert.deepEqual(entry.graphqlQueries?.statusBanner, {
    friendlyName: 'BizKitSettingsAssetStatusBannerQuery',
    docId: '27883096114632444'
  });

  for (const mutate of [
    data => { delete data.reads.readShareEvidence.graphqlQueries.statusBanner; },
    data => { data.reads.readShareEvidence.graphqlQueries.assetList.docId = '24040566188906095'; },
    data => { data.reads.readShareEvidence.path = ['wrong', 'path']; }
  ]) {
    const { storageArea } = makeStorage();
    const { calls, fetchImpl } = makeMockFetch([
      u => u.pathname === '/v16.0/me' && Response.json({ id: '10001' }),
      u => u.pathname === '/v16.0/me/businesses' && Response.json({ data: [{ id: '20001' }] })
    ]);
    const env = await createEnvironment({
      readJSON: async file => {
        const data = await readJSON(file);
        if (file.endsWith('session-contracts.json')) mutate(data);
        return data;
      },
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const prevCalls = calls.length;
    assert.equal(session.adapter.availability('readShareEvidence').code, 'CONTRACT_UNCONFIGURED');
    const res = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
    assert.equal(res.code, 'CONTRACT_UNCONFIGURED');
    assert.equal(calls.length, prevCalls);
  }
});

function makePartnersScript(payload) {
  return `<script type="application/json" data-sjs>${JSON.stringify(payload)}</script>`;
}

function makePartnerEdge(targetBmId, { pending = false, agencyBusinessId = targetBmId, nodeId = targetBmId, typename } = {}) {
  const permTypename = typename ?? (pending
    ? 'BusinessAssetPartnerAssignedPermissionsPendingPartner'
    : 'BusinessAssetPartnerAssignedPermissionsGrantedPartner');
  return {
    node: {
      ...(nodeId !== undefined ? { id: nodeId } : {}),
      ...(agencyBusinessId !== undefined ? { name: '伙伴 BM' } : {}),
      asset_assigned_permissions: {
        __typename: permTypename,
        ...(agencyBusinessId !== undefined ? { agency_business: { id: agencyBusinessId, name: '伙伴 BM' } } : {})
      }
    }
  };
}

function makePartnerPartition(edges = [], hasNextPage = false, endCursor = null) {
  return {
    partner_agencies: {
      edges,
      page_info: hasNextPage === null
        ? { end_cursor: endCursor }
        : { has_next_page: hasNextPage, end_cursor: endCursor }
    }
  };
}

function makePartnersHtml({
  sourceBmId = '20001',
  objId = '90001',
  didPassPolicy = true,
  failingRules,
  fullControl = makePartnerPartition(),
  partialAccess = makePartnerPartition(),
  pending = makePartnerPartition(),
  splitBlocks = false,
  extraNoiseHtml = ''
} = {}) {
  const policyBlock = {
    variables: { businessID: sourceBmId, assetID: objId },
    data: {
      node: {
        __typename: 'OffsiteSignalContainerBusinessObject',
        id: objId,
        owning_business: { id: sourceBmId },
        can_viewer_assign_to_agency_business_result: {
          did_pass_policy: didPassPolicy,
          ...(failingRules ? { failing_rules: failingRules } : {})
        }
      }
    }
  };
  const partitionsBlock = {
    variables: { businessID: sourceBmId, assetID: objId },
    data: {
      node: {
        __typename: 'OffsiteSignalContainerBusinessObject',
        id: objId,
        owning_business: { id: sourceBmId },
        ...(fullControl ? { fullControlPartners: fullControl } : {}),
        ...(partialAccess ? { partialAccessPartners: partialAccess } : {}),
        ...(pending ? { pendingPartners: pending } : {})
      }
    }
  };
  if (splitBlocks) {
    return `<!doctype html><html><body>${extraNoiseHtml}${makePartnersScript(policyBlock)}${makePartnersScript(partitionsBlock)}</body></html>`;
  }
  const merged = {
    variables: { businessID: sourceBmId, assetID: objId },
    data: {
      node: {
        ...policyBlock.data.node,
        ...partitionsBlock.data.node
      }
    }
  };
  return `<!doctype html><html><body>${extraNoiseHtml}${makePartnersScript(merged)}</body></html>`;
}

function makeShareEvidenceRoutes({
  sourceBmId = '20001',
  pixelId = '30001',
  objId = '90001',
  partnersResponse,
  listPages,
  bannerPayload,
  onPartnersCall
} = {}) {
  let pageIndex = 0;
  const pages = listPages ?? [{
    data: {
      node: {
        id: sourceBmId,
        connected_objects: {
          edges: [makeBizDatasetEdge({
            objId,
            uiId: pixelId,
            relationshipToBusiness: 'OWNER',
            owningBusiness: { id: sourceBmId, name: '分享方 BM' },
            name: '核心像素'
          })],
          page_info: { has_next_page: false, end_cursor: null }
        }
      }
    }
  }];
  return [
    (u, req) => {
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'A' });
      if (u.pathname === '/v16.0/me/businesses') {
        return Response.json({ data: [{ id: sourceBmId, name: '分享方 BM', sharing_eligibility_status: 'ENABLED' }] });
      }
      if (u.pathname === '/v16.0/' + sourceBmId + '/owned_pixels') {
        return Response.json({ data: [{ id: pixelId, name: '核心像素' }] });
      }
      if (u.pathname === '/v16.0/' + sourceBmId + '/client_pixels') {
        return Response.json({ data: [] });
      }
      const gql = parseGqlCall(u, req.init);
      if (gql?.docId === '28742733598710547') {
        const page = pages.length === 1 ? pages[0] : pages[pageIndex++];
        return page instanceof Response ? page : Response.json(page);
      }
      if (gql?.docId === '27883096114632444') {
        return Response.json(bannerPayload ?? {
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: gql.variables.assetID,
              primary_container_id: pixelId
            }
          }
        });
      }
      if (u.hostname === 'business.facebook.com' && u.pathname === '/latest/settings/events_dataset_and_pixel') {
        onPartnersCall?.(u, req.init);
        const res = typeof partnersResponse === 'function' ? partnersResponse(u, req.init) : partnersResponse;
        return res instanceof Response ? res : new Response(res, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      return null;
    }
  ];
}

function makeMemoryLocalStorage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i] ?? null,
    getItem: k => entries.get(k) ?? null,
    setItem: (k, v) => entries.set(k, String(v)),
    removeItem: k => entries.delete(k)
  };
}

test('Slice 2B-2 readShareEvidence 6 级优先级：pendingPartners 与 did_pass_policy=false 并存判「待 B 接受」，三分区完整空命中且 did_pass_policy=false 允许入队提交（仅附加 uiPolicyBlocked 标记），缺失分区仍阻断', async () => {
  // 1) 同页（且跨两个 data-sjs 块）同时存在 pendingPartners 命中 targetBmId 与 did_pass_policy === false -> 判「待 B 接受」且跳过提交
  {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: makePartnersHtml({
        didPassPolicy: false,
        failingRules: ['DenyIfPixelSharingNotAllowedRule'],
        pending: makePartnerPartition([makePartnerEdge('20002', { pending: true })]),
        splitBlocks: true
      })
    }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });

    const evidence = await session.adapter.execute('readShareEvidence', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
    }, aAuth.context);
    assert.equal(evidence.ok, true);
    assert.equal(evidence.data.agencyListed, true);
    assert.deepEqual(evidence.data.pendingAgreement, {
      agreementId: '30001',
      sourceBmId: '20001',
      targetBmId: '20002',
      status: 'pending',
      pixelIds: ['30001']
    });

    const wb = openShareWorkbench({ adapter: session.adapter, context: aAuth.context, storage: makeMemoryLocalStorage() });
    await wb.load();
    wb.select('30001');
    const review = await wb.review('20002');
    assert.equal(review.ok, true);
    assert.equal(review.sendCount, 0);
    assert.equal(review.rows[0].status, 'skipped');
    assert.match(review.rows[0].reason, /待 B 接受/);
    assert.equal(wb.queue.snapshot().sourceRestriction, undefined);
  }

  // 2) 未命中已有关系、三分区完整空命中且 did_pass_policy === false -> 仅作前端置灰信息，允许判定缺少权限并入队提交（附加 uiPolicyBlocked: true）
  {
    let shared = false;
    const { storageArea } = makeStorage();
    const baseRoutes = makeShareEvidenceRoutes({
      partnersResponse: () => makePartnersHtml({
        didPassPolicy: false,
        failingRules: ['DenyIfPixelSharingNotAllowedRule'],
        ...(shared ? { pending: makePartnerPartition([makePartnerEdge('20002', { pending: true })]) } : {})
      })
    });
    const { calls, fetchImpl } = makeMockFetch([
      (u, req) => {
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '27839253259098711') {
          shared = true;
          return Response.json({
            data: {
              business_settings_add_partner_to_asset_connection: {
                results: [{ result_type: 'SUCCESS' }]
              }
            }
          });
        }
        return null;
      },
      ...baseRoutes
    ]);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });

    const evidence = await session.adapter.execute('readShareEvidence', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
    }, aAuth.context);
    assert.equal(evidence.ok, true);
    assert.equal(evidence.data.agencyListed, false);
    assert.equal(evidence.data.pendingAgreement, null);
    assert.deepEqual(evidence.data.permissions, { advertise: false, analyzeEvents: false });
    assert.equal(evidence.data.uiPolicyBlocked, true);

    const wb = openShareWorkbench({ adapter: session.adapter, context: aAuth.context, storage: makeMemoryLocalStorage() });
    await wb.queue.ready;
    await wb.load();
    wb.select('30001');
    const review = await wb.review('20002');
    assert.equal(review.ok, true);
    assert.equal(review.sendCount, 1);
    assert.equal(review.canConfirm, true);
    assert.equal(review.rows[0].status, 'queued');
    assert.equal(wb.queue.snapshot().sourceRestriction, undefined);
    const done = new Promise(resolve => {
      let finished = false;
      const check = () => {
        if (finished) return;
        const item = wb.queue.snapshot().batches.at(-1)?.items?.[0];
        if (item && !['queued', 'sending', 'in-flight'].includes(item.status)) {
          finished = true;
          off();
          resolve(item);
        }
      };
      const off = wb.queue.subscribe(check);
      wb.confirm(review);
      check();
    });
    const finalItem = await done;
    assert.equal(finalItem.status, 'success');
    assert.equal(calls.filter(c => parseGqlCall(c.url, { body: c.bodyParams })?.docId === '27839253259098711').length, 1);
  }

  // 3) did_pass_policy === false 但任一伙伴分区缺失或未翻完（has_next_page: true）仍严格 fail-closed 返回 READ_FAILED
  for (const brokenHtml of [
    makePartnersHtml({ didPassPolicy: false, pending: null }),
    makePartnersHtml({ didPassPolicy: false, partialAccess: makePartnerPartition([], true) })
  ]) {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({ partnersResponse: brokenHtml }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const evidence = await session.adapter.execute('readShareEvidence', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
    }, aAuth.context);
    assert.equal(evidence.ok, false);
    assert.equal(evidence.code, 'READ_FAILED');
  }
});

test('Slice 2B-2 readShareEvidence 正向分区与完整空命中：fullControl 已具备、partialAccess 待核验、三分区 has_next_page=false 空命中才判缺少权限', async () => {
  for (const kind of ['fullControl', 'partialAccess', 'empty-complete']) {
    const { storageArea } = makeStorage();
    let seenUrl = null;
    let seenInit = null;
    const html = kind === 'fullControl'
      ? makePartnersHtml({
          didPassPolicy: false,
          fullControl: makePartnerPartition([makePartnerEdge('20002')])
        })
      : kind === 'partialAccess'
        ? makePartnersHtml({
            partialAccess: makePartnerPartition([makePartnerEdge('20002')])
          })
        : makePartnersHtml();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: html,
      onPartnersCall: (u, init) => {
        seenUrl = u;
        seenInit = init;
      }
    }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });

    const res = await session.adapter.execute('readShareEvidence', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
    }, aAuth.context);
    assert.equal(res.ok, true, kind);
    assert.equal(seenUrl.searchParams.get('business_id'), '20001');
    assert.equal(seenUrl.searchParams.get('selected_asset_id'), '90001');
    assert.equal(seenUrl.searchParams.get('selected_asset_type'), 'events-dataset-new');
    assert.equal(seenUrl.searchParams.get('detail_view_tab'), 'PARTNERS');
    assert.equal(seenInit.credentials, 'include');
    assert.equal(seenInit.cache, 'no-store');
    assert.equal(seenInit.redirect, 'follow');

    const wb = openShareWorkbench({ adapter: session.adapter, context: aAuth.context, storage: makeMemoryLocalStorage() });
    await wb.load();
    wb.select('30001');
    const review = await wb.review('20002');
    assert.equal(review.ok, true, kind);
    if (kind === 'fullControl') {
      assert.equal(res.data.agencyListed, true);
      assert.deepEqual(res.data.permissions, { advertise: true, analyzeEvents: true });
      assert.equal(review.sendCount, 0);
      assert.match(review.rows[0].reason, /已具备权限/);
    } else if (kind === 'partialAccess') {
      assert.equal(res.data.agencyListed, true);
      assert.deepEqual(res.data.permissions, {});
      assert.equal(review.sendCount, 0);
      assert.match(review.rows[0].reason, /权限待核验/);
    } else {
      assert.equal(res.data.agencyListed, false);
      assert.equal(res.data.pendingAgreement, null);
      assert.deepEqual(res.data.permissions, { advertise: false, analyzeEvents: false });
      assert.equal(review.sendCount, 1);
      assert.equal(review.rows[0].status, 'queued');
    }
  }
});

test('Slice 2B-2 readShareEvidence 反例：分区未翻页/缺分页/错 OBJ1 或 BM 锚点/矛盾分区一律 fail-closed 返回 READ_FAILED', async () => {
  const cases = [
    {
      name: 'Step1 data.node.id !== sourceBmId',
      routes: makeShareEvidenceRoutes({
        listPages: [{
          data: {
            node: {
              id: '29999',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } })],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        }],
        partnersResponse: makePartnersHtml()
      })
    },
    {
      name: 'Step1 一对多 OBJ1 歧义',
      routes: makeShareEvidenceRoutes({
        listPages: [{
          data: {
            node: {
              id: '20001',
              connected_objects: {
                edges: [
                  makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } }),
                  makeBizDatasetEdge({ objId: '90002', uiId: undefined, relationshipToBusiness: 'OWNER', owningBusiness: { id: '20001' } })
                ],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        }],
        partnersResponse: makePartnersHtml()
      })
    },
    {
      name: '任一分区 has_next_page: true 禁止伪造否定结论',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          fullControl: makePartnerPartition([], true, 'next-cursor')
        })
      })
    },
    {
      name: '任一分区缺失禁止伪造否定结论',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          partialAccess: null
        })
      })
    },
    {
      name: '任一分区缺失 page_info',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          pending: makePartnerPartition([], null, null)
        })
      })
    },
    {
      name: 'data-sjs 属于错误 OBJ1 禁止跨资产匹配',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          objId: '99999'
        })
      })
    },
    {
      name: 'data-sjs 属于错误 sourceBmId 禁止跨 BM 匹配',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          sourceBmId: '29999'
        })
      })
    },
    {
      name: 'pendingPartners 缺少 PendingPartner __typename 禁止误判待接受',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          pending: makePartnerPartition([makePartnerEdge('20002', { pending: true, typename: 'OtherPartnerType' })])
        })
      })
    },
    {
      name: '目标 BM 同时出现在冲突分区',
      routes: makeShareEvidenceRoutes({
        partnersResponse: makePartnersHtml({
          fullControl: makePartnerPartition([makePartnerEdge('20002')]),
          pending: makePartnerPartition([makePartnerEdge('20002', { pending: true })])
        })
      })
    }
  ];

  for (const c of cases) {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(c.routes);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('readShareEvidence', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
    }, aAuth.context);
    assert.equal(res.ok, false, c.name);
    assert.equal(res.code, 'READ_FAILED', c.name);
  }
});

test('Slice 2B-2 readShareEvidence HTML 拉取安全边界：重定向策略、登录/验证页熔断与敏感标记零泄露', async t => {
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  const rawHtmlCanary = 'RAW_HTML_SECRET_CANARY_88';

  // 1) 登录页跳转与安全验证 HTML 触发身份级熔断，非登录跨源跳转拒收，HTTP 429 保留 retryAt
  for (const scenario of ['www-login-redirect', 'login-form-html', 'checkpoint-html', 'evil-cross-origin', 'http-429']) {
    const { storageArea, values } = makeStorage();
    let htmlCalls = 0;
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: () => {
        htmlCalls++;
        if (scenario === 'www-login-redirect') {
          const r = new Response(`<html>${rawHtmlCanary}</html>`, { status: 200 });
          Object.defineProperty(r, 'url', { value: 'https://www.facebook.com/login.php?next=foo' });
          return r;
        }
        if (scenario === 'login-form-html') {
          const r = new Response(`<html><body><form id="login_form" action="/login.php"></form>${rawHtmlCanary}</body></html>`, { status: 200 });
          Object.defineProperty(r, 'url', { value: 'https://business.facebook.com/latest/settings/events_dataset_and_pixel' });
          return r;
        }
        if (scenario === 'checkpoint-html') {
          const r = new Response(`<html><body><form action="/checkpoint/block" method="post"></form>${rawHtmlCanary}</body></html>`, { status: 200 });
          Object.defineProperty(r, 'url', { value: 'https://business.facebook.com/latest/settings/events_dataset_and_pixel' });
          return r;
        }
        if (scenario === 'evil-cross-origin') {
          const r = new Response(`<html>${rawHtmlCanary}</html>`, { status: 200 });
          Object.defineProperty(r, 'url', { value: 'https://evil.example.com/latest/settings/events_dataset_and_pixel' });
          return r;
        }
        return new Response(rawHtmlCanary, { status: 429, headers: { 'Retry-After': '60' } });
      }
    }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });

    const first = await session.adapter.execute('readShareEvidence', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
    }, aAuth.context);
    const expectedCode = {
      'www-login-redirect': 'LOGIN_REQUIRED',
      'login-form-html': 'LOGIN_REQUIRED',
      'checkpoint-html': 'SECURITY_CHALLENGE',
      'evil-cross-origin': 'IDENTITY_UNVERIFIED',
      'http-429': 'RATE_LIMITED'
    }[scenario];
    assert.equal(first.code, expectedCode, scenario);
    if (scenario === 'http-429') assert.ok(first.retryAt > Date.now());
    let followUp = null;
    if (expectedCode === 'SECURITY_CHALLENGE') {
      assert.equal(session.adapter.availability('sharePixel').code, 'SECURITY_CHALLENGE', scenario);
      assert.equal(session.adapter.availability('readShareEvidence').ok, true, scenario);
    } else {
      followUp = await session.adapter.execute('readShareEvidence', {
        sourceBmId: '20001', targetBmId: '20002', pixelId: '30001'
      }, aAuth.context);
      assert.equal(followUp.code, expectedCode, scenario);
      assert.equal(htmlCalls, 1, scenario);
    }

    const leaked = JSON.stringify([values, reports, first, followUp]);
    assert.equal(leaked.includes(rawHtmlCanary), false, scenario);
    assert.doesNotMatch(leaked, /EAA[A-Z]_TEST|DTSG_TEST|LSD_TEST/);
  }
});

test('Hotfix 2C readAssignmentRelation 直连 /shared_accounts：兼容数字/字符串/act_ 编号并在异常行返回脱敏诊断', async t => {
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));

  // 正例：直接查询 /{pixelId}/shared_accounts（绝不发 permissible_ad_accounts），兼容 account_id 数字、字符串与 act_<digits>
  for (const row of [
    { account_id: 40001, name: 'Numeric' },
    { account_id: '40001', name: 'String' },
    { id: 'act_40001', name: 'ActPrefix' },
    { id: 'act_40001', account_id: 40001, name: 'BothMatch' }
  ]) {
    const { adapter, context, calls } = await evidenceSession('B', url => {
      assert.equal(url.pathname.endsWith('/31/shared_accounts'), true);
      const r = Response.json({ data: [row] });
      Object.defineProperty(r, 'url', { value: url.href });
      return r;
    });
    const res = await adapter.execute('readAssignmentRelation', { targetBmId: '22', pixelId: '31', adAccountId: '40001' }, context);
    assert.equal(res.ok, true);
    assert.equal(res.data.linked, true);
    const call = calls.find(c => c.url.pathname.endsWith('/31/shared_accounts'));
    assert.equal(call.params.business, '22');
    assert.equal(call.params.fields, 'id,account_id,name');
    assert.equal(call.params.limit, '100');
    assert.equal(calls.some(c => c.url.pathname.endsWith('/31')), false);
  }

  // 反例：异常行（无标识、纯数字 id 无 act_、字段冲突）或缺失 data 数组 -> 返回 READ_FAILED 与脱敏 diagnostic，零泄露原文
  const canary = 'RAW_UNIDENTIFIABLE_CANARY';
  for (const [payload, expectedStage] of [
    [{ data: [{ name: canary }] }, 'unidentifiable-account'],
    [{ data: [{ id: '40001', name: canary }] }, 'unidentifiable-account'],
    [{ data: [{ id: 'act_40001', account_id: '40002', name: canary }] }, 'unidentifiable-account'],
    [{ data: null, name: canary }, 'invalid-edge-list']
  ]) {
    const { adapter, context } = await evidenceSession('B', url => {
      const r = Response.json(payload);
      Object.defineProperty(r, 'url', { value: url.href });
      return r;
    });
    const res = await adapter.execute('readAssignmentRelation', { targetBmId: '22', pixelId: '31', adAccountId: '40001' }, context);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
    assert.deepEqual(res.diagnostic, { operation: 'readAssignmentRelation', stage: expectedStage });
    assert.equal(JSON.stringify([res, reports]).includes(canary), false);
  }
});

test('Hotfix 2C readShareEvidence：Accept 头、finalUrl 参数校验、RelayPreloader 跨块映射与零敏感诊断', async t => {
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));

  // 1) 多块 RelayPrefetchedStreamCache：块 1 注册 preloaderKey 变量，块 2 的 business.canViewAllBusinessAssets 无重复变量
  for (const scenario of ['pending-hit', 'empty-complete', 'policy-restricted']) {
    let seenAccept = null;
    const preloaderKey = 'adp_BizKitSettingsAssetPartnersQueryRelayPreloader_abc123';
    const block1 = {
      require: [['BizKitPreloader', 'init', [], [{ preloaderID: preloaderKey, variables: { businessID: '20001', assetID: '90001' } }]]]
    };
    const canViewAllBusinessAssets = scenario === 'pending-hit'
      ? {
          can_viewer_assign_to_agency_business_result: { did_pass_policy: false, failing_rules: ['DenyIfPixelSharingNotAllowedRule'] },
          fullControlPartners: makePartnerPartition(),
          partialAccessPartners: makePartnerPartition(),
          pendingPartners: makePartnerPartition([makePartnerEdge('20002', { pending: true })])
        }
      : scenario === 'policy-restricted'
        ? {
            can_viewer_assign_to_agency_business_result: { did_pass_policy: false, failing_rules: ['DenyIfPixelSharingNotAllowedRule'] },
            fullControlPartners: makePartnerPartition(),
            partialAccessPartners: makePartnerPartition(),
            pendingPartners: makePartnerPartition()
          }
        : {
            can_viewer_assign_to_agency_business_result: { did_pass_policy: true },
            fullControlPartners: makePartnerPartition(),
            partialAccessPartners: makePartnerPartition(),
            pendingPartners: makePartnerPartition()
          };
    const block2 = {
      require: [['RelayPrefetchedStreamCache', 'next', [], [preloaderKey, {
        __bbox: {
          complete: true,
          result: {
            data: {
              business: {
                canViewAllBusinessAssets
              }
            }
          }
        }
      }]]]
    };
    const html = `<!doctype html><html><body>${makePartnersScript(block1)}${makePartnersScript(block2)}</body></html>`;
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: (u, init) => {
        seenAccept = init.headers?.Accept ?? init.headers?.accept;
        const r = new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        Object.defineProperty(r, 'url', { value: u.href });
        return r;
      }
    }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
    assert.equal(seenAccept, 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
    if (scenario === 'pending-hit') {
      assert.equal(res.ok, true);
      assert.equal(res.data.pendingAgreement.agreementId, '30001');
    } else if (scenario === 'empty-complete') {
      assert.equal(res.ok, true);
      assert.equal(res.data.pendingAgreement, null);
      assert.deepEqual(res.data.permissions, { advertise: false, analyzeEvents: false });
    } else {
      assert.equal(res.ok, true);
      assert.equal(res.data.agencyListed, false);
      assert.equal(res.data.pendingAgreement, null);
      assert.deepEqual(res.data.permissions, { advertise: false, analyzeEvents: false });
      assert.equal(res.data.uiPolicyBlocked, true);
    }
  }

  // 2) finalUrl 严格锚定 (20001, 90001) 下无 preloaderKey 的 business.canViewAllBusinessAssets 命中；
  //    但显式错资产/错 BM 载荷或错误 finalUrl 参数仍必须拒收
  for (const mode of ['final-url-anchored-ok', 'wrong-final-url-asset', 'wrong-preloader-asset', 'wrong-bm-in-block']) {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: u => {
        const finalUrl = new URL(u.href);
        if (mode === 'wrong-final-url-asset') finalUrl.searchParams.set('selected_asset_id', '99999');
        const payload = mode === 'wrong-preloader-asset'
          ? {
              require: [
                ['Pre', 'init', [], [{ preloaderID: 'adp_wrong_RelayPreloader_1', variables: { businessID: '20001', assetID: '99999' } }]],
                ['RelayPrefetchedStreamCache', 'next', [], ['adp_wrong_RelayPreloader_1', {
                  __bbox: {
                    result: {
                      data: {
                        business: {
                          canViewAllBusinessAssets: {
                            fullControlPartners: makePartnerPartition([makePartnerEdge('20002')]),
                            partialAccessPartners: makePartnerPartition(),
                            pendingPartners: makePartnerPartition()
                          }
                        }
                      }
                    }
                  }
                }]]
              ]
            }
          : {
              result: {
                data: {
                  business: {
                    ...(mode === 'wrong-bm-in-block' ? { id: '29999' } : {}),
                    canViewAllBusinessAssets: {
                      fullControlPartners: makePartnerPartition([makePartnerEdge('20002')]),
                      partialAccessPartners: makePartnerPartition(),
                      pendingPartners: makePartnerPartition()
                    }
                  }
                }
              }
            };
        const r = new Response(`<html><body>${makePartnersScript(payload)}</body></html>`, { status: 200 });
        Object.defineProperty(r, 'url', { value: finalUrl.href });
        return r;
      }
    }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
    if (mode === 'final-url-anchored-ok') {
      assert.equal(res.ok, true);
      assert.deepEqual(res.data.permissions, { advertise: true, analyzeEvents: true });
    } else {
      assert.equal(res.ok, false, mode);
      assert.equal(res.code, 'READ_FAILED', mode);
    }
  }

  // 3) 无法命中三分区时，readShareEvidence.partnersParse 仅记录纯计数/布尔诊断（零 HTML、零 ID、零敏感标记）
  {
    const rawCanary = 'PARTNERS_PARSE_HTML_CANARY_77';
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch(makeShareEvidenceRoutes({
      partnersResponse: u => {
        const r = new Response(`<html><body>${makePartnersScript({ unrelated: rawCanary })}</body></html>`, { status: 200 });
        Object.defineProperty(r, 'url', { value: u.href });
        return r;
      }
    }));
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const aAuth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const prevCount = reports.length;
    const res = await session.adapter.execute('readShareEvidence', { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001' }, aAuth.context);
    assert.equal(res.code, 'READ_FAILED');
    assert.deepEqual(res.diagnostic, {
      operation: 'readShareEvidence.partnersParse',
      stage: 'incomplete',
      scriptsCount: 1,
      hasPolicy: false,
      fullSeen: false,
      partialSeen: false,
      pendingSeen: false
    });
    const parseWarn = reports.slice(prevCount).find(([, op]) => op === 'readShareEvidence.partnersParse');
    assert.ok(parseWarn);
    assert.deepEqual(parseWarn[2], {
      stage: 'incomplete:scripts=1:policy=0:full=0:partial=0:pending=0'
    });
    assert.equal(JSON.stringify([res, reports]).includes(rawCanary), false);
  }
});


test('Slice 3A 外置分享写契约门禁、禁用旧分支与传输层零硬编码 doc_id', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const shareContract = contracts.writes.sharePixel;
  assert.equal(shareContract.channel, 'browser-session');
  assert.equal(shareContract.strategy, 'graphql');
  assert.deepEqual(shareContract.path, []);
  assert.deepEqual(shareContract.graphql, {
    friendlyName: 'BizKitSettingsAddPartnerToAssetMutation',
    docId: '27839253259098711'
  });
  assert.deepEqual(shareContract.graphqlQueries, {
    assetList: {
      friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
      docId: '28742733598710547'
    },
    statusBanner: {
      friendlyName: 'BizKitSettingsAssetStatusBannerQuery',
      docId: '27883096114632444'
    }
  });
  assert.deepEqual(shareContract.constants, {
    taskIDs: ['187605565181235', '430026361371672', '858333324749217', '213091122906638'],
    surfaceParams: {
      entry_point: 'BIZWEB_SETTINGS_ASSETS_VIEW_DETAILS_HEADER',
      flow_source: 'BIZ_WEB',
      tab: 'EVENTS_DATASET_AND_PIXEL'
    }
  });

  const transportSource = await readFile(new URL('../extension/meta-session-transport.mjs', import.meta.url), 'utf8');
  for (const docId of ['27839253259098711', '28742733598710547', '27883096114632444', '28652392467728708', '24040566188906095']) {
    assert.equal(transportSource.includes(docId), false, 'transport should not hardcode ' + docId);
  }

  const mutations = [
    c => { c.writes.sharePixel.strategy = 'graph'; },
    c => { c.writes.sharePixel.path = ['{pixelId}', 'agencies']; },
    c => { c.writes.sharePixel.graphql.docId = '24040566188906095'; },
    c => { delete c.writes.sharePixel.graphqlQueries.statusBanner; },
    c => { c.writes.sharePixel.constants.taskIDs = []; },
    c => { c.writes.sharePixel.constants.taskIDs = ['187605565181235', 'bad-id']; },
    c => { c.writes.sharePixel.constants.surfaceParams = null; }
  ];
  for (const mutate of mutations) {
    const { storageArea } = makeStorage();
    const { calls, fetchImpl } = makeMockFetch([
      u => u.pathname === '/v16.0/me' && Response.json({ id: '10001' }),
      u => u.pathname === '/v16.0/me/businesses' && Response.json({ data: [{ id: '20001' }] })
    ]);
    const env = await createEnvironment({
      readJSON: async file => {
        const parsed = await readJSON(file);
        if (file.endsWith('session-contracts.json')) mutate(parsed);
        return parsed;
      },
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    assert.equal(auth.ok, true);
    const gate = session.adapter.availability('sharePixel');
    assert.equal(gate.ok, false);
    assert.equal(gate.code, 'CONTRACT_UNCONFIGURED');
    const res = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, auth.context);
    assert.equal(res.code, 'CONTRACT_UNCONFIGURED');
    assert.equal(calls.filter(c => c.url.pathname === '/api/graphql/').length, 0);
  }
});

test('Slice 3A sharePixel 正向写入：先完成 P1↔OBJ1 互证再发送 BizKitSettingsAddPartnerToAssetMutation，兼容数组与单对象 results', async () => {
  for (const receiptResults of [
    [{ result_type: 'SUCCESS' }],
    { result_type: 'SUCCESS', asset_id: '90001', partner_business_id: '20002' }
  ]) {
    let seenMutation = null;
    const baseRoutes = makeShareEvidenceRoutes();
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '27839253259098711') {
          seenMutation = { gql, params: req.params, headers: req.init?.headers };
          return Response.json({
            data: {
              business_settings_add_partner_to_asset_connection: {
                results: receiptResults
              }
            }
          });
        }
        return null;
      },
      ...baseRoutes
    ], { lsd: 'LSD_SHARE_OK' });

    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    assert.equal(auth.ok, true);

    const res = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001',
      targetBmId: '20002',
      pixelId: '30001',
      permissions: ['advertise', 'analyzeEvents']
    }, auth.context);

    assert.equal(res.ok, true);
    assert.deepEqual(res.data, {
      sourceBmId: '20001',
      targetBmId: '20002',
      pixelId: '30001',
      acknowledged: true,
      outcome: 'direct'
    });
    assert.ok(seenMutation);
    assert.equal(seenMutation.headers['X-FB-LSD'], 'LSD_SHARE_OK');
    assert.equal(seenMutation.headers['X-FB-Friendly-Name'], 'BizKitSettingsAddPartnerToAssetMutation');
    assert.equal(seenMutation.params.__bid, '20001');
    assert.deepEqual(seenMutation.gql.variables, {
      businessID: '20001',
      assetID: '90001',
      surfaceParams: {
        entry_point: 'BIZWEB_SETTINGS_ASSETS_VIEW_DETAILS_HEADER',
        flow_source: 'BIZ_WEB',
        tab: 'EVENTS_DATASET_AND_PIXEL'
      },
      toBusinessID: '20002',
      taskIDs: ['187605565181235', '430026361371672', '858333324749217', '213091122906638'],
      shouldFetchPartnerName: false,
      qplJoinID: null
    });
  }
});

test('Slice 3A sharePixel 同 BM 拦截与写前 P1↔OBJ1 互证失败零发送（绝不返回 RESULT_UNKNOWN）', async () => {
  // 1) 同 BM 分享（sourceBmId === targetBmId）返回 INVALID_INPUT 且零网络发送
  {
    const { storageArea } = makeStorage();
    const { calls, fetchImpl } = makeMockFetch(makeShareEvidenceRoutes());
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const beforeCalls = calls.length;
    const sameRes = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20001', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, auth.context);
    assert.equal(sameRes.ok, false);
    assert.equal(sameRes.code, 'INVALID_INPUT');
    assert.equal(calls.length, beforeCalls);
  }

  // 2) 写前互证五类失败场景：归属不符、横幅 P1 不符、一对多 OBJ1 歧义、分页不完整、像素缺失
  const preflightScenarios = [
    {
      name: 'wrong-node-bm',
      routes: makeShareEvidenceRoutes({
        listPages: [{
          data: {
            node: {
              id: '29999',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        }]
      })
    },
    {
      name: 'wrong-banner-p1',
      routes: makeShareEvidenceRoutes({
        bannerPayload: {
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: '90001',
              primary_container_id: '39999'
            }
          }
        }
      })
    },
    {
      name: 'ambiguous-one-to-many',
      routes: makeShareEvidenceRoutes({
        listPages: [{
          data: {
            node: {
              id: '20001',
              connected_objects: {
                edges: [
                  makeBizDatasetEdge({ objId: '90001', uiId: null, relationshipToBusiness: 'OWNER' }),
                  makeBizDatasetEdge({ objId: '90002', uiId: null, relationshipToBusiness: 'OWNER' })
                ],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        }]
      })
    },
    {
      name: 'incomplete-paging',
      routes: makeShareEvidenceRoutes({
        listPages: [{
          data: {
            node: {
              id: '20001',
              connected_objects: {
                edges: [makeBizDatasetEdge({ objId: '90001', uiId: '30001', relationshipToBusiness: 'OWNER' })],
                page_info: { has_next_page: 'false', end_cursor: null }
              }
            }
          }
        }]
      })
    },
    {
      name: 'pixel-missing',
      routes: makeShareEvidenceRoutes({
        listPages: [{
          data: {
            node: {
              id: '20001',
              connected_objects: {
                edges: [],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        }]
      })
    }
  ];

  for (const scenario of preflightScenarios) {
    let mutationCalls = 0;
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '27839253259098711') {
          mutationCalls++;
          return Response.json({ data: { business_settings_add_partner_to_asset_connection: { results: [{ result_type: 'SUCCESS' }] } } });
        }
        return null;
      },
      ...scenario.routes
    ]);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, auth.context);
    assert.equal(res.ok, false, scenario.name);
    assert.equal(res.code, 'READ_FAILED', scenario.name);
    assert.equal(mutationCalls, 0, scenario.name);
  }
});

test('Slice 3A sharePixel 回执拒绝、未知回执、登录跳转熔断及合成金丝雀零泄露', async t => {
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  const dtsgCanary = 'DTSG_CANARY_3A';
  const lsdCanary = 'LSD_CANARY_3A';
  const eaaiCanary = 'EAAI_CANARY_3A';

  const receiptCases = [
    { name: 'failure-item', results: [{ result_type: 'FAILURE' }], expectedCode: 'ITEM_FAILED' },
    { name: 'mixed-failure', results: [{ result_type: 'SUCCESS' }, { result_type: 'FAILURE' }], expectedCode: 'ITEM_FAILED' },
    { name: 'policy-failure', results: [{ result_type: 'FAILURE', failing_rules: ['DenyIfPixelSharingNotAllowedRule'] }], expectedCode: 'SOURCE_RESTRICTED' },
    { name: 'missing-results', results: undefined, expectedCode: 'RESULT_UNKNOWN' },
    { name: 'empty-results', results: [], expectedCode: 'RESULT_UNKNOWN' },
    { name: 'unknown-result-type', results: [{ result_type: 'PENDING_UNKNOWN' }], expectedCode: 'RESULT_UNKNOWN' },
    { name: 'asset-mismatch', results: [{ result_type: 'SUCCESS', asset_id: '99999' }], expectedCode: 'RESULT_UNKNOWN' },
    { name: 'partner-mismatch', results: [{ result_type: 'SUCCESS', partner_business_id: '29999' }], expectedCode: 'RESULT_UNKNOWN' }
  ];

  for (const rc of receiptCases) {
    const { storageArea, values } = makeStorage();
    const baseRoutes = makeShareEvidenceRoutes();
    const { calls, fetchImpl } = makeMockFetch([
      (u, req) => {
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '27839253259098711') {
          return Response.json({
            data: {
              business_settings_add_partner_to_asset_connection:
                rc.results === undefined ? {} : { results: rc.results }
            }
          });
        }
        return null;
      },
      ...baseRoutes
    ], { eaai: eaaiCanary, dtsg: dtsgCanary, lsd: lsdCanary });

    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const res = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, auth.context);
    assert.equal(res.ok, false, rc.name);
    assert.equal(res.code, rc.expectedCode, rc.name);
    const leaked = JSON.stringify([calls.map(c => c.url.href), values, reports, res]);
    for (const canary of [dtsgCanary, lsdCanary, eaaiCanary]) {
      assert.equal(leaked.includes(canary), false, rc.name + ':' + canary);
    }
  }

  // Mutation 返回 /login 与 /checkpoint HTML 时触发全局熔断并停发后续调用
  for (const [authUrl, expected] of [
    ['https://www.facebook.com/login/?next=https%3A%2F%2Fbusiness.facebook.com%2F', 'LOGIN_REQUIRED'],
    ['https://business.facebook.com/checkpoint/?next=https%3A%2F%2Fbusiness.facebook.com%2F', 'SECURITY_CHALLENGE']
  ]) {
    let mutationCalls = 0;
    const { storageArea } = makeStorage();
    const baseRoutes = makeShareEvidenceRoutes();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '27839253259098711') {
          mutationCalls++;
          const r = new Response('<html><form action="/login/"></form></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
          });
          Object.defineProperty(r, 'url', { value: authUrl });
          return r;
        }
        return null;
      },
      ...baseRoutes
    ], { eaai: eaaiCanary, dtsg: dtsgCanary, lsd: lsdCanary });
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
    const first = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, auth.context);
    assert.equal(first.code, expected);
    const second = await session.adapter.execute('sharePixel', {
      sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', permissions: ['advertise', 'analyzeEvents']
    }, auth.context);
    assert.equal(second.code, expected);
    assert.equal(mutationCalls, 1);
  }
});


test('S3-04b 收尾修复：readReceiverPermissions AGENCY 缺归属放行与冲突拦截、parseBizDatasetEdge 缺资产类型阻断、readAssignmentRelation 外置路径对齐', async () => {
  // 1) AGENCY + GRANTED 且列表缺 owning_business 时允许通过；归属冲突或非 GRANTED 仍 fail-closed 返回 READ_FAILED
  {
    let edgeSpec = {
      relationshipToBusiness: 'AGENCY',
      viewerPermissionRequestStatus: 'GRANTED',
      owningBusiness: null
    };
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '28742733598710547') {
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges: [makeBizDatasetEdge({
                    objId: '90001',
                    uiId: '30001',
                    relationshipToBusiness: edgeSpec.relationshipToBusiness,
                    viewerPermissionRequestStatus: edgeSpec.viewerPermissionRequestStatus,
                    owningBusiness: edgeSpec.owningBusiness
                  })],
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
                id: '90001',
                primary_container_id: '30001'
              }
            }
          });
        }
        return null;
      }
    ]);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });

    const grantedNoOwner = await session.adapter.execute('readReceiverPermissions', {
      targetBmId: '20002', pixelId: '30001'
    }, bAuth.context);
    assert.equal(grantedNoOwner.ok, true);
    assert.deepEqual(grantedNoOwner.data.permissions, { advertise: true, analyzeEvents: true });

    edgeSpec = {
      relationshipToBusiness: 'AGENCY',
      viewerPermissionRequestStatus: 'GRANTED',
      owningBusiness: { id: '20002' }
    };
    const conflictRes = await session.adapter.execute('readReceiverPermissions', {
      targetBmId: '20002', pixelId: '30001'
    }, bAuth.context);
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.code, 'READ_FAILED');

    edgeSpec = {
      relationshipToBusiness: 'AGENCY',
      viewerPermissionRequestStatus: 'PENDING',
      owningBusiness: null
    };
    const pendingRes = await session.adapter.execute('readReceiverPermissions', {
      targetBmId: '20002', pixelId: '30001'
    }, bAuth.context);
    assert.equal(pendingRes.ok, false);
    assert.equal(pendingRes.code, 'READ_FAILED');
  }

  // 2) P1-2: 缺失 assetType / business_asset_type 必须触发 conflict: true 返回 READ_FAILED；合法 AD_ACCOUNT 边仍正常跳过
  {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '28742733598710547') {
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges: [makeBizDatasetEdge({
                    objId: '90001',
                    uiId: '30001',
                    assetType: null,
                    relationshipToBusiness: 'OWNER',
                    owningBusiness: { id: '20002' }
                  })],
                  page_info: { has_next_page: false, end_cursor: null }
                }
              }
            }
          });
        }
        return null;
      }
    ]);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const permRes = await session.adapter.execute('readReceiverPermissions', {
      targetBmId: '20002', pixelId: '30001'
    }, bAuth.context);
    assert.equal(permRes.ok, false);
    assert.equal(permRes.code, 'READ_FAILED');
  }

  {
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      (u, req) => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        const gql = parseGqlCall(u, req.init);
        if (gql?.docId === '28742733598710547') {
          return Response.json({
            data: {
              node: {
                id: '20002',
                connected_objects: {
                  edges: [
                    makeBizDatasetEdge({
                      objId: '99999',
                      uiId: '40001',
                      assetType: 'AD_ACCOUNT',
                      relationshipToBusiness: 'OWNER',
                      owningBusiness: { id: '20002' }
                    }),
                    makeBizDatasetEdge({
                      objId: '90001',
                      uiId: '30001',
                      assetType: 'EVENTS_DATASET_NEW',
                      relationshipToBusiness: 'OWNER',
                      owningBusiness: { id: '20002' }
                    })
                  ],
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
                id: '90001',
                primary_container_id: '30001'
              }
            }
          });
        }
        return null;
      }
    ]);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const permRes = await session.adapter.execute('readReceiverPermissions', {
      targetBmId: '20002', pixelId: '30001'
    }, bAuth.context);
    assert.equal(permRes.ok, true);
    assert.deepEqual(permRes.data.permissions, { advertise: true, analyzeEvents: true });
  }

  // 3) P2-1: readAssignmentRelation 契约对齐 ["{pixelId}", "shared_accounts"] 并移除未用 graphql；传输层通过 buildPath 消费 contract.path
  {
    const contracts = await readJSON('config/session-contracts.json');
    const relContract = contracts.reads.readAssignmentRelation;
    assert.deepEqual(relContract.path, ['{pixelId}', 'shared_accounts']);
    assert.equal(relContract.graphql, undefined);
    assert.equal(JSON.stringify(contracts).includes('28567553616195545'), false);

    const seenPaths = [];
    const { storageArea } = makeStorage();
    const { fetchImpl } = makeMockFetch([
      u => {
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
        seenPaths.push(u.pathname);
        if (u.pathname === '/v16.0/30001/shared_accounts') {
          const response = Response.json({ data: [{ id: 'act_40001', account_id: '40001', name: '投放户1' }] });
          Object.defineProperty(response, 'url', { value: u.href });
          return response;
        }
        return null;
      }
    ]);
    const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '10001' }) }, fetchImpl });
    const session = new WorkbenchSession(env.adapterFor);
    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const res = await session.adapter.execute('readAssignmentRelation', {
      targetBmId: '20002', pixelId: '30001', adAccountId: '40001'
    }, bAuth.context);
    assert.equal(res.ok, true);
    assert.equal(res.data.linked, true);
    assert.equal(seenPaths.includes('/v16.0/30001/shared_accounts'), true);
  }
});
