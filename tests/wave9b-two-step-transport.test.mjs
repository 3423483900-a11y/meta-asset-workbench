import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  ContractTransportAdapter,
  RETIRED_DOC_IDS,
  TWO_STEP_SESSION_OPERATIONS
} from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import {
  buildSanitizedDiagnosticsSummary,
  clearDiagnostics,
  getDiagnosticEvents
} from '../extension/session-diagnostics.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import {
  TWO_STEP_CHALLENGE_TTL_MS,
  TWO_STEP_CODE_METHODS,
  TWO_STEP_MAX_ATTEMPTS,
  TWO_STEP_SENDABLE_METHODS,
  createTwoStepChallengeVault,
  createTwoStepFixtureStore,
  createTwoStepVerificationTransport,
  extractTwoStepChallengePayload
} from '../extension/transports/two-step-verification.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

test.beforeEach(() => {
  clearDiagnostics();
});

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  };
}

function makeSessionProviderStub({ accountId = '10001', revision = 1, activeProfileId = null } = {}) {
  let rev = revision;
  return {
    getRevision: () => rev,
    setRevision(next) { rev = next; },
    getCurrentUserId: async () => accountId,
    getActiveProfileId: async () => activeProfileId,
    getSessionRevision: () => rev,
    getWebSession: async () => ({
      ok: true,
      data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' }
    }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
    getEaagToken: async () => ({ ok: true, data: 'EAAG_TEST' }),
    getDtsgTokens: async () => ({
      ok: true,
      data: {
        fbDtsg: 'DTSG_TEST',
        lsd: 'LSD_TEST',
        hs: 'HS_TEST',
        rev: '1018000001',
        spinR: '1018000001',
        spinB: 'trunk',
        spinT: '1733000000'
      }
    }),
    invalidate: () => {}
  };
}

test('1. 4 项验证契约双向校验、TWO_STEP_SESSION_OPERATIONS 导出与 fixture.json 单点登记', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const fixture = await readJSON('config/fixture.json');
  const pageFeatureContracts = await readJSON('features/page-management.contracts.json');
  const bmFeatureContracts = await readJSON('features/bm-management.contracts.json');

  assert.deepEqual(
    [...TWO_STEP_SESSION_OPERATIONS].sort(),
    ['listTwoStepMethods', 'readTwoStepChallenge', 'sendTwoStepCode', 'validateTwoStepCode']
  );

  // fixture.json 单点登记，feature contracts 不得重复声明
  for (const op of ['readTwoStepChallenge', 'listTwoStepMethods']) {
    assert.equal(Object.hasOwn(fixture.reads, op), true);
    assert.equal(Object.hasOwn(pageFeatureContracts.fixture.reads ?? {}, op), false);
    assert.equal(Object.hasOwn(bmFeatureContracts.fixture.reads ?? {}, op), false);
  }
  for (const op of ['sendTwoStepCode', 'validateTwoStepCode']) {
    assert.equal(Object.hasOwn(fixture.writes, op), true);
    assert.equal(Object.hasOwn(pageFeatureContracts.fixture.writes ?? {}, op), false);
    assert.equal(Object.hasOwn(bmFeatureContracts.fixture.writes ?? {}, op), false);
  }

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport: async () => ({ ok: true })
  });
  for (const op of TWO_STEP_SESSION_OPERATIONS) {
    assert.equal(adapter.availability(op).ok, true);
  }

  // 非法策略、非空 path、退役或非纯数字 docId 均 fail-closed
  const retiredId = [...RETIRED_DOC_IDS][0];
  const badRead = structuredClone(contracts.reads.readTwoStepChallenge);
  badRead.path = ['api', 'graphql'];
  const badMethod = structuredClone(contracts.reads.listTwoStepMethods);
  badMethod.strategy = 'graph';
  const badSend = structuredClone(contracts.writes.sendTwoStepCode);
  badSend.graphql.docId = retiredId;
  const badValidate = structuredClone(contracts.writes.validateTwoStepCode);
  badValidate.graphql.docId = 'not_numeric';

  const badAdapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: { readTwoStepChallenge: badRead, listTwoStepMethods: badMethod } },
    writes: { version: 1, operations: { sendTwoStepCode: badSend, validateTwoStepCode: badValidate } },
    transport: async () => assert.fail('invalid two-step contract must not reach transport')
  });
  for (const op of TWO_STEP_SESSION_OPERATIONS) {
    assert.equal(badAdapter.availability(op).code, 'CONTRACT_UNCONFIGURED');
  }
});

test('2. extractTwoStepChallengePayload 与 createTwoStepChallengeVault 生命周期、TTL、隔离与零外泄', () => {
  assert.equal(TWO_STEP_MAX_ATTEMPTS, 3);
  assert.equal(TWO_STEP_CHALLENGE_TTL_MS, 5 * 60 * 1000);
  assert.equal(TWO_STEP_CODE_METHODS.has('EMAIL'), true);
  assert.equal(TWO_STEP_CODE_METHODS.has('WHATSAPP'), true);
  assert.equal(TWO_STEP_CODE_METHODS.has('SMS'), true);
  assert.equal(TWO_STEP_CODE_METHODS.has('TOTP'), true);
  assert.equal(TWO_STEP_SENDABLE_METHODS.has('TOTP'), false);

  const secretCtx = 'ENCRYPTED_CTX_SECRET_TOKEN_XYZ';
  const fromObjectDesc = extractTwoStepChallengePayload({
    code: 2136001,
    description: {
      challenge_type: 'reauth',
      account_id: '10001',
      encrypted_context: secretCtx,
      sensitive_action: 'page_admin_create_invite'
    }
  });
  assert.deepEqual(fromObjectDesc, {
    encryptedContext: secretCtx,
    sensitiveAction: 'page_admin_create_invite',
    challengeAccountId: '10001'
  });

  const fromJsonStringDesc = extractTwoStepChallengePayload({
    code: 2136001,
    description: JSON.stringify({
      encrypted_context: secretCtx,
      sensitive_action: 'bm_add_page'
    })
  });
  assert.equal(fromJsonStringDesc.encryptedContext, secretCtx);
  assert.equal(fromJsonStringDesc.sensitiveAction, 'bm_add_page');
  assert.equal(extractTwoStepChallengePayload({ code: 2136001, description: { challenge_type: 'reauth' } }), null);

  let nowMs = 1000;
  const vault = createTwoStepChallengeVault({ now: () => nowMs });
  const meta = vault.registerChallenge({
    accountId: '10001',
    revision: 1,
    scopeId: 'PERSONAL',
    origin: 'www',
    actorId: '61500001001',
    encryptedContext: secretCtx,
    sensitiveAction: 'page_admin_create_invite',
    serverConfirmedNotApplied: true
  });
  assert.ok(meta.challengeId);
  assert.equal(meta.serverConfirmedNotApplied, true);
  assert.equal(JSON.stringify(meta).includes(secretCtx), false, '注册元数据严禁包含 encryptedContext');
  assert.equal(JSON.stringify(meta).includes('10001'), false, '注册元数据严禁包含 accountId');

  // 跨账号、跨 revision 隔离
  assert.equal(vault.getChallenge(meta.challengeId, { accountId: '10002', revision: 1 }), null);
  assert.equal(vault.getChallenge(meta.challengeId, { accountId: '10001', revision: 2 }), null);
  assert.ok(vault.getChallenge(meta.challengeId, { accountId: '10001', revision: 1 }));

  // 错 3 次锁死并擦除
  assert.deepEqual(vault.recordFailedAttempt(meta.challengeId), { attemptsUsed: 1, maxAttempts: 3, remainingAttempts: 2, locked: false });
  assert.deepEqual(vault.recordFailedAttempt(meta.challengeId), { attemptsUsed: 2, maxAttempts: 3, remainingAttempts: 1, locked: false });
  assert.deepEqual(vault.recordFailedAttempt(meta.challengeId), { attemptsUsed: 3, maxAttempts: 3, remainingAttempts: 0, locked: true });
  assert.equal(vault.getChallenge(meta.challengeId, { accountId: '10001', revision: 1 }), null);

  // TTL 过期擦除与消费擦除
  const meta2 = vault.registerChallenge({
    accountId: '10001',
    revision: 1,
    encryptedContext: secretCtx
  });
  nowMs += TWO_STEP_CHALLENGE_TTL_MS + 1;
  assert.equal(vault.getChallenge(meta2.challengeId, { accountId: '10001', revision: 1 }), null);

  const meta3 = vault.registerChallenge({
    accountId: '10001',
    revision: 1,
    encryptedContext: secretCtx
  });
  assert.equal(vault.consumeChallenge(meta3.challengeId), true);
  assert.equal(vault.getChallenge(meta3.challengeId, { accountId: '10001', revision: 1 }), null);
});

test('3. createTwoStepVerificationTransport 双端路由、多方式列表降级、发码冷却、错 3 次锁死与零明文外泄', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const sessionProvider = makeSessionProviderStub({ accountId: '10001', revision: 1 });
  let nowMs = 10_000;
  const vault = createTwoStepChallengeVault({ now: () => nowMs });
  const secretCtx = 'ENC_CTX_CANARY_9988';
  const codeCanary = '654321';

  const wwwMeta = vault.registerChallenge({
    accountId: '10001',
    revision: 1,
    scopeId: 'PERSONAL',
    origin: 'www',
    actorId: '61500001001',
    encryptedContext: secretCtx,
    sensitiveAction: 'page_admin_create_invite',
    serverConfirmedNotApplied: true
  });
  const bizMeta = vault.registerChallenge({
    accountId: '10001',
    revision: 1,
    scopeId: '20001',
    origin: 'biz',
    bmId: '20001',
    encryptedContext: secretCtx,
    sensitiveAction: 'bm_add_page',
    serverConfirmedNotApplied: true
  });

  let pickerStatus = 200;
  let validateValid = false;
  let omitValidateAck = false;
  const seenCalls = [];

  const transport = createTwoStepVerificationTransport({
    sessionProvider,
    challengeVault: vault,
    now: () => nowMs,
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      const fn = init.body.get('fb_api_req_friendly_name');
      const vars = JSON.parse(init.body.get('variables'));
      seenCalls.push({
        origin: u.origin,
        cometReq: init.body.get('__comet_req'),
        av: init.body.get('av'),
        bid: init.body.get('__bid'),
        fn,
        vars
      });

      if (fn === 'TwoStepVerificationRootQuery') {
        return Response.json({
          data: {
            xfb_two_factor_login_default_method: {
              method: {
                method: 'PASSKEY',
                method_representation: null,
                method_screen_content: { heading: '通行密钥', subheading: ['使用通行密钥'] },
                method_picker_content: { heading: '通行密钥', subheading: '跨源不可用' }
              }
            },
            xfb_two_step_verification_can_try_another_way: true,
            xfb_two_step_verification_send_rate_limit_cooldown: {
              rate_limits: [
                { challenge: 'EMAIL', cooldown_seconds: 10 },
                { challenge: 'WHATSAPP', cooldown_seconds: 15 }
              ]
            },
            public_key_and_id_for_encryption: { public_key: 'abcd', key_id: 27 },
            xfb_two_step_verification_authentication_passkey_options: { challenge: 'passkey_secret' }
          }
        });
      }
      if (fn === 'TwoStepVerificationChallengePickerDialogQuery') {
        if (pickerStatus !== 200) return new Response('Picker broken', { status: pickerStatus });
        return Response.json({
          data: {
            xfb_two_factor_login_methods: {
              methods: [
                { method: 'PASSKEY', method_representation: null, is_disabled: false },
                { method: 'EMAIL', method_representation: 'o***@example.com', is_disabled: false }
              ]
            },
            xfb_two_step_verification_challenge_contact_points: {
              contact_points: [
                { challenge: 'EMAIL', contact_points: [{ contact_point: 'o***@example.com' }] }
              ]
            }
          }
        });
      }
      if (fn === 'useTwoStepVerificationSendCodeMutation') {
        return Response.json({
          data: { xfb_two_step_verification_send_notification: { is_success: true, error_message: null } }
        });
      }
      if (fn === 'useTwoFactorLoginValidateCodeMutation') {
        if (omitValidateAck) return Response.json({ data: { xfb_two_factor_login_validate_code: {} } });
        return Response.json({
          data: { xfb_two_factor_login_validate_code: { is_code_valid: validateValid, error_message: null } }
        });
      }
      throw new Error(`Unexpected query: ${fn}`);
    }
  });

  const ctxPersonal = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };
  const ctxBm = { mode: 'live', accountId: '10001', bmId: '20001' };

  // www 路由读取 RootQuery（严禁透出 encryptedContext / passkey_options）
  const rootRes = await transport({
    operation: 'readTwoStepChallenge',
    input: { challengeId: wwwMeta.challengeId },
    context: ctxPersonal,
    contract: contracts.reads.readTwoStepChallenge
  });
  assert.equal(rootRes.ok, true);
  assert.equal(rootRes.data.defaultMethod.method, 'PASSKEY');
  assert.equal(rootRes.data.defaultMethod.supported, false);
  assert.equal(rootRes.data.canTryAnotherWay, true);
  assert.equal(seenCalls.at(-1).origin, 'https://www.facebook.com');
  assert.equal(seenCalls.at(-1).cometReq, '15');
  assert.equal(seenCalls.at(-1).av, '61500001001');
  assert.equal(JSON.stringify(rootRes).includes(secretCtx), false);
  assert.equal(JSON.stringify(rootRes).includes('passkey_secret'), false);

  // biz 路由验证
  const bizRoot = await transport({
    operation: 'readTwoStepChallenge',
    input: { challengeId: bizMeta.challengeId },
    context: ctxBm,
    contract: contracts.reads.readTwoStepChallenge
  });
  assert.equal(bizRoot.ok, true);
  assert.equal(seenCalls.at(-1).origin, 'https://business.facebook.com');
  assert.equal(seenCalls.at(-1).cometReq, '11');
  assert.equal(seenCalls.at(-1).bid, '20001');
  assert.equal(seenCalls.at(-1).av, '10001');

  // Picker 正常与降级 PICKER_UNAVAILABLE
  const listOk = await transport({
    operation: 'listTwoStepMethods',
    input: { challengeId: wwwMeta.challengeId },
    context: ctxPersonal,
    contract: contracts.reads.listTwoStepMethods
  });
  assert.equal(listOk.ok, true);
  assert.deepEqual(listOk.data.supportedMethods.map(m => m.method), ['EMAIL']);

  pickerStatus = 500;
  const listFail = await transport({
    operation: 'listTwoStepMethods',
    input: { challengeId: wwwMeta.challengeId },
    context: ctxPersonal,
    contract: contracts.reads.listTwoStepMethods
  });
  assert.equal(listFail.ok, false);
  assert.equal(listFail.code, 'PICKER_UNAVAILABLE');

  // sendTwoStepCode 拒绝 PASSKEY 零发送，EMAIL 成功并触发冷却
  const callCountBeforePasskey = seenCalls.length;
  const sendPasskey = await transport({
    operation: 'sendTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, challenge: 'PASSKEY' },
    context: ctxPersonal,
    contract: contracts.writes.sendTwoStepCode
  });
  assert.equal(sendPasskey.ok, false);
  assert.equal(sendPasskey.code, 'INVALID_INPUT');
  assert.equal(seenCalls.length, callCountBeforePasskey);

  const sendOk = await transport({
    operation: 'sendTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, challenge: 'EMAIL', maskedContactPoint: 'o***@example.com' },
    context: ctxPersonal,
    contract: contracts.writes.sendTwoStepCode
  });
  assert.equal(sendOk.ok, true);
  assert.equal(sendOk.data.cooldownSeconds, 10);

  const sendCooldown = await transport({
    operation: 'sendTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, challenge: 'EMAIL', maskedContactPoint: 'o***@example.com' },
    context: ctxPersonal,
    contract: contracts.writes.sendTwoStepCode
  });
  assert.equal(sendCooldown.ok, false);
  assert.equal(sendCooldown.code, 'COOLDOWN_ACTIVE');
  assert.equal(sendCooldown.retryAt, 20_000);

  // validateTwoStepCode 格式校验不扣次（非数字、5 位、9 位均返回 INVALID_INPUT）
  for (const badCode of ['12ab', '12345', '123456789']) {
    const badFormat = await transport({
      operation: 'validateTwoStepCode',
      input: { challengeId: wwwMeta.challengeId, method: 'EMAIL', code: badCode },
      context: ctxPersonal,
      contract: contracts.writes.validateTwoStepCode
    });
    assert.equal(badFormat.ok, false);
    assert.equal(badFormat.code, 'INVALID_INPUT');
    assert.match(badFormat.message, /6–8 位/);
  }
  assert.equal(vault.getChallenge(wwwMeta.challengeId, { accountId: '10001', revision: 1 }).attemptsUsed, 0);

  // 缺 is_code_valid fail-closed RESULT_UNKNOWN（不锁死）
  omitValidateAck = true;
  const missingAck = await transport({
    operation: 'validateTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, method: 'EMAIL', code: codeCanary },
    context: ctxPersonal,
    contract: contracts.writes.validateTwoStepCode
  });
  assert.equal(missingAck.ok, false);
  assert.equal(missingAck.code, 'RESULT_UNKNOWN');
  omitValidateAck = false;

  // 错 3 次锁死
  const w1 = await transport({
    operation: 'validateTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, method: 'EMAIL', code: codeCanary },
    context: ctxPersonal,
    contract: contracts.writes.validateTwoStepCode
  });
  assert.equal(w1.code, 'INVALID_CODE');
  assert.equal(w1.remainingAttempts, 2);

  const w2 = await transport({
    operation: 'validateTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, method: 'EMAIL', code: codeCanary },
    context: ctxPersonal,
    contract: contracts.writes.validateTwoStepCode
  });
  assert.equal(w2.code, 'INVALID_CODE');
  assert.equal(w2.remainingAttempts, 1);

  const w3 = await transport({
    operation: 'validateTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, method: 'EMAIL', code: codeCanary },
    context: ctxPersonal,
    contract: contracts.writes.validateTwoStepCode
  });
  assert.equal(w3.code, 'CHALLENGE_LOCKED');
  assert.equal(w3.locked, true);
  assert.equal(w3.remainingAttempts, 0);

  // 锁死后不再可继续验证
  const afterLock = await transport({
    operation: 'validateTwoStepCode',
    input: { challengeId: wwwMeta.challengeId, method: 'EMAIL', code: codeCanary },
    context: ctxPersonal,
    contract: contracts.writes.validateTwoStepCode
  });
  assert.equal(afterLock.code, 'CHALLENGE_EXPIRED');

  // biz 通道正确码通关并消费（同时覆盖 8 位纯数字邮箱码透传与 shared_prefs_data: null）
  validateValid = true;
  const eightDigitCode = '12345678';
  const passBiz = await transport({
    operation: 'validateTwoStepCode',
    input: { challengeId: bizMeta.challengeId, method: 'EMAIL', code: eightDigitCode },
    context: ctxBm,
    contract: contracts.writes.validateTwoStepCode
  });
  assert.equal(passBiz.ok, true);
  assert.equal(passBiz.data.isCodeValid, true);
  assert.equal(seenCalls.at(-1).vars.code.sensitive_string_value, eightDigitCode);
  assert.equal(seenCalls.at(-1).vars.shared_prefs_data, null);
  assert.equal(vault.getChallenge(bizMeta.challengeId, { accountId: '10001', revision: 1 }), null);

  // 零明文验证码与 encrypted_context 泄露校验
  const leakSerialized = JSON.stringify([
    w1, w2, w3, afterLock, passBiz, getDiagnosticEvents(), buildSanitizedDiagnosticsSummary({ mode: 'live' })
  ]);
  assert.equal(leakSerialized.includes(codeCanary), false);
  assert.equal(leakSerialized.includes(eightDigitCode), false);
  assert.equal(leakSerialized.includes(secretCtx), false);
});

test('4. createTwoStepFixtureStore 覆盖单邮箱/Passkey多方式/纯Passkey/Picker失败/错3次锁死与123456通关', () => {
  let nowMs = 5000;
  const store = createTwoStepFixtureStore({ now: () => nowMs });

  const multiMeta = store.registerScenario({ accountId: '10001', scopeId: 'PERSONAL', scenario: 'passkey-multi' });
  const rMulti = store.handlers.readTwoStepChallenge({ challengeId: multiMeta.challengeId }, { accountId: '10001' });
  assert.equal(rMulti.ok, true);
  assert.equal(rMulti.data.defaultMethod.method, 'PASSKEY');
  assert.equal(rMulti.data.canTryAnotherWay, true);

  const methodsRes = store.handlers.listTwoStepMethods({ challengeId: multiMeta.challengeId }, { accountId: '10001' });
  assert.equal(methodsRes.ok, true);
  assert.deepEqual(methodsRes.data.supportedMethods.map(m => m.method), ['WHATSAPP', 'SMS', 'EMAIL']);

  const sendWa = store.handlers.sendTwoStepCode({ challengeId: multiMeta.challengeId, challenge: 'WHATSAPP' }, { accountId: '10001' });
  assert.equal(sendWa.ok, true);
  assert.equal(
    store.handlers.sendTwoStepCode({ challengeId: multiMeta.challengeId, challenge: 'WHATSAPP' }, { accountId: '10001' }).code,
    'COOLDOWN_ACTIVE'
  );
  nowMs += 10_000;
  assert.equal(
    store.handlers.sendTwoStepCode({ challengeId: multiMeta.challengeId, challenge: 'WHATSAPP' }, { accountId: '10001' }).ok,
    true
  );

  // 错误 2 次后再输入 123456 通关
  assert.equal(
    store.handlers.validateTwoStepCode({ challengeId: multiMeta.challengeId, method: 'WHATSAPP', code: '000000' }, { accountId: '10001' }).code,
    'INVALID_CODE'
  );
  assert.equal(
    store.handlers.validateTwoStepCode({ challengeId: multiMeta.challengeId, method: 'WHATSAPP', code: '123456' }, { accountId: '10001' }).ok,
    true
  );

  const pickerFailMeta = store.registerScenario({ accountId: '10001', scenario: 'picker-unavailable' });
  assert.equal(
    store.handlers.listTwoStepMethods({ challengeId: pickerFailMeta.challengeId }, { accountId: '10001' }).code,
    'PICKER_UNAVAILABLE'
  );

  // Fixture store 覆盖 8 位数字码通过，且 5 位 / 9 位返回 INVALID_INPUT 不扣次
  const email8Meta = store.registerScenario({
    accountId: '10001',
    scopeId: 'PERSONAL',
    scenario: 'email-only',
    validCode: '12345678'
  });
  for (const invalidLenCode of ['12345', '123456789']) {
    const invalidRes = store.handlers.validateTwoStepCode(
      { challengeId: email8Meta.challengeId, method: 'EMAIL', code: invalidLenCode },
      { accountId: '10001' }
    );
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.code, 'INVALID_INPUT');
  }
  assert.equal(store.getChallenge(email8Meta.challengeId, { accountId: '10001' }).attemptsUsed, 0);
  const email8Pass = store.handlers.validateTwoStepCode(
    { challengeId: email8Meta.challengeId, method: 'EMAIL', code: '12345678' },
    { accountId: '10001' }
  );
  assert.equal(email8Pass.ok, true);
  assert.equal(email8Pass.data.isCodeValid, true);
});

test('5. 端到端集成：page/bm 触发 2136001 登记 Vault -> session 仅放行 4 项验证且保留 .wait/AUTH_EXPIRED -> 验过精准清闸后原样重试成功', async () => {
  const secretCtx = 'ENC_CTX_E2E_001';
  let unlocked = false;
  let authExpiredMode = false;
  let sendCheckpoint190 = false;
  const storage = makeMemoryStorage();

  const env = await createEnvironment({
    readJSON: async path => {
      if (path === 'config/authorization.json') {
        return { version: 1, source: 'chrome.storage.local' };
      }
      return readJSON(path.replace(/^config\//, 'config/'));
    },
    cookiesApi: {
      get: async ({ name }) => (name === 'c_user' ? { value: '10001' } : null)
    },
    storageArea: {
      get: async () => ({})
    },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_1"}] ["LSD",[],{"token":"LSD_1"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Operator' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      if (u.pathname === '/api/graphql/') {
        const fn = init.body.get('fb_api_req_friendly_name');
        if (fn === 'ProfilePlusCoreAppAdminInviteMutation') {
          if (authExpiredMode) {
            return Response.json({ errors: [{ code: 190, message: 'Session expired' }] });
          }
          if (sendCheckpoint190) {
            return Response.json({
              errors: [{ code: 190, error_subcode: 459, description: { encrypted_context: secretCtx } }]
            });
          }
          if (!unlocked) {
            return Response.json({
              data: { profile_plus_core_admin_invite: null },
              errors: [{
                code: 2136001,
                description: {
                  challenge_type: 'reauth',
                  account_id: '10001',
                  encrypted_context: secretCtx,
                  sensitive_action: 'page_admin_create_invite'
                }
              }]
            });
          }
          return Response.json({
            data: { profile_plus_core_admin_invite: { is_invite_sent: true } }
          });
        }
        if (fn === 'TwoStepVerificationRootQuery') {
          return Response.json({
            data: {
              xfb_two_factor_login_default_method: {
                method: {
                  method: 'EMAIL',
                  method_representation: 'o***@example.com',
                  method_screen_content: { heading: '查收邮箱', subheading: ['输入 6 位验证码'] },
                  method_picker_content: { heading: '邮箱', subheading: 'o***@example.com' }
                }
              },
              xfb_two_step_verification_can_try_another_way: false,
              xfb_two_step_verification_send_rate_limit_cooldown: {
                rate_limits: [{ challenge: 'EMAIL', cooldown_seconds: 10 }]
              }
            }
          });
        }
        if (fn === 'useTwoFactorLoginValidateCodeMutation') {
          unlocked = true;
          return Response.json({
            data: { xfb_two_factor_login_validate_code: { is_code_valid: true, error_message: null } }
          });
        }
      }
      throw new Error(`Unexpected fetch: ${u.href}`);
    }
  });

  const session = new WorkbenchSession(mode => env.adapterFor(mode), { storage, now: () => 10_000 });
  const verified = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(verified.ok, true);

  const personalAdapter = session.adapterForPersonal();
  const personalCtx = session.contextForPersonal();

  // 1) 触发 2136001，返回 SECURITY_CHALLENGE + 脱敏 challenge（不含 secretCtx）
  const firstTry = await personalAdapter.execute(
    'invitePagePersonalAdmin',
    { profileId: '61500001001', targetUserId: '88001' },
    personalCtx
  );
  assert.equal(firstTry.ok, false);
  assert.equal(firstTry.code, 'SECURITY_CHALLENGE');
  assert.ok(firstTry.challenge?.challengeId);
  assert.equal(firstTry.challenge.serverConfirmedNotApplied, true);
  assert.equal(JSON.stringify(firstTry).includes(secretCtx), false);

  // 2) 常规业务操作被账号级熔断阻断，但 4 项验证操作可用
  assert.equal(personalAdapter.availability('invitePagePersonalAdmin').code, 'SECURITY_CHALLENGE');
  assert.equal(session.adapterForBm('20001').availability('claimBmPage').code, 'SECURITY_CHALLENGE');
  assert.equal(personalAdapter.availability('readTwoStepChallenge').ok, true);
  assert.equal(personalAdapter.availability('validateTwoStepCode').ok, true);

  const blockedBiz = await personalAdapter.execute(
    'invitePagePersonalAdmin',
    { profileId: '61500001001', targetUserId: '88001' },
    personalCtx
  );
  assert.equal(blockedBiz.code, 'SECURITY_CHALLENGE');

  // 若同一作用域存在未到期 .wait 限流，则即使是验证操作也必须被阻断
  session.recordStop('pixel.session-stop.v1.live.10001.PERSONAL', {
    ok: false,
    code: 'RATE_LIMITED',
    message: '限流',
    retryAt: 30_000
  });
  assert.equal(personalAdapter.availability('readTwoStepChallenge').code, 'RATE_LIMITED');
  session.stops.delete('pixel.session-stop.v1.live.10001.PERSONAL.wait');

  // 3) 读取挑战并提交 6 位验证码校验通过 -> 精准清闸，不递增 revision
  const prevRevision = session.revision;
  const readRes = await personalAdapter.execute(
    'readTwoStepChallenge',
    { challengeId: firstTry.challenge.challengeId },
    personalCtx
  );
  assert.equal(readRes.ok, true);
  assert.equal(readRes.data.defaultMethod.method, 'EMAIL');

  const valRes = await personalAdapter.execute(
    'validateTwoStepCode',
    { challengeId: firstTry.challenge.challengeId, method: 'EMAIL', code: '123456' },
    personalCtx
  );
  assert.equal(valRes.ok, true);
  assert.equal(valRes.data.isCodeValid, true);
  assert.equal(session.revision, prevRevision);
  assert.equal(personalAdapter.availability('invitePagePersonalAdmin').ok, true);
  assert.equal(session.adapterForBm('20001').availability('claimBmPage').ok, true);

  // 4) 原样重试返回 is_invite_sent: true
  const retryRes = await personalAdapter.execute(
    'invitePagePersonalAdmin',
    { profileId: '61500001001', targetUserId: '88001' },
    personalCtx
  );
  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.data.isInviteSent, true);

  // 5) 190/459 Checkpoint 不进 Vault；AUTH_EXPIRED 严禁被 4 项验证操作绕过
  sendCheckpoint190 = true;
  const cpRes = await personalAdapter.execute(
    'invitePagePersonalAdmin',
    { profileId: '61500001001', targetUserId: '88001' },
    personalCtx
  );
  assert.equal(cpRes.code, 'SECURITY_CHALLENGE');
  assert.equal(cpRes.challenge, undefined, '190/459 Checkpoint 不得登记 Vault');
  sendCheckpoint190 = false;

  const vault2 = createTwoStepChallengeVault();
  const pageDirect = createPageSessionTransport({
    sessionProvider: makeSessionProviderStub(),
    challengeVault: vault2,
    fetchImpl: async () => Response.json({
      data: null,
      errors: [{ code: 2136001, description: { encrypted_context: secretCtx } }]
    })
  });
  const bmDirect = createBmSessionTransport({
    sessionProvider: makeSessionProviderStub(),
    challengeVault: vault2,
    fetchImpl: async () => Response.json({
      data: null,
      errors: [{ code: 2136001, description: { encrypted_context: secretCtx } }]
    })
  });
  assert.ok((await pageDirect({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '61500001001', targetUserId: '88001' },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: (await readJSON('config/session-contracts.json')).writes.invitePagePersonalAdmin
  })).challenge?.challengeId);
  assert.ok((await bmDirect({
    operation: 'claimBmPage',
    input: { bmId: '20001', profileId: '61500001001', pageInternalId: '31001', dualIdVerified: true },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: (await readJSON('config/session-contracts.json')).writes.claimBmPage
  })).challenge?.challengeId);

  authExpiredMode = true;
  session._clearSecurityChallengeStops('live', '10001');
  session.recordStop('pixel.session-stop.v1.live.10001.PERSONAL', {
    ok: false,
    code: 'AUTH_EXPIRED',
    message: '登录态失效'
  }, 'pixel.session-stop.v1.live.10001.__ACCOUNT_GLOBAL__');
  assert.equal(personalAdapter.availability('readTwoStepChallenge').code, 'AUTH_EXPIRED');
  assert.equal((await personalAdapter.execute('readTwoStepChallenge', { challengeId: 'any' }, personalCtx)).code, 'AUTH_EXPIRED');
});
