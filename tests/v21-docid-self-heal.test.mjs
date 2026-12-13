import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { ContractTransportAdapter, RETIRED_DOC_IDS } from '../extension/contract-adapter.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import {
  CONTRACT_OVERRIDES_STORAGE_KEY,
  executeWithDocIdSelfHeal,
  extractDocIdFromBundle,
  healDocIdFromBundles,
  importContractOverrides,
  isDocIdExpiredError,
  readContractOverrides,
  resetContractOverrides,
  writeContractOverrides
} from '../extension/transports/docid-self-heal.mjs';
import { createSessionProvider } from '../extension/session-provider.mjs';

function makeMemoryStorageArea(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key) {
      if (typeof key === 'string') {
        return store.has(key) ? { [key]: structuredClone(store.get(key)) } : {};
      }
      return {};
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(key) {
      store.delete(key);
    }
  };
}

test('docid-self-heal: 读写、导入、重置覆盖配置，存储抛错时 fail-closed 返回 CONFIG_UNAVAILABLE', async () => {
  const storageArea = makeMemoryStorageArea();
  const emptyRes = await readContractOverrides({ storageArea });
  assert.equal(emptyRes.ok, true);
  assert.deepEqual(emptyRes.data.overrides, {});

  const imported = await importContractOverrides(
    JSON.stringify({
      version: 1,
      overrides: {
        inviteBmMember: {
          docId: '9900112233',
          friendlyName: 'BizKitSettingsInvitePeopleModalMutation'
        }
      }
    }),
    { storageArea, now: () => 1700000000000 }
  );
  assert.equal(imported.ok, true);
  assert.equal(imported.data.overrides.inviteBmMember.docId, '9900112233');
  assert.ok(storageArea.store.has(CONTRACT_OVERRIDES_STORAGE_KEY));

  const readBack = await readContractOverrides({ storageArea });
  assert.equal(readBack.ok, true);
  assert.equal(readBack.data.overrides.inviteBmMember.docId, '9900112233');

  const resetRes = await resetContractOverrides({ storageArea });
  assert.equal(resetRes.ok, true);
  assert.equal(storageArea.store.has(CONTRACT_OVERRIDES_STORAGE_KEY), false);

  const brokenStorage = {
    async get() {
      throw new Error('storage read failed');
    },
    async set() {
      throw new Error('storage write failed');
    },
    async remove() {
      throw new Error('storage remove failed');
    }
  };
  assert.equal((await readContractOverrides({ storageArea: brokenStorage })).code, 'CONFIG_UNAVAILABLE');
  assert.equal(
    (await writeContractOverrides({ overrides: { inviteBmMember: { docId: '9900112233' } } }, { storageArea: brokenStorage })).code,
    'CONFIG_UNAVAILABLE'
  );
  assert.equal((await resetContractOverrides({ storageArea: brokenStorage })).code, 'CONFIG_UNAVAILABLE');
});

test('docid-self-heal: 拒绝非纯数字 docId 与 RETIRED_DOC_IDS 黑名单条目', async () => {
  const storageArea = makeMemoryStorageArea();
  const nonNumeric = await importContractOverrides(
    { overrides: { inviteBmMember: { docId: 'abc123' } } },
    { storageArea }
  );
  assert.equal(nonNumeric.ok, false);
  assert.equal(nonNumeric.code, 'INVALID_INPUT');

  const retiredId = [...RETIRED_DOC_IDS][0];
  const retiredRes = await importContractOverrides(
    { overrides: { inviteBmMember: { docId: retiredId } } },
    { storageArea }
  );
  assert.equal(retiredRes.ok, false);
  assert.equal(retiredRes.code, 'INVALID_INPUT');
  assert.equal(storageArea.store.has(CONTRACT_OVERRIDES_STORAGE_KEY), false);
});

test('docid-self-heal: 静态 JS Bundle 解析、credentials omit 拉取、写覆盖与受控重试 1 次', async () => {
  const storageArea = makeMemoryStorageArea();
  const retiredId = [...RETIRED_DOC_IDS][0];
  const bundleText = `
    __d("OtherOp_facebookRelayOperation",[],(function(a,b,c,d,e,f){e.exports="1111111111"}));
    __d("BizKitSettingsInvitePeopleModalMutation_facebookRelayOperation",[],(function(a,b,c,d,e,f){e.exports="8877665544"}));
    __d("RetiredOp_facebookRelayOperation",[],(function(a,b,c,d,e,f){e.exports="${retiredId}"}));
  `;

  const extracted = extractDocIdFromBundle(bundleText, 'BizKitSettingsInvitePeopleModalMutation');
  assert.equal(extracted.ok, true);
  assert.equal(extracted.data.docId, '8877665544');

  // 退役 doc_id 不得被解析接受
  const retiredExtracted = extractDocIdFromBundle(bundleText, 'RetiredOp');
  assert.equal(retiredExtracted.ok, false);

  // 冲突多候选必须 fail-closed
  const conflictingBundle = `
    __d("DupOp_facebookRelayOperation",[],(function(a,b,c,d,e,f){e.exports="1234567"}));
    __d("DupOp_facebookRelayOperation",[],(function(a,b,c,d,e,f){e.exports="7654321"}));
  `;
  const conflictRes = extractDocIdFromBundle(conflictingBundle, 'DupOp');
  assert.equal(conflictRes.ok, false);

  const fetchCalls = [];
  const fetchImpl = async (url, init) => {
    fetchCalls.push({ url, init });
    return new Response(bundleText, { status: 200 });
  };

  assert.equal(isDocIdExpiredError({ diagnostic: { code: 1675004 } }), true);
  assert.equal(isDocIdExpiredError({ message: 'GraphQL query not found' }), true);
  assert.equal(isDocIdExpiredError({ code: 'ITEM_FAILED', message: '参数错误' }), false);

  let attemptCount = 0;
  const retryResult = await executeWithDocIdSelfHeal({
    operation: 'inviteBmMember',
    friendlyName: 'BizKitSettingsInvitePeopleModalMutation',
    bundleUrls: ['https://static.xx.fbcdn.net/rsrc.php/v3/ab/r/demo.js'],
    storageArea,
    fetchImpl,
    executeAttempt: async healedDocId => {
      attemptCount += 1;
      if (attemptCount === 1) {
        return { ok: false, code: 'ITEM_FAILED', diagnostic: { code: 1675004 }, message: 'Query not found' };
      }
      return { ok: true, data: { docId: healedDocId } };
    }
  });

  assert.equal(attemptCount, 2);
  assert.equal(retryResult.ok, true);
  assert.equal(retryResult.data.docId, '8877665544');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.credentials, 'omit');

  const stored = await readContractOverrides({ storageArea });
  assert.equal(stored.data.overrides.inviteBmMember.docId, '8877665544');

  // 非 HTTP 200 或非 HTTPS URL 不发起无限制重试
  const httpDenied = await healDocIdFromBundles({
    operation: 'inviteBmMember',
    friendlyName: 'BizKitSettingsInvitePeopleModalMutation',
    bundleUrls: ['http://insecure.example.com/bundle.js'],
    storageArea,
    fetchImpl
  });
  assert.equal(httpDenied.ok, false);
});

test('ContractTransportAdapter 支持叠加本地覆盖并保持 RETIRED_DOC_IDS 校验', async () => {
  const sessionContracts = JSON.parse(await readFile('extension/config/session-contracts.json', 'utf8'));
  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: sessionContracts.version, operations: sessionContracts.reads },
    writes: { version: sessionContracts.version, operations: sessionContracts.writes },
    transport: async () => ({ ok: true })
  });

  adapter.setOverrides({
    inviteBmMember: { docId: '9988776655' }
  });
  const avail = adapter.availability('inviteBmMember');
  assert.equal(avail.ok, true);
  assert.equal(avail.data.graphql.docId, '9988776655');

  // 不可变性：原始配置未被篡改
  assert.notEqual(sessionContracts.writes.inviteBmMember.graphql.docId, '9988776655');

  // 覆盖为退役 doc_id 时 fail-closed
  adapter.setOverrides({
    inviteBmMember: { docId: [...RETIRED_DOC_IDS][0] }
  });
  assert.equal(adapter.availability('inviteBmMember').code, 'CONTRACT_UNCONFIGURED');
});

test('inviteBmMember 支持 strategy: graph（POST https://graph.facebook.com/v25.0/{bmId}/business_users，使用 EAAI 并严格校验回执）', async () => {
  const sessionContracts = JSON.parse(await readFile('extension/config/session-contracts.json', 'utf8'));
  const graphInviteContract = {
    channel: 'browser-session',
    operation: 'inviteBmMember',
    apiVersion: 'v25.0',
    method: 'POST',
    strategy: 'graph',
    token: 'EAAI',
    path: ['{bmId}', 'business_users'],
    constants: { graphRoles: ['EMPLOYEE'] }
  };
  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: sessionContracts.version, operations: sessionContracts.reads },
    writes: { version: sessionContracts.version, operations: { ...sessionContracts.writes, inviteBmMember: graphInviteContract } },
    transport: async () => ({ ok: true })
  });
  assert.equal(adapter.availability('inviteBmMember').ok, true);

  const badGraphAdapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: sessionContracts.version, operations: sessionContracts.reads },
    writes: {
      version: sessionContracts.version,
      operations: { ...sessionContracts.writes, inviteBmMember: { ...graphInviteContract, path: ['{bmId}', 'wrong'] } }
    },
    transport: async () => ({ ok: true })
  });
  assert.equal(badGraphAdapter.availability('inviteBmMember').code, 'CONTRACT_UNCONFIGURED');

  const graphCalls = [];
  let nextResponse = { id: '777001' };
  const fetchImpl = async (url, init) => {
    const u = new URL(String(url));
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/business_users')) {
      graphCalls.push({ url: u.href, body: init.body.toString() });
      return Response.json(nextResponse);
    }
    if (u.pathname.includes('bootloader') || u.hostname.includes('business.facebook.com')) {
      return new Response('"access_token":"EAAI_GRAPH_TEST"');
    }
    throw new Error('Unexpected URL ' + u.href);
  };

  const sessionProvider = createSessionProvider({
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl
  });
  sessionProvider.getWebSession = async () => ({ ok: true, data: { eaai: 'EAAI_PRIORITY_TOKEN', fbDtsg: 'DTSG', lsd: 'LSD' } });

  const transport = createBmSessionTransport({ sessionProvider, fetchImpl });
  const okRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'member@example.com', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: graphInviteContract
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.inviteId, '777001');
  assert.equal(okRes.data.role, 'EMPLOYEE');
  assert.equal(graphCalls.length, 1);
  assert.ok(graphCalls[0].body.includes('access_token=EAAI_PRIORITY_TOKEN'));
  assert.ok(graphCalls[0].body.includes('email=member%40example.com'));
  assert.ok(graphCalls[0].body.includes('role=EMPLOYEE'));

  // 缺少数字 id 时严格返回 RESULT_UNKNOWN（不凭 success: true 放行）
  nextResponse = { success: true };
  const unverifiedRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'member2@example.com', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: graphInviteContract
  });
  assert.equal(unverifiedRes.ok, false);
  assert.equal(unverifiedRes.code, 'RESULT_UNKNOWN');
});
