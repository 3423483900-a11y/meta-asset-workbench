import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createEnvironment } from '../extension/environment.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { CONNECTION_KEY } from '../extension/runtime-config.mjs';
import { openAcceptWorkbench } from '../extension/features/accept-workbench.mjs';
import { readAssetList } from '../extension/features/asset-list.mjs';
import { readReceiverPermissions } from '../extension/features/receiver-permissions.mjs';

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
      assert.equal(calls.filter(call => call.method === 'POST').length, 1);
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
  assert.equal(calls.filter(item => item.method === 'POST').length, 1);
});

test('协议写入被拒后，URL、控制台和本地协议记录只含安全的诊断字段', async t => {
  const marker = 'LOCAL_ONLY_SECRET_CANARY';
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  const { storageArea } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([(url, request) => {
    if (url.pathname.endsWith('/me')) return Response.json({ id: '101' });
    if (url.pathname.endsWith('/me/businesses')) return Response.json({ data: [{ id: '201' }] });
    if (request.method === 'POST') return Response.json({ error: { code: 100, error_subcode: marker, message: marker }, debug: marker });
    if (url.pathname.endsWith('/501')) return Response.json({
      id: '501', from: { id: '202' }, to: { id: '201' }, status: 'PENDING',
      assets: { data: [{ asset_type: 'PIXEL', asset_id: '301' }] }
    });
    return null;
  }]);
  const env = await createEnvironment({ readJSON, storageArea, cookiesApi: { get: async () => ({ value: '101' }) }, fetchImpl });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'B', bmId: '201' });
  assert.equal(auth.ok, true);
  const records = new Map();
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  const workbench = openAcceptWorkbench({ adapter: session.adapter, context: auth.context, storage });
  const review = await workbench.inspect({ agreementId: '501', sourceBmId: '202', sourceBmName: '分享方' });
  assert.equal(workbench.arm(review), true);
  const outcome = await workbench.confirm(review);
  assert.equal(outcome.kind, 'sent');
  assert.ok(records.size);
  assert.ok(calls.every(call => !call.url.searchParams.has('access_token')));
  assert.ok(calls.every(call => !/[?&]access_token=|EAA[A-Z]_TEST/.test(call.url.href)));
  const graphCalls = calls.filter(call => call.url.hostname === 'adsmanager-graph.facebook.com');
  assert.ok(graphCalls.length);
  assert.ok(graphCalls.every(call => call.credentials === 'omit' && call.authorization?.startsWith('Bearer ')));
  assert.ok(!JSON.stringify([...records.values(), reports]).includes(marker));
  assert.ok(reports.some(([, operation, diagnostic]) =>
    operation === 'acceptAgreement' && diagnostic.stage === 'response' && diagnostic.status === 200 && diagnostic.code === 100));
  assert.match(outcome.record.receiptMessage, /100/);
});

function makeMockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const params = init.body instanceof URLSearchParams
      ? Object.fromEntries(init.body)
      : Object.fromEntries(u.searchParams);
    calls.push({ url: u, method: init.method || 'GET', params, credentials: init.credentials, authorization: init.headers?.Authorization });
    if (u.pathname.includes('bootloader-endpoint')) {
      return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
    }
    if (u.hostname === 'adsmanager.facebook.com') {
      return new Response('__accessToken="EAAB_TEST"');
    }
    if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') {
      return new Response(',"accessToken":"EAAG_TEST","context"');
    }
    for (const handler of routes) {
      const res = await handler(u, { method: init.method || 'GET', params, init });
      if (res) return res;
    }
    throw new Error('Unhandled URL in mock fetch: ' + u.href);
  };
  return { calls, fetchImpl };
}

async function evidenceSession(role, readResponse) {
  const { storageArea } = makeStorage();
  const { calls, fetchImpl } = makeMockFetch([
    url => url.pathname.endsWith('/me') && Response.json({ id: '101' }),
    url => url.pathname.endsWith('/me/businesses') && Response.json({ data: [{ id: '21' }, { id: '22' }] }),
    readResponse
  ]);
  const env = await createEnvironment({
    readJSON, storageArea, cookiesApi: { get: async () => ({ value: '101' }) }, fetchImpl
  });
  const session = new WorkbenchSession(env.adapterFor);
  const verified = await session.verify({ mode: 'live', role, bmId: role === 'A' ? '21' : '22' });
  assert.equal(verified.ok, true);
  return { adapter: session.adapter, context: verified.context, calls };
}

test('伙伴未命中且待接受协议未读时，两项权限与待接受状态均保持未知', async () => {
  const { adapter, context } = await evidenceSession('A', () => Response.json({
    id: '31', assigned_partners: { data: [] }
  }));
  const evidence = await adapter.execute('readShareEvidence', { sourceBmId: '21', targetBmId: '22', pixelId: '31' }, context);
  assert.equal(evidence.ok, true);
  assert.equal(evidence.data.agencyListed, false);
  assert.equal(evidence.data.pendingAgreement, undefined);
  assert.deepEqual(evidence.data.permissions, {});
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

test('协议资产的未知类型只显示待核实，屏蔽上游自由文本', async () => {
  const canary = 'untrusted-asset-type-canary';
  const {adapter,context} = await evidenceSession('B', () => Response.json({
    id:'51',assets:{data:[{asset_id:'31',asset_type:canary}]}
  }));
  const result = await readAssetList({adapter,context,kind:'agreementAssets',filters:{agreementId:'51'}});
  assert.equal(result.fullAgreement,false);
  assert.equal(result.items[0].assetType,null);
  assert.equal(JSON.stringify(result).includes(canary),false);
});

test('已配置的权限回查仅采信匹配该接收方与像素的两项明确授权', async () => {
  const context = {role:'B',accountId:'101',bmId:'22'};
  for (const identity of [{pixelId:'32',targetBmId:'22'}, {}, {pixelId:'31'}, {pixelId:'31',targetBmId:'23'}, {pixelId:'31',targetBmId:'22'}]) {
    const adapter = {execute: async () => ({ok:true,data:{...identity,permissions:{advertise:true,analyzeEvents:true}}})};
    const result = await readReceiverPermissions({adapter,context,pixelId:'31'});
    assert.equal(result.granted, identity.pixelId === '31' && identity.targetBmId === '22');
  }
});

test('浏览器通道缺少经核实的接收方逐像素权限来源时，保持待核验且零网络读取', async () => {
  const { adapter, context, calls } = await evidenceSession('B', () => Response.json({
    id: '31', permitted_tasks: ['ADVERTISE','ANALYZE']
  }));
  const previousCalls = calls.length;
  const result = await readReceiverPermissions({adapter,context,pixelId:'31'});
  assert.equal(result.granted, false);
  assert.deepEqual(result.permissions, {});
  assert.match(result.reason, /权限待核验/);
  assert.equal(calls.length, previousCalls);
});

test('账户关联节点必须回显所选像素，其他像素的命中或空边均不得作为证据', async () => {
  for (const parent of [{id:'32'},{}]) {
    for (const data of [[{account_id:'41'}],[]]) {
      const {adapter,context} = await evidenceSession('B', () =>
        Response.json({...parent,permissible_ad_accounts:{data}}));
      const result = await adapter.execute('readAssignmentRelation', {
        targetBmId:'22',pixelId:'31',adAccountId:'41'
      }, context);
      assert.equal(result.ok, false);
    }
  }
});

test('账户关联续页缺少游标、跨像素或游标矛盾时，保持未知且不发续页请求', async () => {
  for (const metadata of [
    {page_info:{has_next_page:true,end_cursor:null}},
    {paging:{cursors:{after:'p2'},next:'https://adsmanager-graph.facebook.com/v16.0/32/shared_accounts?after=p2'}},
    {paging:{cursors:{after:'p2'},next:'https://adsmanager-graph.facebook.com/v16.0/31/shared_accounts?after=p2&business=23'}},
    {paging:{cursors:{after:'p2'},next:'https://adsmanager-graph.facebook.com/v16.0/31/shared_accounts?after=p3'}}
  ]) {
    const {adapter,context,calls} = await evidenceSession('B', url => Response.json(
      url.pathname.endsWith('/31') ? {id:'31',permissible_ad_accounts:{data:[],...metadata}} : {data:[]}));
    const result = await adapter.execute('readAssignmentRelation', {
      targetBmId:'22',pixelId:'31',adAccountId:'41'
    }, context);
    assert.equal(result.ok, false);
    assert.equal(calls.filter(call=>call.url.pathname.endsWith('/shared_accounts')).length,0);
  }
});

test('账户关联续页以同一像素、BM 和游标为据，正文与该页归属冲突或响应缺来源均保留未知', async () => {
  for (const outcome of ['命中','读毕未命中','正文冲突','缺响应来源','游标不符']) {
    const {adapter,context} = await evidenceSession('B', url => {
      if (url.pathname.endsWith('/31')) return Response.json({
        id:'31',permissible_ad_accounts:{data:[],paging:{cursors:{after:'p2'},
          next:'https://adsmanager-graph.facebook.com/v16.0/31/shared_accounts?after=p2'}}
      });
      const response = Response.json({...(outcome === '正文冲突' ? {id:'32'} : {}),
        data:outcome === '读毕未命中' ? [] : [{account_id:'41'}]});
      const finalUrl = new URL(url);
      if (outcome === '游标不符') finalUrl.searchParams.set('after','p3');
      if (outcome !== '缺响应来源') Object.defineProperty(response,'url',{value:finalUrl.href});
      return response;
    });
    const result = await adapter.execute('readAssignmentRelation', {
      targetBmId:'22',pixelId:'31',adAccountId:'41'
    }, context);
    assert.equal(result.ok, ['命中','读毕未命中'].includes(outcome));
    if (result.ok) assert.equal(result.data.linked, outcome === '命中');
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

for (const outcome of ['第二页命中', '全部读毕未命中', '续页失败', '续页归属不符', '续页游标不符', '续页缺少游标', '首页缺少续页游标', '正文协议不符', '缺响应来源']) {
  test('按像素筛选待接受协议，内嵌摘要不完整时' + outcome, async () => {
    const first = {data:[{asset_type:'PIXEL',asset_id:'30'}],page_info:{has_next_page:true,end_cursor:outcome === '首页缺少续页游标' ? null : 'page-2'}};
    const { adapter, context, calls } = await evidenceSession('B', url => {
      if (url.pathname.endsWith('/received_requests')) return Response.json({
        data:[{ id:'51', from:{id:'21'}, to:{id:'22'}, status:'PENDING', assets:first }]
      });
      if (url.pathname.endsWith('/51')) return Response.json({id:'51',assets:first});
      if (url.pathname.endsWith('/51/assets')) {
        if (outcome === '续页失败') return Response.json({}, {status:500});
        const response = Response.json({...(outcome === '正文协议不符' ? {id:'52'} : {}),
          data:[{asset_type:'PIXEL',asset_id:outcome === '第二页命中' ? '31' : '32'}],
          paging:{cursors:{after:'terminal'}}});
        const returnedUrl = new URL(url);
        if (outcome === '续页归属不符') returnedUrl.pathname = '/v16.0/52/assets';
        if (outcome === '续页游标不符') returnedUrl.searchParams.set('after','another-cursor');
        if (outcome === '续页缺少游标') returnedUrl.searchParams.delete('after');
        if (outcome !== '缺响应来源') Object.defineProperty(response,'url',{value:returnedUrl.href});
        return response;
      }
    });
    const result = await readAssetList({adapter,context,kind:'agreements',filters:{pixelId:'31'}});
    assert.deepEqual(result.items.map(item=>item.agreementId),outcome === '第二页命中' ? ['51'] : []);
    assert.equal(result.complete, ['第二页命中','全部读毕未命中'].includes(outcome));
    assert.equal(calls.filter(call => call.url.pathname.endsWith('/51/assets')).length, outcome === '首页缺少续页游标' ? 0 : 1);
    if (!result.complete) assert.match(result.message,/完整性未知/);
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

test('浏览器会话真实模式覆盖 A 端与 B 端完整业务接口及分页/业务编号铁律', async () => {
  const { storageArea } = makeStorage();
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
      if (u.pathname === '/v16.0/30001' && req.params.fields?.includes('assigned_partners')) {
        return Response.json({
          id: '30001',
          assigned_partners: {
            data: shared ? [{ account_id: '20002', name: '接收方 BM', permitted_tasks: ['ADVERTISE', 'ANALYZE'] }] : []
          }
        });
      }
      if (u.pathname === '/v16.0/30001/agencies' && req.method === 'POST') {
        shared = true;
        return Response.json({ success: true, pending_request_id: '50001' });
      }
      if (u.pathname === '/v16.0/20002/received_requests') {
        return Response.json({
          data: accepted ? [] : [{
            id: '50001',
            from: { id: '20001', name: '分享方 BM' },
            status: 'PENDING',
            assets: { data: [{ id: 'OBJ1', asset_id: '30001', asset_type: 'EVENTS_DATASET_NEW', name: '核心像素' }] }
          }]
        });
      }
      if (u.pathname === '/v16.0/50001' && req.method === 'GET' && req.params.fields?.includes('assets.limit')) {
        return Response.json({
          id: '50001',
          assets: {
            data: [{ id: 'OBJ1', asset_id: '30001', asset_type: 'EVENTS_DATASET_NEW', name: '核心像素' }],
            page_info: { has_next_page: false, end_cursor: 'stale_cursor_must_stop' }
          }
        });
      }
      if (u.pathname === '/v16.0/50001' && req.method === 'GET') {
        return Response.json({
          id: '50001',
          request_status: accepted ? 'APPROVED' : 'PENDING',
          from: { id: '20001', name: '分享方 BM' },
          to: { id: '20002', name: '接收方 BM' }
        });
      }
      if (u.pathname === '/v16.0/50001' && req.method === 'POST') {
        accepted = true;
        return Response.json({ success: true });
      }
      if (u.pathname === '/v16.0/30001' && req.params.fields?.includes('permitted_tasks')) {
        return Response.json({ id: '30001', name: '核心像素', permitted_tasks: ['ADVERTISE', 'ANALYZE'] });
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
      if (u.pathname === '/v16.0/30001' && req.params.fields?.includes('permissible_ad_accounts')) {
        return Response.json({
          id: '30001',
          permissible_ad_accounts: { data: assigned ? [{ account_id: '40001', name: '投放户1' }] : [] }
        });
      }
      if (u.pathname === '/v16.0/30001/shared_accounts' && req.method === 'POST') {
        assigned = true;
        return Response.json({ success: true });
      }
      return null;
    }
  ]);

  const env = await createEnvironment({
    readJSON,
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
  assert.deepEqual(preShare.data.permissions, {});
  assert.equal(preShare.data.pendingAgreement, undefined);

  const sharedRes = await session.adapter.execute('sharePixel', {
    sourceBmId: '20001',
    targetBmId: '20002',
    pixelId: '30001',
    permissions: ['advertise', 'analyzeEvents'],
    priorRelationship: { sourceBmId: '20001', targetBmId: '20002', status: 'none' }
  }, aAuth.context);
  assert.equal(sharedRes.data.outcome, 'new-pending');
  assert.equal(sharedRes.data.pendingRequestId, '50001');

  // 切换 B 端接收与分配
  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  assert.equal(bAuth.ok, true);

  const pending = await session.adapter.execute('listPendingAgreements', { cursor: null }, bAuth.context);
  assert.equal(pending.data.items[0].agreementId, '50001');
  assert.deepEqual(pending.data.items[0].pixelIds, ['30001']);

  const assets = await session.adapter.execute('listAgreementAssets', { agreementId: '50001', cursor: null }, bAuth.context);
  assert.equal(assets.data.items[0].businessId, '30001'); // P1 而非 OBJ1
  assert.equal(assets.data.page_info.has_next_page, false); // 即使 end_cursor 非空也停止

  const statusBefore = await session.adapter.execute('readAgreementStatus', { agreementId: '50001', targetBmId: '20002' }, bAuth.context);
  assert.equal(statusBefore.data.status, 'pending');

  const acceptRes = await session.adapter.execute('acceptAgreement', {
    agreementId: '50001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001']
  }, bAuth.context);
  assert.equal(acceptRes.data.acknowledged, true);

  const perms = await session.adapter.execute('readReceiverPermissions', { targetBmId: '20002', pixelId: '30001' }, bAuth.context);
  assert.equal(perms.code, 'READ_FAILED');
  assert.match(perms.message, /权限待核验/);

  const accounts = await session.adapter.execute('listAdAccounts', { cursor: null }, bAuth.context);
  assert.deepEqual(accounts.data.items.map(i => i.businessId), ['40001', '40002']);

  assert.equal((await session.adapter.execute('readAssignmentAccount', { targetBmId: '20002', adAccountId: '40001' }, bAuth.context)).data.operable, true);
  assert.equal((await session.adapter.execute('readAssignmentAccount', { targetBmId: '20002', adAccountId: '40002' }, bAuth.context)).data.operable, false);

  const relBefore = await session.adapter.execute('readAssignmentRelation', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context);
  assert.equal(relBefore.data.linked, false);

  const assignRes = await session.adapter.execute('assignPixel', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context);
  assert.equal(assignRes.data.acknowledged, true);
  const assignCall = calls.find(c => c.url.pathname === '/v16.0/30001/shared_accounts');
  assert.equal(assignCall.authorization, 'Bearer EAAB_TEST');
  assert.equal(assignCall.params.access_token, undefined);
  assert.equal(assignCall.params.business, '20002');
  assert.equal(assignCall.params.account_id, '40001');

  const relAfter = await session.adapter.execute('readAssignmentRelation', { targetBmId: '20002', pixelId: '30001', adAccountId: '40001' }, bAuth.context);
  assert.equal(relAfter.data.linked, true);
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
      if (file.endsWith('session-contracts.json')) config.writes.sharePixel.strategy = 'graphql';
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
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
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
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('for (;;);{"modules":["checkpoint_data","two_step_verification"]}');
        }
        if (u.hostname === 'adsmanager.facebook.com') {
          return new Response('window.__accessToken="EAAB_FALLBACK";');
        }
        if (u.pathname === '/v16.0/me') {
          tokensSeen.push(new Headers(init.headers).get('Authorization'));
          return Response.json({ id: '10001', name: '回退用户' });
        }
        if (u.pathname === '/v16.0/me/businesses') {
          return Response.json({ data: [{ id: '20001', name: '回退 BM' }] });
        }
        if (u.pathname === '/v16.0/20001') {
          tokensSeen.push(new Headers(init.headers).get('Authorization'));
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
    assert.deepEqual(tokensSeen, ['Bearer EAAB_FALLBACK', 'Bearer EAAB_FALLBACK']);
  }

  // 场景 2：EAAI 与 EAAB 均不可用，回退到 business.facebook.com/settings/ 提取 EAAG
  {
    const { storageArea } = makeStorage();
    let seenToken = '';
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) return new Response('for (;;);{}');
        if (u.hostname === 'adsmanager.facebook.com') return new Response('<html>no token</html>');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') {
          return new Response(',"accessToken":"EAAG_FALLBACK","context"');
        }
        if (u.pathname === '/v16.0/me') {
          seenToken = new Headers(init.headers).get('Authorization');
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
    assert.equal(seenToken, 'Bearer EAAG_FALLBACK');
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

test('三类写入收到 HTTP 200 错误时保留允许的数值错误码和本地说明', async () => {
  {
    const { storageArea } = makeStorage();
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}]');
        }
        if (u.hostname === 'adsmanager.facebook.com') return new Response('__accessToken="EAAB_TEST"');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') {
          return new Response(',"accessToken":"EAAG_TEST","context"');
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'A' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
        if (u.pathname === '/v16.0/30001/agencies' && init.method === 'POST') {
          return Response.json({
            error: {
              code: 2635,
              error_subcode: 1815001,
              message: 'raw meta message',
              error_user_msg: '该来源 BM 暂不可分享此像素'
            }
          });
        }
        if (u.pathname === '/v16.0/50001' && init.method === 'POST') {
          return Response.json({ error: { code: 100, message: '请求已过期' } });
        }
        if (u.pathname === '/v16.0/30001/shared_accounts' && init.method === 'POST') {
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
    assert.match(shareFail.message, /HTTP 200 · 2635/);
    assert.ok(!shareFail.message.includes('该来源 BM 暂不可分享此像素'));

    const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
    const acceptFail = await session.adapter.execute('acceptAgreement', {
      agreementId: '50001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001']
    }, bAuth.context);
    assert.equal(acceptFail.code, 'ITEM_FAILED');
    assert.match(acceptFail.message, /HTTP 200 · 100/);
    assert.ok(!acceptFail.message.includes('请求已过期'));

    const assignFail = await session.adapter.execute('assignPixel', {
      targetBmId: '20002', pixelId: '30001', adAccountId: '40001'
    }, bAuth.context);
    assert.equal(assignFail.code, 'ITEM_FAILED');
    assert.match(assignFail.message, /HTTP 200 · 2635/);
    assert.ok(!assignFail.message.includes('账户受限'));
  }

});

test('分享收到 HTTP 200 中的身份失效、安全验证或限流信号时，同一身份后续操作停发', async () => {
  for (const [error, expected] of [
    [{code:190}, 'AUTH_EXPIRED'],
    [{code:190, error_subcode:459}, 'SECURITY_CHALLENGE'],
    [{code:613}, 'RATE_LIMITED']
  ]) {
    const { calls, fetchImpl } = makeMockFetch([(url, req) => {
      if (url.pathname === '/v16.0/me') return Response.json({ id:'10001' });
      if (url.pathname === '/v16.0/me/businesses') return Response.json({ data:[{id:'20001'}] });
      return req.method === 'POST' ? Response.json({ error }) : null;
    }]);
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
    assert.equal(calls.filter(call => call.method === 'POST').length, 1);
  }
});

test('人工确认分享后，平台拒绝权限会终止本项且只发送一次业务写入', async () => {
  const { calls, fetchImpl } = makeMockFetch([(url, request) => {
    if (url.pathname === '/v16.0/me') return Response.json({ id: '10001' });
    if (url.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001' }] });
    if (request.method === 'POST') {
      return Response.json({ error: { code: 200, message: 'Permission denied' } });
    }
    return null;
  }]);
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
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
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
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}]');
        if (u.hostname === 'adsmanager.facebook.com') return new Response('__accessToken="EAAB_TEST"');
        if (u.hostname === 'business.facebook.com' && u.pathname === '/settings/') return new Response(',"accessToken":"EAAG_TEST","context"');
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'U' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
        if (u.pathname === '/v16.0/30001' && u.searchParams.get('fields')?.includes('assigned_partners')) {
          if (mode === 'missing-fields') return Response.json({ id: '30001' });
          return Response.json({ assigned_partners: { data: [], paging: { next: 'https://adsmanager-graph.facebook.com/v16.0/next' } } });
        }
        if (u.pathname === '/v16.0/30001/agencies') {
          return Response.json({});
        }
        if (u.pathname === '/v16.0/30001' && u.searchParams.get('fields')?.includes('permissible_ad_accounts')) {
          if (mode === 'missing-fields') return Response.json({ id: '30001' });
          return Response.json({ permissible_ad_accounts: { data: [], paging: null } });
        }
        if (u.pathname === '/v16.0/30001/shared_accounts') {
          return Response.json({});
        }
        if (u.pathname === '/v16.0/50001') {
          return Response.json({
            id: '50001',
            assets: {
              data: [{ id: '999999', asset_type: 'EVENTS_DATASET_NEW', name: '只有包装 ID' }],
              paging: null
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

    const assets = await session.adapter.execute('listAgreementAssets', { agreementId: '50001', cursor: null }, bAuth.context);
    assert.equal(assets.data.items[0].businessId, null);
    assert.equal(assets.data.page_info.has_next_page, undefined);
  }

});

test('B 端接受回执必须对应确认的协议与接受动作', async () => {
  const { storageArea } = makeStorage();
  const customReadJSON = async file => {
    const data = await readJSON(file);
    if (file.endsWith('session-contracts.json')) {
      data.writes.acceptAgreement.strategy = 'graphql';
    }
    return data;
  };
  let gqlBody = { data: {} };
  const env = await createEnvironment({
    readJSON: customReadJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}]');
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'B' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20002', name: 'BM2' }] });
      if (u.pathname === '/api/graphql/') return Response.json(gqlBody);
      throw new Error('Unexpected URL ' + u.href);
    }
  });
  const session = new WorkbenchSession(env.adapterFor);
  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  for (const data of [
    {},
    {accept_invitation:{ request_id:'99999', status:'APPROVED' }},
    {accept_invitation:{ success:true }},
    {unrelated_action:{ request_id:'50001', success:true }},
    {accept_invitation:{ request_id:'50001', status:'REJECTED', success:true }}
  ]) {
    gqlBody = { data };
    assert.equal((await session.adapter.execute('acceptAgreement', {
      agreementId: '50001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001']
    }, bAuth.context)).code, 'RESULT_UNKNOWN');
  }

  gqlBody = { data: { accept_invitation: { request_id: '50001', status: 'APPROVED' } } };
  const ok = await session.adapter.execute('acceptAgreement', {
    agreementId: '50001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001']
  }, bAuth.context);
  assert.equal(ok.ok, true);
  assert.equal(ok.data.acknowledged, true);
});

test('readShareEvidence 与 readAssignmentRelation 支持省略空嵌套边时补查直连边并兼容 #100 permitted_tasks 回退', async () => {
  const { storageArea } = makeStorage();
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}]');
      if (u.hostname === 'adsmanager.facebook.com') return new Response('__accessToken="EAAB_TEST"');
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'U' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
      if (u.pathname === '/v16.0/30001' && u.searchParams.get('fields')?.includes('permitted_tasks')) {
        return Response.json({ error: { code: 100, message: '(#100) Tried accessing nonexisting field (permitted_tasks) on node type (Business)' } });
      }
      if (u.pathname === '/v16.0/30001' && u.searchParams.get('fields')?.includes('assigned_partners')) {
        return Response.json({ id: '30001' });
      }
      if (u.pathname === '/v16.0/30001/agencies') {
        return Response.json({ data: [] });
      }
      if (u.pathname === '/v16.0/30001' && u.searchParams.get('fields')?.includes('permissible_ad_accounts')) {
        return Response.json({ id: '30001' });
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
  assert.equal(shareEvidence.data.agencyListed, false);
  assert.deepEqual(shareEvidence.data.permissions, {});
  assert.equal(shareEvidence.data.pendingAgreement, undefined);

  const bAuth = await session.verify({ mode: 'live', role: 'B', bmId: '20002' });
  const relation = await session.adapter.execute('readAssignmentRelation', {
    targetBmId: '20002', pixelId: '30001', adAccountId: '40001'
  }, bAuth.context);
  assert.equal(relation.ok, true);
  assert.equal(relation.data.linked, false);
});
