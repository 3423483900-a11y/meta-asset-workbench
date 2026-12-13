import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  ContractTransportAdapter,
  RETIRED_DOC_IDS
} from '../extension/contract-adapter.mjs';
import {
  createBmWorkbench,
  parseBmAddPageTargets
} from '../extension/features/bm-workbench.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics } from '../extension/session-diagnostics.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import {
  META_LOGIN_PUBKEY_URL,
  extractPasswordPublicKey,
  fetchMetaPasswordPublicKey
} from '../extension/transports/password-envelope.mjs';
import {
  classifyMetaError,
  parseJsonBody
} from '../extension/transports/session-base.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

test.beforeEach(() => {
  clearDiagnostics();
});

test('Slice 1: extractPasswordPublicKey 支持 CAA 蛇形结构、转义变体、严格 0..255 裸整数 key_id 并避开 InstagramPasswordEncryption', async () => {
  const hexA = 'a'.repeat(64);
  const hexB = 'b'.repeat(64);
  const hexIg = 'c'.repeat(64);
  const hexLegacy = 'd'.repeat(64);

  // 1a) caa_password_encryption_data.encryption_data (key_id-first & public_key-first)
  assert.deepEqual(
    extractPasswordPublicKey(`<script>{"caa_password_encryption_data":{"encryption_data":{"key_id":26,"public_key":"${hexA}"}}}</script>`),
    { publicKey: hexA, keyId: 26 }
  );
  assert.deepEqual(
    extractPasswordPublicKey(`<script>{"caa_password_encryption_data":{"encryption_data":{"public_key":"${hexA}","key_id":26}}}</script>`),
    { publicKey: hexA, keyId: 26 }
  );

  // 1b) Escaped \" variant inside JSON-encoded string literal
  assert.deepEqual(
    extractPasswordPublicKey(`"{\\"caa_password_encryption_data\\":{\\"encryption_data\\":{\\"key_id\\":42,\\"public_key\\":\\"${hexA}\\"}}}"`),
    { publicKey: hexA, keyId: 42 }
  );
  assert.deepEqual(
    extractPasswordPublicKey(`"{\\"password_encryption\\":{\\"encryption_data\\":{\\"public_key\\":\\"${hexB}\\",\\"key_id\\":7}}}"`),
    { publicKey: hexB, keyId: 7 }
  );

  // 1c) password_encryption.encryption_data (both key orders)
  assert.deepEqual(
    extractPasswordPublicKey(`<script>{"password_encryption":{"encryption_data":{"key_id":19,"public_key":"${hexB}"}}}</script>`),
    { publicKey: hexB, keyId: 19 }
  );
  assert.deepEqual(
    extractPasswordPublicKey(`<script>{"password_encryption":{"encryption_data":{"public_key":"${hexB}","key_id":19}}}</script>`),
    { publicKey: hexB, keyId: 19 }
  );

  // 1d) Priority: caa_password_encryption_data > password_encryption > pubKey
  const multiHtml = [
    `{"pubKey":{"publicKey":"${hexLegacy}","keyId":99}}`,
    `{"password_encryption":{"encryption_data":{"key_id":12,"public_key":"${hexB}"}}}`,
    `{"caa_password_encryption_data":{"encryption_data":{"key_id":26,"public_key":"${hexA}"}}}`
  ].join('\n');
  assert.deepEqual(extractPasswordPublicKey(multiHtml), { publicKey: hexA, keyId: 26 });

  const pwVsLegacyHtml = [
    `{"pubKey":{"publicKey":"${hexLegacy}","keyId":99}}`,
    `{"password_encryption":{"encryption_data":{"key_id":12,"public_key":"${hexB}"}}}`
  ].join('\n');
  assert.deepEqual(extractPasswordPublicKey(pwVsLegacyHtml), { publicKey: hexB, keyId: 12 });

  // 1e) Plain object inputs
  assert.deepEqual(
    extractPasswordPublicKey({ caa_password_encryption_data: { encryption_data: { key_id: 26, public_key: hexA } } }),
    { publicKey: hexA, keyId: 26 }
  );
  assert.deepEqual(
    extractPasswordPublicKey({ password_encryption: { encryption_data: { key_id: 18, public_key: hexB } } }),
    { publicKey: hexB, keyId: 18 }
  );
  assert.deepEqual(
    extractPasswordPublicKey({ pubKey: { publicKey: hexLegacy, keyId: 5 } }),
    { publicKey: hexLegacy, keyId: 5 }
  );

  // 1f) Reject InstagramPasswordEncryption (string key_id: "10") both alone and before CAA key
  const igOnlyHtml = `<script>["InstagramPasswordEncryption", [], {"key_id": "10", "public_key": "${hexIg}", "version": "10"}, 7339]</script>`;
  assert.equal(extractPasswordPublicKey(igOnlyHtml), null);

  const igPlusCaaHtml = [
    igOnlyHtml,
    `<script>{"caa_password_encryption_data":{"encryption_data":{"key_id":26,"public_key":"${hexA}"}}}</script>`
  ].join('\n');
  assert.deepEqual(extractPasswordPublicKey(igPlusCaaHtml), { publicKey: hexA, keyId: 26 });

  // 1g) Reject string key_id or out-of-range key_id (> 255 / < 0)
  assert.equal(
    extractPasswordPublicKey(`{"caa_password_encryption_data":{"encryption_data":{"key_id":"26","public_key":"${hexA}"}}}`),
    null
  );
  assert.equal(
    extractPasswordPublicKey(`{"caa_password_encryption_data":{"encryption_data":{"key_id":256,"public_key":"${hexA}"}}}`),
    null
  );
  assert.equal(
    extractPasswordPublicKey({ caa_password_encryption_data: { encryption_data: { key_id: -1, public_key: hexA } } }),
    null
  );
  assert.equal(
    extractPasswordPublicKey({ caa_password_encryption_data: { encryption_data: { key_id: '26', public_key: hexA } } }),
    null
  );

  // 1h) Legacy pubKey still works
  assert.deepEqual(
    extractPasswordPublicKey(`<script>{"pubKey":{"publicKey":"${hexLegacy}","keyId":42}}</script>`),
    { publicKey: hexLegacy, keyId: 42 }
  );

  // 1i) fetchMetaPasswordPublicKey uses META_LOGIN_PUBKEY_URL + credentials: 'omit'
  let capturedUrl = null;
  let capturedInit = null;
  const fetchRes = await fetchMetaPasswordPublicKey({
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(igPlusCaaHtml, { status: 200 });
    }
  });
  assert.equal(capturedUrl, META_LOGIN_PUBKEY_URL);
  assert.equal(capturedInit.credentials, 'omit');
  assert.equal(fetchRes.ok, true);
  assert.deepEqual(fetchRes.data, { publicKey: hexA, keyId: 26 });
});

test('Slice 2: classifyMetaError 脱敏透出平台错误码与安全摘要，并严格剥离邮箱、长数字、URL 与凭证', () => {
  // 2a) POST fallback with code + summary
  const postDenied = classifyMetaError(
    { status: 200 },
    {
      code: 4832002,
      api_error_code: 100,
      summary: '用户无法加入业务账户',
      description_raw: '无法把这位用户加入业务账户。'
    },
    { method: 'POST' }
  );
  assert.equal(postDenied.ok, false);
  assert.equal(postDenied.code, 'ITEM_FAILED');
  assert.equal(postDenied.message, '平台拒绝了该项操作（code 4832002：用户无法加入业务账户）');

  // 2b) GET fallback with description_raw when summary missing or stripped
  const getDenied = classifyMetaError(
    { status: 200 },
    {
      code: 4832002,
      summary: 'victim@example.com 1234567890',
      description_raw: '权限不足，请检查业务资产设置'
    },
    { method: 'GET' }
  );
  assert.equal(getDenied.ok, false);
  assert.equal(getDenied.code, 'READ_FAILED');
  assert.equal(getDenied.message, '平台拒绝了本次读取（code 4832002：权限不足，请检查业务资产设置）');

  // 2c) All text stripped -> still includes code
  const onlySensitive = classifyMetaError(
    { status: 200 },
    {
      code: 4832002,
      summary: 'user@example.com 1000100010001 https://evil.example.com/path?a=1',
      description_raw: 'c_user=1000100010001 xs=secret_xs EAAI_SYNTH_TOKEN_CANARY_0123456789 Bearer abcdefghijklmno'
    },
    { method: 'POST' }
  );
  assert.equal(onlySensitive.ok, false);
  assert.equal(onlySensitive.code, 'ITEM_FAILED');
  assert.equal(onlySensitive.message, '平台拒绝了该项操作（code 4832002）');
  assert.equal(onlySensitive.message.includes('@'), false);
  assert.equal(onlySensitive.message.includes('1000100010001'), false);
  assert.equal(onlySensitive.message.includes('https://'), false);
  assert.equal(onlySensitive.message.includes('EAAI_'), false);

  // 2d) Mixed safe text + PII/credentials -> strips PII and truncates <= 60 chars
  const mixedRes = classifyMetaError(
    { status: 200 },
    {
      code: 1357004,
      summary: '操作员 admin@example.com 对资产 123456789012 访问 https://www.facebook.com/help 被拒绝，请核对权限配置并联系管理员处理后续事宜'
    },
    { method: 'POST' }
  );
  assert.equal(mixedRes.code, 'ITEM_FAILED');
  assert.match(mixedRes.message, /^平台拒绝了该项操作（code 1357004：/);
  assert.equal(mixedRes.message.includes('admin@example.com'), false);
  assert.equal(mixedRes.message.includes('123456789012'), false);
  assert.equal(mixedRes.message.includes('facebook.com'), false);
  const extractedSummary = mixedRes.message.match(/code 1357004：(.+)）$/)?.[1] ?? '';
  assert.ok(extractedSummary.length > 0 && extractedSummary.length <= 60);

  // 2e) Preserve SECURITY_CHALLENGE, 190, RATE_LIMITED, custom contract.errors, and non-integer code
  let invalidated = 0;
  const secRes = classifyMetaError(
    { status: 200 },
    { code: 2136001, summary: '2FA required' },
    { method: 'POST' },
    () => { invalidated += 1; }
  );
  assert.equal(secRes.code, 'SECURITY_CHALLENGE');
  assert.equal(invalidated, 1);

  const authRes = classifyMetaError({ status: 200 }, { code: 190, summary: 'Expired' }, { method: 'GET' }, () => { invalidated += 1; });
  assert.equal(authRes.code, 'AUTH_EXPIRED');
  assert.equal(invalidated, 2);

  const rateRes = classifyMetaError({ status: 200 }, { code: 613, summary: 'Rate limit' }, { method: 'POST' });
  assert.equal(rateRes.code, 'RATE_LIMITED');

  const customRes = classifyMetaError(
    { status: 200 },
    { code: 100, summary: 'raw' },
    { method: 'POST', errors: { 100: { code: 'CUSTOM_CODE', message: '自定义提示' } } }
  );
  assert.equal(customRes.code, 'CUSTOM_CODE');
  assert.equal(customRes.message, '自定义提示');

  const noCodeRes = classifyMetaError({ status: 200 }, { summary: 'ignored' }, { method: 'POST' });
  assert.equal(noCodeRes.code, 'ITEM_FAILED');
  assert.equal(noCodeRes.message, '平台拒绝了该项操作');
});

test('Slice 3: parseJsonBody 支持 Relay @defer NDJSON 合并与原型链污染防护，及 BM 人员分页原生参数对齐', async () => {
  // 3a) Standard single-line JSON & for(;;);
  assert.deepEqual(parseJsonBody('for (;;);{"ok":true,"n":1}'), { ok: true, n: 1 });

  // 3b) Multi-line Relay @defer NDJSON merges chunk.path data and aggregates errors[]
  const ndjson = [
    'for (;;);' + JSON.stringify({
      data: {
        node: {
          id: '20001',
          business_users_and_invitations: {
            edges: [{ node: { __typename: 'BusinessUser', id: '70001' } }],
            page_info: { has_next_page: true, end_cursor: 'cur_2' }
          }
        }
      },
      extensions: { is_final: false }
    }),
    JSON.stringify({
      path: ['node', 'business_users_and_invitations', 'edges', 0, 'node'],
      data: {
        nameColumn: { name: 'Deferred User' },
        statusColumn: {
          has_admin_removal_under_integrity_review: true,
          pending_business_sars: [{ action_type: 'BUSINESS_REMOVE_USER', review_id: 'rev_1', review_type: 'ADDITIONAL_ADMIN_APPROVAL' }]
        },
        actionsColumn: { businessUserID: '70001', email: 'deferred@example.com' }
      },
      errors: [{ code: 100, summary: 'Partial warning' }]
    }),
    JSON.stringify({
      path: ['node', 'business_users_and_invitations', 'edges', 0, 'node'],
      data: {
        roleColumn: { permitted_business_account_tasks: [{ task_id: '926381894526285' }] }
      },
      errors: [{ code: 2136001, challenge_type: 'reauth' }],
      extensions: { is_final: true }
    })
  ].join('\n');

  const merged = parseJsonBody(ndjson);
  const mergedNode = merged.data.node.business_users_and_invitations.edges[0].node;
  assert.equal(mergedNode.id, '70001');
  assert.equal(mergedNode.nameColumn.name, 'Deferred User');
  assert.equal(mergedNode.statusColumn.has_admin_removal_under_integrity_review, true);
  assert.equal(mergedNode.actionsColumn.email, 'deferred@example.com');
  assert.deepEqual(mergedNode.roleColumn.permitted_business_account_tasks, [{ task_id: '926381894526285' }]);
  assert.equal(merged.errors.length, 2);
  assert.equal(merged.errors[1].code, 2136001);

  // 3c) Malformed line inside NDJSON must still throw SyntaxError
  assert.throws(() => parseJsonBody('{"data":{}}\n{not_valid_json'), SyntaxError);
  assert.throws(() => parseJsonBody('{"data":{}}\n123'), SyntaxError);

  // 3d) Prototype pollution path segments must be rejected
  for (const badSeg of ['__proto__', 'constructor', 'prototype']) {
    const evilNdjson = [
      JSON.stringify({ data: { node: {} } }),
      JSON.stringify({ path: ['node', badSeg], data: { polluted: true } })
    ].join('\n');
    assert.throws(() => parseJsonBody(evilNdjson), SyntaxError);
    assert.equal(({}).polluted, undefined);
  }

  // 3e) handleListBmPeopleAndInvites sends native params & parses @defer NDJSON + new status fields
  const contracts = await readJSON('config/session-contracts.json');
  const calls = [];
  const transport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      invalidate: () => {}
    },
    fetchImpl: async (_url, init) => {
      const vars = JSON.parse(init.body.get('variables'));
      calls.push({
        cometReq: init.body.get('__comet_req'),
        crn: init.body.get('__crn'),
        vars
      });
      if (vars.cursor === null) {
        return new Response(
          [
            JSON.stringify({
              data: {
                node: {
                  id: '20001',
                  business_users_and_invitations: {
                    edges: [{ node: { __typename: 'BusinessUser', id: '70001' } }],
                    page_info: { has_next_page: true, end_cursor: 'cur_2' }
                  }
                }
              }
            }),
            JSON.stringify({
              path: ['node', 'business_users_and_invitations', 'edges', 0, 'node'],
              data: {
                nameColumn: { name: 'Alice Admin' },
                statusColumn: {
                  can_viewer_remove_result: { did_pass_policy: false },
                  has_admin_removal_under_integrity_review: true,
                  pending_business_sars: [
                    { action_type: 'BUSINESS_REMOVE_USER', review_id: '9001', review_type: 'ADDITIONAL_ADMIN_APPROVAL' }
                  ]
                },
                actionsColumn: { businessUserID: '70001', email: 'alice@example.com' },
                roleColumn: { permitted_business_account_tasks: [{ task_id: '926381894526285' }] }
              }
            })
          ].join('\n'),
          { status: 200 }
        );
      }
      return Response.json({
        data: {
          node: {
            id: '20001',
            business_users_and_invitations: {
              edges: [{
                node: {
                  __typename: 'BusinessUser',
                  id: '70002',
                  nameColumn: { name: 'Bob Member' },
                  statusColumn: { can_viewer_remove_result: true },
                  actionsColumn: { businessUserID: '70002', email: 'bob@example.com' },
                  roleColumn: { permitted_business_account_tasks: [{ task_id: '926381894526285' }] }
                }
              }],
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
  assert.equal(res.data.items.length, 2);
  assert.equal(res.data.items[0].name, 'Alice Admin');
  assert.equal(res.data.items[0].email, 'alice@example.com');
  assert.equal(res.data.items[0].hasAdminRemovalUnderIntegrityReview, true);
  assert.deepEqual(res.data.items[0].pendingBusinessSars, [
    { action_type: 'BUSINESS_REMOVE_USER', review_id: '9001', review_type: 'ADDITIONAL_ADMIN_APPROVAL' }
  ]);
  assert.equal(res.data.items[1].hasAdminRemovalUnderIntegrityReview, false);
  assert.deepEqual(res.data.items[1].pendingBusinessSars, []);

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.cometReq, '11');
    assert.equal(call.crn, 'comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute');
    assert.equal(call.vars.orderBy, 'MOST_RECENTLY_CREATED');
    assert.equal(call.vars.first, 10);
  }
});

test('Slice 4: removeBmMember 接入 ADDITIONAL_ADMIN_APPROVAL 双人审批流（契约、传输回执与 workbench 回查）', async t => {
  const contracts = await readJSON('config/session-contracts.json');
  const removeContract = contracts.writes.removeBmMember;
  assert.deepEqual(removeContract.graphqlQueries.approvalReview, {
    friendlyName: 'RequestBusinessRemoveUserReviewMutation',
    docId: '31614402864872078'
  });

  const checkAvail = def =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: {} },
      writes: { version: 1, operations: { removeBmMember: def } },
      transport: async () => ({ ok: true })
    }).availability('removeBmMember');

  assert.equal(checkAvail(removeContract).ok, true);
  const missingApproval = structuredClone(removeContract);
  delete missingApproval.graphqlQueries.approvalReview;
  assert.equal(checkAvail(missingApproval).code, 'CONTRACT_UNCONFIGURED');

  const retiredApproval = structuredClone(removeContract);
  retiredApproval.graphqlQueries.approvalReview.docId = [...RETIRED_DOC_IDS][0];
  assert.equal(checkAvail(retiredApproval).code, 'CONTRACT_UNCONFIGURED');

  // 4a) Transport: ADDITIONAL_ADMIN_APPROVAL calls RequestBusinessRemoveUserReviewMutation
  let reviewProcess = 'ADDITIONAL_ADMIN_APPROVAL';
  let approvalReply = {
    data: {
      xfb_business_settings_request_business_remove_user_review: {
        __typename: 'BusinessRemoveUserReview',
        id: '991001',
        target_business_user: {
          id: '70002',
          has_admin_removal_under_integrity_review: true,
          business: { id: '20001' }
        }
      }
    }
  };
  const calls = [];
  const transport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      invalidate: () => {}
    },
    fetchImpl: async (_url, init) => {
      const friendlyName = init.body.get('fb_api_req_friendly_name');
      const docId = init.body.get('doc_id');
      const variables = JSON.parse(init.body.get('variables'));
      calls.push({ friendlyName, docId, variables });
      if (friendlyName === 'GetBusinessSensitiveActionEnumQuery') {
        return Response.json({
          data: { xfb_business_sensitive_action_review: { review_process: reviewProcess } }
        });
      }
      if (friendlyName === 'RequestBusinessRemoveUserReviewMutation') {
        return Response.json(approvalReply);
      }
      if (friendlyName === 'BizKitSettingsRemoveBusinessUserMutation') {
        return Response.json({
          data: { business_settings_remove_business_user: { removed_business_user_id: '70002' } }
        });
      }
      throw new Error(`Unexpected query: ${friendlyName}`);
    }
  });

  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };
  const approvalRes = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '70002' },
    context: bmCtx,
    contract: removeContract
  });
  assert.equal(approvalRes.ok, true);
  assert.deepEqual(approvalRes.data, {
    bmId: '20001',
    memberId: '70002',
    removed: false,
    pendingApproval: true,
    outcome: 'pending_approval',
    reviewId: '991001',
    acknowledged: true
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].friendlyName, 'RequestBusinessRemoveUserReviewMutation');
  assert.equal(calls[1].docId, '31614402864872078');
  assert.deepEqual(calls[1].variables, {
    business_user_id: '70002',
    verification: 'ADDITIONAL_ADMIN_APPROVAL'
  });

  // 4b) Bad approval receipts fail closed with RESULT_UNKNOWN
  for (const badApproval of [
    { data: { xfb_business_settings_request_business_remove_user_review: null } },
    {
      data: {
        xfb_business_settings_request_business_remove_user_review: {
          id: '',
          target_business_user: { id: '70002', has_admin_removal_under_integrity_review: true }
        }
      }
    },
    {
      data: {
        xfb_business_settings_request_business_remove_user_review: {
          id: '991001',
          target_business_user: { id: '99999', has_admin_removal_under_integrity_review: true }
        }
      }
    },
    {
      data: {
        xfb_business_settings_request_business_remove_user_review: {
          id: '991001',
          target_business_user: { id: '70002', has_admin_removal_under_integrity_review: false }
        }
      }
    }
  ]) {
    approvalReply = badApproval;
    const res = await transport({
      operation: 'removeBmMember',
      input: { bmId: '20001', businessUserId: '70002' },
      context: bmCtx,
      contract: removeContract
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'RESULT_UNKNOWN');
  }

  // 4c) Missing approvalReview in contract -> CONTRACT_UNCONFIGURED without mutation
  calls.length = 0;
  const noApprovalRes = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '70002' },
    context: bmCtx,
    contract: missingApproval
  });
  assert.equal(noApprovalRes.ok, false);
  assert.equal(noApprovalRes.code, 'CONTRACT_UNCONFIGURED');
  assert.equal(calls.length, 1);

  // 4d) review_process === 'NONE' still does direct removal; unknown still fail-closed ITEM_FAILED
  calls.length = 0;
  reviewProcess = 'NONE';
  const noneRes = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '70002' },
    context: bmCtx,
    contract: removeContract
  });
  assert.equal(noneRes.ok, true);
  assert.equal(noneRes.data.removed, true);
  assert.equal(calls[1].friendlyName, 'BizKitSettingsRemoveBusinessUserMutation');

  calls.length = 0;
  reviewProcess = 'UNKNOWN_REVIEW';
  const unkReview = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '70002' },
    context: bmCtx,
    contract: removeContract
  });
  assert.equal(unkReview.ok, false);
  assert.equal(unkReview.code, 'ITEM_FAILED');
  assert.equal(calls.length, 1);

  // 4e) bm-workbench ensureRemoveMemberQueue submit + check recognizes pendingApproval & integrity review state
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const map = new Map();
  const storage = {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  };
  let rosterMemberRow = {
    kind: 'member',
    id: '70002',
    businessUserID: '70002',
    name: 'Member',
    canViewerRemoveResult: true,
    hasAdminRemovalUnderIntegrityReview: true,
    pendingBusinessSars: [{ action_type: 'BUSINESS_REMOVE_USER', review_id: '991001' }]
  };
  const wbSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (op === 'removeBmMember') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              memberId: '70002',
              removed: false,
              pendingApproval: true,
              outcome: 'pending_approval',
              reviewId: '991001',
              acknowledged: true
            }
          };
        }
        if (op === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: [rosterMemberRow],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage }
  );
  await wbSession.verify({ mode: 'live' });
  const wb = createBmWorkbench({
    session: wbSession,
    context: wbSession.context,
    storage,
    locks: null,
    random: () => 0
  });
  const plan = await wb.reviewBmRemoveMembers({
    bmId: '20001',
    items: [{ kind: 'member', id: '70002', businessUserID: '70002', name: 'Member', canViewerRemoveResult: true }]
  });
  const started = wb.confirmBmRemoveMembers(plan);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(started.batchId);
  const batchRaw = JSON.parse(storage.getItem(
    [...Array(storage.length).keys()].map(i => storage.key(i)).find(k => k.includes('bm_remove_member') && !k.endsWith('.ids'))
  ));
  assert.equal(batchRaw.items[0].status, 'success');
  assert.match(batchRaw.items[0].reason, /已提交移除审批请求，待另一位管理员批准/);
});

test('Slice 5: BM 增加主页裸数字 Profile ID 在 parseBmAddPageTargets 与 handleResolveBmPage 规范化为完整 URL 并保留五项互证', async () => {
  // 5a) parseBmAddPageTargets normalizes bare numeric ID query
  const parsed = parseBmAddPageTargets('61500002001\nhttps://business.facebook.com/61500002002');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].profileId, '61500002001');
  assert.equal(parsed.items[0].sourceKind, 'id');
  assert.equal(parsed.items[0].rawInput, '61500002001');
  assert.equal(parsed.items[0].query, 'https://www.facebook.com/profile.php?id=61500002001');
  assert.equal(parsed.items[1].sourceKind, 'url');
  assert.equal(parsed.items[1].query, 'https://business.facebook.com/61500002002');

  // 5b) handleResolveBmPage normalizes bare numeric inputs to full profile.php URL for Hop 1 & Hop 2
  const contracts = await readJSON('config/session-contracts.json');
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  for (const inputCase of [
    { bmId: '20001', query: '615500001' },
    { bmId: '20001', query: '615500001', rawId: '615500001' },
    { bmId: '20001', rawId: '615500001' },
    { bmId: '20001', profileId: '615500001' }
  ]) {
    const hopValues = [];
    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 1,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => {}
      },
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/pages/typeahead/ajax/' || u.pathname === '/ajax/typeahead/search.php') {
          hopValues.push({ path: u.pathname, value: init.body.get('value') });
          if (u.pathname === '/pages/typeahead/ajax/') {
            return Response.json({ payload: { entries: [{ uid: '88001', text: 'Demo Page' }] } });
          }
          return Response.json({
            payload: {
              entries: [{ uid: '88001', id: '88001', path: 'https://www.facebook.com/profile.php?id=615500001', is_unowned: true }]
            }
          });
        }
        if (u.pathname === '/api/graphql/') {
          return Response.json({
            data: {
              page: {
                id: '88001',
                url: 'https://www.facebook.com/profile.php?id=615500001',
                name: 'Demo Page',
                ownerBusiness: null,
                permission_to_claim_to_business: 'APPROVED',
                business_object_asset_type_variant: 'PROFILE_PLUS_DELEGATE_PAGE'
              }
            }
          });
        }
        throw new Error(`Unexpected URL: ${u.href}`);
      }
    });

    const res = await transport({
      operation: 'resolveBmPage',
      input: inputCase,
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(res.ok, true);
    assert.equal(res.data.profileId, '615500001');
    assert.equal(res.data.pageInternalId, '88001');
    assert.equal(res.data.dualIdVerified, true);
    assert.deepEqual(hopValues, [
      { path: '/pages/typeahead/ajax/', value: 'https://www.facebook.com/profile.php?id=615500001' },
      { path: '/ajax/typeahead/search.php', value: 'https://www.facebook.com/profile.php?id=615500001' }
    ]);
  }

  // 5c) Mismatched profileId vs bare numeric query fails closed with INVALID_INPUT
  const mismatchTransport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      invalidate: () => {}
    },
    fetchImpl: async () => assert.fail('mismatched profileId must not fetch')
  });
  const mismatchRes = await mismatchTransport({
    operation: 'resolveBmPage',
    input: { bmId: '20001', profileId: '615500001', query: '615500002' },
    context: bmCtx,
    contract: contracts.reads.resolveBmPage
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, 'INVALID_INPUT');
});

test('Slice 6: 彻底剔除速推帖子并升级 readPageAdsEligibility 至 AccountQualityUserPagesWrapper_UserPageQuery（含 APPEAL_REJECTED 与字符串日期）', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const eligContract = contracts.reads.readPageAdsEligibility;

  assert.deepEqual(eligContract.graphql, {
    friendlyName: 'AccountQualityUserPagesWrapper_UserPageQuery',
    docId: '25017863421168325'
  });
  assert.deepEqual(eligContract.graphqlQueries.userPages, {
    friendlyName: 'AccountQualityUserPagesWrapper_UserPageQuery',
    docId: '25017863421168325'
  });
  assert.deepEqual(eligContract.graphqlQueries.businessIssues, {
    friendlyName: 'AccountQualityBusinessAdvertisingIssuesQuery',
    docId: '27708385888845923'
  });
  assert.equal(eligContract.graphqlQueries.userIssues, undefined);

  const checkAvail = def =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: { readPageAdsEligibility: def } },
      writes: { version: 1, operations: {} },
      transport: async () => ({ ok: true })
    }).availability('readPageAdsEligibility');
  assert.equal(checkAvail(eligContract).ok, true);

  const missingUserPages = structuredClone(eligContract);
  delete missingUserPages.graphqlQueries.userPages;
  assert.equal(checkAvail(missingUserPages).code, 'CONTRACT_UNCONFIGURED');

  // 6a) handleListPages removes promotion_eligible & promotion_ineligible_reason
  let capturedListFields = '';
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
    fetchImpl: async (_url, init) => {
      capturedListFields = init.body.get('fields') || '';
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
            is_permanently_closed: false
          },
          {
            id: '71003',
            additional_profile_id: '81003',
            name: 'No Boost Needed Page',
            tasks: ['MANAGE', 'ADVERTISE'],
            is_published: true,
            is_permanently_closed: false,
            promotion_eligible: false,
            promotion_ineligible_reason: 'BOOSTED_POST__LIMIT'
          },
          {
            id: '71004',
            additional_profile_id: '81004',
            name: 'No Ad Perm Page',
            tasks: ['MANAGE', 'CREATE_CONTENT'],
            is_published: true,
            is_permanently_closed: false
          },
          {
            id: '71005',
            additional_profile_id: '81005',
            name: 'Fixture Eligible Page',
            tasks: ['MANAGE', 'ADVERTISE'],
            is_published: true,
            is_permanently_closed: false,
            ads_eligibility: 'eligible'
          }
        ],
        paging: { cursors: {} }
      });
    }
  });

  const listRes = await listTransport({
    operation: 'listPages',
    input: {},
    context: personalCtx,
    contract: contracts.reads.listPages
  });
  assert.equal(listRes.ok, true);
  assert.equal(capturedListFields.includes('promotion_eligible'), false);
  assert.equal(capturedListFields.includes('promotion_ineligible_reason'), false);
  const byId = Object.fromEntries(listRes.data.items.map(p => [p.pageInternalId, p]));
  assert.equal(byId['71001'].adsEligibility, 'restricted');
  assert.equal(byId['71002'].adsEligibility, 'unpublished');
  assert.equal(byId['71003'].adsEligibility, null);
  assert.equal(Object.hasOwn(byId['71003'], 'promotionEligible'), false);
  assert.equal(byId['71004'].adsEligibility, 'no-ad-permission');
  assert.equal(byId['71005'].adsEligibility, 'eligible');

  // 6b) handleReadPageAdsEligibility uses AccountQualityUserPagesWrapper_UserPageQuery first,
  //     recognizes APPEAL_REJECTED & string restriction_date, and only falls back to businessIssues for uncovered BMs
  const gqlCalls = [];
  const eligTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (_url, init) => {
      const fn = init.body.get('fb_api_req_friendly_name');
      const docId = init.body.get('doc_id');
      const vars = JSON.parse(init.body.get('variables'));
      gqlCalls.push({ fn, docId, vars, priority: init.priority ?? null });
      if (fn === 'AccountQualityUserPagesWrapper_UserPageQuery') {
        return Response.json({
          data: {
            userData: {
              id: '10001',
              pages_can_administer: [
                {
                  id: '71003',
                  owner_business: null,
                  advertising_restriction_info: {
                    is_restricted: true,
                    status: 'APPEAL_REJECTED',
                    restriction_type: 'ALE',
                    restriction_date: '2026-10-10'
                  }
                },
                {
                  id: '71005',
                  owner_business: { id: '20001', name: 'Covered BM' },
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
        return Response.json({
          data: {
            assetOwnerData: {
              id: vars.assetOwnerId,
              owned_pages: {
                nodes: [
                  {
                    id: '71009',
                    advertising_restriction_info: {
                      is_restricted: true,
                      status: 'VANILLA_RESTRICTED',
                      restriction_type: 'AT_RISK',
                      restriction_date: 1700000000
                    }
                  }
                ]
              },
              client_pages: { nodes: [] }
            }
          }
        });
      }
      throw new Error(`Unexpected query: ${fn}`);
    }
  });

  const eligRes = await eligTransport({
    operation: 'readPageAdsEligibility',
    input: {
      bmIds: ['20001', '20002'],
      pageIdsByBm: {
        '20001': ['71005'],
        '20002': ['71009']
      }
    },
    context: personalCtx,
    contract: eligContract
  });
  assert.equal(eligRes.ok, true);
  assert.equal(eligRes.data.byPageId['71003'].isRestricted, true);
  assert.equal(eligRes.data.byPageId['71003'].status, 'APPEAL_REJECTED');
  assert.equal(eligRes.data.byPageId['71003'].restrictionDate, '2026-10-10');
  assert.equal(eligRes.data.byPageId['71005'].status, 'NOT_RESTRICTED');
  assert.equal(eligRes.data.byPageId['71009'].status, 'VANILLA_RESTRICTED');
  assert.equal(gqlCalls.length, 2);
  assert.equal(gqlCalls[0].fn, 'AccountQualityUserPagesWrapper_UserPageQuery');
  assert.equal(gqlCalls[0].docId, '25017863421168325');
  assert.deepEqual(gqlCalls[0].vars, { assetOwnerId: '10001' });
  assert.equal(gqlCalls[0].priority, 'low');
  assert.equal(gqlCalls[1].fn, 'AccountQualityBusinessAdvertisingIssuesQuery');
  assert.equal(gqlCalls[1].vars.assetOwnerId, '20002');

  // 6c) Non-fatal failure on userPages falls back to businessIssues for all bmIds
  let fallbackBizCount = 0;
  const fallbackTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (_url, init) => {
      const fn = init.body.get('fb_api_req_friendly_name');
      if (fn === 'AccountQualityUserPagesWrapper_UserPageQuery') {
        return new Response('Server error', { status: 500 });
      }
      if (fn === 'AccountQualityBusinessAdvertisingIssuesQuery') {
        fallbackBizCount += 1;
        return Response.json({
          data: {
            assetOwnerData: {
              id: JSON.parse(init.body.get('variables')).assetOwnerId,
              owned_pages: { nodes: [] },
              client_pages: { nodes: [] }
            }
          }
        });
      }
      throw new Error(`Unexpected query: ${fn}`);
    }
  });
  const fallbackRes = await fallbackTransport({
    operation: 'readPageAdsEligibility',
    input: { bmIds: ['20001', '20002'] },
    context: personalCtx,
    contract: eligContract
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.data.partialFailures.length, 1);
  assert.equal(fallbackBizCount, 2);

  // 6d) page-workbench merges APPEAL_REJECTED and ignores promotionEligible
  const map = new Map();
  const storage = {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  };
  const pageWb = createPageWorkbench({
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'listPages') {
          return {
            ok: true,
            data: {
              items: [
                {
                  pageInternalId: '71003',
                  profileId: '81003',
                  name: 'Rejected Appeal Page',
                  tasks: ['MANAGE', 'ADVERTISE'],
                  isPublished: true,
                  isPermanentlyClosed: false,
                  promotionEligible: false,
                  adsEligibility: null
                }
              ],
              pageCount: 1,
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'readPageAdsEligibility') {
          return {
            ok: true,
            data: {
              byPageId: {
                '71003': { isRestricted: true, status: 'APPEAL_REJECTED', restrictionType: 'ALE', restrictionDate: '2026-10-10' }
              },
              partialFailures: []
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: '20001', businesses: [{ id: '20001', name: 'BM1' }] },
    storage,
    locks: null
  });
  await pageWb.updatePages();
  await new Promise(resolve => setImmediate(resolve));
  const snap = pageWb.snapshot();
  assert.equal(Object.hasOwn(snap.pages[0], 'promotionEligible'), false);
  assert.equal(snap.pages[0].adsEligibility, 'restricted');
  assert.match(snap.pages[0].adsEligibilityReason, /APPEAL_REJECTED/);
});
