import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { QUEUE_POLICIES, openBatchQueue } from '../extension/batch-queue.mjs';
import {
  BM_SESSION_OPERATIONS,
  ContractTransportAdapter,
  RETIRED_DOC_IDS
} from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { buildMetaNetRules } from '../extension/net-rules.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import {
  buildSanitizedDiagnosticsSummary,
  clearDiagnostics,
  getDiagnosticEvents
} from '../extension/session-diagnostics.mjs';
import {
  B_GRAPH_GRAPHQL_URL,
  createBmSessionTransport,
  extractBmPeoplePreload
} from '../extension/transports/bm-session-transport.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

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
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

class Clock {
  time = 1000;
  timers = new Map();
  nextId = 0;
  now = () => this.time;
  setTimeout = (fn, ms) => { this.timers.set(++this.nextId, { at: this.time + ms, fn }); return this.nextId; };
  clearTimeout = id => this.timers.delete(id);
  async advance(ms) {
    const end = this.time + ms;
    while (true) {
      const first = [...this.timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!first || first[1].at > end) break;
      this.time = first[1].at;
      this.timers.delete(first[0]);
      first[1].fn();
      await settle();
    }
    this.time = end;
  }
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

test('RETIRED_DOC_IDS 拦截退役 doc_id，session-contracts.json 启用已验活 BM 契约且未验活写操作 fail-closed', async () => {
  assert.equal(RETIRED_DOC_IDS.has('24040566188906095'), true);
  assert.equal(RETIRED_DOC_IDS.has('26929347616691112'), true);
  assert.equal(RETIRED_DOC_IDS.has('7549643858456643'), true);

  const contracts = await readJSON('config/session-contracts.json');
  assert.equal(contracts.reads.listBusinesses.strategy, 'graph');
  assert.equal(contracts.reads.listBmPeopleAndInvites.strategy, 'graphql');
  assert.equal(contracts.reads.listBmAdAccounts.strategy, 'graph');
  assert.equal(contracts.writes.inviteBmMember.strategy, 'graph');
  assert.equal(contracts.writes.cancelBmInvite.strategy, 'graph');

  const unlockedBmOps = [
    ['readBmInvitation', 'reads'],
    ['acceptBmInvitation', 'writes'],
    ['removeBmMember', 'writes'],
    ['removeBmAdAccount', 'writes']
  ];
  for (const [op, section] of unlockedBmOps) {
    assert.equal(BM_SESSION_OPERATIONS.has(op), true);
    assert.equal(Object.hasOwn(contracts[section], op), true);
  }

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport: async () => assert.fail('unconfigured write must not reach transport')
  });

  assert.equal(adapter.availability('listBusinesses').ok, true);
  assert.equal(adapter.availability('listBmPeopleAndInvites').ok, true);
  assert.equal(adapter.availability('listBmAdAccounts').ok, true);
  assert.equal(adapter.availability('inviteBmMember').ok, true);
  assert.equal(adapter.availability('cancelBmInvite').ok, true);
  for (const [op] of unlockedBmOps) {
    assert.equal(adapter.availability(op).ok, true);
  }

  assert.equal(adapter.availability('removePagePersonalAdmin').ok, true);
  assert.equal(adapter.availability('unknownUnconfiguredOp').code, 'CONTRACT_UNCONFIGURED');
  const execUnconfigured = await adapter.execute(
    'unknownUnconfiguredOp',
    {},
    { mode: 'live', accountId: '10001', bmId: 'PERSONAL' }
  );
  assert.equal(execUnconfigured.code, 'CONTRACT_UNCONFIGURED');

  // 合成契约中若误用退役 doc_id 必须被拦截
  for (const retiredId of ['26929347616691112', '7549643858456643']) {
    const retiredAdapter = new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: {} },
      writes: {
        version: 1,
        operations: {
          removeBmMember: {
            channel: 'browser-session',
            operation: 'removeBmMember',
            apiVersion: 'v16.0',
            method: 'POST',
            strategy: 'graphql',
            path: [],
            graphql: { friendlyName: 'SyntheticMutation', docId: retiredId }
          }
        }
      },
      transport: async () => assert.fail('retired docId must be blocked')
    });
    assert.equal(retiredAdapter.availability('removeBmMember').code, 'CONTRACT_UNCONFIGURED');
  }
});

test('manifest.json 包含 b-graph 与 graph 权限且 net-rules.mjs 注册 5 条 DNR 规则', async () => {
  const manifest = await readJSON('manifest.json');
  assert.equal(manifest.host_permissions.includes('https://b-graph.facebook.com/*'), true);
  assert.equal(manifest.host_permissions.includes('https://graph.facebook.com/*'), true);
  const rules = buildMetaNetRules('ext-id-123');
  assert.equal(rules.length, 5);
});

test('createBmSessionTransport：3 项只读契约（分页、bmIds 过滤、DSH-2 SSR preload、has_next_page fail-closed、owned/client 区分）', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const accountCtx = { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' };
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  // 1) listBusinesses：多页分页 + bmIds 过滤 + 令牌回退 + 异常分页 fail-closed
  {
    let page = 0;
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub({
        getWebSession: async () => ({ ok: false, code: 'AUTH_MISSING', message: 'no eaai' })
      }),
      fetchImpl: async url => {
        const u = new URL(String(url));
        if (u.pathname === '/v16.0/me/businesses') {
          page += 1;
          if (page === 1) {
            return Response.json({
              data: [{ id: '20001', name: 'BM1' }],
              paging: { next: 'https://adsmanager-graph.facebook.com/v16.0/me/businesses?after=c1', cursors: { after: 'c1' } }
            });
          }
          return Response.json({
            data: [{ id: '20002', name: 'BM2' }],
            paging: { cursors: { after: 'c1' } }
          });
        }
        return Response.json({});
      }
    });
    const res = await transport({
      operation: 'listBusinesses',
      input: { bmIds: ['20002'] },
      context: accountCtx,
      contract: contracts.reads.listBusinesses
    });
    assert.equal(res.ok, true);
    assert.equal(res.data.complete, true);
    assert.equal(res.data.totalBeforeFilter, 2);
    assert.deepEqual(res.data.items.map(x => x.id), ['20002']);

    const badPagingTransport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async () => Response.json({ data: [{ id: '20001' }], page_info: { has_next_page: 'invalid' } })
    });
    const badRes = await badPagingTransport({
      operation: 'listBusinesses',
      input: {},
      context: accountCtx,
      contract: contracts.reads.listBusinesses
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.code, 'READ_FAILED');
  }

  // 2) listBmPeopleAndInvites：DSH-2 SSR preload 解析、成员/邀请区分、业务级 task_id、has_next_page: true fail-closed
  {
    const buildHtml = pageInfo => {
      const payload = {
        require: [
          [
            'RelayPrefetchedStreamCache',
            'next',
            [],
            [
              {
                __bbox: {
                  require: [
                    [
                      'RelayPrefetchedStreamCache',
                      'next',
                      [],
                      {
                        __bbox: {
                          result: {
                            data: {
                              business: {
                                id: '20001',
                                business_users_and_invitations: {
                                  edges: [
                                    {
                                      node: {
                                        __typename: 'BusinessUser',
                                        id: '901',
                                        businessUserID: '10001',
                                        name: 'Admin User',
                                        nameColumn: {},
                                        roleColumn: {
                                          permitted_business_account_tasks: [
                                            { task_id: '926381894526285' },
                                            { task_id: 'PROFILE_PLUS_MANAGE' }
                                          ],
                                          permitted_business_account_tasks_summary: '完全访问权限'
                                        },
                                        statusColumn: {
                                          can_viewer_remove_result: false,
                                          is_last_mv4b_key_admin: true
                                        },
                                        actionsColumn: {
                                          email: 'admin@example.com'
                                        },
                                        cursor: 'cur_1'
                                      }
                                    },
                                    {
                                      node: {
                                        __typename: 'BusinessRoleRequest',
                                        id: '902',
                                        businessUserID: '',
                                        name: '',
                                        nameColumn: {
                                          invited_email: 'invitee@example.com'
                                        },
                                        roleColumn: {
                                          role_request_status: 'PENDING',
                                          permitted_business_account_tasks: [{ task_id: '388517145453246' }],
                                          permitted_business_account_tasks_summary: '基本权限'
                                        },
                                        statusColumn: {
                                          can_viewer_remove_result: true,
                                          is_last_mv4b_key_admin: false
                                        },
                                        actionsColumn: {
                                          is_invitation_cancellable: true
                                        },
                                        cursor: 'cur_2'
                                      }
                                    }
                                  ],
                                  page_info: pageInfo
                                }
                              }
                            }
                          }
                        }
                      }
                    ]
                  ]
                }
              }
            ]
          ]
        ]
      };
      return `<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`;
    };

    assert.ok(extractBmPeoplePreload(buildHtml({ has_next_page: false, end_cursor: null })));

    let modeCase = 'complete';
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async url => {
        const u = new URL(String(url));
        assert.equal(u.pathname, '/latest/settings/business_users');
        assert.equal(u.searchParams.get('business_id'), '20001');
        if (modeCase === 'complete') {
          return new Response(buildHtml({ has_next_page: false, end_cursor: null }), {
            status: 200,
            headers: { 'Content-Type': 'text/html' }
          });
        }
        if (modeCase === 'has_next') {
          return new Response(buildHtml({ has_next_page: true, end_cursor: 'cur_next' }), { status: 200 });
        }
        return new Response(buildHtml(undefined), { status: 200 });
      }
    });

    const ssrPeopleContract = { ...contracts.reads.listBmPeopleAndInvites, strategy: 'ssr-preload' };
    delete ssrPeopleContract.graphql;

    const okRes = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract: ssrPeopleContract
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.data.complete, true);
    assert.equal(okRes.data.items.length, 2);
    assert.equal(okRes.data.items[0].kind, 'member');
    assert.deepEqual(okRes.data.items[0].permittedBusinessAccountTasks, ['926381894526285']);
    assert.equal(okRes.data.items[0].isLastMv4bKeyAdmin, true);
    assert.equal(okRes.data.items[0].canViewerRemoveResult, false);
    assert.equal(okRes.data.items[1].kind, 'invite');
    assert.equal(okRes.data.items[1].email, 'invitee@example.com');
    assert.equal(okRes.data.items[1].roleRequestStatus, 'PENDING');
    assert.equal(okRes.data.items[1].isInvitationCancellable, true);

    modeCase = 'has_next';
    const nextRes = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract: { ...ssrPeopleContract, graphqlQueries: undefined }
    });
    assert.equal(nextRes.ok, true);
    assert.equal(nextRes.data.complete, false);

    modeCase = 'missing_page_info';
    const missingRes = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract: ssrPeopleContract
    });
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.data.complete, false);
  }

  // 3) listBmAdAccounts：owned vs client 显式区分 + 多页续页 + 异常分页 fail-closed
  {
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/v16.0/20001') {
          return Response.json({
            owned_ad_accounts: {
              data: [{ account_id: '40001', name: 'Owned-1', account_status: 1 }],
              paging: { cursors: {} }
            },
            client_ad_accounts: {
              data: [{ account_id: '40002', name: 'Client-1', account_status: 1 }],
              paging: {
                next: 'https://adsmanager-graph.facebook.com/v16.0/20001/client_ad_accounts?after=cur_c',
                cursors: { after: 'cur_c' }
              }
            }
          });
        }
        if (u.pathname === '/v16.0/20001/client_ad_accounts') {
          assert.equal(init.body.get('after'), 'cur_c');
          return Response.json({
            data: [{ account_id: '40003', name: 'Client-2', account_status: 2 }],
            paging: { cursors: {} }
          });
        }
        return Response.json({});
      }
    });
    const res = await transport({
      operation: 'listBmAdAccounts',
      input: { bmId: '20001' },
      context: bmCtx,
      contract: contracts.reads.listBmAdAccounts
    });
    assert.equal(res.ok, true);
    assert.equal(res.data.complete, true);
    assert.deepEqual(res.data.owned.map(x => [x.adAccountId, x.ownership]), [['40001', 'owned']]);
    assert.deepEqual(res.data.client.map(x => [x.adAccountId, x.ownership]), [['40002', 'client'], ['40003', 'client']]);
    assert.equal(res.data.items.length, 3);
  }
});

test('createBmSessionTransport：合成契约写处理器、无裸 throw、2136001 映射 SECURITY_CHALLENGE 与脱敏零泄露', async () => {
  const accountCtx = { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' };
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  const inviteCanary = 'SYNTH_INVITE_TOKEN_CANARY';
  const emailCanary = 'secret_invitee@example.com';

  const syntheticContracts = {
    readBmInvitation: {
      channel: 'browser-session',
      operation: 'readBmInvitation',
      apiVersion: 'v16.0',
      method: 'GET',
      strategy: 'local',
      path: ['invitation']
    },
    acceptBmInvitation: {
      channel: 'browser-session',
      operation: 'acceptBmInvitation',
      apiVersion: 'v16.0',
      method: 'POST',
      strategy: 'b-graph',
      token: 'EAAI',
      path: ['graphql'],
      graphql: { friendlyName: 'BizAppAcceptInvitationMutation', docId: '999999999' }
    },
    inviteBmMember: {
      channel: 'browser-session',
      operation: 'inviteBmMember',
      apiVersion: 'v16.0',
      method: 'POST',
      strategy: 'graph',
      token: 'EAAI',
      path: ['{bmId}', 'business_users']
    },
    removeBmMember: {
      channel: 'browser-session',
      operation: 'removeBmMember',
      apiVersion: 'v16.0',
      method: 'POST',
      strategy: 'graphql',
      path: [],
      graphql: { friendlyName: 'SyntheticRemoveMemberMutation', docId: '999999998' },
      constants: {
        surfaceParams: {
          entry_point: 'BIZWEB_SETTINGS_PEOPLE_TAB',
          flow_source: 'BIZ_WEB',
          tab: 'BUSINESS_USERS'
        }
      }
    },
    cancelBmInvite: {
      channel: 'browser-session',
      operation: 'cancelBmInvite',
      apiVersion: 'v16.0',
      method: 'POST',
      strategy: 'graphql',
      path: [],
      graphql: { friendlyName: 'SyntheticCancelInviteMutation', docId: '999999997' }
    },
    removeBmAdAccount: {
      channel: 'browser-session',
      operation: 'removeBmAdAccount',
      apiVersion: 'v16.0',
      method: 'POST',
      strategy: 'graph',
      token: 'EAAI',
      path: ['{bmId}', 'ad_accounts']
    }
  };

  let invitationViewer = '10001';
  let acceptMode = 'accepted';
  let forceThrow = false;
  let force2136001 = false;
  const capturedCalls = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      capturedCalls.push({ url: u, init });
      if (forceThrow) throw new TypeError('network connection dropped');
      if (force2136001) {
        return Response.json({ error: { code: 2136001, challenge_type: 'reauth', message: emailCanary } });
      }
      if (u.pathname === '/invitation/') {
        return Response.json({
          invited_user_id: invitationViewer,
          business: { id: '20002', name: 'TargetBM' },
          status: 'PENDING'
        });
      }
      if (u.href === B_GRAPH_GRAPHQL_URL) {
        assert.equal(u.searchParams.has('access_token'), false);
        assert.equal(init.body.get('access_token'), 'EAAI_TEST');
        const vars = JSON.parse(init.body.get('variables'));
        assert.equal(vars.input.token, inviteCanary);
        assert.equal(vars.input.chosen_account_type, 'PERSONAL');
        assert.equal(vars.input.invite_join_id, 'ij_1');
        assert.equal(vars.input.biz_login_source, 'biz_invite');
        assert.equal(vars.input.join_id, 'j_1');
        if (acceptMode === 'already_member') {
          return Response.json({ data: { bizapp_accept_invitation: { already_member: true, business: { id: '20002' } } } });
        }
        return Response.json({ data: { bizapp_accept_invitation: { success: true, business: { id: '20002' } } } });
      }
      if (u.pathname === '/v16.0/20001/business_users') {
        assert.equal(init.body.get('email'), emailCanary);
        assert.equal(init.body.get('role'), 'EMPLOYEE');
        assert.equal(init.body.get('access_token'), 'EAAI_TEST');
        return Response.json({ id: '80001' });
      }
      if (u.pathname === '/api/graphql/') {
        if (init.body.get('fb_api_req_friendly_name') === 'SyntheticCancelInviteMutation') {
          const vars = JSON.parse(init.body.get('variables'));
          assert.deepEqual(vars, { businessRoleRequestID: '90003' });
          return Response.json({
            data: { business_settings_remove_pending_user: { removed_business_role_request_id: '90003' } }
          });
        }
        if (init.body.get('fb_api_req_friendly_name') === 'SyntheticRemoveMemberMutation') {
          const vars = JSON.parse(init.body.get('variables'));
          assert.equal(vars.businessID, '20001');
          assert.equal(vars.businessUserID, '90002');
          return Response.json({
            data: { business_settings_remove_business_user: { removed_business_user_id: '90002' } }
          });
        }
        return Response.json({ data: { success: true } });
      }
      if (u.pathname === '/v16.0/20001/ad_accounts') {
        assert.equal(init.body.get('method'), 'delete');
        assert.equal(init.body.get('adaccount_id'), 'act_40002');
        return Response.json({ success: true });
      }
      return Response.json({});
    }
  });

  // readBmInvitation: 身份匹配通过 & 不匹配拦截
  const readOk = await transport({
    operation: 'readBmInvitation',
    input: {
      token: inviteCanary,
      chosen_account_type: 'PERSONAL',
      invite_join_id: 'ij_1',
      biz_login_source: 'biz_invite',
      join_id: 'j_1'
    },
    context: accountCtx,
    contract: syntheticContracts.readBmInvitation
  });
  assert.equal(readOk.ok, true);
  assert.equal(readOk.data.identityMatched, true);

  invitationViewer = '99999';
  const readMismatch = await transport({
    operation: 'readBmInvitation',
    input: { token: inviteCanary },
    context: accountCtx,
    contract: syntheticContracts.readBmInvitation
  });
  assert.equal(readMismatch.ok, false);
  assert.equal(readMismatch.code, 'IDENTITY_MISMATCH');

  // acceptBmInvitation: b-graph + token 在 body + 5 项参数透传 + bizapp_accept_invitation 判成功
  const acceptRes = await transport({
    operation: 'acceptBmInvitation',
    input: {
      token: inviteCanary,
      chosen_account_type: 'PERSONAL',
      invite_join_id: 'ij_1',
      biz_login_source: 'biz_invite',
      join_id: 'j_1'
    },
    context: accountCtx,
    contract: syntheticContracts.acceptBmInvitation
  });
  assert.equal(acceptRes.ok, true);
  assert.equal(acceptRes.data.outcome, 'accepted');

  acceptMode = 'already_member';
  const alreadyRes = await transport({
    operation: 'acceptBmInvitation',
    input: {
      token: inviteCanary,
      chosen_account_type: 'PERSONAL',
      invite_join_id: 'ij_1',
      biz_login_source: 'biz_invite',
      join_id: 'j_1'
    },
    context: accountCtx,
    contract: syntheticContracts.acceptBmInvitation
  });
  assert.equal(alreadyRes.ok, true);
  assert.equal(alreadyRes.data.outcome, 'already_member');

  // inviteBmMember / removeBmMember / cancelBmInvite / removeBmAdAccount
  const inviteRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: emailCanary },
    context: bmCtx,
    contract: syntheticContracts.inviteBmMember
  });
  assert.equal(inviteRes.ok, true);
  assert.equal(inviteRes.data.role, 'EMPLOYEE');

  const selfBlock = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '10001' },
    context: bmCtx,
    contract: syntheticContracts.removeBmMember
  });
  assert.equal(selfBlock.ok, false);
  assert.equal(selfBlock.code, 'SELF_REMOVAL_BLOCKED');

  const removeMemberOk = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '90002' },
    context: bmCtx,
    contract: syntheticContracts.removeBmMember
  });
  assert.equal(removeMemberOk.ok, true);

  const cancelOk = await transport({
    operation: 'cancelBmInvite',
    input: { bmId: '20001', inviteId: '90003' },
    context: bmCtx,
    contract: syntheticContracts.cancelBmInvite
  });
  assert.equal(cancelOk.ok, true);

  const ownedBlock = await transport({
    operation: 'removeBmAdAccount',
    input: { bmId: '20001', adAccountId: '40001', ownership: 'owned' },
    context: bmCtx,
    contract: syntheticContracts.removeBmAdAccount
  });
  assert.equal(ownedBlock.ok, false);
  assert.equal(ownedBlock.code, 'OWNED_ASSET_PROTECTED');

  const removeAdOk = await transport({
    operation: 'removeBmAdAccount',
    input: { bmId: '20001', adAccountId: '40002', ownership: 'client' },
    context: bmCtx,
    contract: syntheticContracts.removeBmAdAccount
  });
  assert.equal(removeAdOk.ok, true);

  // 无裸 throw：fetch 异常时 POST -> RESULT_UNKNOWN
  forceThrow = true;
  const crashRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: emailCanary },
    context: bmCtx,
    contract: syntheticContracts.inviteBmMember
  });
  assert.equal(crashRes.ok, false);
  assert.equal(crashRes.code, 'RESULT_UNKNOWN');
  forceThrow = false;

  // 2136001 熔断映射 SECURITY_CHALLENGE，且脱敏诊断零泄露
  force2136001 = true;
  const secRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: emailCanary },
    context: bmCtx,
    contract: syntheticContracts.inviteBmMember
  });
  assert.equal(secRes.ok, false);
  assert.equal(secRes.code, 'SECURITY_CHALLENGE');

  const diagText = JSON.stringify([getDiagnosticEvents(), buildSanitizedDiagnosticsSummary({ mode: 'live' })]);
  assert.equal(diagText.includes(inviteCanary), false);
  assert.equal(diagText.includes(emailCanary), false);
  assert.equal(diagText.includes('EAAI_TEST'), false);
});

test('environment.mjs 路由组合保持 V1 通道隔离与 CONFIG_UNAVAILABLE fail-closed 语义', async () => {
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
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Test' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  const session = new WorkbenchSession(env.adapterFor);
  const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(auth.ok, true);

  const accountAdapter = session.adapterForAccount();
  const accountCtx = session.contextForAccount();
  assert.equal(accountCtx.bmId, 'ACCOUNT');

  const bizRes = await accountAdapter.execute('listBusinesses', {}, accountCtx);
  assert.equal(bizRes.ok, true);
  assert.deepEqual(bizRes.data.items.map(x => x.id), ['20001']);

  // 已解锁 removeBmMember / removePagePersonalAdmin 契约可用，未知操作仍返回 CONTRACT_UNCONFIGURED
  assert.equal(session.adapterForBm('20001').availability('removeBmMember').ok, true);
  assert.equal(session.adapterForPersonal().availability('removePagePersonalAdmin').ok, true);
  const unconfigured = await session.adapterForPersonal().execute(
    'unknownUnconfiguredOp',
    {},
    session.contextForPersonal()
  );
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.code, 'CONTRACT_UNCONFIGURED');

  // 真实契约下 inviteBmMember 已解锁 10 项 ADMIN task_id；剥离 ADMIN 的自定义契约仍零请求 fail-closed 返回 CONTRACT_UNCONFIGURED
  const liveInviteContract = session.adapterForBm('20001').availability('inviteBmMember');
  assert.equal(liveInviteContract.ok, true);
  assert.equal(liveInviteContract.data.constants.roleTaskIds.ADMIN.length, 10);

  const { storageArea: strippedStorageArea } = makeStorage();
  const strippedEnv = await createEnvironment({
    readJSON: async file => {
      const data = await readJSON(file);
      if (file.endsWith('session-contracts.json')) {
        const cloned = structuredClone(data);
        delete cloned.writes.inviteBmMember.constants.roleTaskIds.ADMIN;
        return cloned;
      }
      return data;
    },
    storageArea: strippedStorageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Test' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });
  const strippedSession = new WorkbenchSession(strippedEnv.adapterFor);
  const strippedAuth = await strippedSession.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(strippedAuth.ok, true);
  const adminUnconfigured = await strippedSession.adapterForBm('20001').execute(
    'inviteBmMember',
    { bmId: '20001', email: 'a@example.com', role: 'ADMIN' },
    strippedSession.contextForBm('20001')
  );
  assert.equal(adminUnconfigured.ok, false);
  assert.equal(adminUnconfigured.code, 'CONTRACT_UNCONFIGURED');

  // storage 不可读必须 fail-closed 返回 CONFIG_UNAVAILABLE
  const failEnv = await createEnvironment({
    readJSON,
    storageArea: { get: async () => { throw new Error('storage error'); } },
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async () => assert.fail('must not fetch on storage failure')
  });
  const failSession = new WorkbenchSession(failEnv.adapterFor);
  const failAuth = await failSession.verify({ mode: 'live' });
  assert.equal(failAuth.ok, false);
  assert.equal(failAuth.code, 'CONFIG_UNAVAILABLE');
});

test('V2 batch-queue 分级限流（5–12s、<=15 / <=100）、ACCOUNT 作用域隔离与 ops-drawer V2 渲染', async () => {
  assert.deepEqual(QUEUE_POLICIES.bm_invite.delayRange, [5000, 12000]);
  assert.equal(QUEUE_POLICIES.bm_invite.maxItems, 15);
  assert.deepEqual(QUEUE_POLICIES.bm_connect.delayRange, [2000, 5000]);
  assert.equal(QUEUE_POLICIES.bm_connect.maxItems, 100);

  const storage = makeMemoryLocalStorage();
  const clock = new Clock();
  const sentTimes = [];

  // 1) bm_invite: 5000-12000ms 分级间隔 & maxItems=15 上限
  const inviteQueue = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: '20001', bmName: 'BM1' },
    kind: 'bm_invite',
    storage,
    locks: null,
    clock,
    random: () => 1,
    submit: async item => {
      sentTimes.push([item.itemKey, clock.now()]);
      return { kind: 'success', reason: '已邀请，待接受' };
    },
    check: async () => ({ kind: 'success' })
  });
  await inviteQueue.ready;

  const tooMany = Array.from({ length: 16 }, (_, idx) => ({ itemKey: `user${idx}@example.com` }));
  assert.throws(() => inviteQueue.start(tooMany), /最多仅支持 15 项/);

  inviteQueue.start([
    { itemKey: 'a@example.com', title: '邀请 a@example.com（基本权限）' },
    { itemKey: 'b@example.com', title: '邀请 b@example.com（基本权限）' }
  ]);
  await settle();
  await clock.advance(11999);
  assert.equal(sentTimes.length, 1);
  await clock.advance(1);
  assert.equal(sentTimes.length, 2);
  assert.deepEqual(sentTimes, [['a@example.com', 1000], ['b@example.com', 13000]]);

  // 2) bm_connect: ACCOUNT 作用域、maxItems=100、itemKey 去重与防重
  const connectQueue = openBatchQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: 'ACCOUNT' },
    kind: 'bm_connect',
    storage,
    locks: null,
    clock,
    random: () => 0,
    submit: async () => ({ kind: 'unknown', reason: '结果待核验' }),
    check: async () => ({ kind: 'success', reason: '已加入' })
  });
  await connectQueue.ready;

  const over100 = Array.from({ length: 101 }, (_, idx) => ({ itemKey: `tok_${idx}` }));
  assert.throws(() => connectQueue.start(over100), /最多仅支持 100 项/);

  connectQueue.start([{ itemKey: 'tok_1', itemLabel: '邀请链接 #1' }]);
  await settle();
  assert.match(connectQueue.pendingReasonByKey('tok_1'), /待核验/);
  assert.throws(() => connectQueue.start([{ itemKey: 'tok_1' }]), /待核验/);

  // 3) opsQueue aggregator 正确汇聚 V2 行标题与 ACCOUNT 作用域
  const aggregator = createOpsQueueAggregator();
  aggregator.setScope({ mode: 'fixture', accountId: '10001' });

  aggregator.registerQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: 'ACCOUNT' },
    kind: 'bm_connect',
    queue: connectQueue
  });
  aggregator.registerQueue({
    context: { mode: 'fixture', accountId: '10001', bmId: '20001', bmName: 'BM1' },
    kind: 'bm_invite',
    queue: inviteQueue
  });

  const snap = aggregator.snapshot();
  assert.equal(snap.entries.length, 2);
  const connectEntry = snap.entries.find(e => e.kind === 'bm_connect');
  const inviteEntry = snap.entries.find(e => e.kind === 'bm_invite');
  assert.equal(connectEntry.bmId, 'ACCOUNT');
  assert.equal(connectEntry.batch.items[0].itemLabel, '邀请链接 #1');
  assert.equal(inviteEntry.bmId, '20001');
  assert.equal(inviteEntry.batch.items[0].title, '邀请 a@example.com（基本权限）');

  inviteQueue.close();
  connectQueue.close();
});

test('TaskQueuePanel UI 兼容渲染 V2 接入 BM 任务与账号级作用域标签且不含 undefined', async t => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(async () => {
    Object.defineProperty(app.document, 'hidden', { configurable: true, value: true });
    app.document.dispatchEvent(new app.window.Event('visibilitychange'));
    await new Promise(r => setTimeout(r, 20));
    await app.cleanup();
  });

  app.click('#nav-bm');
  await app.waitFor(() => Boolean(app.byId('bm-action-connect')), { label: 'bm view ready' });
  app.click('#bm-action-connect');
  await app.waitFor(() => Boolean(app.byId('bm-connect-links')), { label: 'connect flow ready' });

  const rawToken = 'bm_inv_valid_01';
  app.input('#bm-connect-links', `https://business.facebook.com/invitation/?token=${rawToken}`);
  app.click('#bm-connect-review');
  await app.waitFor(() => Boolean(app.byId('bm-connect-confirm')), { label: 'connect review ready' });
  app.click('#bm-connect-confirm');
  await app.waitFor(
    () => Boolean(app.$('#right-inspector-pane [data-inline-execution="true"]')),
    { label: 'inline execution shown' }
  );

  // 打开任务队列面板，验证 V2 类型标签与脱敏展示
  app.click('#nav-task-queue');
  await app.waitFor(
    () => app.byId('right-inspector-pane')?.getAttribute('data-inspector-mode') === 'queue',
    { label: 'queue inspector open' }
  );
  const queueText = app.text('#right-inspector-pane');
  assert.equal(queueText.includes('undefined'), false);
  assert.equal(queueText.includes(rawToken), false);
  assert.match(queueText, /接入 BM/);
});

test('WorkbenchSession.contextForAccount 与 adapterForAccount 具备独立暂停门禁且兼容 V1', async () => {
  const storage = makeMemoryLocalStorage();
  let mode = 'fixture';
  let accountId = '10001';
  let reply = null;

  const session = new WorkbenchSession(() => ({
    availability: () => ({ ok: true }),
    execute: async operation => {
      if (operation === 'verifyIdentity') {
        return {
          ok: true,
          data: {
            accountId,
            accountName: 'Test',
            bmId: '20001',
            bmName: 'BM1',
            role: 'A',
            businesses: [{ id: '20001', name: 'BM1' }]
          }
        };
      }
      return reply ?? { ok: true, data: {} };
    }
  }), { storage });

  assert.equal(session.contextForAccount(), null);
  assert.equal(session.adapterForAccount().availability('listBusinesses').code, 'IDENTITY_UNVERIFIED');

  await session.verify({ mode });
  const accCtx = session.contextForAccount();
  const accAdapter = session.adapterForAccount();
  assert.equal(accCtx.bmId, 'ACCOUNT');
  assert.equal(accAdapter.availability('listBusinesses').ok, true);

  // ACCOUNT 作用域限流暂停，不影响 BM 作用域 adapterForBm('20001')
  reply = { ok: false, code: 'RATE_LIMITED', message: '限流', retryAt: Date.now() + 60000 };
  const accFail = await accAdapter.execute('listBusinesses', {}, accCtx);
  assert.equal(accFail.code, 'RATE_LIMITED');
  assert.equal(accAdapter.availability('listBusinesses').code, 'RATE_LIMITED');
  assert.equal(session.adapterForBm('20001').availability('listPixels').ok, true);

  // 切换账号后旧 accountAdapter 立即失效
  accountId = '10002';
  await session.verify({ mode });
  assert.equal(accAdapter.availability('listBusinesses').code, 'IDENTITY_UNVERIFIED');
  assert.equal(session.contextForAccount().accountId, '10002');
});
