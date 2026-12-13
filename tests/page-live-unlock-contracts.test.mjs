import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  ContractTransportAdapter,
  PAGE_SESSION_OPERATIONS,
  RETIRED_DOC_IDS
} from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import {
  buildSanitizedDiagnosticsSummary,
  clearDiagnostics,
  getDiagnosticEvents
} from '../extension/session-diagnostics.mjs';
import { createSessionProvider } from '../extension/session-provider.mjs';
import {
  WWW_GRAPHQL_URL,
  createPageSessionTransport
} from '../extension/transports/page-session-transport.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));
const readText = async file => readFile(new URL('../extension/' + file, import.meta.url), 'utf8');

test.beforeEach(() => {
  clearDiagnostics();
});

test('1. 双向契约校验、5 项新契约边界校验、零 2FA 登记与 V2.1 已解锁移除契约', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  assert.equal(Object.keys(contracts.reads).length, 24);
  assert.equal(Object.keys(contracts.writes).length, 20);
  assert.equal(PAGE_SESSION_OPERATIONS.size, 10);

  assert.deepEqual(contracts.reads.readPageAdsEligibility, {
    channel: 'browser-session',
    operation: 'readPageAdsEligibility',
    apiVersion: 'v18.0',
    method: 'GET',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'AccountQualityUserPagesWrapper_UserPageQuery',
      docId: '25017863421168325'
    },
    graphqlQueries: {
      userPages: {
        friendlyName: 'AccountQualityUserPagesWrapper_UserPageQuery',
        docId: '25017863421168325'
      },
      businessIssues: {
        friendlyName: 'AccountQualityBusinessAdvertisingIssuesQuery',
        docId: '27708385888845923'
      }
    }
  });

  assert.deepEqual(contracts.reads.resolvePageTargetUser, {
    channel: 'browser-session',
    operation: 'resolvePageTargetUser',
    apiVersion: 'v18.0',
    method: 'GET',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'useProfilePlusAddPermissionsSearchDataSourceQuery',
      docId: '9673725249401044'
    }
  });
  assert.deepEqual(contracts.writes.switchPageProfile, {
    channel: 'browser-session',
    operation: 'switchPageProfile',
    apiVersion: 'v18.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'CometProfileSwitchMutation',
      docId: '29569331136046912'
    }
  });
  assert.deepEqual(contracts.writes.reauthPagePassword, {
    channel: 'browser-session',
    operation: 'reauthPagePassword',
    apiVersion: 'v18.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'ProfilePlusMarkReauthedMutation',
      docId: '24066063156313418'
    },
    graphqlQueries: {
      reauthStep: {
        friendlyName: 'ProfilePlusReauthPasswordStepQuery',
        docId: '23900760922861576'
      }
    }
  });
  assert.deepEqual(contracts.writes.invitePagePersonalAdmin, {
    channel: 'browser-session',
    operation: 'invitePagePersonalAdmin',
    apiVersion: 'v18.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'ProfilePlusCoreAppAdminInviteMutation',
      docId: '28337766255905652'
    },
    constants: {
      grantFullControl: true,
      scale: 2
    }
  });
  assert.deepEqual(contracts.writes.cancelPageAdminInvite, {
    channel: 'browser-session',
    operation: 'cancelPageAdminInvite',
    apiVersion: 'v18.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'ProfilePlusCancelAdminInviteMutation',
      docId: '29139951252361418'
    },
    constants: {
      scale: 2
    }
  });

  assert.equal(Object.hasOwn(contracts.reads, 'removePagePersonalAdmin'), false);
  assert.equal(Object.hasOwn(contracts.writes, 'removePagePersonalAdmin'), true);
  assert.equal(Object.hasOwn(contracts.writes, 'removePagePartnerBm'), true);

  const checkAvail = (reads, writes, op) =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: reads },
      writes: { version: 1, operations: writes },
      transport: async () => assert.fail('must not reach transport')
    }).availability(op);

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport: async () => assert.fail('unconfigured operation must not reach transport')
  });

  for (const op of ['listPages', 'readPageAdminPermissions', 'resolvePageTargetUser', 'switchPageProfile', 'reauthPagePassword', 'invitePagePersonalAdmin', 'cancelPageAdminInvite', 'removePagePersonalAdmin', 'removePagePartnerBm']) {
    assert.equal(adapter.availability(op).ok, true, `${op} should be available`);
  }
  assert.equal(adapter.availability('unknownUnconfiguredOp').code, 'CONTRACT_UNCONFIGURED');
  assert.equal(
    (await adapter.execute('unknownUnconfiguredOp', {}, { mode: 'live', accountId: '10001', bmId: 'PERSONAL' })).code,
    'CONTRACT_UNCONFIGURED'
  );

  // Negative boundary checks for supportedSession()
  const badResolveNonEmptyPath = structuredClone(contracts.reads.resolvePageTargetUser);
  badResolveNonEmptyPath.path = ['api', 'graphql'];
  assert.equal(checkAvail({ resolvePageTargetUser: badResolveNonEmptyPath }, {}, 'resolvePageTargetUser').code, 'CONTRACT_UNCONFIGURED');

  const badSwitchWrongStrategy = structuredClone(contracts.writes.switchPageProfile);
  badSwitchWrongStrategy.strategy = 'graph';
  assert.equal(checkAvail({}, { switchPageProfile: badSwitchWrongStrategy }, 'switchPageProfile').code, 'CONTRACT_UNCONFIGURED');

  const badSwitchRetiredDoc = structuredClone(contracts.writes.switchPageProfile);
  badSwitchRetiredDoc.graphql.docId = [...RETIRED_DOC_IDS][0];
  assert.equal(checkAvail({}, { switchPageProfile: badSwitchRetiredDoc }, 'switchPageProfile').code, 'CONTRACT_UNCONFIGURED');

  const badReauthMissingStep = structuredClone(contracts.writes.reauthPagePassword);
  delete badReauthMissingStep.graphqlQueries;
  assert.equal(checkAvail({}, { reauthPagePassword: badReauthMissingStep }, 'reauthPagePassword').code, 'CONTRACT_UNCONFIGURED');

  for (const badConstants of [
    undefined,
    { grantFullControl: false, scale: 2 },
    { grantFullControl: true, scale: 0 },
    { grantFullControl: true, scale: 1.5 }
  ]) {
    const badInvite = structuredClone(contracts.writes.invitePagePersonalAdmin);
    if (badConstants === undefined) delete badInvite.constants;
    else badInvite.constants = badConstants;
    assert.equal(checkAvail({}, { invitePagePersonalAdmin: badInvite }, 'invitePagePersonalAdmin').code, 'CONTRACT_UNCONFIGURED');
  }

  for (const badConstants of [undefined, { scale: 0 }, { scale: -1 }, { scale: 2.5 }]) {
    const badCancel = structuredClone(contracts.writes.cancelPageAdminInvite);
    if (badConstants === undefined) delete badCancel.constants;
    else badCancel.constants = badConstants;
    assert.equal(checkAvail({}, { cancelPageAdminInvite: badCancel }, 'cancelPageAdminInvite').code, 'CONTRACT_UNCONFIGURED');
  }

  // Zero hardcoded 2FA doc_id in .mjs source & valid external registration in session-contracts.json
  for (const file of [
    'contract-adapter.mjs',
    'transports/page-session-transport.mjs',
    'transports/bm-session-transport.mjs',
    'transports/two-step-verification.mjs',
    'features/page-workbench.mjs'
  ]) {
    const content = await readText(file);
    for (const twoStepDocId of ['26677319665197312', '29241240255499179', '27297512486584094', '29046425138349150']) {
      assert.equal(content.includes(twoStepDocId), false, `${file} must not hardcode 2FA doc_id ${twoStepDocId}`);
    }
  }
  assert.equal(contracts.reads.readTwoStepChallenge.graphql.friendlyName, 'TwoStepVerificationRootQuery');
  assert.equal(contracts.reads.listTwoStepMethods.graphql.friendlyName, 'TwoStepVerificationChallengePickerDialogQuery');
  assert.equal(contracts.writes.sendTwoStepCode.graphql.friendlyName, 'useTwoStepVerificationSendCodeMutation');
  assert.equal(contracts.writes.validateTwoStepCode.graphql.friendlyName, 'useTwoFactorLoginValidateCodeMutation');
});

test('2. getActiveProfileId() 只读提取 i_user，switchPageProfile 精确单键、连续切换 av/__user 与 forceRefresh 刷新 dtsg', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  // 2a) session-provider getActiveProfileId()
  {
    let cUserVal = '10001';
    let iUserVal = null;
    const provider = createSessionProvider({
      cookiesApi: {
        get: async ({ url, name }) => {
          assert.equal(url, 'https://www.facebook.com');
          if (name === 'c_user') return cUserVal ? { value: cUserVal } : null;
          if (name === 'i_user') return iUserVal ? { value: iUserVal } : null;
          return null;
        }
      }
    });

    assert.equal(provider.getSessionRevision(), 0);
    assert.equal(await provider.getActiveProfileId(), null);

    iUserVal = '880001';
    assert.equal(await provider.getActiveProfileId(), '880001');
    assert.equal(provider.getSessionRevision(), 0);

    // Same as c_user (e.g. uniform test stub returning fixed numeric value) -> null
    iUserVal = '10001';
    assert.equal(await provider.getActiveProfileId(), null);

    // Non-numeric -> null
    iUserVal = 'not_numeric';
    assert.equal(await provider.getActiveProfileId(), null);
  }

  // 2b) switchPageProfile: 1-key variables, profile_switcher_comet_login.id check, forceRefresh, consecutive switch
  {
    let rev = 1;
    let activeCookieProfileId = null;
    let dtsgRound = 0;
    const dtsgCalls = [];
    const requests = [];
    let switchResponseId = '880001';

    const transport = createPageSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => rev,
        getActiveProfileId: async () => activeCookieProfileId,
        getDtsgTokens: async ({ forceRefresh = false } = {}) => {
          dtsgCalls.push(forceRefresh);
          dtsgRound += forceRefresh ? 1 : 0;
          return {
            ok: true,
            data: {
              fbDtsg: dtsgRound > 0 ? `DTSG_REFRESHED_${dtsgRound}` : 'DTSG_INIT',
              lsd: dtsgRound > 0 ? `LSD_REFRESHED_${dtsgRound}` : 'LSD_INIT'
            }
          };
        },
        invalidate: () => {}
      },
      fetchImpl: async (url, init) => {
        assert.equal(String(url), WWW_GRAPHQL_URL);
        const friendlyName = init.body.get('fb_api_req_friendly_name');
        const variables = JSON.parse(init.body.get('variables'));
        requests.push({
          friendlyName,
          av: init.body.get('av'),
          user: init.body.get('__user'),
          fbDtsg: init.body.get('fb_dtsg'),
          lsd: init.body.get('lsd'),
          variables
        });
        if (friendlyName === 'CometProfileSwitchMutation') {
          return Response.json({
            data: {
              profile_switcher_comet_login: {
                id: switchResponseId,
                name: 'Page A'
              }
            }
          });
        }
        return Response.json({
          data: {
            user: { id: '50001', name: 'Target User' }
          }
        });
      }
    });

    // Switch 1: personal (10001) -> Page A (880001)
    const sw1 = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880001', pageInternalId: '770001' },
      context: personalCtx,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(sw1.ok, true);
    assert.deepEqual(sw1.data, { profileId: '880001', switched: true });
    assert.deepEqual(requests[0].variables, { profile_id: '880001' });
    assert.equal(Object.hasOwn(requests[0].variables, 'page_id'), false);
    assert.equal(requests[0].av, '10001');
    assert.equal(requests[0].user, '10001');
    assert.deepEqual(dtsgCalls, [false]);

    // Next GraphQL call must forceRefresh dtsg/lsd
    const search1 = await transport({
      operation: 'resolvePageTargetUser',
      input: { target: '50001', profileId: '880001' },
      context: personalCtx,
      contract: {
        ...contracts.reads.resolvePageTargetUser,
        graphql: { friendlyName: 'SyntheticAfterSwitchQuery', docId: '990000001' }
      }
    });
    assert.equal(search1.ok, true);
    assert.deepEqual(dtsgCalls, [false, true]);
    assert.equal(requests[1].fbDtsg, 'DTSG_REFRESHED_1');
    assert.equal(requests[1].lsd, 'LSD_REFRESHED_1');

    // Consecutive switch: Page A -> Page B (880002), getActiveProfileId returns null so falls back to activeProfileState
    switchResponseId = '880002';
    const sw2 = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880002' },
      context: personalCtx,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(sw2.ok, true);
    assert.equal(requests[2].av, '880001');
    assert.equal(requests[2].user, '880001');
    assert.deepEqual(dtsgCalls, [false, true, false]);

    // Consecutive switch: Page B -> Page C (880003), getActiveProfileId returns 880099 (takes precedence over activeProfileState)
    activeCookieProfileId = '880099';
    switchResponseId = '880003';
    const sw3 = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880003' },
      context: personalCtx,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(sw3.ok, true);
    assert.equal(requests[3].av, '880099');
    assert.equal(requests[3].user, '880099');
    assert.deepEqual(dtsgCalls, [false, true, false, true]);

    // Revision change resets activeProfileState & dtsgNeedsRefresh
    rev = 2;
    activeCookieProfileId = null;
    switchResponseId = '880004';
    const sw4 = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880004' },
      context: personalCtx,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(sw4.ok, true);
    assert.equal(requests[4].av, '10001');
    assert.equal(requests[4].user, '10001');
    assert.deepEqual(dtsgCalls, [false, true, false, true, false]);

    // Mismatched profile_switcher_comet_login.id -> RESULT_UNKNOWN
    switchResponseId = '999999';
    const swBad = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880005' },
      context: personalCtx,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(swBad.ok, false);
    assert.equal(swBad.code, 'RESULT_UNKNOWN');
  }
});

test('3. resolvePageTargetUser 精确 UID 匹配、唯一姓名/链接命中（含去重）与 0/多条多义 fail-closed 拦截', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.reads.resolvePageTargetUser;
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  let searchResult = [];
  let lastReq = null;

  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
      invalidate: () => {}
    },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), WWW_GRAPHQL_URL);
      lastReq = {
        friendlyName: init.body.get('fb_api_req_friendly_name'),
        docId: init.body.get('doc_id'),
        av: init.body.get('av'),
        user: init.body.get('__user'),
        variables: JSON.parse(init.body.get('variables'))
      };
      return Response.json({
        data: {
          profile_plus_user_search: searchResult
        }
      });
    }
  });

  // 3a) Exact numeric UID match even when multiple candidates are returned
  searchResult = [
    { user_id: '50002', name: 'Other User' },
    { user_id: '50001', name: 'Target User' }
  ];
  const uidRes = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: '50001', uid: '50001', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(uidRes.ok, true);
  assert.deepEqual(uidRes.data, { userId: '50001', name: 'Target User' });
  assert.equal(lastReq.friendlyName, 'useProfilePlusAddPermissionsSearchDataSourceQuery');
  assert.equal(lastReq.docId, '9673725249401044');
  assert.equal(lastReq.av, '10001');
  assert.equal(lastReq.user, '10001');
  assert.deepEqual(lastReq.variables, { search_term: '50001' });

  // When active profile matches profileId (i_user switched), av and __user use profileId
  const switchedTransport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getActiveProfileId: async () => '880001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
      invalidate: () => {}
    },
    fetchImpl: async (_url, init) => {
      lastReq = {
        friendlyName: init.body.get('fb_api_req_friendly_name'),
        docId: init.body.get('doc_id'),
        av: init.body.get('av'),
        user: init.body.get('__user'),
        variables: JSON.parse(init.body.get('variables'))
      };
      return Response.json({
        data: { profile_plus_user_search: [{ user_id: '50001', name: 'Target User' }] }
      });
    }
  });
  const switchedUidRes = await switchedTransport({
    operation: 'resolvePageTargetUser',
    input: { target: '50001', uid: '50001', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(switchedUidRes.ok, true);
  assert.equal(lastReq.av, '880001');
  assert.equal(lastReq.user, '880001');

  // Numeric target missing in returned list -> READ_FAILED
  searchResult = [{ user_id: '50002', name: 'Other User' }];
  const uidMissing = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: '50001', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(uidMissing.ok, false);
  assert.equal(uidMissing.code, 'READ_FAILED');

  // 3b) Non-numeric query: deduplicate by user_id, succeed only when unique (size === 1)
  searchResult = [
    { user_id: '50001', name: 'Target User' },
    { user_id: '50001', name: 'Target User' }
  ];
  const uniqueRes = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: 'https://www.facebook.com/target.user', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(uniqueRes.ok, true);
  assert.deepEqual(uniqueRes.data, { userId: '50001', name: 'Target User' });
  assert.deepEqual(lastReq.variables, { search_term: 'https://www.facebook.com/target.user' });

  // 0 hits -> READ_FAILED
  searchResult = [];
  const emptyRes = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: 'https://www.facebook.com/missing.user', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.code, 'READ_FAILED');

  // >= 2 distinct user_id -> ambiguous READ_FAILED
  searchResult = [
    { user_id: '50001', name: 'User One' },
    { user_id: '50002', name: 'User Two' }
  ];
  const ambiguousRes = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: 'https://www.facebook.com/ambiguous.user', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(ambiguousRes.ok, false);
  assert.equal(ambiguousRes.code, 'READ_FAILED');
});

test('4. reauthPagePassword 前置 ProfilePlusReauthPasswordStepQuery、password.sensitive_string_value、严格根键与全链路零泄露', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.writes.reauthPagePassword;
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  const passwordCanary = 'ReauthSecretCanary!2026';
  const envelopeCanary = '#PWD_BROWSER:5:1764500000:SYNTH_REAUTH_CIPHER_CANARY';

  let stepMode = 'ok';
  let markPayload = { data: { admin_management_mark_reauthed: { reauth_is_successful: true } } };
  let encryptCalls = 0;
  const requests = [];

  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
      invalidate: () => {}
    },
    encryptPassword: async pw => {
      assert.equal(pw, passwordCanary);
      encryptCalls += 1;
      return {
        ok: true,
        data: { envelope: envelopeCanary, timestamp: '1764500000', keyId: 42, version: 5 }
      };
    },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), WWW_GRAPHQL_URL);
      const friendlyName = init.body.get('fb_api_req_friendly_name');
      const docId = init.body.get('doc_id');
      const variables = JSON.parse(init.body.get('variables'));
      requests.push({
        friendlyName,
        docId,
        av: init.body.get('av'),
        user: init.body.get('__user'),
        variables
      });
      if (friendlyName === 'ProfilePlusReauthPasswordStepQuery') {
        if (stepMode === 'http-500') return new Response('Server Error', { status: 500 });
        if (stepMode === 'num-2136001') return Response.json({ error: 2136001 });
        return Response.json({ data: { viewer: { actor: { id: '880001' } } } });
      }
      if (friendlyName === 'ProfilePlusMarkReauthedMutation') {
        return Response.json(markPayload);
      }
      throw new Error(`Unexpected friendlyName: ${friendlyName}`);
    }
  });

  // 4a) Missing profileId -> INVALID_INPUT with zero requests and zero encryption
  const missingProfile = await transport({
    operation: 'reauthPagePassword',
    input: { password: passwordCanary },
    context: personalCtx,
    contract
  });
  assert.equal(missingProfile.ok, false);
  assert.equal(missingProfile.code, 'INVALID_INPUT');
  assert.equal(requests.length, 0);
  assert.equal(encryptCalls, 0);

  // 4b) Step query fails (HTTP 500 or numeric body.error: 2136001) -> blocks immediately without encrypt or mark mutation
  stepMode = 'http-500';
  const stepFail500 = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract
  });
  assert.equal(stepFail500.ok, false);
  assert.equal(encryptCalls, 0);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].friendlyName, 'ProfilePlusReauthPasswordStepQuery');

  stepMode = 'num-2136001';
  const stepFail2136001 = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract
  });
  assert.equal(stepFail2136001.ok, false);
  assert.equal(stepFail2136001.code, 'SECURITY_CHALLENGE');
  assert.equal(encryptCalls, 0);
  assert.equal(requests.length, 2);

  // 4c) Step query succeeds -> encrypt -> mark mutation with sensitive_string_value, actor_id, client_mutation_id
  stepMode = 'ok';
  requests.length = 0;
  const okRes = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract
  });
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.data, { reauthIsSuccessful: true, profileId: '880001' });
  assert.equal(encryptCalls, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].friendlyName, 'ProfilePlusReauthPasswordStepQuery');
  assert.equal(requests[0].docId, '23900760922861576');
  assert.equal(requests[0].av, '880001');
  assert.equal(requests[0].user, '880001');
  assert.deepEqual(requests[0].variables, {});

  assert.equal(requests[1].friendlyName, 'ProfilePlusMarkReauthedMutation');
  assert.equal(requests[1].docId, '24066063156313418');
  assert.equal(requests[1].av, '880001');
  assert.equal(requests[1].user, '880001');
  assert.equal(requests[1].variables.input.password.sensitive_string_value, envelopeCanary);
  assert.equal(requests[1].variables.input.actor_id, '880001');
  assert.match(requests[1].variables.input.client_mutation_id, /^\d+$/);

  // 4d) reauth_is_successful === false -> REAUTH_FAILED; missing or wrong root key -> RESULT_UNKNOWN
  markPayload = { data: { admin_management_mark_reauthed: { reauth_is_successful: false } } };
  const wrongPw = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract
  });
  assert.equal(wrongPw.ok, false);
  assert.equal(wrongPw.code, 'REAUTH_FAILED');

  markPayload = { data: { other_key: { reauth_is_successful: true } } };
  const wrongRoot = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract
  });
  assert.equal(wrongRoot.ok, false);
  assert.equal(wrongRoot.code, 'RESULT_UNKNOWN');

  // Zero plaintext password or envelope leakage across return values, diagnostics, and summary
  const serialized = JSON.stringify([
    okRes,
    wrongPw,
    wrongRoot,
    getDiagnosticEvents(),
    buildSanitizedDiagnosticsSummary({ mode: 'live' })
  ]);
  assert.equal(serialized.includes(passwordCanary), false);
  assert.equal(serialized.includes(envelopeCanary), false);
});

test('5. invitePagePersonalAdmin 完全控制入参、2136001 挑战熔断且零透出 encrypted_context/account_id 与非完全控制 fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.writes.invitePagePersonalAdmin;
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  const secretChallengeCtx = 'ENCRYPTED_CHALLENGE_CANARY_9911';
  const secretAccountId = '999888777666555';
  let authInvalidated = 0;
  let serverPayload = null;
  const requests = [];

  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
      invalidate: () => { authInvalidated += 1; }
    },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), WWW_GRAPHQL_URL);
      requests.push({
        friendlyName: init.body.get('fb_api_req_friendly_name'),
        docId: init.body.get('doc_id'),
        av: init.body.get('av'),
        user: init.body.get('__user'),
        variables: JSON.parse(init.body.get('variables'))
      });
      return Response.json(serverPayload);
    }
  });

  // 5a) Non-full-control inputs fail-closed with zero network requests
  for (const badInput of [
    { profileId: '880001', targetUserId: '50001', grantFullControl: false },
    { profileId: '880001', targetUserId: '50001', permissions: ['PARTIAL_ACCESS'] },
    { profileId: '880001', targetUserId: '50001', permissions: [] },
    { profileId: '880001', targetUserId: '50001', permissions: ['FULL_CONTROL', 'ADS'] }
  ]) {
    const res = await transport({
      operation: 'invitePagePersonalAdmin',
      input: badInput,
      context: personalCtx,
      contract
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INVALID_INPUT');
  }
  assert.equal(requests.length, 0);

  // 5b) Valid invite succeeds and extracts optional inviteId from outgoing_core_app_admin_invites
  serverPayload = {
    data: {
      profile_plus_core_admin_invite: {
        is_invite_sent: true,
        profile_with_biz_tools: {
          outgoing_core_app_admin_invites: [
            {
              profile_admin_invite_id: '91009',
              id: '91009',
              admin_profile: { id: '50001', name: 'Target User' }
            }
          ],
          id: '880001'
        }
      }
    }
  };
  const okRes = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001', permissions: ['FULL_CONTROL'] },
    context: personalCtx,
    contract
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.isInviteSent, true);
  assert.equal(okRes.data.inviteId, '91009');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].friendlyName, 'ProfilePlusCoreAppAdminInviteMutation');
  assert.equal(requests[0].docId, '28337766255905652');
  assert.equal(requests[0].av, '880001');
  assert.equal(requests[0].user, '880001');
  assert.deepEqual(Object.keys(requests[0].variables).sort(), ['input', 'scale']);
  assert.equal(requests[0].variables.scale, 2);
  assert.equal(requests[0].variables.input.additional_profile_id, '880001');
  assert.equal(requests[0].variables.input.admin_id, '50001');
  assert.equal(requests[0].variables.input.grant_full_control, true);
  assert.equal(requests[0].variables.input.actor_id, '880001');
  assert.match(requests[0].variables.input.client_mutation_id, /^\d+$/);

  // 5c) is_invite_sent === false -> ITEM_FAILED; null / missing -> RESULT_UNKNOWN
  serverPayload = { data: { profile_plus_core_admin_invite: { is_invite_sent: false } } };
  const rejRes = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract
  });
  assert.equal(rejRes.ok, false);
  assert.equal(rejRes.code, 'ITEM_FAILED');

  for (const unkPayload of [
    { data: { profile_plus_core_admin_invite: { is_invite_sent: null } } },
    { data: { profile_plus_core_admin_invite: null } },
    { data: { wrong_root: { is_invite_sent: true } } }
  ]) {
    serverPayload = unkPayload;
    const unkRes = await transport({
      operation: 'invitePagePersonalAdmin',
      input: { profileId: '880001', targetUserId: '50001' },
      context: personalCtx,
      contract
    });
    assert.equal(unkRes.ok, false);
    assert.equal(unkRes.code, 'RESULT_UNKNOWN');
  }

  // 5d) 2136001 challenge response: triggers onAuthFailure, returns SECURITY_CHALLENGE, zero leakage of encrypted_context/account_id
  serverPayload = {
    data: { profile_plus_core_admin_invite: null },
    errors: [
      {
        code: 2136001,
        description: JSON.stringify({
          challenge_type: 'reauth',
          account_id: secretAccountId,
          encrypted_context: secretChallengeCtx,
          sensitive_action: 'page_admin_create_invite'
        })
      }
    ]
  };
  const chgRes = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract
  });
  assert.equal(chgRes.ok, false);
  assert.equal(chgRes.code, 'SECURITY_CHALLENGE');
  assert.equal(authInvalidated, 1);

  // Also verify numeric body.error: 2136001
  serverPayload = { error: 2136001 };
  const numErrRes = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract
  });
  assert.equal(numErrRes.ok, false);
  assert.equal(numErrRes.code, 'SECURITY_CHALLENGE');
  assert.equal(authInvalidated, 2);

  const leakCheck = JSON.stringify([
    chgRes,
    getDiagnosticEvents(),
    buildSanitizedDiagnosticsSummary({ mode: 'live' })
  ]);
  assert.equal(leakCheck.includes(secretChallengeCtx), false);
  assert.equal(leakCheck.includes(secretAccountId), false);
});

test('6. readPageAdminPermissions 解析非空 outgoing_core_app_admin_invites（profile_admin_invite_id 与 admin_profile）并从 admins 剔除邀请节点', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  const actor = {
    id: '880001',
    name: 'Live Page',
    profile_business_id: '880001',
    user_category_with_admins_or_limited_access_roles: 'FULL_CONTROL',
    delegate_page: {
      pageID: '770001',
      pageName: 'Live Page',
      owner_business: null,
      agency_businesses_with_permitted_tasks: [],
      pending_agency_business_requests: { count: 0, edges: [], page_info: { end_cursor: null, has_next_page: false } }
    },
    additional_profile_owning_business: null,
    core_app_direct_admins_and_invites: {
      edges: [
        {
          cursor: 'c1',
          node: {
            __typename: 'AdditionalProfileCoreAppAdminInfo',
            admin_or_invitee_id: '10001',
            admin_type: 'FULL_CONTROL',
            is_visible_admin: true,
            is_current_viewer: true,
            is_pending_removal: false,
            can_viewer_remove_admin: false,
            permissions: ['Page Deletion', 'Permissions']
          }
        },
        {
          cursor: 'c2',
          node: {
            __typename: 'ProfileCoreAppAdminInvite',
            __isProfileAdminInvite: 'ProfileCoreAppAdminInvite',
            admin_or_invitee_id: '50001',
            admin_type: 'FULL_ACCESS',
            permissions: ['Page Deletion', 'Permissions']
          }
        },
        {
          cursor: 'c3',
          node: {
            __typename: 'ProfileLimitedAccessRoleAdminInvite',
            admin_or_invitee_id: '50002',
            admin_type: 'PARTIAL_ACCESS',
            permissions: ['Content']
          }
        }
      ],
      page_info: { end_cursor: 'c3', has_next_page: false }
    },
    core_app_admins_for_additional_profile: {
      edges: [
        {
          node: {
            user: { id: '10001', name: 'Owner User' },
            permissions: ['Page Deletion', 'Permissions']
          }
        }
      ]
    },
    full_control_users: { edges: [], page_info: { end_cursor: null, has_next_page: false } },
    partial_access_users: { edges: [], page_info: { end_cursor: null, has_next_page: false } },
    outgoing_core_app_admin_invites: [
      {
        __typename: 'ProfileCoreAppAdminInvite',
        __isProfileAdminInvite: 'ProfileCoreAppAdminInvite',
        admin_profile: { id: '50001', name: 'Target User' },
        admin_type: 'FULL_ACCESS',
        permissions: ['Page Deletion', 'Permissions'],
        days_until_expiration: 30,
        profile_admin_invite_id: '91001',
        id: '91001'
      },
      {
        __typename: 'ProfileCoreAppAdminInvite',
        admin_profile: { id: '50003', name: 'No Invite Primary Key' },
        admin_or_invitee_id: '50003',
        admin_type: 'FULL_ACCESS',
        permissions: ['Content']
      }
    ],
    outgoing_limited_access_role_admin_invites: [],
    pending_admin_change: null
  };

  const payload = {
    require: [[
      'RelayPrefetchedStreamCache',
      'next',
      [],
      [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], { __bbox: { result: { data: { viewer: { actor } } } } }]] } }]
    ]]
  };
  const html = `<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`;

  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      invalidate: () => {}
    },
    fetchImpl: async () => new Response(html, { status: 200 })
  });

  const res = await transport({
    operation: 'readPageAdminPermissions',
    input: { profileId: '880001', pageInternalId: '770001' },
    context: personalCtx,
    contract: contracts.reads.readPageAdminPermissions
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.admins.map(a => a.id), ['10001']);
  assert.equal(res.data.pendingInvites.length, 2);

  assert.deepEqual(res.data.pendingInvites[0], {
    inviteId: '91001',
    cancellable: true,
    container: 'outgoing_core_app_admin_invites',
    inviteeId: '50001',
    inviteeName: 'Target User',
    adminType: 'FULL_ACCESS',
    daysUntilExpiration: 30,
    permissions: ['Page Deletion', 'Permissions'],
    status: 'PENDING'
  });

  // Never fallback inviteId to admin_or_invitee_id or admin_profile.id
  assert.equal(res.data.pendingInvites[1].inviteId, null);
  assert.equal(res.data.pendingInvites[1].cancellable, false);
  assert.equal(res.data.pendingInvites[1].inviteeId, '50003');
  assert.equal(res.data.pendingInvites[1].inviteeName, 'No Invite Primary Key');
});

test('7. cancelPageAdminInvite 单/多邀请残余校验与缺字段 RESULT_UNKNOWN', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.writes.cancelPageAdminInvite;
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  let serverPayload = null;
  const requests = [];

  const transport = createPageSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => 1,
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
      invalidate: () => {}
    },
    fetchImpl: async (url, init) => {
      assert.equal(String(url), WWW_GRAPHQL_URL);
      requests.push({
        friendlyName: init.body.get('fb_api_req_friendly_name'),
        docId: init.body.get('doc_id'),
        av: init.body.get('av'),
        user: init.body.get('__user'),
        variables: JSON.parse(init.body.get('variables'))
      });
      return Response.json(serverPayload);
    }
  });

  // Missing profileId -> INVALID_INPUT with zero requests
  const noProfile = await transport({
    operation: 'cancelPageAdminInvite',
    input: { inviteId: '91001' },
    context: personalCtx,
    contract
  });
  assert.equal(noProfile.ok, false);
  assert.equal(noProfile.code, 'INVALID_INPUT');
  assert.equal(requests.length, 0);

  // Single invite cleared
  serverPayload = {
    data: {
      cancel_profile_plus_admin_invite: {
        id: '880001',
        outgoing_core_app_admin_invites: [],
        outgoing_limited_access_role_admin_invites: []
      }
    }
  };
  const singleOk = await transport({
    operation: 'cancelPageAdminInvite',
    input: { inviteId: '91001', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(singleOk.ok, true);
  assert.deepEqual(singleOk.data, { inviteId: '91001', profileId: '880001', cancelled: true });
  assert.equal(requests[0].friendlyName, 'ProfilePlusCancelAdminInviteMutation');
  assert.equal(requests[0].docId, '29139951252361418');
  assert.equal(requests[0].av, '880001');
  assert.equal(requests[0].user, '880001');
  assert.equal(requests[0].variables.scale, 2);
  assert.equal(requests[0].variables.input.profile_admin_invite_id, '91001');
  assert.equal(requests[0].variables.input.profile_with_biz_tools_id, '880001');
  assert.equal(requests[0].variables.input.actor_id, '880001');
  assert.match(requests[0].variables.input.client_mutation_id, /^\d+$/);

  // Multiple invites: target 91001 removed while 91002 remains -> still ok
  serverPayload = {
    data: {
      cancel_profile_plus_admin_invite: {
        id: '880001',
        outgoing_core_app_admin_invites: [{ profile_admin_invite_id: '91002', id: '91002' }],
        outgoing_limited_access_role_admin_invites: []
      }
    }
  };
  const multiOk = await transport({
    operation: 'cancelPageAdminInvite',
    input: { inviteId: '91001', profileId: '880001' },
    context: personalCtx,
    contract
  });
  assert.equal(multiOk.ok, true);

  // Target still present in either array, mismatched id, missing or non-array -> RESULT_UNKNOWN
  for (const badPayload of [
    {
      data: {
        cancel_profile_plus_admin_invite: {
          id: '880001',
          outgoing_core_app_admin_invites: [{ profile_admin_invite_id: '91001' }],
          outgoing_limited_access_role_admin_invites: []
        }
      }
    },
    {
      data: {
        cancel_profile_plus_admin_invite: {
          id: '880001',
          outgoing_core_app_admin_invites: [],
          outgoing_limited_access_role_admin_invites: [{ id: '91001' }]
        }
      }
    },
    {
      data: {
        cancel_profile_plus_admin_invite: {
          id: '999999',
          outgoing_core_app_admin_invites: [],
          outgoing_limited_access_role_admin_invites: []
        }
      }
    },
    {
      data: {
        cancel_profile_plus_admin_invite: {
          id: '880001'
        }
      }
    },
    {
      data: {
        cancel_profile_plus_admin_invite: {
          id: '880001',
          outgoing_core_app_admin_invites: [],
          outgoing_limited_access_role_admin_invites: null
        }
      }
    }
  ]) {
    serverPayload = badPayload;
    const unk = await transport({
      operation: 'cancelPageAdminInvite',
      input: { inviteId: '91001', profileId: '880001' },
      context: personalCtx,
      contract
    });
    assert.equal(unk.ok, false);
    assert.equal(unk.code, 'RESULT_UNKNOWN');
  }
});

test('8. page-workbench 真机模式端到端授权回查与撤销闭环（含 live 模式先切换主页身份）', async () => {
  const { createCipheriv, generateKeyPairSync } = await import('node:crypto');
  void createCipheriv;
  const { publicKey: pubKeyObj } = generateKeyPairSync('x25519');
  const spki = pubKeyObj.export({ format: 'der', type: 'spki' });
  const pubHex = spki.subarray(spki.length - 32).toString('hex');

  const storageMap = new Map();
  const localStorage = {
    get length() { return storageMap.size; },
    key: index => [...storageMap.keys()][index] ?? null,
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => storageMap.set(key, String(value)),
    removeItem: key => storageMap.delete(key)
  };
  const chromeValues = {};
  const storageArea = {
    get: async key => ({ [key]: chromeValues[key] }),
    set: async entries => Object.assign(chromeValues, entries),
    setAccessLevel: async () => {},
    remove: async key => { delete chromeValues[key]; }
  };

  let inviteCreated = false;
  let inviteCancelled = false;
  let bootloaderCalls = 0;
  let failNextSwitch = false;
  let returnUnconfirmedSwitch = false;
  const graphqlLog = [];

  const buildSsrHtml = () => {
    const outgoing = inviteCreated && !inviteCancelled
      ? [{
          __typename: 'ProfileCoreAppAdminInvite',
          __isProfileAdminInvite: 'ProfileCoreAppAdminInvite',
          admin_profile: { id: '50001', name: 'Target Person' },
          admin_type: 'FULL_ACCESS',
          permissions: ['Page Deletion', 'Permissions'],
          days_until_expiration: 30,
          profile_admin_invite_id: '91001',
          id: '91001'
        }]
      : [];
    const directEdges = [
      {
        cursor: 'c1',
        node: {
          __typename: 'AdditionalProfileCoreAppAdminInfo',
          admin_or_invitee_id: '10001',
          admin_type: 'FULL_CONTROL',
          is_visible_admin: true,
          is_current_viewer: true,
          permissions: ['Page Deletion', 'Permissions']
        }
      }
    ];
    if (inviteCreated && !inviteCancelled) {
      directEdges.push({
        cursor: 'c2',
        node: {
          __typename: 'ProfileCoreAppAdminInvite',
          __isProfileAdminInvite: 'ProfileCoreAppAdminInvite',
          admin_or_invitee_id: '50001',
          admin_type: 'FULL_ACCESS',
          permissions: ['Page Deletion', 'Permissions']
        }
      });
    }
    const actor = {
      id: '880001',
      name: 'Live Test Page',
      profile_business_id: '880001',
      user_category_with_admins_or_limited_access_roles: 'FULL_CONTROL',
      delegate_page: {
        pageID: '770001',
        pageName: 'Live Test Page',
        owner_business: null,
        agency_businesses_with_permitted_tasks: [],
        pending_agency_business_requests: { count: 0, edges: [], page_info: { end_cursor: null, has_next_page: false } }
      },
      additional_profile_owning_business: null,
      core_app_direct_admins_and_invites: {
        edges: directEdges,
        page_info: { end_cursor: 'c2', has_next_page: false }
      },
      core_app_admins_for_additional_profile: {
        edges: [{ node: { user: { id: '10001', name: 'Owner' }, permissions: ['Page Deletion'] } }]
      },
      full_control_users: { edges: [], page_info: { end_cursor: null, has_next_page: false } },
      partial_access_users: { edges: [], page_info: { end_cursor: null, has_next_page: false } },
      outgoing_core_app_admin_invites: outgoing,
      outgoing_limited_access_role_admin_invites: [],
      pending_admin_change: null
    };
    const payload = {
      require: [[
        'RelayPrefetchedStreamCache',
        'next',
        [],
        [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], { __bbox: { result: { data: { viewer: { actor } } } } }]] } }]
      ]]
    };
    return `<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`;
  };

  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: {
      get: async ({ name }) => {
        if (name === 'c_user') return { value: '10001' };
        if (name === 'i_user') return null;
        return null;
      }
    },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        bootloaderCalls += 1;
        return new Response(
          `"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_${bootloaderCalls}"}] ["LSD",[],{"token":"LSD_${bootloaderCalls}"}]`
        );
      }
      if (u.pathname === '/login/' || u.href.includes('facebook.com/login')) {
        return new Response(`<script>{"pubKey":{"publicKey":"${pubHex}","keyId":42}}</script>`, { status: 200 });
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Owner' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      if (u.pathname === '/v18.0/me/accounts') {
        return Response.json({
          data: [{ id: '770001', additional_profile_id: '880001', name: 'Live Test Page' }],
          paging: { cursors: {} }
        });
      }
      if (u.pathname === '/settings/') {
        return new Response(buildSsrHtml(), { status: 200 });
      }
      if (u.pathname === '/api/graphql/') {
        const friendlyName = init.body.get('fb_api_req_friendly_name');
        const variables = JSON.parse(init.body.get('variables'));
        if (u.origin === 'https://business.facebook.com') {
          if (friendlyName === 'AccountQualityUserPagesWrapper_UserPageQuery') {
            return Response.json({ data: { userData: { id: '10001', pages_can_administer: [] } } });
          }
          if (friendlyName === 'AccountQualityBusinessAdvertisingIssuesQuery') {
            return Response.json({
              data: {
                assetOwnerData: {
                  id: variables.assetOwnerId,
                  owned_pages: { nodes: [] },
                  client_pages: { nodes: [] }
                }
              }
            });
          }
        }
        graphqlLog.push({
          friendlyName,
          av: init.body.get('av'),
          user: init.body.get('__user'),
          fbDtsg: init.body.get('fb_dtsg'),
          variables
        });
        if (friendlyName === 'useProfilePlusAddPermissionsSearchDataSourceQuery') {
          return Response.json({
            data: { profile_plus_user_search: [{ user_id: '50001', name: 'Target Person' }] }
          });
        }
        if (friendlyName === 'CometProfileSwitchMutation') {
          if (failNextSwitch) return new Response('Switch failed', { status: 500 });
          if (returnUnconfirmedSwitch) {
            return Response.json({ data: { profile_switcher_comet_login: { id: 'wrong_id' } } });
          }
          return Response.json({
            data: { profile_switcher_comet_login: { id: variables.profile_id, name: 'Live Test Page' } }
          });
        }
        if (friendlyName === 'ProfilePlusReauthPasswordStepQuery') {
          return Response.json({ data: { viewer: { actor: { id: '880001' } } } });
        }
        if (friendlyName === 'ProfilePlusMarkReauthedMutation') {
          assert.match(variables.input.password.sensitive_string_value, /^#PWD_BROWSER:5:\d+:/);
          return Response.json({ data: { admin_management_mark_reauthed: { reauth_is_successful: true } } });
        }
        if (friendlyName === 'ProfilePlusCoreAppAdminInviteMutation') {
          inviteCreated = true;
          return Response.json({
            data: {
              profile_plus_core_admin_invite: {
                is_invite_sent: true,
                profile_with_biz_tools: {
                  outgoing_core_app_admin_invites: [{
                    profile_admin_invite_id: '91001',
                    id: '91001',
                    admin_profile: { id: '50001', name: 'Target Person' }
                  }],
                  id: '880001'
                }
              }
            }
          });
        }
        if (friendlyName === 'ProfilePlusCancelAdminInviteMutation') {
          inviteCancelled = true;
          return Response.json({
            data: {
              cancel_profile_plus_admin_invite: {
                id: '880001',
                outgoing_core_app_admin_invites: [],
                outgoing_limited_access_role_admin_invites: []
              }
            }
          });
        }
      }
      throw new Error(`Unexpected fetch: ${u.href}`);
    }
  });

  const session = new WorkbenchSession(env.adapterFor, { storage: localStorage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const model = createPageWorkbench({
    session,
    context: auth.context,
    storage: localStorage,
    storageArea,
    locks: null,
    random: () => 0
  });

  const pagesRes = await model.updatePages({ scope: 'all' });
  assert.equal(pagesRes.ok, true);
  assert.equal(pagesRes.pages.length, 1);
  model.selectPage('770001', true);

  // reviewPageBulkAuth must pass profileId to resolvePageTargetUser
  const plan = await model.reviewPageBulkAuth({
    pageIds: ['770001'],
    targetsText: 'https://www.facebook.com/target.person',
    password: 'LiveTestPassword!2026'
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.canConfirm, true);
  assert.equal(graphqlLog[0].friendlyName, 'useProfilePlusAddPermissionsSearchDataSourceQuery');
  assert.equal(graphqlLog[0].av, '10001');
  assert.equal(graphqlLog[0].user, '10001');

  // confirmPageBulkAuth runs full live sequence + readPageAdminPermissions post-check
  const submitted = await model.confirmPageBulkAuth(plan);
  assert.ok(submitted.batchId);
  for (let i = 0; i < 12; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  const seqNames = graphqlLog.slice(1).map(x => x.friendlyName);
  assert.deepEqual(seqNames, [
    'CometProfileSwitchMutation',
    'ProfilePlusReauthPasswordStepQuery',
    'ProfilePlusMarkReauthedMutation',
    'ProfilePlusCoreAppAdminInviteMutation',
    'CometProfileSwitchMutation'
  ]);
  assert.equal(graphqlLog.at(-1).variables.profile_id, '10001');
  // After CometProfileSwitchMutation, dtsg was refreshed
  assert.equal(graphqlLog[2].fbDtsg, 'DTSG_2');

  // Roster sees pending invite 91001 and excludes ProfileCoreAppAdminInvite from admins
  const rosterBefore = await model.loadPageAdminRoster('770001');
  assert.equal(rosterBefore.ok, true);
  assert.deepEqual(rosterBefore.admins.map(a => a.id), ['10001']);
  assert.equal(rosterBefore.pendingInvites.length, 1);
  assert.equal(rosterBefore.pendingInvites[0].inviteId, '91001');
  assert.equal(rosterBefore.pendingInvites[0].cancellable, true);

  // cancelPendingPageInvite in live mode switches profile first, then cancels, refreshes roster, and writes audit
  const cancelRes = await model.cancelPendingPageInvite({
    pageInternalId: '770001',
    profileId: '880001',
    pageName: 'Live Test Page',
    invite: rosterBefore.pendingInvites[0]
  });
  assert.equal(cancelRes.ok, true);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.roster.pendingInvites.length, 0);

  const cancelSeq = graphqlLog.slice(6).map(x => x.friendlyName);
  assert.deepEqual(cancelSeq, [
    'CometProfileSwitchMutation',
    'ProfilePlusCancelAdminInviteMutation'
  ]);

  // If switchPageProfile fails or is unconfirmed, cancelPendingPageInvite must abort without calling cancelPageAdminInvite
  const beforeAbortCount = graphqlLog.filter(x => x.friendlyName === 'ProfilePlusCancelAdminInviteMutation').length;
  failNextSwitch = true;
  const abortedOnFail = await model.cancelPendingPageInvite({
    pageInternalId: '770001',
    profileId: '880001',
    invite: { profile_admin_invite_id: '91002', admin_profile: { id: '50002', name: 'Another' }, cancellable: true }
  });
  assert.equal(abortedOnFail.ok, false);
  failNextSwitch = false;

  returnUnconfirmedSwitch = true;
  const abortedOnUnconfirmed = await model.cancelPendingPageInvite({
    pageInternalId: '770001',
    profileId: '880001',
    invite: { profile_admin_invite_id: '91002', admin_profile: { id: '50002', name: 'Another' }, cancellable: true }
  });
  assert.equal(abortedOnUnconfirmed.ok, false);
  assert.equal(abortedOnUnconfirmed.code, 'RESULT_UNKNOWN');
  returnUnconfirmedSwitch = false;

  const afterAbortCount = graphqlLog.filter(x => x.friendlyName === 'ProfilePlusCancelAdminInviteMutation').length;
  assert.equal(afterAbortCount, beforeAbortCount);
});
