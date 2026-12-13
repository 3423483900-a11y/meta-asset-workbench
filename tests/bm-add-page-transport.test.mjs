import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  BM_SESSION_OPERATIONS,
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
import { hasReauthChallenge } from '../extension/transports/session-base.mjs';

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

function makeSessionStub(overrides = {}) {
  return {
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getWebSession: async () => ({
      ok: true,
      data: {
        eaai: 'EAAI_SYNTH_TEST',
        fbDtsg: 'DTSG_SYNTH_TEST',
        lsd: 'LSD_SYNTH_TEST',
        hs: 'HS_SYNTH',
        rev: '1018000001',
        spinR: '1018000001',
        spinB: 'trunk',
        spinT: '1733000000'
      }
    }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_SYNTH_TEST' }),
    getEaagToken: async () => ({ ok: true, data: 'EAAG_SYNTH_TEST' }),
    getDtsgTokens: async () => ({
      ok: true,
      data: {
        fbDtsg: 'DTSG_SYNTH_TEST',
        lsd: 'LSD_SYNTH_TEST',
        hs: 'HS_SYNTH',
        rev: '1018000001',
        spinR: '1018000001',
        spinB: 'trunk',
        spinT: '1733000000'
      }
    }),
    invalidate: () => {},
    ...overrides
  };
}

test('契约双向同步、11 项 task_id 与变体目录校验、禁止 2FA mutation、退役/非法 docId 拦截及 environment 路由', async () => {
  const contractsRaw = await readFile(new URL('../extension/config/session-contracts.json', import.meta.url), 'utf8');
  const contracts = JSON.parse(contractsRaw);

  for (const op of ['resolveBmPage', 'claimBmPage', 'requestBmPageAccess']) {
    assert.equal(BM_SESSION_OPERATIONS.has(op), true);
  }

  // ADR-0007 2026-12 Wave 9B 修订红线：仅允许登记受控 4 项人工 6 位验证码契约，
  // 严禁登记 Passkey 断言 / CAPTCHA / Checkpoint / Upsell 等越界契约
  for (const op of ['readTwoStepChallenge', 'listTwoStepMethods', 'sendTwoStepCode', 'validateTwoStepCode']) {
    assert.equal(TWO_STEP_SESSION_OPERATIONS.has(op), true);
  }
  assert.equal(contracts.reads.readTwoStepChallenge.graphql.docId, '26677319665197312');
  assert.equal(contracts.reads.listTwoStepMethods.graphql.docId, '29241240255499179');
  assert.equal(contracts.writes.sendTwoStepCode.graphql.docId, '27297512486584094');
  assert.equal(contracts.writes.validateTwoStepCode.graphql.docId, '29046425138349150');
  for (const forbidden of [
    'usePasskeyAuthOptionsQuery',
    'TwoFactorLoginMethodPasskeyFooterAssertionMutation',
    'usePasskeyUpsellEligibilityCheckMutation',
    '28164582826546778',
    '40957093527215268',
    '24998666569801021'
  ]) {
    assert.equal(contractsRaw.includes(forbidden), false, `session-contracts.json 不应包含越界契约 ${forbidden}`);
  }

  assert.equal(contracts.reads.resolveBmPage.strategy, 'graphql');
  assert.deepEqual(contracts.reads.resolveBmPage.path, ['latest', 'settings', 'pages']);
  assert.equal(contracts.reads.resolveBmPage.graphql.friendlyName, 'BizKitSettingsClaimPageSelectionTypeaheadQuery');
  assert.equal(contracts.reads.resolveBmPage.graphql.docId, '27128708340114788');

  assert.equal(contracts.writes.claimBmPage.strategy, 'graphql');
  assert.deepEqual(contracts.writes.claimBmPage.path, []);
  assert.equal(contracts.writes.claimBmPage.graphql.friendlyName, 'BizKitSettingsClaimPageMutation');
  assert.equal(contracts.writes.claimBmPage.graphql.docId, '27720923774230959');

  const reqContract = contracts.writes.requestBmPageAccess;
  assert.equal(reqContract.strategy, 'graphql');
  assert.equal(reqContract.graphql.friendlyName, 'BizKitSettingsRequestPageAccessMutation');
  assert.equal(reqContract.graphql.docId, '10033536553333424');
  assert.equal(reqContract.graphqlQueries.roleTasks.friendlyName, 'BizKitSettingsRequestPageSelectRoleStepQuery');
  assert.equal(reqContract.graphqlQueries.roleTasks.docId, '26846567001663749');

  const profilePlusCatalog = reqContract.constants.taskCatalogs.PROFILE_PLUS_DELEGATE_PAGE;
  assert.equal(Object.keys(profilePlusCatalog).length, 11);
  assert.equal(profilePlusCatalog.PROFILE_PLUS_ADVERTISE, '270956550540539');
  assert.equal(profilePlusCatalog.PROFILE_PLUS_ANALYZE, '794616964377599');
  assert.deepEqual(reqContract.constants.softImpliedTasks.PROFILE_PLUS_ADVERTISE, ['794616964377599']);
  assert.equal(reqContract.constants.taskCatalogs.LEGACY_PAGE.ADVERTISE, '2012064802375865');
  assert.equal(reqContract.constants.taskCatalogs.LEGACY_PAGE.ANALYZE, '1664540536918255');
  assert.deepEqual(reqContract.constants.defaultTaskKeys, ['ANALYZE', 'ADVERTISE']);

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport: async () => ({ ok: true })
  });
  assert.equal(adapter.availability('resolveBmPage').ok, true);
  assert.equal(adapter.availability('claimBmPage').ok, true);
  assert.equal(adapter.availability('requestBmPageAccess').ok, true);

  // 拦截退役 docId、缺 roleTasks、缺 taskCatalogs
  const retiredId = [...RETIRED_DOC_IDS][0];
  const badAdapters = [
    new ContractTransportAdapter({
      mode: 'live',
      reads: {
        version: 1,
        operations: {
          resolveBmPage: {
            ...contracts.reads.resolveBmPage,
            graphql: { friendlyName: 'Bad', docId: retiredId }
          }
        }
      },
      writes: { version: 1, operations: {} },
      transport: async () => assert.fail('retired docId must not reach transport')
    }),
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: {} },
      writes: {
        version: 1,
        operations: {
          requestBmPageAccess: {
            ...reqContract,
            graphqlQueries: {}
          }
        }
      },
      transport: async () => assert.fail('missing roleTasks must not reach transport')
    }),
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: {} },
      writes: {
        version: 1,
        operations: {
          requestBmPageAccess: {
            ...reqContract,
            constants: { defaultTaskKeys: ['ANALYZE'] }
          }
        }
      },
      transport: async () => assert.fail('missing taskCatalogs must not reach transport')
    })
  ];
  assert.equal(badAdapters[0].availability('resolveBmPage').code, 'CONTRACT_UNCONFIGURED');
  assert.equal(badAdapters[1].availability('requestBmPageAccess').code, 'CONTRACT_UNCONFIGURED');
  assert.equal(badAdapters[2].availability('requestBmPageAccess').code, 'CONTRACT_UNCONFIGURED');

  // 通过 environment.mjs 端到端路由至 bmSessionTransport
  const { storageArea } = makeStorage();
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Operator' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      if (u.pathname === '/api/graphql/') {
        return Response.json({
          data: {
            page: {
              id: '88001',
              url: 'https://facebook.com/615500001',
              name: 'Demo Page',
              ownerBusiness: null,
              permission_to_claim_to_business: 'APPROVED',
              business_object_asset_type_variant: 'PROFILE_PLUS_DELEGATE_PAGE',
              page_asset_claiming_is_mixed_permission_in_target_business: false
            }
          }
        });
      }
      throw new Error(`Unexpected fetch: ${u.href}`);
    }
  });
  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(auth.ok, true);
  const readbackRes = await session.adapterForBm('20001').execute(
    'resolveBmPage',
    { bmId: '20001', readback: true, profileId: '615500001', pageInternalId: '88001' },
    session.contextForBm('20001')
  );
  assert.equal(readbackRes.ok, true);
  assert.equal(readbackRes.data.dualIdVerified, true);
  assert.equal(readbackRes.data.readback, true);
});

test('resolveBmPage：3 跳成功互证、for(;;)剥离、一对多歧义阻断、Hop 1/2/3 错配与缺 ID 阻断、写后回查模式', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  // 1) 3 跳成功互证 + 表单参数校验
  {
    const requests = [];
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        requests.push({ url: u, body: init.body, headers: init.headers });
        if (u.pathname === '/pages/typeahead/ajax/') {
          assert.equal(u.searchParams.get('business_id'), '20001');
          assert.equal(init.body.get('__comet_req'), '11');
          assert.equal(init.body.get('__crn'), 'comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute');
          assert.equal(init.body.get('exclude_owned_pages'), 'true');
          assert.equal(init.body.get('include_delegate_pages'), 'true');
          assert.equal(init.body.get('max_results'), '15');
          assert.equal(init.body.get('value'), 'https://www.facebook.com/profile.php?id=615500001');
          return new Response('for (;;);' + JSON.stringify({
            payload: { entries: [{ uid: '88001', text: 'Demo Page' }] }
          }));
        }
        if (u.pathname === '/ajax/typeahead/search.php') {
          assert.equal(u.searchParams.get('business_id'), '20001');
          assert.equal(init.body.get('filter[0]'), 'page');
          assert.equal(init.body.get('viewer'), '10001');
          assert.equal(init.body.get('enable_profile_plus'), 'true');
          assert.equal(init.body.get('get_delegate_page_id'), 'true');
          assert.equal(init.body.get('__comet_req'), '11');
          return new Response('for (;;);' + JSON.stringify({
            payload: {
              entries: [{
                uid: '88001',
                id: '88001',
                path: 'https://business.facebook.com/615500001',
                is_unowned: true
              }]
            }
          }));
        }
        if (u.pathname === '/api/graphql/') {
          assert.equal(init.body.get('doc_id'), contracts.reads.resolveBmPage.graphql.docId);
          assert.equal(init.body.get('fb_api_req_friendly_name'), 'BizKitSettingsClaimPageSelectionTypeaheadQuery');
          assert.equal(init.body.get('__comet_req'), '11');
          assert.equal(init.body.get('__crn'), 'comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute');
          assert.deepEqual(JSON.parse(init.body.get('variables')), {
            pageID: '88001',
            businessID: '20001',
            isMMAPageClaim: false,
            isMMAPageTransfer: false
          });
          return Response.json({
            data: {
              page: {
                id: '88001',
                url: 'https://facebook.com/615500001',
                name: 'Demo Page',
                ownerBusiness: null,
                permission_to_claim_to_business: 'APPROVED',
                business_object_asset_type_variant: 'PROFILE_PLUS_DELEGATE_PAGE',
                page_asset_claiming_is_mixed_permission_in_target_business: false,
                profilePirctureURI: 'https://scontent.xx.fbcdn.net/pic.jpg'
              }
            }
          });
        }
        throw new Error(`Unexpected URL: ${u.href}`);
      }
    });

    const res = await transport({
      operation: 'resolveBmPage',
      input: { bmId: '20001', url: 'https://www.facebook.com/profile.php?id=615500001' },
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(res.ok, true);
    assert.equal(requests.length, 3);
    assert.equal(res.data.profileId, '615500001');
    assert.equal(res.data.pageInternalId, '88001');
    assert.equal(res.data.dualIdVerified, true);
    assert.equal(res.data.readback, false);
    assert.equal(res.data.ownerBusiness, null);
    assert.equal(res.data.permissionToClaim, 'APPROVED');
    assert.equal(res.data.variant, 'PROFILE_PLUS_DELEGATE_PAGE');
    assert.equal(res.data.isUnowned, true);
  }

  // 2) 一对多歧义在 Hop 3 前阻断（Hop 3 零请求）
  {
    let hop3Called = false;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname === '/pages/typeahead/ajax/') {
          return Response.json({ payload: { entries: [{ uid: '88001' }, { uid: '88002' }] } });
        }
        if (u.pathname === '/ajax/typeahead/search.php') {
          return Response.json({
            payload: {
              entries: [
                { uid: '88001', path: 'https://business.facebook.com/615500001' },
                { uid: '88002', path: 'https://business.facebook.com/615500001' }
              ]
            }
          });
        }
        hop3Called = true;
        return Response.json({});
      }
    });
    const res = await transport({
      operation: 'resolveBmPage',
      input: { bmId: '20001', profileId: '615500001' },
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
    assert.equal(hop3Called, false);
  }

  // 3) Hop 1 与 Hop 2 内部 ID 不一致在 Hop 3 前阻断
  {
    let hop3Called = false;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname === '/pages/typeahead/ajax/') {
          return Response.json({ payload: { entries: [{ uid: '88999' }] } });
        }
        if (u.pathname === '/ajax/typeahead/search.php') {
          return Response.json({
            payload: { entries: [{ uid: '88001', path: 'https://business.facebook.com/615500001' }] }
          });
        }
        hop3Called = true;
        return Response.json({});
      }
    });
    const res = await transport({
      operation: 'resolveBmPage',
      input: { bmId: '20001', profileId: '615500001' },
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
    assert.equal(hop3Called, false);
  }

  // 4) Hop 2 与 Hop 3 回显 ID/URL 错配阻断 + 缺 ID 阻断
  for (const hop3Page of [
    { id: '88002', url: 'https://facebook.com/615500001' },
    { id: '88001', url: 'https://facebook.com/615500999' },
    { id: '88001', url: '' }
  ]) {
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname === '/pages/typeahead/ajax/') {
          return Response.json({ payload: { entries: [{ uid: '88001' }] } });
        }
        if (u.pathname === '/ajax/typeahead/search.php') {
          return Response.json({
            payload: { entries: [{ uid: '88001', path: 'https://business.facebook.com/615500001' }] }
          });
        }
        return Response.json({ data: { page: hop3Page } });
      }
    });
    const res = await transport({
      operation: 'resolveBmPage',
      input: { bmId: '20001', profileId: '615500001' },
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'READ_FAILED');
  }

  // 5) 写后回查模式（readback: true）：仅直跑 Hop 3 + 错配阻断 + 缺参数拦截
  {
    let gqlCount = 0;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async url => {
        const u = new URL(String(url));
        assert.equal(u.pathname, '/api/graphql/');
        gqlCount += 1;
        return Response.json({
          data: {
            page: {
              id: '88001',
              url: 'https://facebook.com/615500001',
              name: 'Demo Page',
              ownerBusiness: { id: '20001', name: 'BM1' },
              permission_to_claim_to_business: 'ALREADY_OWNED',
              business_object_asset_type_variant: 'PROFILE_PLUS_DELEGATE_PAGE',
              page_asset_claiming_is_mixed_permission_in_target_business: false
            }
          }
        });
      }
    });

    const missingIdRes = await transport({
      operation: 'resolveBmPage',
      input: { bmId: '20001', readback: true, profileId: '615500001' },
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(missingIdRes.ok, false);
    assert.equal(missingIdRes.code, 'INVALID_INPUT');
    assert.equal(gqlCount, 0);

    const readbackOk = await transport({
      operation: 'resolveBmPage',
      input: { bmId: '20001', readback: true, profileId: '615500001', pageInternalId: '88001' },
      context: bmCtx,
      contract: contracts.reads.resolveBmPage
    });
    assert.equal(readbackOk.ok, true);
    assert.equal(gqlCount, 1);
    assert.equal(readbackOk.data.readback, true);
    assert.equal(readbackOk.data.dualIdVerified, true);
    assert.deepEqual(readbackOk.data.ownerBusiness, { id: '20001', name: 'BM1' });
  }
});

test('claimBmPage：未互证拦截、严格 variables、2136001+reauth 熔断、空体/缺字段返回 RESULT_UNKNOWN 与回执分流', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  // 1) 未完成双 ID 互证：零网络请求返回 INVALID_INPUT
  {
    let fetches = 0;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async () => { fetches += 1; return Response.json({}); }
    });
    for (const badInput of [
      { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: false },
      { bmId: '20001', profileId: '615500001', pageInternalId: '88001' },
      { bmId: '20001', profileId: 'not-numeric', pageInternalId: '88001', dualIdVerified: true }
    ]) {
      const res = await transport({
        operation: 'claimBmPage',
        input: badInput,
        context: bmCtx,
        contract: contracts.writes.claimBmPage
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'INVALID_INPUT');
      assert.equal(fetches, 0);
    }
  }

  // 2) 严格 variables 对齐 DSH-1 §2.3 & claimed / pending_approval / RESULT_UNKNOWN 分流
  {
    let responsePayload = { data: { business_settings_claim_page: { page: { id: '88001', ownerBusiness: { id: '20001' } } } } };
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        assert.equal(u.pathname, '/api/graphql/');
        assert.equal(init.body.get('doc_id'), contracts.writes.claimBmPage.graphql.docId);
        assert.equal(init.body.get('fb_api_req_friendly_name'), 'BizKitSettingsClaimPageMutation');
        assert.equal(init.body.get('__comet_req'), '11');
        assert.equal(init.body.get('__crn'), 'comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute');
        const vars = JSON.parse(init.body.get('variables'));
        assert.equal(vars.businessID, '20001');
        assert.equal(vars.pageID, '88001');
        assert.equal(vars.claimingEntryPoint, 'BIZWEB_SETTINGS');
        assert.equal(vars.igAuthCode, '');
        assert.equal(vars.igOIDCToken, '');
        assert.equal(vars.shouldRemoveDirectUsersBeforeClaiming, 'KEEP');
        assert.equal(vars.selectedFBUserID, null);
        assert.equal(vars.isMMAPageTransfer, false);
        assert.equal(typeof vars.qplJoinID, 'string');
        assert.ok(vars.qplJoinID.length > 0);
        return Response.json(responsePayload);
      }
    });

    const claimed = await transport({
      operation: 'claimBmPage',
      input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: true },
      context: bmCtx,
      contract: contracts.writes.claimBmPage
    });
    assert.equal(claimed.ok, true);
    assert.equal(claimed.data.outcome, 'claimed');
    assert.equal(claimed.data.acknowledged, true);

    responsePayload = { data: { business_settings_claim_page: { claim_status: 'PENDING_APPROVAL' } } };
    const pending = await transport({
      operation: 'claimBmPage',
      input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: true },
      context: bmCtx,
      contract: contracts.writes.claimBmPage
    });
    assert.equal(pending.ok, true);
    assert.equal(pending.data.outcome, 'pending_approval');

    for (const ambiguous of [
      {},
      { data: null },
      { data: { business_settings_claim_page: null } },
      { data: { business_settings_claim_page: {} } },
      { data: { business_settings_claim_page: { success: true, page: { id: '99999' } } } }
    ]) {
      responsePayload = ambiguous;
      const unknownRes = await transport({
        operation: 'claimBmPage',
        input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: true },
        context: bmCtx,
        contract: contracts.writes.claimBmPage
      });
      assert.equal(unknownRes.ok, false);
      assert.equal(unknownRes.code, 'RESULT_UNKNOWN');
    }
  }

  // 3) 2136001 + description.challenge_type === 'reauth' 触发 SECURITY_CHALLENGE 并调用 invalidate
  {
    assert.equal(hasReauthChallenge({ description: { challenge_type: 'reauth' } }), true);
    let invalidated = 0;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub({ invalidate: () => { invalidated += 1; } }),
      fetchImpl: async () => Response.json({
        data: { business_settings_claim_page: null },
        errors: [{
          code: 2136001,
          severity: 'CRITICAL',
          summary: '安全操作',
          description: {
            challenge_type: 'reauth',
            account_id: '10001',
            encrypted_context: 'ENC_CTX_CANARY',
            sensitive_action: 'page_business_addition'
          }
        }]
      })
    });

    const secRes = await transport({
      operation: 'claimBmPage',
      input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: true },
      context: bmCtx,
      contract: contracts.writes.claimBmPage
    });
    assert.equal(secRes.ok, false);
    assert.equal(secRes.code, 'SECURITY_CHALLENGE');
    assert.equal(invalidated, 1);

    // 仅 description.challenge_type === 'reauth'（无 code）同样触发 SECURITY_CHALLENGE
    const reauthOnlyTransport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async () => Response.json({
        data: null,
        errors: [{ description: { challenge_type: 'reauth' } }]
      })
    });
    const reauthOnlyRes = await reauthOnlyTransport({
      operation: 'claimBmPage',
      input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: true },
      context: bmCtx,
      contract: contracts.writes.claimBmPage
    });
    assert.equal(reauthOnlyRes.ok, false);
    assert.equal(reauthOnlyRes.code, 'SECURITY_CHALLENGE');
  }
});

test('requestBmPageAccess：双变体 task_id 隔离、ADVERTISE->ANALYZE 软蕴含、actor_id 校验、2FA 熔断与审批状态分流', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  // 1) 未互证 / 未知变体 / 跨变体混用：零网络请求返回 INVALID_INPUT
  {
    let fetches = 0;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async () => { fetches += 1; return Response.json({}); }
    });

    const unverified = await transport({
      operation: 'requestBmPageAccess',
      input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: false, variant: 'PROFILE_PLUS_DELEGATE_PAGE' },
      context: bmCtx,
      contract: contracts.writes.requestBmPageAccess
    });
    assert.equal(unverified.code, 'INVALID_INPUT');

    const unknownVariant = await transport({
      operation: 'requestBmPageAccess',
      input: { bmId: '20001', profileId: '615500001', pageInternalId: '88001', dualIdVerified: true, variant: 'UNKNOWN_VARIANT' },
      context: bmCtx,
      contract: contracts.writes.requestBmPageAccess
    });
    assert.equal(unknownVariant.code, 'INVALID_INPUT');

    const crossVariant = await transport({
      operation: 'requestBmPageAccess',
      input: {
        bmId: '20001',
        profileId: '615500001',
        pageInternalId: '88001',
        dualIdVerified: true,
        variant: 'LEGACY_PAGE',
        permissionKeys: ['PROFILE_PLUS_ADVERTISE']
      },
      context: bmCtx,
      contract: contracts.writes.requestBmPageAccess
    });
    assert.equal(crossVariant.code, 'INVALID_INPUT');
    assert.equal(fetches, 0);
  }

  // 2) PROFILE_PLUS_DELEGATE_PAGE 选择 ADVERTISE 自动补齐 softImplied ANALYZE；LEGACY_PAGE 使用独立 task_id；分流 approved/pending_approval/RESULT_UNKNOWN
  {
    let seenVars = null;
    let nextBody = { data: { business_settings_request_page_access: { is_auto_approved: true } } };
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        assert.equal(u.pathname, '/api/graphql/');
        assert.equal(init.body.get('doc_id'), contracts.writes.requestBmPageAccess.graphql.docId);
        assert.equal(init.body.get('fb_api_req_friendly_name'), 'BizKitSettingsRequestPageAccessMutation');
        assert.equal(init.body.get('__comet_req'), '11');
        assert.equal(init.body.get('__crn'), 'comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute');
        seenVars = JSON.parse(init.body.get('variables'));
        return Response.json(nextBody);
      }
    });

    const impliedRes = await transport({
      operation: 'requestBmPageAccess',
      input: {
        bmId: '20001',
        profileId: '615500001',
        pageInternalId: '88001',
        dualIdVerified: true,
        variant: 'PROFILE_PLUS_DELEGATE_PAGE',
        permissionKeys: ['ADVERTISE']
      },
      context: bmCtx,
      contract: contracts.writes.requestBmPageAccess
    });
    assert.equal(impliedRes.ok, true);
    assert.equal(impliedRes.data.outcome, 'approved');
    assert.equal(seenVars.input.actor_id, '10001');
    assert.equal(seenVars.input.page_id, '88001');
    assert.equal(seenVars.input.requesting_business_id, '20001');
    assert.equal(seenVars.input.should_skip_primary_page_check, true);
    assert.deepEqual(seenVars.input.permitted_task_ids, ['270956550540539', '794616964377599']);

    nextBody = { data: { business_settings_request_page_access: { request_status: 'PENDING_APPROVAL' } } };
    const legacyPending = await transport({
      operation: 'requestBmPageAccess',
      input: {
        bmId: '20001',
        profileId: '615500001',
        pageInternalId: '88001',
        dualIdVerified: true,
        variant: 'LEGACY_PAGE',
        permissionKeys: ['ANALYZE', 'ADVERTISE']
      },
      context: bmCtx,
      contract: contracts.writes.requestBmPageAccess
    });
    assert.equal(legacyPending.ok, true);
    assert.equal(legacyPending.data.outcome, 'pending_approval');
    assert.deepEqual(seenVars.input.permitted_task_ids, ['1664540536918255', '2012064802375865']);

    for (const uncertainBody of [
      { data: { business_settings_request_page_access: null } },
      { data: { business_settings_request_page_access: {} } },
      { data: { business_settings_request_page_access: { is_auto_approved: true, requesting_business_id: '29999' } } }
    ]) {
      nextBody = uncertainBody;
      const unknownRes = await transport({
        operation: 'requestBmPageAccess',
        input: {
          bmId: '20001',
          profileId: '615500001',
          pageInternalId: '88001',
          dualIdVerified: true,
          variant: 'PROFILE_PLUS_DELEGATE_PAGE'
        },
        context: bmCtx,
        contract: contracts.writes.requestBmPageAccess
      });
      assert.equal(unknownRes.ok, false);
      assert.equal(unknownRes.code, 'RESULT_UNKNOWN');
    }

    // 2136001 + description.challenge_type === 'reauth' -> SECURITY_CHALLENGE
    nextBody = {
      data: { business_settings_request_page_access: null },
      errors: [{ code: 2136001, description: { challenge_type: 'reauth', encrypted_context: 'ENC_CANARY_REQ' } }]
    };
    const secRes = await transport({
      operation: 'requestBmPageAccess',
      input: {
        bmId: '20001',
        profileId: '615500001',
        pageInternalId: '88001',
        dualIdVerified: true,
        variant: 'PROFILE_PLUS_DELEGATE_PAGE'
      },
      context: bmCtx,
      contract: contracts.writes.requestBmPageAccess
    });
    assert.equal(secRes.ok, false);
    assert.equal(secRes.code, 'SECURITY_CHALLENGE');
  }
});

test('全路径零裸 throw 与白名单诊断无凭证/业务 ID 泄露验证', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const bmCtx = { mode: 'live', accountId: '1000100010001', bmId: '2000200020002' };

  const dtsgCanary = 'DTSG_SECRET_CANARY_991';
  const lsdCanary = 'LSD_SECRET_CANARY_992';
  const encCanary = 'ENC_CONTEXT_CANARY_993';
  const pageNameCanary = 'SecretCanaryPageName';

  let mode = 'throw';
  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub({
      getCurrentUserId: async () => '1000100010001',
      getDtsgTokens: async () => ({
        ok: true,
        data: { fbDtsg: dtsgCanary, lsd: lsdCanary }
      })
    }),
    fetchImpl: async () => {
      if (mode === 'throw') {
        throw new TypeError(`network failure ${dtsgCanary} ${lsdCanary} ${pageNameCanary}`);
      }
      return Response.json({
        data: { business_settings_request_page_access: null },
        errors: [{
          code: 2136001,
          message: `${pageNameCanary} ${encCanary}`,
          description: { challenge_type: 'reauth', encrypted_context: encCanary }
        }]
      });
    }
  });

  const readCrash = await transport({
    operation: 'resolveBmPage',
    input: { bmId: '2000200020002', profileId: '615500001001' },
    context: bmCtx,
    contract: contracts.reads.resolveBmPage
  });
  assert.equal(readCrash.ok, false);
  assert.equal(readCrash.code, 'READ_FAILED');

  const claimCrash = await transport({
    operation: 'claimBmPage',
    input: { bmId: '2000200020002', profileId: '615500001001', pageInternalId: '88000001001', dualIdVerified: true },
    context: bmCtx,
    contract: contracts.writes.claimBmPage
  });
  assert.equal(claimCrash.ok, false);
  assert.equal(claimCrash.code, 'RESULT_UNKNOWN');

  mode = 'reauth';
  const reqChallenge = await transport({
    operation: 'requestBmPageAccess',
    input: {
      bmId: '2000200020002',
      profileId: '615500001001',
      pageInternalId: '88000001001',
      dualIdVerified: true,
      variant: 'PROFILE_PLUS_DELEGATE_PAGE'
    },
    context: bmCtx,
    contract: contracts.writes.requestBmPageAccess
  });
  assert.equal(reqChallenge.ok, false);
  assert.equal(reqChallenge.code, 'SECURITY_CHALLENGE');

  const serialized = JSON.stringify([
    getDiagnosticEvents(),
    buildSanitizedDiagnosticsSummary({ mode: 'live', channel: 'browser-session' })
  ]);
  for (const canary of [
    dtsgCanary,
    lsdCanary,
    encCanary,
    pageNameCanary,
    '1000100010001',
    '2000200020002',
    '615500001001',
    '88000001001'
  ]) {
    assert.equal(serialized.includes(canary), false, `诊断事件不应包含敏感信息: ${canary}`);
  }
});
