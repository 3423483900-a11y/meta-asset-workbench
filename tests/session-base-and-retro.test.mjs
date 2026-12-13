import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createEnvironment } from '../extension/environment.mjs';
import { openAcceptWorkbench } from '../extension/features/accept-workbench.mjs';
import { readAssetList } from '../extension/features/asset-list.mjs';
import { openAssignWorkbench } from '../extension/features/assign-workbench.mjs';
import { openShareWorkbench } from '../extension/features/share-workbench.mjs';
import { createMetaSessionTransport } from '../extension/meta-session-transport.mjs';
import {
  buildSanitizedDiagnosticsSummary,
  clearDiagnostics,
  getDiagnosticEvents
} from '../extension/session-diagnostics.mjs';
import { createSessionProvider } from '../extension/session-provider.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import {
  ADS_GRAPH_ORIGIN,
  SECURITY_REAUTH_CODE,
  assertFiveWayAssetIdentity,
  classifyMetaError,
  detectAuthPageIssue,
  normalizePageInfo,
  normalizeTransportFailure,
  parseJsonBody
} from '../extension/transports/session-base.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

test.beforeEach(() => {
  clearDiagnostics();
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

function makeMemoryLocalStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

function makeMockFetch(routes = []) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    const bodyParams = init.body instanceof URLSearchParams ? init.body : null;
    calls.push({ url: u, init, bodyParams });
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
      const res = await handler(u, init, bodyParams);
      if (res) return res;
    }
    throw new Error('Unhandled URL in mock fetch: ' + u.href);
  };
  return { calls, fetchImpl };
}

function makeSessionStub(overrides = {}) {
  return {
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
    getEaagToken: async () => ({ ok: true, data: 'EAAG_TEST' }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
    invalidate: () => {},
    ...overrides
  };
}

test('session-base：严格分页归一化、JSON 防劫持解析、错误分类与五项 ID 互证', () => {
  // 1) normalizePageInfo 严格分页规则
  assert.deepEqual(
    normalizePageInfo({ page_info: { has_next_page: true, end_cursor: 'c1' } }),
    { has_next_page: true, end_cursor: 'c1' }
  );
  assert.deepEqual(
    normalizePageInfo({ page_info: { has_next_page: false, end_cursor: 'stale_cursor' } }),
    { has_next_page: false, end_cursor: 'stale_cursor' }
  );
  assert.deepEqual(
    normalizePageInfo({ page_info: { has_next_page: true, end_cursor: '' } }),
    { has_next_page: undefined, end_cursor: null }
  );
  assert.deepEqual(
    normalizePageInfo({ page_info: { has_next_page: true, end_cursor: 'c1' } }, { seenCursors: new Set(['c1']) }),
    { has_next_page: undefined, end_cursor: 'c1' }
  );
  assert.deepEqual(
    normalizePageInfo({ page_info: { has_next_page: 'false', end_cursor: null } }),
    { has_next_page: undefined, end_cursor: null }
  );
  assert.deepEqual(
    normalizePageInfo({
      page_info: { has_next_page: false, end_cursor: null },
      paging: { next: `${ADS_GRAPH_ORIGIN}/v16.0/me/businesses?after=c2`, cursors: { after: 'c2' } }
    }),
    { has_next_page: undefined, end_cursor: null }
  );
  assert.deepEqual(
    normalizePageInfo({ paging: { next: 'https://evil.example.com/v16.0/x?after=c2', cursors: { after: 'c2' } } }),
    { has_next_page: undefined, end_cursor: 'c2' }
  );
  assert.deepEqual(
    normalizePageInfo({ data: [] }, { requirePageInfo: true }),
    { has_next_page: undefined, end_cursor: null }
  );

  // 2) parseJsonBody 与 detectAuthPageIssue
  assert.deepEqual(parseJsonBody('for (;;);{"ok":true,"count":2}'), { ok: true, count: 2 });
  assert.throws(() => parseJsonBody(123), SyntaxError);
  assert.equal(detectAuthPageIssue({ status: 401 }, '').code, 'AUTH_EXPIRED');
  assert.equal(detectAuthPageIssue({ status: 429 }, '').code, 'RATE_LIMITED');
  assert.equal(detectAuthPageIssue({ url: 'https://www.facebook.com/checkpoint/?next=1' }, '').code, 'SECURITY_CHALLENGE');
  assert.equal(detectAuthPageIssue({ url: 'https://www.facebook.com/login.php' }, '').code, 'LOGIN_REQUIRED');

  // 3) classifyMetaError & normalizeTransportFailure
  let authInvalidated = 0;
  const reauthIssue = classifyMetaError(
    { status: 200 },
    { code: SECURITY_REAUTH_CODE, challenge_type: 'reauth' },
    { method: 'POST' },
    () => { authInvalidated += 1; }
  );
  assert.equal(reauthIssue.code, 'SECURITY_CHALLENGE');
  assert.equal(authInvalidated, 1);

  const getFail = normalizeTransportFailure({
    operation: 'listPixels',
    stage: 'invalid-response',
    method: 'GET',
    error: new Error('sensitive_cookie=1000100010001')
  });
  assert.equal(getFail.code, 'READ_FAILED');

  const postFail = normalizeTransportFailure({
    operation: 'sharePixel',
    stage: 'operation-exception',
    method: 'POST',
    error: new Error('network drop')
  });
  assert.equal(postFail.code, 'RESULT_UNKNOWN');
  const diagText = JSON.stringify(getDiagnosticEvents());
  assert.equal(diagText.includes('sensitive_cookie'), false);
  assert.equal(diagText.includes('1000100010001'), false);

  // 4) assertFiveWayAssetIdentity 覆盖像素 (P1 <-> OBJ1) 与主页 (profile_id <-> page_internal_id)
  const pixelOk = assertFiveWayAssetIdentity({
    expected: { accountId: '101', bmId: '201', assetType: 'pixel', businessId: '301', objectId: '90001' },
    candidates: [
      { accountId: '101', bmId: '201', assetType: 'EVENTS_DATASET_NEW', businessId: '301', objectId: '90001' }
    ]
  });
  assert.equal(pixelOk.ok, true);
  assert.equal(pixelOk.data.objectId, '90001');

  const pageOk = assertFiveWayAssetIdentity({
    expected: { accountId: '101', bmId: '201', assetType: 'page', profileId: '615500001' },
    observed: { accountId: '101', bmId: '201', assetType: 'FB_PAGE', profileId: '615500001', pageInternalId: '88001' }
  });
  assert.equal(pageOk.ok, true);
  assert.equal(pageOk.data.businessId, '615500001');
  assert.equal(pageOk.data.objectId, '88001');

  // 一对多歧义与跨 BM/跨账号不符均 fail-closed 阻断
  const oneToMany = assertFiveWayAssetIdentity({
    expected: { accountId: '101', bmId: '201', assetType: 'pixel', businessId: '301' },
    candidates: [
      { accountId: '101', bmId: '201', assetType: 'pixel', businessId: '301', objectId: '90001' },
      { accountId: '101', bmId: '201', assetType: 'pixel', businessId: '301', objectId: '90002' }
    ]
  });
  assert.equal(oneToMany.ok, false);
  assert.equal(oneToMany.code, 'READ_FAILED');

  const bmMismatch = assertFiveWayAssetIdentity({
    expected: { accountId: '101', bmId: '201', assetType: 'page', profileId: '615500001', pageInternalId: '88001' },
    observed: { accountId: '101', bmId: '202', assetType: 'page', profileId: '615500001', pageInternalId: '88001' }
  });
  assert.equal(bmMismatch.ok, false);
  assert.equal(bmMismatch.code, 'READ_FAILED');
});

test('createMetaSessionTransport 面对畸形数据、缺状态字段、异常分页或意外异常绝不裸 throw，一律返回标准 Failure 并写诊断', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const verifiedContext = { mode: 'live', accountId: '10001', bmId: '20001', role: 'B' };

  async function createVerifiedTransport(handler) {
    const transport = createMetaSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Test' });
        if (u.pathname === '/v16.0/me/businesses' && !handler.overrideBusinesses) {
          return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
        }
        return handler(u, init);
      }
    });
    if (!handler.skipVerify) {
      const auth = await transport({ operation: 'verifyIdentity', input: { role: 'B', bmId: '20001' }, context: {}, contract: contracts.reads.verifyIdentity });
      assert.equal(auth.ok, true);
    }
    return transport;
  }

  // 1) verifyIdentity: me/businesses 异常分页不抛出未捕获异常
  {
    const transport = await createVerifiedTransport({
      skipVerify: true,
      overrideBusinesses: true,
      ...(Object.assign(() => {}, {}))
    });
    assert.ok(transport);
    const badVerifyTransport = createMetaSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Test' });
        if (u.pathname === '/v16.0/me/businesses') {
          return Response.json({ data: [{ id: '20001' }], page_info: { has_next_page: 'invalid' } });
        }
        throw new Error('unexpected');
      }
    });
    const res = await badVerifyTransport({
      operation: 'verifyIdentity',
      input: { role: 'B', bmId: '20001' },
      context: {},
      contract: contracts.reads.verifyIdentity
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
  }

  // 2) listPixels / listAdAccounts 畸形数组均返回 READ_FAILED
  {
    const transport = await createVerifiedTransport(u => {
      if (u.pathname === '/v16.0/20001/owned_pixels') return Response.json({ data: 'not-an-array' });
      if (u.pathname === '/v16.0/20001') return Response.json({ owned_ad_accounts: { data: null } });
      return Response.json({});
    });
    const pixelsRes = await transport({
      operation: 'listPixels',
      input: {},
      context: verifiedContext,
      contract: contracts.reads.listPixels
    });
    assert.equal(pixelsRes.ok, false);
    assert.equal(pixelsRes.code, 'READ_FAILED');

    const adAccountsRes = await transport({
      operation: 'listAdAccounts',
      input: {},
      context: verifiedContext,
      contract: contracts.reads.listAdAccounts
    });
    assert.equal(adAccountsRes.ok, false);
    assert.equal(adAccountsRes.code, 'READ_FAILED');
  }

  // 3) readAssignmentAccount 账号不符 / 缺 account_status 均返回 READ_FAILED
  for (const body of [
    { account_id: '49999', account_status: 1 },
    { account_id: '40001' }
  ]) {
    const transport = await createVerifiedTransport(() => Response.json(body));
    const res = await transport({
      operation: 'readAssignmentAccount',
      input: { targetBmId: '20001', adAccountId: '40001' },
      context: verifiedContext,
      contract: contracts.reads.readAssignmentAccount
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
  }

  // 4) assignPixel 缺明确 success:true 返回 RESULT_UNKNOWN；fetchImpl 抛错 GET->READ_FAILED / POST->RESULT_UNKNOWN
  {
    const transport = await createVerifiedTransport(u => {
      if (u.pathname === '/v16.0/30001/shared_accounts') return Response.json({ success: false });
      throw new TypeError('network connection lost');
    });
    const unverifiedWrite = await transport({
      operation: 'assignPixel',
      input: { targetBmId: '20001', pixelId: '30001', adAccountId: '40001' },
      context: verifiedContext,
      contract: contracts.writes.assignPixel
    });
    assert.equal(unverifiedWrite.ok, false);
    assert.equal(unverifiedWrite.code, 'RESULT_UNKNOWN');

    const readCrash = await transport({
      operation: 'readAssignmentAccount',
      input: { targetBmId: '20001', adAccountId: '40001' },
      context: verifiedContext,
      contract: contracts.reads.readAssignmentAccount
    });
    assert.equal(readCrash.ok, false);
    assert.equal(readCrash.code, 'READ_FAILED');

    const writeCrash = await transport({
      operation: 'assignPixel',
      input: { targetBmId: '20001', pixelId: '30002', adAccountId: '40001' },
      context: verifiedContext,
      contract: contracts.writes.assignPixel
    });
    assert.equal(writeCrash.ok, false);
    assert.equal(writeCrash.code, 'RESULT_UNKNOWN');
  }

  const events = getDiagnosticEvents();
  assert.ok(events.some(e => e.operation === 'readAssignmentAccount' && e.stage === 'operation-exception' && e.errorCode === 'READ_FAILED'));
  assert.ok(events.some(e => e.operation === 'assignPixel' && e.stage === 'operation-exception' && e.errorCode === 'RESULT_UNKNOWN'));
});

test('code === 2136001（含 challenge_type: reauth）统一映射为 SECURITY_CHALLENGE 并触发同身份停发', async () => {
  for (const errorPayload of [
    { error: { code: 2136001, message: 'Reauth required' } },
    { errors: [{ code: 100 }, { code: 2136001, error_data: { challenge_type: 'reauth' } }] }
  ]) {
    clearDiagnostics();
    const { storageArea } = makeStorage();
    const { calls, fetchImpl } = makeMockFetch([
      u => u.pathname.endsWith('/me') && Response.json({ id: '10001', name: 'U' }),
      u => u.pathname.endsWith('/me/businesses') && Response.json({ data: [{ id: '20001', name: 'BM1' }] }),
      u => u.pathname.endsWith('/shared_accounts') && Response.json(errorPayload)
    ]);
    const env = await createEnvironment({
      readJSON,
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl
    });
    const session = new WorkbenchSession(env.adapterFor);
    const auth = await session.verify({ mode: 'live', role: 'B', bmId: '20001' });
    assert.equal(auth.ok, true);

    const first = await session.adapter.execute('assignPixel', { targetBmId: '20001', pixelId: '30001', adAccountId: '40001' }, auth.context);
    assert.equal(first.ok, false);
    assert.equal(first.code, 'SECURITY_CHALLENGE');

    const callCountAfterFirst = calls.length;
    const second = await session.adapter.execute('assignPixel', { targetBmId: '20001', pixelId: '30002', adAccountId: '40001' }, auth.context);
    assert.equal(second.ok, false);
    assert.equal(second.code, 'SECURITY_CHALLENGE');
    assert.equal(calls.length, callCountAfterFirst);

    const events = getDiagnosticEvents();
    assert.ok(events.some(e => e.operation === 'assignPixel' && e.errorCode === 'SECURITY_CHALLENGE' && e.code === 2136001 && e.ok === false));
  }
});

test('V1-RETRO 4 项高优反例回归：未知态防重、协议接受禁伪造、存储异常不切通道、严格分页与双 ID 不回退', async () => {
  // 1) 伙伴仅能看见 (permissions: {}) / 查询范围不完整 / 关系字段缺失均 fail-closed 保留未知，不触发重复写入
  {
    let writes = 0;
    const shareAdapter = {
      platformStops: { current: () => null, observe: () => ({ sync: () => {}, close: () => {} }) },
      availability: () => ({ ok: true }),
      execute: async operation => {
        if (operation === 'listPixels') {
          return { ok: true, data: { items: [{ businessId: '30001', name: 'P', assetType: 'pixel' }], page_info: { has_next_page: false, end_cursor: null } } };
        }
        if (operation === 'checkShareTarget') return { ok: true, data: { sourceBmId: '20001', targetBmId: '20002', scope: 'partners', exists: null } };
        if (operation === 'readShareEvidence') {
          return { ok: true, data: { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', agencyListed: true, permissions: {} } };
        }
        if (operation === 'sharePixel') {
          writes += 1;
          return { ok: true, data: { sourceBmId: '20001', targetBmId: '20002', pixelId: '30001', acknowledged: true } };
        }
        return { ok: false, code: 'READ_FAILED', message: '未核实' };
      }
    };
    const shareWb = openShareWorkbench({
      adapter: shareAdapter,
      context: { mode: 'live', role: 'A', accountId: '10001', bmId: '20001' },
      storage: makeMemoryLocalStorage()
    });
    await shareWb.load();
    shareWb.select('30001', true);
    const review = await shareWb.review('20002');
    assert.equal(review.ok, true);
    assert.equal(review.sendCount, 0);
    assert.equal(review.rows[0].status, 'skipped');
    assert.match(review.rows[0].reason, /权限待核验/);
    shareWb.confirm(review);
    assert.equal(writes, 0);

    const assignAdapter = {
      platformStops: { current: () => null, observe: () => ({ sync: () => {}, close: () => {} }) },
      availability: () => ({ ok: true }),
      execute: async operation => {
        if (operation === 'listPixels') return { ok: true, data: { items: [{ businessId: '30001', name: 'P', assetType: 'pixel' }], page_info: { has_next_page: false, end_cursor: null } } };
        if (operation === 'listAdAccounts') return { ok: true, data: { items: [{ businessId: '40001', name: 'A', assetType: 'adAccount' }], page_info: { has_next_page: false, end_cursor: null } } };
        if (operation === 'readReceiverPermissions') return { ok: true, data: { targetBmId: '20002', pixelId: '30001', permissions: { advertise: true, analyzeEvents: true } } };
        if (operation === 'readAssignmentAccount') return { ok: true, data: { targetBmId: '20002', adAccountId: '40001', operable: true, reason: '' } };
        if (operation === 'readAssignmentRelation') return { ok: true, data: { targetBmId: '20002', pixelId: '30001', adAccountId: '40001', scope: 'pair' } }; // 缺少 linked 布尔字段
        writes += 1;
        return { ok: false, code: 'RESULT_UNKNOWN', message: 'unknown' };
      }
    };
    const assignWb = openAssignWorkbench({
      adapter: assignAdapter,
      context: { mode: 'live', role: 'B', accountId: '10001', bmId: '20002' },
      storage: makeMemoryLocalStorage()
    });
    await assignWb.loadPixels();
    await assignWb.loadAccounts();
    assignWb.selectPixel('30001', true);
    const assignReview = await assignWb.review(['40001']);
    assert.equal(assignReview.rows[0].status, 'skipped');
    assert.match(assignReview.rows[0].reason, /关联待核验/);
    assert.equal(assignReview.canConfirm, false);
    assert.equal(writes, 0);
  }

  // 2) 协议接受缺少针对同一协议的业务确认时保留 RESULT_UNKNOWN（「结果待核验」），绝不伪造「已接受」
  {
    const acceptAdapter = {
      availability: () => ({ ok: true }),
      execute: async (operation, input) => {
        if (operation === 'readAgreementStatus') {
          return { ok: true, data: { agreementId: input.agreementId, sourceBmId: '20001', targetBmId: '20002', status: 'pending' } };
        }
        if (operation === 'listAgreementAssets') {
          return {
            ok: true,
            data: {
              agreementId: input.agreementId,
              items: [{ assetType: 'pixel', businessId: '30001', name: 'P' }],
              page_info: { has_next_page: false, end_cursor: null }
            }
          };
        }
        if (operation === 'acceptAgreement') {
          // 模拟外层请求成功但缺少针对同一协议的业务确认（缺 acknowledged / receiptId / status）
          return { ok: true, data: { success: true } };
        }
        return { ok: false, code: 'READ_FAILED', message: '待核验' };
      }
    };
    const acceptWb = openAcceptWorkbench({
      adapter: acceptAdapter,
      context: { mode: 'live', role: 'B', accountId: '10001', bmId: '20002' },
      storage: makeMemoryLocalStorage()
    });
    const review = await acceptWb.inspect({ agreementId: '50001', sourceBmId: '20001', sourceBmName: 'BM1' });
    assert.equal(review.eligible, true);
    assert.equal(acceptWb.arm(review), true);
    const sent = await acceptWb.confirm(review);
    assert.equal(sent.kind, 'sent');
    assert.equal(sent.record.state, 'unknown');
    assert.match(sent.record.message, /结果待核验/);
    assert.notEqual(sent.record.state, 'accepted');
  }

  // 3) chrome.storage.local.get 抛错返回 CONFIG_UNAVAILABLE、零网络请求、不切换至 Browser Session，并写入白名单诊断
  {
    clearDiagnostics();
    let fetches = 0;
    const env = await createEnvironment({
      readJSON,
      storageArea: { get: async () => { throw new Error('storage read failed'); } },
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async () => { fetches += 1; return new Response(''); }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const res = await session.verify({ mode: 'live' });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONFIG_UNAVAILABLE');
    assert.equal(fetches, 0);
    const events = getDiagnosticEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].operation, 'verifyIdentity');
    assert.equal(events[0].stage, 'storage-read');
    assert.equal(events[0].channel, 'official-graph');
    assert.equal(events[0].mode, 'live');
    assert.equal(events[0].errorCode, 'CONFIG_UNAVAILABLE');
    assert.equal(events[0].ok, false);
  }

  // 4) 末页仍带游标、续页缺游标、游标循环、异常原生续页均不折算末页；缺业务编号不回退到普通数字 id
  {
    const pagingCases = [
      { has_next_page: true, end_cursor: null },
      { has_next_page: 'true', end_cursor: 'c2' },
      { has_next_page: true, end_cursor: 'c1' }
    ];
    for (const badPageInfo of pagingCases) {
      let pageNum = 0;
      const listRes = await readAssetList({
        adapter: {
          execute: async () => {
            pageNum += 1;
            if (pageNum === 1) {
              return {
                ok: true,
                data: {
                  items: [{ businessId: '30001', assetType: 'pixel', name: 'P1' }],
                  page_info: badPageInfo.end_cursor === 'c1' ? { has_next_page: true, end_cursor: 'c1' } : badPageInfo
                }
              };
            }
            return {
              ok: true,
              data: {
                items: [{ businessId: '30002', assetType: 'pixel', name: 'P2' }],
                page_info: badPageInfo
              }
            };
          }
        },
        context: { mode: 'live', accountId: '10001', bmId: '20001' },
        kind: 'pixels'
      });
      assert.equal(listRes.complete, false);
    }

    // 末页仍带非空游标时，应停止于第一页且判定为完整末页
    const terminalWithCursor = await readAssetList({
      adapter: {
        execute: async () => ({
          ok: true,
          data: {
            items: [{ businessId: '30001', assetType: 'pixel', name: 'P1' }],
            page_info: { has_next_page: false, end_cursor: 'non_empty_terminal_cursor' }
          }
        })
      },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      kind: 'pixels'
    });
    assert.equal(terminalWithCursor.complete, true);
    assert.equal(terminalWithCursor.pages.length, 1);

    // 缺业务编号时绝不回退到普通数字 id
    const missingBizId = await readAssetList({
      adapter: {
        execute: async () => ({
          ok: true,
          data: {
            items: [{ id: '99990001', assetType: 'pixel', name: 'WrapperOnly' }],
            page_info: { has_next_page: false, end_cursor: null }
          }
        })
      },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      kind: 'pixels'
    });
    assert.equal(missingBizId.complete, false);
    assert.equal(missingBizId.code, 'UNVERIFIED_ASSET');
  }
});

test('关键路径诊断落盘与脱敏金丝雀零泄露：Cookie、Token、邮箱、长数字 ID 绝不残留于摘要', async () => {
  const canaries = [
    ['c_user', '1000100010001'].join('='),
    'secret_xs_canary_value',
    'EAA' + 'I_SYNTHETIC_CANARY_' + '0'.repeat(24),
    '#PWD_' + 'BROWSER:5:1700000000:secret_cipher',
    'operator@example.com',
    '1000100010001',
    '2000200020002',
    '3000300030003'
  ];

  const contracts = await readJSON('config/session-contracts.json');
  const fetchImpl = async url => {
    const u = new URL(String(url));
    if (u.pathname.includes('bootloader-endpoint')) {
      return new Response(`"access_token":"${canaries[2]}" ["DTSGInitialData",[],{"token":"DTSG_OK"}] ["LSD",[],{"token":"LSD_OK"}]`);
    }
    if (u.pathname === '/v16.0/me') {
      return Response.json({ id: '1000100010001', name: canaries[4] });
    }
    if (u.pathname === '/v16.0/me/businesses') {
      return Response.json({ data: [{ id: '2000200020002', name: 'BM' }] });
    }
    if (u.pathname.endsWith('/owned_pixels')) {
      return Response.json({ error: { code: 2136001, message: `${canaries[0]}; ${canaries[1]}; ${canaries[3]}` } });
    }
    return Response.json({});
  };
  const sessionProvider = createSessionProvider({
    cookiesApi: { get: async () => ({ value: '1000100010001' }) },
    fetchImpl
  });

  const transport = createMetaSessionTransport({ sessionProvider, fetchImpl });
  const verifyRes = await transport({
    operation: 'verifyIdentity',
    input: { role: 'A', bmId: '2000200020002' },
    context: {},
    contract: contracts.reads.verifyIdentity
  });
  assert.equal(verifyRes.ok, true, JSON.stringify(verifyRes));

  const failRes = await transport({
    operation: 'listPixels',
    input: {},
    context: { mode: 'live', accountId: '1000100010001', bmId: '2000200020002', role: 'A' },
    contract: contracts.reads.listPixels
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, 'SECURITY_CHALLENGE');

  const summary = buildSanitizedDiagnosticsSummary({
    credentialsIncluded: true,
    mode: 'live',
    channel: 'browser-session',
    identityVerified: false,
    cookie: `${canaries[0]}; xs=${canaries[1]}`,
    accessToken: canaries[2],
    encPassword: canaries[3],
    email: canaries[4],
    accountId: canaries[5],
    bmId: canaries[6],
    pixelId: canaries[7],
    loadedCounts: { businesses: 1, pixels: 0 },
    batchCounts: { total: 1, paused: 1 }
  });

  assert.equal(summary.credentialsIncluded, false);
  assert.ok(summary.diagnostics.okCount >= 1);
  assert.ok(summary.diagnostics.errorCount >= 1);
  assert.equal(summary.diagnostics.byOperation.verifyIdentity, 1);
  assert.equal(summary.diagnostics.byErrorCode.SECURITY_CHALLENGE, 1);

  const serialized = JSON.stringify(summary);
  for (const canary of canaries) {
    assert.equal(serialized.includes(canary), false, `诊断摘要不应包含敏感金丝雀: ${canary}`);
  }
});
