import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseNumericIdList as bmParseNumericIdList } from '../extension/features/bm-workbench.mjs';
import { parseNumericIdList as pageParseNumericIdList } from '../extension/features/page-workbench.mjs';
import { parseNumericIdList as pixelParseNumericIdList } from '../extension/features/pixel-workbench.mjs';
import { META_NET_RULE_IDS, buildMetaNetRules } from '../extension/net-rules.mjs';
import { createSessionProvider } from '../extension/session-provider.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import { parseJsonBody } from '../extension/transports/session-base.mjs';

const readJSON = rel => readFile(new URL('../extension/' + rel, import.meta.url), 'utf8').then(JSON.parse);

test('Ticket 02 Slice 1: parseJsonBody 合并末片 extensions.is_final 且非终态 BizKit 写回执阻断为 RESULT_UNKNOWN', async () => {
  const ndjsonFinalTrue = [
    JSON.stringify({ data: { node: { id: '1' } }, extensions: { is_final: false, trace: 'chunk0' } }),
    JSON.stringify({ data: { extra: 'ok' }, path: ['node'], extensions: { is_final: true } })
  ].join('\n');
  const parsedTrue = parseJsonBody(ndjsonFinalTrue);
  assert.equal(parsedTrue.data.node.extra, 'ok');
  assert.equal(parsedTrue.extensions?.is_final, true, 'last chunk is_final: true must update root.extensions');

  const ndjsonFinalFalse = [
    JSON.stringify({ data: { node: { id: '1' } }, extensions: { is_final: true } }),
    JSON.stringify({ data: { extra: 'partial' }, path: ['node'], extensions: { is_final: false } })
  ].join('\n');
  const parsedFalse = parseJsonBody(ndjsonFinalFalse);
  assert.equal(parsedFalse.extensions?.is_final, false, 'last chunk is_final: false must update root.extensions');

  const contracts = await readJSON('config/session-contracts.json');

  // BM write with extensions.is_final === false -> RESULT_UNKNOWN (never false success)
  const bmTransport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getWebSession: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD', eaai: 'EAAI' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getSessionRevision: () => 1
    },
    fetchImpl: async () =>
      Response.json({
        data: { xfb_business_invite_people: { business_role_requests: [{ id: '999' }] } },
        extensions: { is_final: false }
      })
  });
  const bmWriteRes = await bmTransport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'member@example.com', role: 'EMPLOYEE' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.writes.inviteBmMember
  });
  assert.equal(bmWriteRes.ok, false);
  assert.equal(bmWriteRes.code, 'RESULT_UNKNOWN');

  // Page write with extensions.is_final === false -> RESULT_UNKNOWN
  const pageTransport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getWebSession: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD', eaai: 'EAAI' } }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getSessionRevision: () => 1
    },
    fetchImpl: async () =>
      Response.json({
        data: { profile_plus_invite_admin: { is_invite_sent: true } },
        extensions: { is_final: false }
      })
  });
  const pageWriteRes = await pageTransport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '615000001', pageInternalId: '100000001', targetUserId: '90001' },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.writes.invitePagePersonalAdmin
  });
  assert.equal(pageWriteRes.ok, false);
  assert.equal(pageWriteRes.code, 'RESULT_UNKNOWN');
});

test('Ticket 02 Slice 2: session-provider 直连 /latest/settings/ 消除 302 重定向', async () => {
  const fetchedUrls = [];
  const provider = createSessionProvider({
    cookiesApi: {
      get: async () => ({ value: '10001' })
    },
    fetchImpl: async url => {
      const target = String(url);
      fetchedUrls.push(target);
      if (target.includes('bootloader-endpoint')) {
        return new Response('for (;;);{"payload":{}}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(
        '<html>"DTSGInitialData",[],{"token":"DTSG_TOK"} "LSD",[],{"token":"LSD_TOK"} "accessToken":"EAAG_TOK"</html>',
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
  });

  const eaagRes = await provider.getEaagToken('20001');
  assert.equal(eaagRes.ok, true);
  assert.equal(fetchedUrls.length, 1);
  assert.ok(
    fetchedUrls[0].startsWith('https://business.facebook.com/latest/settings/?business_id=20001'),
    `Expected /latest/settings/, got ${fetchedUrls[0]}`
  );

  const dtsgRes = await provider.getDtsgTokens();
  assert.equal(dtsgRes.ok, true);
  assert.ok(
    fetchedUrls.some(u => u === 'https://business.facebook.com/latest/settings/'),
    `Expected /latest/settings/ for getDtsgTokens, got ${JSON.stringify(fetchedUrls)}`
  );
});

test('Ticket 02 Slice 3: net-rules 注册 graph.facebook.com DNR 动态请求头规则且严格限定 initiatorDomains', () => {
  const extId = 'ext-v22-graph-rule-test';
  assert.deepEqual(META_NET_RULE_IDS, [1001, 1002, 1003, 1004, 1005]);
  const rules = buildMetaNetRules(extId);
  assert.equal(rules.length, 5);
  const graphRule = rules.find(r => r.condition.urlFilter === '||graph.facebook.com/');
  assert.ok(graphRule, 'graph.facebook.com DNR rule must exist');
  assert.deepEqual(graphRule.condition.initiatorDomains, [extId]);
  assert.deepEqual(graphRule.condition.resourceTypes, ['xmlhttprequest']);
  const headers = Object.fromEntries(graphRule.action.requestHeaders.map(h => [h.header, h.value]));
  assert.deepEqual(headers, {
    Origin: 'https://www.facebook.com',
    Referer: 'https://www.facebook.com/',
    'Sec-Fetch-Site': 'same-site'
  });
});

test('Ticket 02 Slice 4: 三张工作台共享 parseNumericIdList 且输出去重统计', () => {
  assert.equal(bmParseNumericIdList, pageParseNumericIdList);
  assert.equal(bmParseNumericIdList, pixelParseNumericIdList);
  const res = bmParseNumericIdList('1001\n1002, 1001；1003\tbad_id; 1002\n');
  assert.deepEqual(res.ids, ['1001', '1002', '1003']);
  assert.deepEqual(res.invalid, ['bad_id']);
  assert.equal(res.duplicateCount, 2);
  assert.equal(res.totalTokens, 6);
});
