import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { clearDiagnostics, getDiagnosticEvents } from '../extension/session-diagnostics.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';

const readJSON = rel => readFile(new URL('../extension/' + rel, import.meta.url), 'utf8').then(JSON.parse);

function makeSessionProvider(overrides = {}) {
  return {
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getWebSession: async () => ({
      ok: true,
      data: {
        eaai: 'EAAI_V22_TEST',
        fbDtsg: 'DTSG_V22_TEST',
        lsd: 'LSD_V22_TEST'
      }
    }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_V22_TEST' }),
    getEaagToken: async () => ({ ok: false, code: 'AUTH_MISSING', message: 'NO_EAAG' }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_V22_TEST', lsd: 'LSD_V22_TEST' } }),
    ...overrides
  };
}

test('Ticket 05 Slice 1: contract-adapter 接受 cancelBmInvite(graph) 且 session-contracts.json 完成 M2/M3 迁移、EAAG 清理与 M1/M4 保留', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport: async () => ({ ok: true, data: {} })
  });

  assert.equal(adapter.availability('inviteBmMember').ok, true, 'inviteBmMember should be available');
  assert.equal(adapter.availability('cancelBmInvite').ok, true, 'cancelBmInvite should be available');

  assert.equal(contracts.writes.inviteBmMember.strategy, 'graph');
  assert.equal(contracts.writes.inviteBmMember.apiVersion, 'v25.0');
  assert.equal(contracts.writes.inviteBmMember.token, 'EAAI');
  assert.deepEqual(contracts.writes.inviteBmMember.path, ['{bmId}', 'business_users']);
  assert.deepEqual(contracts.writes.inviteBmMember.constants?.graphRoles, ['EMPLOYEE']);

  assert.equal(contracts.writes.cancelBmInvite.strategy, 'graph');
  assert.equal(contracts.writes.cancelBmInvite.apiVersion, 'v19.0');
  assert.equal(contracts.writes.cancelBmInvite.method, 'POST');
  assert.equal(contracts.writes.cancelBmInvite.token, 'EAAB');
  assert.deepEqual(contracts.writes.cancelBmInvite.path, ['{pendingInviteId}']);

  // M1 & M4 MUST remain on BizKit GraphQL (deferred out of scope)
  assert.equal(contracts.writes.removeBmAdAccount.strategy, 'graphql');
  assert.equal(contracts.writes.removeBmMember.strategy, 'graphql');

  // Regular operations must not carry EAAG fallback
  const allContracts = [...Object.values(contracts.reads ?? {}), ...Object.values(contracts.writes ?? {})];
  for (const c of allContracts) {
    assert.notEqual(c.token, 'EAAG', `${c.operation} token must not be EAAG`);
    assert.notEqual(c.fallbackToken, 'EAAG', `${c.operation} fallbackToken must not be EAAG`);
    if (Array.isArray(c.fallbackTokens)) {
      assert.equal(c.fallbackTokens.includes('EAAG'), false, `${c.operation} fallbackTokens must not include EAAG`);
    }
  }
});

test('Ticket 05 Slice 2: inviteBmMember(EMPLOYEE) 走 Browser Session 专属 graph.facebook.com/v25.0 + EAAI，支持 PENDING_INTEGRITY_REVIEW 与错误全链穿透', async () => {
  clearDiagnostics();
  const contracts = await readJSON('config/session-contracts.json');
  const calls = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionProvider(),
    fetchImpl: async (url, init = {}) => {
      const bodyStr = init.body instanceof URLSearchParams ? init.body.toString() : String(init.body ?? '');
      calls.push({ url: String(url), method: init.method, credentials: init.credentials, headers: init.headers, body: bodyStr });
      if (calls.length === 1) {
        return Response.json({ id: '9988776655', __fb_trace_id__: 't1' });
      }
      if (calls.length === 2) {
        return Response.json({ id: '9988776656', status: 'PENDING_INTEGRITY_REVIEW' });
      }
      return Response.json({ error: { code: 100, error_subcode: 1752206, message: 'Invalid invite' } }, { status: 400 });
    }
  });

  // 1) Normal EMPLOYEE invite
  const res1 = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'employee1@test.invalid', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.data.inviteId, '9988776655');
  assert.equal(res1.data.outcome, 'pending');
  assert.equal(res1.data.acknowledged, true);
  assert.equal(calls[0].url, 'https://graph.facebook.com/v25.0/20001/business_users');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].credentials, 'include');
  assert.equal(calls[0].headers?.Authorization, undefined, 'must NOT use Authorization header (isolated from Official Graph)');
  const params0 = new URLSearchParams(calls[0].body);
  assert.equal(params0.get('email'), 'employee1@test.invalid');
  assert.equal(params0.get('role'), 'EMPLOYEE');
  assert.equal(params0.get('access_token'), 'EAAI_V22_TEST');

  // 2) PENDING_INTEGRITY_REVIEW
  const res2 = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'employee2@test.invalid', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.data.inviteId, '9988776656');
  assert.equal(res2.data.roleRequestStatus, 'PENDING_INTEGRITY_REVIEW');
  assert.equal(res2.data.outcome, 'pending_integrity_review');

  // 3) Error branch normalized + diagnostic recorded, zero bare throw
  const res3 = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'employee3@test.invalid', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(res3.ok, false);
  assert.equal(res3.diagnostic?.code, 100);
  const events = getDiagnosticEvents();
  assert.ok(events.some(e => e.operation === 'inviteBmMember' && e.code === 100));
});

test('Ticket 05 Slice 3: inviteBmMember(ADMIN) 严守 M2 诚实边界，未实测 ADMIN Graph 前继续走已验活 BizKit GraphQL', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const calls = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionProvider(),
    fetchImpl: async (url, init = {}) => {
      const bodyStr = init.body instanceof URLSearchParams ? init.body.toString() : String(init.body ?? '');
      calls.push({ url: String(url), body: bodyStr });
      return Response.json({
        data: {
          business_settings_invite_business_users: {
            business_role_requests: [{ id: '77665544', role_request_status: 'PENDING' }]
          }
        },
        extensions: { is_final: true }
      });
    }
  });

  const res = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'admin@test.invalid', role: 'ADMIN' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(res.ok, true);
  assert.equal(res.data.inviteId, '77665544');
  assert.equal(res.data.role, 'ADMIN');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://business.facebook.com/api/graphql/');
  const params = new URLSearchParams(calls[0].body);
  assert.equal(params.get('doc_id'), contracts.writes.inviteBmMember.graphql.docId);
});

test('Ticket 05 Slice 4: cancelBmInvite 走 POST https://graph.facebook.com/v19.0/{pendingInviteId} + method=delete + EAAB，严校验 success === true', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const calls = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionProvider(),
    fetchImpl: async (url, init = {}) => {
      const bodyStr = init.body instanceof URLSearchParams ? init.body.toString() : String(init.body ?? '');
      calls.push({ url: String(url), method: init.method, credentials: init.credentials, headers: init.headers, body: bodyStr });
      if (calls.length === 1) {
        return Response.json({ success: true, __fb_trace_id__: 't2' });
      }
      return Response.json({ success: false });
    }
  });

  // 1) Success receipt
  const res1 = await transport({
    operation: 'cancelBmInvite',
    input: { bmId: '20001', inviteId: '5544332211' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.cancelBmInvite
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.data.cancelled, true);
  assert.equal(res1.data.inviteId, '5544332211');
  assert.equal(calls[0].url, 'https://graph.facebook.com/v19.0/5544332211');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].credentials, 'include');
  assert.equal(calls[0].headers?.Authorization, undefined);
  const params = new URLSearchParams(calls[0].body);
  assert.equal(params.get('method'), 'delete');
  assert.equal(params.get('access_token'), 'EAAB_V22_TEST');

  // 2) Ambiguous / false receipt -> conservative RESULT_UNKNOWN
  const res2 = await transport({
    operation: 'cancelBmInvite',
    input: { bmId: '20001', inviteId: '5544332212' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.cancelBmInvite
  });
  assert.equal(res2.ok, false);
  assert.equal(res2.code, 'RESULT_UNKNOWN');

  // 3) Non-numeric inviteId -> INVALID_INPUT, zero fetch
  const prevCalls = calls.length;
  const res3 = await transport({
    operation: 'cancelBmInvite',
    input: { bmId: '20001', inviteId: 'not-a-number' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.cancelBmInvite
  });
  assert.equal(res3.ok, false);
  assert.equal(res3.code, 'INVALID_INPUT');
  assert.equal(calls.length, prevCalls);
});


test('Ticket 05 Slice 5: 缺失/畸形 graphRoles 严格 fail-closed 拦截 ADMIN 走 Graph，且 callWebGraph 异步返回后二次复核身份漂移', async () => {
  const contracts = await readJSON('config/session-contracts.json');

  // 1) contract-adapter rejects missing / empty / malformed graphRoles
  for (const badGraphRoles of [undefined, [], 'ADMIN', ['EMPLOYEE', 'SUPER_ADMIN']]) {
    const badContract = structuredClone(contracts.writes.inviteBmMember);
    if (badGraphRoles === undefined) delete badContract.constants.graphRoles;
    else badContract.constants.graphRoles = badGraphRoles;
    const adapter = new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: contracts.reads },
      writes: { version: 1, operations: { ...contracts.writes, inviteBmMember: badContract } },
      transport: async () => ({ ok: true })
    });
    assert.equal(adapter.availability('inviteBmMember').code, 'CONTRACT_UNCONFIGURED');
  }

  // 2) Direct transport call with missing/string graphRoles + role=ADMIN -> zero graph.facebook.com fetch
  const graphHits = [];
  const transport = createBmSessionTransport({
    sessionProvider: makeSessionProvider(),
    fetchImpl: async url => {
      if (String(url).includes('graph.facebook.com')) graphHits.push(String(url));
      return Response.json({ id: '999999' });
    }
  });
  for (const badConstants of [undefined, {}, { graphRoles: 'ADMIN' }]) {
    const res = await transport({
      operation: 'inviteBmMember',
      input: { bmId: '20001', email: 'admin-guard@test.invalid', role: 'ADMIN' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      contract: {
        channel: 'browser-session',
        operation: 'inviteBmMember',
        apiVersion: 'v25.0',
        method: 'POST',
        strategy: 'graph',
        token: 'EAAI',
        path: ['{bmId}', 'business_users'],
        ...(badConstants !== undefined ? { constants: badConstants } : {})
      }
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CONTRACT_UNCONFIGURED');
  }
  assert.equal(graphHits.length, 0, 'ADMIN must never fail open to graph.facebook.com when graphRoles is missing/malformed');

  // 3) Post-await identity drift in callWebGraph -> IDENTITY_UNVERIFIED
  let currentUserId = '10001';
  const driftTransport = createBmSessionTransport({
    sessionProvider: makeSessionProvider({
      getCurrentUserId: async () => currentUserId
    }),
    fetchImpl: async () => {
      currentUserId = '99999';
      return Response.json({ success: true });
    }
  });
  const driftRes = await driftTransport({
    operation: 'cancelBmInvite',
    input: { bmId: '20001', inviteId: '5544332299' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.cancelBmInvite
  });
  assert.equal(driftRes.ok, false);
  assert.equal(driftRes.code, 'IDENTITY_UNVERIFIED');
});
