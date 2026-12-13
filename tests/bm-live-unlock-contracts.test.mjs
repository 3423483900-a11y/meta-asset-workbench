import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import {
  BM_SESSION_OPERATIONS,
  ContractTransportAdapter,
  RETIRED_DOC_IDS
} from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import {
  classifyBmInviteTarget,
  classifyBmRemovablePerson,
  createBmWorkbench,
  inferBmMemberRole
} from '../extension/features/bm-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import {
  buildSanitizedDiagnosticsSummary,
  clearDiagnostics,
  getDiagnosticEvents
} from '../extension/session-diagnostics.mjs';
import {
  createBmSessionTransport,
  extractInvitationSsrContext,
  splitInvitationFullName
} from '../extension/transports/bm-session-transport.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));
const EXPECTED_ADMIN_TASK_IDS = [
  '926381894526285',
  '603931664885191',
  '1327662214465567',
  '862159105082613',
  '6161001899617846786',
  '1633404653754086',
  '967306614466178',
  '2848818871965443',
  '245181923290198',
  '388517145453246'
];

test.beforeEach(() => {
  clearDiagnostics();
});

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

function makeStorageArea(initial = {}) {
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
        lsd: 'LSD_SYNTH_TEST'
      }
    }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_SYNTH_TEST' }),
    getEaagToken: async () => ({ ok: true, data: 'EAAG_SYNTH_TEST' }),
    getDtsgTokens: async () => ({
      ok: true,
      data: {
        fbDtsg: 'DTSG_SYNTH_TEST',
        lsd: 'LSD_SYNTH_TEST'
      }
    }),
    invalidate: () => {},
    ...overrides
  };
}

function buildSsrPeopleHtml(bmId, edges, pageInfo) {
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
                            id: bmId,
                            business_users_and_invitations: {
                              edges,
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
}

test('1. 契约双向同步、validBmInviteConstants 边界校验与自定义契约缺 ADMIN 零请求 fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');

  assert.equal(BM_SESSION_OPERATIONS.has('inviteBmMember'), true);
  assert.equal(BM_SESSION_OPERATIONS.has('cancelBmInvite'), true);

  assert.equal(contracts.reads.listBmPeopleAndInvites.strategy, 'graphql');
  assert.deepEqual(contracts.reads.listBmPeopleAndInvites.path, ['latest', 'settings', 'business_users']);
  assert.equal(
    contracts.reads.listBmPeopleAndInvites.graphql.friendlyName,
    'BizKitSettingsPeopleTableListPaginationQuery'
  );
  assert.equal(contracts.reads.listBmPeopleAndInvites.graphql.docId, '28178642815148308');
  assert.equal(
    contracts.reads.listBmPeopleAndInvites.graphqlQueries.pagination.friendlyName,
    'BizKitSettingsPeopleTableListPaginationQuery'
  );
  assert.equal(contracts.reads.listBmPeopleAndInvites.graphqlQueries.pagination.docId, '28178642815148308');

  assert.equal(contracts.writes.cancelBmInvite.strategy, 'graph');
  assert.equal(contracts.writes.cancelBmInvite.apiVersion, 'v19.0');
  assert.equal(contracts.writes.cancelBmInvite.token, 'EAAB');
  assert.deepEqual(contracts.writes.cancelBmInvite.path, ['{pendingInviteId}']);

  const invContract = contracts.writes.inviteBmMember;
  assert.equal(invContract.strategy, 'graph');
  assert.equal(invContract.apiVersion, 'v25.0');
  assert.equal(invContract.token, 'EAAI');
  assert.deepEqual(invContract.path, ['{bmId}', 'business_users']);
  assert.deepEqual(invContract.constants.graphRoles, ['EMPLOYEE']);
  assert.equal(invContract.graphql.friendlyName, 'BizKitSettingsInvitePeopleModalMutation');
  assert.equal(invContract.graphql.docId, '39532083969769717');
  assert.equal(invContract.constants.inviteOriginSurface, 'MBS_INVITE_USER_FLOW');
  assert.deepEqual(invContract.constants.roleTaskIds, {
    EMPLOYEE: ['926381894526285'],
    ADMIN: EXPECTED_ADMIN_TASK_IDS
  });
  assert.equal(invContract.constants.roleTaskIds.ADMIN.length, 10);
  assert.equal(invContract.constants.roleTaskIds.ADMIN.includes('6161001899617846786'), true);

  const checkAvail = (reads, writes, op) =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: reads },
      writes: { version: 1, operations: writes },
      transport: async () => ({ ok: true })
    }).availability(op);

  assert.equal(checkAvail({}, { inviteBmMember: invContract }, 'inviteBmMember').ok, true);

  // listBmPeopleAndInvites 缺失 pagination 或 graphql 必须拦截，同时保留 ssr-preload 兼容
  const missingPagination = structuredClone(contracts.reads.listBmPeopleAndInvites);
  delete missingPagination.graphqlQueries;
  assert.equal(checkAvail({ listBmPeopleAndInvites: missingPagination }, {}, 'listBmPeopleAndInvites').code, 'CONTRACT_UNCONFIGURED');

  const missingGraphql = structuredClone(contracts.reads.listBmPeopleAndInvites);
  delete missingGraphql.graphql;
  assert.equal(checkAvail({ listBmPeopleAndInvites: missingGraphql }, {}, 'listBmPeopleAndInvites').code, 'CONTRACT_UNCONFIGURED');

  const ssrCompat = structuredClone(contracts.reads.listBmPeopleAndInvites);
  ssrCompat.strategy = 'ssr-preload';
  delete ssrCompat.graphql;
  assert.equal(checkAvail({ listBmPeopleAndInvites: ssrCompat }, {}, 'listBmPeopleAndInvites').ok, true);

  // cancelBmInvite 非法 graph path 或 graphql 退役/非法 docId 均必须拦截
  const badGraphCancel = { ...structuredClone(contracts.writes.cancelBmInvite), path: ['wrong'] };
  assert.equal(checkAvail({}, { cancelBmInvite: badGraphCancel }, 'cancelBmInvite').code, 'CONTRACT_UNCONFIGURED');
  for (const badDocId of ['abc', ...RETIRED_DOC_IDS]) {
    const badCancel = {
      ...structuredClone(contracts.writes.cancelBmInvite),
      strategy: 'graphql',
      path: [],
      graphql: { friendlyName: 'BizKitSettingsRemovePendingUserMutation', docId: badDocId }
    };
    assert.equal(checkAvail({}, { cancelBmInvite: badCancel }, 'cancelBmInvite').code, 'CONTRACT_UNCONFIGURED');
  }

  // inviteBmMember graphql constants 各种畸形配置均必须 fail-closed
  const invalidConstantsCases = [
    undefined,
    { inviteOriginSurface: '  ', roleTaskIds: { EMPLOYEE: ['926381894526285'] } },
    { inviteOriginSurface: 'MBS_INVITE_USER_FLOW', roleTaskIds: {} },
    { inviteOriginSurface: 'MBS_INVITE_USER_FLOW', roleTaskIds: { EMPLOYEE: [] } },
    { inviteOriginSurface: 'MBS_INVITE_USER_FLOW', roleTaskIds: { EMPLOYEE: ['not_numeric'] } },
    { inviteOriginSurface: 'MBS_INVITE_USER_FLOW', roleTaskIds: { EMPLOYEE: ['926381894526285'], ADMIN: [] } },
    { inviteOriginSurface: 'MBS_INVITE_USER_FLOW', roleTaskIds: { EMPLOYEE: ['926381894526285'], ADMIN: ['abc'] } },
    { inviteOriginSurface: 'MBS_INVITE_USER_FLOW', roleTaskIds: { EMPLOYEE: ['926381894526285'], OTHER: ['123'] } }
  ];
  for (const constants of invalidConstantsCases) {
    const badInvite = { ...structuredClone(invContract), strategy: 'graphql', path: [] };
    if (constants === undefined) delete badInvite.constants;
    else badInvite.constants = constants;
    assert.equal(checkAvail({}, { inviteBmMember: badInvite }, 'inviteBmMember').code, 'CONTRACT_UNCONFIGURED');
  }

  // 自定义契约剥离 ADMIN 后传 role: 'ADMIN' 时，必须零网络请求（甚至不触发 getDtsgTokens/fetch）并返回 CONTRACT_UNCONFIGURED
  const contractWithoutAdmin = structuredClone(invContract);
  delete contractWithoutAdmin.constants.roleTaskIds.ADMIN;
  let fetchCount = 0;
  let dtsgCount = 0;
  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub({
      getDtsgTokens: async () => {
        dtsgCount += 1;
        return { ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } };
      }
    }),
    fetchImpl: async () => {
      fetchCount += 1;
      return Response.json({});
    }
  });
  const adminRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: 'admin-target@example.com', role: 'ADMIN' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contractWithoutAdmin
  });
  assert.equal(adminRes.ok, false);
  assert.equal(adminRes.code, 'CONTRACT_UNCONFIGURED');
  assert.equal(fetchCount, 0);
  assert.equal(dtsgCount, 0);
});

test('2. listBmPeopleAndInvites：GraphQL 首页直出 + 3 页续页（13 键入参 orderBy:MOST_RECENTLY_CREATED、first:10、PENDING_INTEGRITY_REVIEW、末页非空游标终止、SSR 兼容与全局停发）', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.reads.listBmPeopleAndInvites;
  const ssrCompatContract = { ...contract, strategy: 'ssr-preload' };
  delete ssrCompatContract.graphql;
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  const makeEdge = ({ typename = 'BusinessUser', id, email, status = null, tasks = ['926381894526285'] }) => ({
    node: {
      __typename: typename,
      id,
      businessUserID: typename === 'BusinessUser' ? id : '',
      name: typename === 'BusinessUser' ? `User ${id}` : '',
      nameColumn: typename === 'BusinessRoleRequest' ? { invited_email: email } : {},
      roleColumn: {
        ...(status ? { role_request_status: status } : {}),
        permitted_business_account_tasks: tasks.map(task_id => ({ task_id }))
      },
      statusColumn: { can_viewer_remove_result: true, is_last_mv4b_key_admin: false },
      actionsColumn: {
        ...(typename === 'BusinessUser' ? { email } : {}),
        is_invitation_cancellable: typename === 'BusinessRoleRequest'
      },
      cursor: `row_${id}`
    }
  });

  // 2a) GraphQL 首页直出 + 3 页完整合并：Page1 (cursor:null) -> Page2 -> Page3 (has_next_page: false 且 end_cursor 非空时立即终止)
  {
    const graphqlCalls = [];
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/graphql/') {
          const friendlyName = init.body.get('fb_api_req_friendly_name');
          const docId = init.body.get('doc_id');
          const variables = JSON.parse(init.body.get('variables'));
          graphqlCalls.push({ friendlyName, docId, variables });
          if (variables.cursor === null) {
            return Response.json({
              data: {
                node: {
                  id: '20001',
                  business_users_and_invitations: {
                    edges: [makeEdge({ id: '70001', email: 'u1@example.com' })],
                    page_info: { has_next_page: true, end_cursor: 'cur_p2' }
                  }
                }
              }
            });
          }
          if (variables.cursor === 'cur_p2') {
            return Response.json({
              data: {
                node: {
                  id: '20001',
                  business_users_and_invitations: {
                    edges: [
                      makeEdge({
                        typename: 'BusinessRoleRequest',
                        id: '70002',
                        email: 'pending@example.com',
                        status: 'PENDING'
                      })
                    ],
                    page_info: { has_next_page: true, end_cursor: 'cur_p3' }
                  }
                }
              }
            });
          }
          if (variables.cursor === 'cur_p3') {
            return Response.json({
              data: {
                node: {
                  id: '20001',
                  business_users_and_invitations: {
                    edges: [
                      makeEdge({
                        typename: 'BusinessRoleRequest',
                        id: '70003',
                        email: 'review@example.com',
                        status: 'PENDING_INTEGRITY_REVIEW'
                      })
                    ],
                    // 末页 end_cursor 非空但 has_next_page: false，必须终止不再续页
                    page_info: { has_next_page: false, end_cursor: 'cur_terminal_nonempty' }
                  }
                }
              }
            });
          }
        }
        throw new Error('Unexpected fetch: ' + u.href);
      }
    });

    const res = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract
    });
    assert.equal(res.ok, true);
    assert.equal(res.data.complete, true);
    assert.equal(res.data.page_info.has_next_page, false);
    assert.equal(res.data.page_info.end_cursor, 'cur_terminal_nonempty');
    assert.equal(res.data.items.length, 3);
    assert.equal(res.data.items[2].kind, 'invite');
    assert.equal(res.data.items[2].roleRequestStatus, 'PENDING_INTEGRITY_REVIEW');
    assert.equal(graphqlCalls.length, 3);

    // 严格核对 13 键入参（first: 10, orderBy: MOST_RECENTLY_CREATED）
    for (const call of graphqlCalls) {
      assert.equal(call.friendlyName, 'BizKitSettingsPeopleTableListPaginationQuery');
      assert.equal(call.docId, '28178642815148308');
      assert.deepEqual(Object.keys(call.variables).sort(), [
        '__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider',
        'asset_types',
        'businessAccessType',
        'businessAccountTypes',
        'businessUserStatusType',
        'cursor',
        'first',
        'id',
        'isUnifiedSettings',
        'orderBy',
        'permissions',
        'searchTerm',
        'shouldUseNewEmptyState'
      ]);
      assert.equal(call.variables.id, '20001');
      assert.equal(call.variables.first, 10);
      assert.equal(call.variables.searchTerm, '');
      assert.equal(call.variables.orderBy, 'MOST_RECENTLY_CREATED');
      assert.equal(call.variables.asset_types, null);
      assert.equal(call.variables.businessAccessType, null);
      assert.equal(call.variables.businessAccountTypes, null);
      assert.equal(call.variables.businessUserStatusType, null);
      assert.equal(call.variables.permissions, null);
      assert.equal(call.variables.isUnifiedSettings, true);
      assert.equal(call.variables.shouldUseNewEmptyState, false);
      assert.equal(call.variables.__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider, false);
    }
  }

  // 2b) SSR 兼容分支（strategy: 'ssr-preload'）：SSR 首屏 + GraphQL 续页同样传 orderBy: null
  {
    const ssrGraphqlCalls = [];
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/latest/settings/business_users') {
          return new Response(
            buildSsrPeopleHtml('20001', [makeEdge({ id: '70001', email: 'u1@example.com' })], {
              has_next_page: true,
              end_cursor: 'cur_p2'
            }),
            { status: 200 }
          );
        }
        if (u.pathname === '/api/graphql/') {
          const variables = JSON.parse(init.body.get('variables'));
          ssrGraphqlCalls.push(variables);
          return Response.json({
            data: {
              node: {
                id: '20001',
                business_users_and_invitations: {
                  edges: [makeEdge({ id: '70002', email: 'u2@example.com' })],
                  page_info: { has_next_page: false, end_cursor: null }
                }
              }
            }
          });
        }
        throw new Error('Unexpected fetch: ' + u.href);
      }
    });
    const ssrRes = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract: ssrCompatContract
    });
    assert.equal(ssrRes.ok, true);
    assert.equal(ssrRes.data.complete, true);
    assert.equal(ssrRes.data.items.length, 2);
    assert.equal(ssrGraphqlCalls.length, 1);
    assert.equal(ssrGraphqlCalls[0].orderBy, 'MOST_RECENTLY_CREATED');
    assert.equal(ssrGraphqlCalls[0].first, 10);
  }

  // 2c) 游标重复 / 游标缺失 / 续页非全局错：保留已读行并返回 complete: false
  for (const scenario of ['repeat-cursor', 'missing-cursor', 'http-500']) {
    clearDiagnostics();
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/graphql/') {
          const variables = JSON.parse(init.body.get('variables'));
          if (variables.cursor === null) {
            return Response.json({
              data: {
                node: {
                  id: '20001',
                  business_users_and_invitations: {
                    edges: [makeEdge({ id: '70001', email: 'u1@example.com' })],
                    page_info: { has_next_page: true, end_cursor: 'cur_p2' }
                  }
                }
              }
            });
          }
          if (scenario === 'http-500') {
            return new Response('Server Error', { status: 500 });
          }
          return Response.json({
            data: {
              node: {
                id: '20001',
                business_users_and_invitations: {
                  edges: [makeEdge({ id: '70002', email: 'u2@example.com' })],
                  page_info: {
                    has_next_page: true,
                    end_cursor: scenario === 'repeat-cursor' ? 'cur_p2' : ''
                  }
                }
              }
            }
          });
        }
        throw new Error('Unexpected fetch: ' + u.href);
      }
    });

    const partialRes = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract
    });
    assert.equal(partialRes.ok, true);
    assert.equal(partialRes.data.complete, false);
    assert.equal(partialRes.data.items.length, scenario === 'http-500' ? 1 : 2);
    assert.equal(
      getDiagnosticEvents().some(e => e.operation === 'listBmPeopleAndInvites' && e.ok === false),
      true
    );
  }

  // 2d) 续页遇到全局停发（2136001 / 429）立即返回失败
  for (const stopKind of ['2136001', '429']) {
    const transport = createBmSessionTransport({
      sessionProvider: makeSessionStub(),
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname === '/api/graphql/') {
          const variables = JSON.parse(init.body.get('variables'));
          if (variables.cursor === null) {
            return Response.json({
              data: {
                node: {
                  id: '20001',
                  business_users_and_invitations: {
                    edges: [makeEdge({ id: '70001', email: 'u1@example.com' })],
                    page_info: { has_next_page: true, end_cursor: 'cur_p2' }
                  }
                }
              }
            });
          }
          if (stopKind === '2136001') {
            return Response.json({ error: { code: 2136001, challenge_type: 'reauth' } });
          }
          return new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '60' } });
        }
        throw new Error('Unexpected fetch: ' + u.href);
      }
    });
    const stopRes = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract
    });
    assert.equal(stopRes.ok, false);
    assert.equal(stopRes.code, stopKind === '2136001' ? 'SECURITY_CHALLENGE' : 'RATE_LIMITED');
  }
});

test('3. cancelBmInvite：GraphQL 兼容路径扁平单键 variables.businessRoleRequestID 与回显 ID 严格校验', async () => {
  const contract = {
    channel: 'browser-session',
    operation: 'cancelBmInvite',
    apiVersion: 'v16.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'BizKitSettingsRemovePendingUserMutation',
      docId: '9598002093655175'
    }
  };
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  let serverPayload = {
    data: { business_settings_remove_pending_user: { removed_business_role_request_id: '88001' } }
  };
  let lastVariables = null;
  let lastFriendlyName = null;
  let lastDocId = null;

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (_url, init) => {
      lastFriendlyName = init.body.get('fb_api_req_friendly_name');
      lastDocId = init.body.get('doc_id');
      lastVariables = JSON.parse(init.body.get('variables'));
      return Response.json(serverPayload);
    }
  });

  const okRes = await transport({
    operation: 'cancelBmInvite',
    input: { bmId: '20001', inviteId: '88001' },
    context: bmCtx,
    contract
  });
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.data, { bmId: '20001', inviteId: '88001', cancelled: true });
  assert.equal(lastFriendlyName, 'BizKitSettingsRemovePendingUserMutation');
  assert.equal(lastDocId, '9598002093655175');
  assert.deepEqual(lastVariables, { businessRoleRequestID: '88001' });
  assert.equal(Object.hasOwn(lastVariables, 'input'), false);

  // 回显 ID 不匹配、缺失或仅返回 success: true 一律 RESULT_UNKNOWN
  for (const badPayload of [
    { data: { business_settings_remove_pending_user: { removed_business_role_request_id: '99999' } } },
    { data: { business_settings_remove_pending_user: {} } },
    { data: { success: true } }
  ]) {
    serverPayload = badPayload;
    const failRes = await transport({
      operation: 'cancelBmInvite',
      input: { bmId: '20001', inviteId: '88001' },
      context: bmCtx,
      contract
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 'RESULT_UNKNOWN');
  }
});

test('4. inviteBmMember：GraphQL 路径 EMPLOYEE/ADMIN 12 键 variables.input、PENDING/PENDING_INTEGRITY_REVIEW 判定、禁止用 results 判成功与零泄露', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = { ...contracts.writes.inviteBmMember, strategy: 'graphql', path: [] };
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };
  const emailCanary = 'invitee-canary@example.com';

  let serverPayload = null;
  let capturedForm = null;

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (_url, init) => {
      capturedForm = {
        friendlyName: init.body.get('fb_api_req_friendly_name'),
        docId: init.body.get('doc_id'),
        variables: JSON.parse(init.body.get('variables'))
      };
      return Response.json(serverPayload);
    }
  });

  // 4a) PENDING
  serverPayload = {
    data: {
      business_settings_invite_business_users: {
        business_role_requests: [
          { id: '99001', role_request_status: 'PENDING', expiration_time: 1735689600, pending_business_sars: [] }
        ],
        results: []
      }
    }
  };
  const pendingRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: emailCanary, role: 'EMPLOYEE', clientTimezoneId: 'Asia/Shanghai' },
    context: bmCtx,
    contract
  });
  assert.equal(pendingRes.ok, true);
  assert.equal(pendingRes.data.outcome, 'pending');
  assert.equal(pendingRes.data.roleRequestStatus, 'PENDING');
  assert.equal(pendingRes.data.inviteId, '99001');
  assert.equal(pendingRes.data.pendingReviewCount, 0);

  assert.equal(capturedForm.friendlyName, 'BizKitSettingsInvitePeopleModalMutation');
  assert.equal(capturedForm.docId, '39532083969769717');
  assert.deepEqual(Object.keys(capturedForm.variables), ['input']);
  assert.deepEqual(Object.keys(capturedForm.variables.input).sort(), [
    'actor_id',
    'assets',
    'auto_assign_access',
    'business_account_task_ids',
    'business_emails',
    'business_id',
    'client_mutation_id',
    'client_timezone_id',
    'expiry_time',
    'invite_origin_surface',
    'is_spark_permission',
    'use_detailed_coded_exception'
  ]);
  assert.equal(capturedForm.variables.input.actor_id, '10001');
  assert.equal(capturedForm.variables.input.business_id, '20001');
  assert.deepEqual(capturedForm.variables.input.business_emails, [emailCanary]);
  assert.equal(capturedForm.variables.input.invite_origin_surface, 'MBS_INVITE_USER_FLOW');
  assert.deepEqual(capturedForm.variables.input.assets, []);
  assert.equal(capturedForm.variables.input.auto_assign_access, false);
  assert.deepEqual(capturedForm.variables.input.business_account_task_ids, ['926381894526285']);
  assert.equal(capturedForm.variables.input.use_detailed_coded_exception, true);
  assert.equal(capturedForm.variables.input.expiry_time, 0);
  assert.equal(capturedForm.variables.input.is_spark_permission, false);
  assert.equal(capturedForm.variables.input.client_timezone_id, 'Asia/Shanghai');

  // 4b) PENDING_INTEGRITY_REVIEW
  serverPayload = {
    data: {
      business_settings_invite_business_users: {
        business_role_requests: [
          {
            id: '99002',
            role_request_status: 'PENDING_INTEGRITY_REVIEW',
            pending_business_sars: [{ review_type: 'INTEGRITY', review_id: 'sar_1' }]
          }
        ],
        results: []
      }
    }
  };
  const reviewRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: emailCanary, role: 'EMPLOYEE' },
    context: bmCtx,
    contract
  });
  assert.equal(reviewRes.ok, true);
  assert.equal(reviewRes.data.outcome, 'pending_integrity_review');
  assert.equal(reviewRes.data.roleRequestStatus, 'PENDING_INTEGRITY_REVIEW');
  assert.equal(reviewRes.data.pendingReviewCount, 1);

  // 4c) ADMIN 实仓契约传入 role: 'ADMIN' 发出完整 10 项 business_account_task_ids 并正确解析 PENDING_INTEGRITY_REVIEW
  serverPayload = {
    data: {
      business_settings_invite_business_users: {
        business_role_requests: [
          {
            id: '99005',
            role_request_status: 'PENDING_INTEGRITY_REVIEW',
            pending_business_sars: [{ review_type: 'INTEGRITY', review_id: 'sar_admin_1' }]
          }
        ],
        results: []
      }
    }
  };
  const adminInviteRes = await transport({
    operation: 'inviteBmMember',
    input: { bmId: '20001', email: emailCanary, role: 'ADMIN', clientTimezoneId: 'Asia/Shanghai' },
    context: bmCtx,
    contract
  });
  assert.equal(adminInviteRes.ok, true);
  assert.equal(adminInviteRes.data.role, 'ADMIN');
  assert.equal(adminInviteRes.data.inviteId, '99005');
  assert.equal(adminInviteRes.data.outcome, 'pending_integrity_review');
  assert.equal(adminInviteRes.data.roleRequestStatus, 'PENDING_INTEGRITY_REVIEW');
  assert.equal(adminInviteRes.data.pendingReviewCount, 1);
  assert.equal(capturedForm.friendlyName, 'BizKitSettingsInvitePeopleModalMutation');
  assert.equal(capturedForm.docId, '39532083969769717');
  assert.deepEqual(Object.keys(capturedForm.variables.input).sort(), [
    'actor_id',
    'assets',
    'auto_assign_access',
    'business_account_task_ids',
    'business_emails',
    'business_id',
    'client_mutation_id',
    'client_timezone_id',
    'expiry_time',
    'invite_origin_surface',
    'is_spark_permission',
    'use_detailed_coded_exception'
  ]);
  assert.deepEqual(capturedForm.variables.input.business_account_task_ids, EXPECTED_ADMIN_TASK_IDS);

  // 4d) results 非空但 business_role_requests 为空，或未知状态 -> RESULT_UNKNOWN
  for (const badResPayload of [
    {
      data: {
        business_settings_invite_business_users: {
          business_role_requests: [],
          results: [{ id: '99003', success: true }]
        }
      }
    },
    {
      data: {
        business_settings_invite_business_users: {
          business_role_requests: [{ id: '99004', role_request_status: 'UNKNOWN_STATE' }],
          results: []
        }
      }
    }
  ]) {
    serverPayload = badResPayload;
    const failRes = await transport({
      operation: 'inviteBmMember',
      input: { bmId: '20001', email: emailCanary, role: 'EMPLOYEE' },
      context: bmCtx,
      contract
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 'RESULT_UNKNOWN');
  }

  const diagText = JSON.stringify([getDiagnosticEvents(), buildSanitizedDiagnosticsSummary({ mode: 'live' })]);
  assert.equal(diagText.includes(emailCanary), false);
});

test('5. bm-workbench：PENDING_INTEGRITY_REVIEW 预检跳过、写回执「须采取行动」不重试、回查记完成与 task_id 角色判别', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });

  // 5a) inferBmMemberRole 兼容单 926381894526285 (EMPLOYEE)、完整 10 项/多任务含 926381894526285 (ADMIN) 与旧夹具
  assert.equal(inferBmMemberRole({ permittedBusinessAccountTasks: ['926381894526285'] }), 'EMPLOYEE');
  assert.equal(inferBmMemberRole({ permittedBusinessAccountTasks: EXPECTED_ADMIN_TASK_IDS }), 'ADMIN');
  assert.equal(inferBmMemberRole({ permittedBusinessAccountTasks: ['926381894526285', '245181923290198'] }), 'ADMIN');
  assert.equal(inferBmMemberRole({ permittedBusinessAccountTasks: ['388517'] }), 'EMPLOYEE');
  assert.equal(inferBmMemberRole({ permittedBusinessAccountTasks: ['926381'] }), 'ADMIN');

  // 5b) classifyBmInviteTarget 与 classifyBmRemovablePerson 识别 PENDING_INTEGRITY_REVIEW
  const skipped = classifyBmInviteTarget('review@example.com', 'EMPLOYEE', [
    { kind: 'invite', id: '71001', email: 'review@example.com', roleRequestStatus: 'PENDING_INTEGRITY_REVIEW' }
  ]);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.state, 'pending-integrity-review');
  assert.match(skipped.reason, /须采取行动/);

  const removable = classifyBmRemovablePerson(
    {
      id: '71001',
      email: 'review@example.com',
      roleRequestStatus: 'PENDING_INTEGRITY_REVIEW',
      permittedBusinessAccountTasks: ['926381894526285'],
      canViewerRemoveResult: true,
      isInvitationCancellable: true
    },
    { accountId: '10001' }
  );
  assert.equal(removable.kind, 'invite');
  assert.equal(removable.role, 'EMPLOYEE');
  assert.equal(removable.roleRequestStatus, 'PENDING_INTEGRITY_REVIEW');

  // 5c) 工作台提交返回 PENDING_INTEGRITY_REVIEW 时记成功「须采取行动」且不触发重试
  const storage = makeMemoryStorage();
  const { storageArea } = makeStorageArea();
  const contracts = await readJSON('config/session-contracts.json');
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Operator' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      if (u.hostname === 'graph.facebook.com' && u.pathname === '/v25.0/20001/business_users') {
        return Response.json({ id: '99100', status: 'PENDING_INTEGRITY_REVIEW' });
      }
      if (u.pathname === '/latest/settings/business_users') {
        return new Response(
          buildSsrPeopleHtml('20001', [], { has_next_page: false, end_cursor: null }),
          { status: 200 }
        );
      }
      if (u.pathname === '/api/graphql/') {
        const friendlyName = init?.body?.get?.('fb_api_req_friendly_name');
        if (friendlyName === 'BizKitSettingsPeopleTableListPaginationQuery') {
          return Response.json({
            data: {
              node: {
                id: '20001',
                business_users_and_invitations: {
                  edges: [],
                  page_info: { has_next_page: false, end_cursor: null }
                }
              }
            }
          });
        }
        return Response.json({
          data: {
            business_settings_invite_business_users: {
              business_role_requests: [
                {
                  id: '99100',
                  role_request_status: 'PENDING_INTEGRITY_REVIEW',
                  pending_business_sars: [{ review_type: 'INTEGRITY', review_id: 'sar_9' }]
                }
              ],
              results: []
            }
          }
        });
      }
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  const life = new AbortController();
  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    random: () => 0,
    opsQueue
  });

  // 真实模式下选 ADMIN 预检已解锁且 canConfirm=true
  const adminReview = await wb.reviewBmInvite({
    bmIds: ['20001'],
    emailsText: 'new-admin@example.com',
    role: 'ADMIN'
  });
  assert.equal(adminReview.ok, true);
  assert.equal(adminReview.canConfirm, true);

  // EMPLOYEE 预检通过并提交
  const empReview = await wb.reviewBmInvite({
    bmIds: ['20001'],
    emailsText: 'new-emp@example.com',
    role: 'EMPLOYEE'
  });
  assert.equal(empReview.ok, true);
  assert.equal(empReview.canConfirm, true);

  const { batches } = wb.confirmBmInvite(empReview);
  await settle();
  await settle();

  const entry = opsQueue.snapshot().entries.find(e => e.batch.id === batches[0].batchId);
  assert.equal(entry.displayStatus, 'finished');
  assert.equal(entry.batch.items[0].status, 'success');
  assert.match(entry.batch.items[0].reason, /须采取行动/);

  // 5d) ensureInviteQueue.check 回查命中 PENDING_INTEGRITY_REVIEW 记为完成
  const checkStorage = makeMemoryStorage();
  let checkStage = 0;
  const checkSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true, data: contracts.writes.inviteBmMember }),
      async execute(op) {
        if (op === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (op === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: checkStage === 0
                ? []
                : [
                    {
                      kind: 'invite',
                      id: '99200',
                      email: 'check-review@example.com',
                      roleRequestStatus: 'PENDING_INTEGRITY_REVIEW',
                      permittedBusinessAccountTasks: ['926381894526285']
                    }
                  ],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'inviteBmMember') {
          checkStage = 1;
          return { ok: true, data: { bmId: '20001', role: 'EMPLOYEE', inviteId: '99200', acknowledged: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage: checkStorage }
  );
  await checkSession.verify({ mode: 'live' });
  const checkOps = createOpsQueueAggregator();
  checkOps.setScope({ mode: 'live', accountId: '10001' });
  const checkWb = createBmWorkbench({
    session: checkSession,
    context: checkSession.context,
    storage: checkStorage,
    locks: null,
    opsQueue: checkOps
  });
  const checkPlan = await checkWb.reviewBmInvite({
    bmIds: ['20001'],
    emailsText: 'check-review@example.com',
    role: 'EMPLOYEE'
  });
  const checkStarted = checkWb.confirmBmInvite(checkPlan);
  await settle();
  await settle();
  const checkEntry = checkOps.snapshot().entries.find(e => e.batch.id === checkStarted.batches[0].batchId);
  assert.equal(checkEntry.batch.items[0].status, 'success');
  assert.match(checkEntry.batch.items[0].reason, /须采取行动/);

  life.abort();
});

test('6. 剩余 4 项 BM 契约双向同步与非法配置 fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');

  assert.deepEqual(contracts.reads.readBmInvitation, {
    channel: 'browser-session',
    operation: 'readBmInvitation',
    apiVersion: 'v16.0',
    method: 'GET',
    strategy: 'ssr-preload',
    path: ['invitation']
  });

  assert.deepEqual(contracts.writes.acceptBmInvitation, {
    channel: 'browser-session',
    operation: 'acceptBmInvitation',
    apiVersion: 'v16.0',
    method: 'POST',
    strategy: 'form',
    path: ['business', 'invitation', 'login'],
    constants: { receiveMarketingMessages: 'false' }
  });

  assert.deepEqual(contracts.writes.removeBmMember, {
    channel: 'browser-session',
    operation: 'removeBmMember',
    apiVersion: 'v16.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'BizKitSettingsRemoveBusinessUserMutation',
      docId: '23932916982960697'
    },
    graphqlQueries: {
      sensitiveActionReview: {
        friendlyName: 'GetBusinessSensitiveActionEnumQuery',
        docId: '9664231750291365'
      },
      approvalReview: {
        friendlyName: 'RequestBusinessRemoveUserReviewMutation',
        docId: '31614402864872078'
      }
    },
    constants: {
      surfaceParams: {
        entry_point: 'BIZWEB_SETTINGS_PEOPLE_TAB',
        flow_source: 'BIZ_WEB',
        tab: 'BUSINESS_USERS'
      }
    }
  });

  assert.deepEqual(contracts.writes.removeBmAdAccount, {
    channel: 'browser-session',
    operation: 'removeBmAdAccount',
    apiVersion: 'v16.0',
    method: 'POST',
    strategy: 'graphql',
    path: [],
    graphql: {
      friendlyName: 'BizKitSettingsRemoveAdAccountMutation',
      docId: '24277713691817857'
    }
  });

  const checkAvail = (reads, writes, op) =>
    new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: reads },
      writes: { version: 1, operations: writes },
      transport: async () => ({ ok: true })
    }).availability(op);

  assert.equal(checkAvail({ readBmInvitation: contracts.reads.readBmInvitation }, {}, 'readBmInvitation').ok, true);
  assert.equal(checkAvail({}, { acceptBmInvitation: contracts.writes.acceptBmInvitation }, 'acceptBmInvitation').ok, true);
  assert.equal(checkAvail({}, { removeBmMember: contracts.writes.removeBmMember }, 'removeBmMember').ok, true);
  assert.equal(checkAvail({}, { removeBmAdAccount: contracts.writes.removeBmAdAccount }, 'removeBmAdAccount').ok, true);

  // readBmInvitation 非法配置
  for (const mutate of [
    c => { c.strategy = 'local'; },
    c => { c.path = ['other']; }
  ]) {
    const bad = structuredClone(contracts.reads.readBmInvitation);
    mutate(bad);
    assert.equal(checkAvail({ readBmInvitation: bad }, {}, 'readBmInvitation').code, 'CONTRACT_UNCONFIGURED');
  }

  // acceptBmInvitation 非法配置
  for (const mutate of [
    c => { c.strategy = 'graphql'; },
    c => { c.path = ['invitation']; },
    c => { c.constants.receiveMarketingMessages = '0'; },
    c => { c.constants.receiveMarketingMessages = false; },
    c => { delete c.constants; }
  ]) {
    const bad = structuredClone(contracts.writes.acceptBmInvitation);
    mutate(bad);
    assert.equal(checkAvail({}, { acceptBmInvitation: bad }, 'acceptBmInvitation').code, 'CONTRACT_UNCONFIGURED');
  }

  // removeBmMember 非法配置
  for (const mutate of [
    c => { c.strategy = 'graph'; },
    c => { c.path = ['extra']; },
    c => { delete c.graphql; },
    c => { c.graphql.docId = '26929347616691112'; },
    c => { delete c.graphqlQueries.sensitiveActionReview; },
    c => { c.graphqlQueries.sensitiveActionReview.docId = '24040566188906095'; },
    c => { delete c.graphqlQueries.approvalReview; },
    c => { c.graphqlQueries.approvalReview.docId = '24040566188906095'; },
    c => { delete c.constants.surfaceParams; },
    c => { c.constants.surfaceParams = {}; }
  ]) {
    const bad = structuredClone(contracts.writes.removeBmMember);
    mutate(bad);
    assert.equal(checkAvail({}, { removeBmMember: bad }, 'removeBmMember').code, 'CONTRACT_UNCONFIGURED');
  }

  // removeBmAdAccount 非法配置
  for (const mutate of [
    c => { c.strategy = 'graph'; },
    c => { c.path = ['extra']; },
    c => { delete c.graphql; },
    c => { c.graphql.docId = '7549643858456643'; }
  ]) {
    const bad = structuredClone(contracts.writes.removeBmAdAccount);
    mutate(bad);
    assert.equal(checkAvail({}, { removeBmAdAccount: bad }, 'removeBmAdAccount').code, 'CONTRACT_UNCONFIGURED');
  }
});

function buildInvitationSsrHtml({
  viewerId = '10001',
  useAccountIdOnly = false,
  fbDtsg = 'DTSG_INV_TEST',
  lsd = 'LSD_INV_TEST',
  hs = 'hs_inv_1',
  rev = '10203040',
  spinR = '10203040',
  spinB = 'trunk',
  spinT = '1735689600',
  props = {}
} = {}) {
  const fullProps = {
    businessID: '20002',
    businessName: 'Target BM',
    businessCreationTime: 1792010310,
    businessLegalName: null,
    businessCountry: null,
    businessPrimaryPage: null,
    businessWebsite: null,
    businessProfilePictureURI: 'https://scontent.fbcdn.net/pic',
    businessVerificationStatus: 'not_verified',
    isMixedPermsAutoInvitation: false,
    isIdInvitation: false,
    isMMAInvitation: false,
    isExternalMMAInvitation: false,
    inviteeEmail: 'invitee@example.com',
    inviteID: '55001',
    inviteCanBeAcceptedByIG: false,
    inviterName: 'Admin Inviter',
    inviteJoinID: '11111111-1111-4111-8111-111111111111',
    highestFollowerAssetCount: 0,
    locale: '中文(简体)',
    mmaAccountEmail: null,
    mmaAccountProfilePictureURI: null,
    requestStatus: 1,
    redirectURI: null,
    joinID: '11111111-1111-4111-8111-111111111111',
    token: 'INV_TOKEN_SSR_1',
    userName: 'Alice Smith',
    userOrgName: null,
    shouldShowEmailVerificationModal: false,
    ...props
  };
  const currentUserData = useAccountIdOnly
    ? { ACCOUNT_ID: viewerId, USER_ID: '0' }
    : { USER_ID: viewerId, ACCOUNT_ID: viewerId };
  const dtsgBlock = [
    ['DTSGInitialData', [], { token: fbDtsg }],
    ['LSD', [], { token: lsd }],
    ['CurrentUserInitialData', [], currentUserData]
  ];
  const viewBlock = {
    require: [['BusinessInvitationPageView.react', 'render', [], [fullProps]]]
  };
  return [
    '<!doctype html><html><head>',
    `<script>var _env={"__hs":"${hs}","__rev":"${rev}","__spin_r":${spinR},"__spin_b":"${spinB}","__spin_t":${spinT}};</script>`,
    `<script type="application/json">${JSON.stringify({ define: dtsgBlock })}</script>`,
    `<script type="application/json">${JSON.stringify(viewBlock)}</script>`,
    '</head><body></body></html>'
  ].join('');
}

test('7. readBmInvitation：BigPipe SSR 29 字段解析、/business/loginpage/ 拦截、viewerId 校验与邮箱/状态阻断', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.reads.readBmInvitation;
  const accountCtx = { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' };

  // 7a) extractInvitationSsrContext 提取 props、viewerId（忽略 "0"）与 dtsg
  const sampleHtml = buildInvitationSsrHtml({ useAccountIdOnly: true });
  const extracted = extractInvitationSsrContext(sampleHtml);
  assert.ok(extracted);
  assert.equal(extracted.viewerId, '10001');
  assert.equal(extracted.props.businessID, '20002');
  assert.equal(extracted.props.inviteJoinID, '11111111-1111-4111-8111-111111111111');
  assert.equal(extracted.dtsg.fbDtsg, 'DTSG_INV_TEST');
  assert.equal(extracted.dtsg.lsd, 'LSD_INV_TEST');
  assert.equal(extracted.dtsg.hs, 'hs_inv_1');
  assert.equal(extracted.dtsg.rev, '10203040');
  assert.equal(extracted.dtsg.spinR, '10203040');
  assert.equal(extracted.dtsg.spinB, 'trunk');
  assert.equal(extracted.dtsg.spinT, '1735689600');
  assert.ok(extracted.dtsg.jazoest.startsWith('2'));

  // 7b) happy path + 严禁透出 fbDtsg/lsd/token
  let invalidateCount = 0;
  let mockResponse = () => new Response(buildInvitationSsrHtml(), { status: 200 });
  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub({ invalidate: () => { invalidateCount += 1; } }),
    fetchImpl: async () => mockResponse()
  });

  const okRes = await transport({
    operation: 'readBmInvitation',
    input: {
      token: 'INV_TOKEN_SSR_1',
      chosen_account_type: '1',
      invite_join_id: '11111111-1111-4111-8111-111111111111',
      biz_login_source: 'biz_unified_f3_fb_login_button',
      join_id: '22222222-2222-4222-8222-222222222222'
    },
    context: accountCtx,
    contract
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.identityMatched, true);
  assert.equal(okRes.data.identityVerificationMode, 'ssr-viewer-session');
  assert.equal(okRes.data.accountId, '10001');
  assert.equal(okRes.data.viewerId, '10001');
  assert.equal(okRes.data.invitedUserId, null);
  assert.equal(okRes.data.businessId, '20002');
  assert.equal(okRes.data.businessName, 'Target BM');
  assert.equal(okRes.data.inviteId, '55001');
  assert.equal(okRes.data.inviteeEmail, 'invitee@example.com');
  assert.equal(okRes.data.inviteJoinId, '11111111-1111-4111-8111-111111111111');
  assert.equal(okRes.data.userName, 'Alice Smith');
  assert.equal(okRes.data.requestStatus, 1);
  assert.equal(okRes.data.status, 'PENDING');
  const serialized = JSON.stringify([okRes, getDiagnosticEvents(), buildSanitizedDiagnosticsSummary({ mode: 'live' })]);
  assert.equal(serialized.includes('DTSG_INV_TEST'), false);
  assert.equal(serialized.includes('LSD_INV_TEST'), false);
  assert.equal(serialized.includes('INV_TOKEN_SSR_1'), false);

  // 7c) /business/loginpage/ 重定向触发 onAuthFailure + LOGIN_REQUIRED
  invalidateCount = 0;
  mockResponse = () => {
    const res = new Response('<html>loginpage</html>', { status: 200 });
    Object.defineProperty(res, 'url', {
      value: 'https://business.facebook.com/business/loginpage/?next=%2Finvitation%2F'
    });
    return res;
  };
  const loginRes = await transport({
    operation: 'readBmInvitation',
    input: { token: 'INV_TOKEN_SSR_1' },
    context: accountCtx,
    contract
  });
  assert.equal(loginRes.ok, false);
  assert.equal(loginRes.code, 'LOGIN_REQUIRED');
  assert.equal(invalidateCount, 1);

  // 7d) viewerId 缺失/"0" -> IDENTITY_UNVERIFIED；错配 -> IDENTITY_MISMATCH
  mockResponse = () => new Response(buildInvitationSsrHtml({ viewerId: '0' }), { status: 200 });
  const unverifiedRes = await transport({
    operation: 'readBmInvitation',
    input: { token: 'INV_TOKEN_SSR_1' },
    context: accountCtx,
    contract
  });
  assert.equal(unverifiedRes.ok, false);
  assert.equal(unverifiedRes.code, 'IDENTITY_UNVERIFIED');

  mockResponse = () => new Response(buildInvitationSsrHtml({ viewerId: '99999' }), { status: 200 });
  const mismatchRes = await transport({
    operation: 'readBmInvitation',
    input: { token: 'INV_TOKEN_SSR_1' },
    context: accountCtx,
    contract
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, 'IDENTITY_MISMATCH');

  // 7e) 缺 businessID / inviteID / inviteJoinID+joinID 或 props.token 不匹配 -> READ_FAILED
  for (const props of [
    { businessID: '' },
    { inviteID: '' },
    { inviteJoinID: '', joinID: '' },
    { token: 'OTHER_TOKEN' }
  ]) {
    mockResponse = () => new Response(buildInvitationSsrHtml({ props }), { status: 200 });
    const badPropsRes = await transport({
      operation: 'readBmInvitation',
      input: { token: 'INV_TOKEN_SSR_1' },
      context: accountCtx,
      contract
    });
    assert.equal(badPropsRes.ok, false);
    assert.equal(badPropsRes.code, 'READ_FAILED');
  }

  // 7f) shouldShowEmailVerificationModal === true -> ITEM_FAILED
  mockResponse = () =>
    new Response(buildInvitationSsrHtml({ props: { shouldShowEmailVerificationModal: true } }), { status: 200 });
  const emailVerifyRes = await transport({
    operation: 'readBmInvitation',
    input: { token: 'INV_TOKEN_SSR_1' },
    context: accountCtx,
    contract
  });
  assert.equal(emailVerifyRes.ok, false);
  assert.equal(emailVerifyRes.code, 'ITEM_FAILED');

  // 7g) requestStatus !== 1 -> status: 'INVALID'
  mockResponse = () => new Response(buildInvitationSsrHtml({ props: { requestStatus: 2 } }), { status: 200 });
  const invalidStatusRes = await transport({
    operation: 'readBmInvitation',
    input: { token: 'INV_TOKEN_SSR_1' },
    context: accountCtx,
    contract
  });
  assert.equal(invalidStatusRes.ok, true);
  assert.equal(invalidStatusRes.data.status, 'INVALID');
});

test('8. acceptBmInvitation：表单 POST、禁 Comet 键、join_id/mma_qpl_join_id 隔离、splitInvitationFullName 与数字 error 归一化', async () => {
  // 8a) splitInvitationFullName
  assert.deepEqual(
    splitInvitationFullName('Ignored Name', { firstName: 'Jane', lastName: 'Doe' }),
    { firstName: 'Jane', lastName: 'Doe' }
  );
  assert.deepEqual(splitInvitationFullName('Alice Smith'), { firstName: 'Alice', lastName: 'Smith' });
  assert.deepEqual(splitInvitationFullName('John Paul Jones'), { firstName: 'John', lastName: 'Paul Jones' });
  assert.deepEqual(splitInvitationFullName('张三'), { lastName: '张', firstName: '三' });
  assert.deepEqual(splitInvitationFullName('欧阳娜娜'), { lastName: '欧', firstName: '阳娜娜' });
  assert.equal(splitInvitationFullName('A'), null);
  assert.equal(splitInvitationFullName('张'), null);
  assert.equal(splitInvitationFullName('   '), null);

  const contracts = await readJSON('config/session-contracts.json');
  const readContract = contracts.reads.readBmInvitation;
  const acceptContract = contracts.writes.acceptBmInvitation;
  const accountCtx = { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' };

  const inviteJoinId = '11111111-1111-4111-8111-111111111111';
  const urlJoinId = '22222222-2222-4222-8222-222222222222';

  let postReply = () => new Response('for (;;);{"__ar":1,"rid":"r1","payload":{},"lid":"l1"}', { status: 200 });
  const capturedPosts = [];
  let dtsgFallbackCalls = 0;

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub({
      getDtsgTokens: async () => {
        dtsgFallbackCalls += 1;
        return { ok: true, data: { fbDtsg: 'FALLBACK_DTSG', lsd: 'FALLBACK_LSD' } };
      }
    }),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/invitation/') {
        return new Response(
          buildInvitationSsrHtml({
            props: {
              businessID: '20002',
              inviteJoinID: inviteJoinId,
              joinID: inviteJoinId,
              inviteeEmail: 'invitee@example.com',
              userName: 'Alice Smith'
            }
          }),
          { status: 200 }
        );
      }
      if (u.pathname === '/business/invitation/login/') {
        capturedPosts.push({ url: u, init });
        return postReply();
      }
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  // 8b) readBmInvitation -> acceptBmInvitation 联动：优先使用缓存的邀请页 dtsg，不调用 getDtsgTokens
  const readRes = await transport({
    operation: 'readBmInvitation',
    input: {
      token: 'INV_TOKEN_SSR_1',
      chosen_account_type: '1',
      invite_join_id: inviteJoinId,
      biz_login_source: 'biz_unified_f3_fb_login_button',
      join_id: urlJoinId
    },
    context: accountCtx,
    contract: readContract
  });
  assert.equal(readRes.ok, true);

  const acceptRes = await transport({
    operation: 'acceptBmInvitation',
    input: {
      token: 'INV_TOKEN_SSR_1',
      join_id: urlJoinId
    },
    context: accountCtx,
    contract: acceptContract
  });
  assert.equal(acceptRes.ok, true);
  assert.deepEqual(acceptRes.data, {
    outcome: 'accepted',
    acknowledged: true,
    businessId: '20002'
  });
  assert.equal(dtsgFallbackCalls, 0);
  assert.equal(capturedPosts.length, 1);

  const post = capturedPosts[0];
  assert.equal(post.url.href, 'https://business.facebook.com/business/invitation/login/');
  assert.equal(post.init.method, 'POST');
  assert.equal(post.init.credentials, 'include');
  assert.equal(post.init.redirect, 'error');
  assert.equal(post.init.headers['Content-Type'], 'application/x-www-form-urlencoded;charset=UTF-8');
  assert.equal(post.init.headers['X-FB-LSD'], 'LSD_INV_TEST');

  const form = post.init.body;
  assert.equal(form.get('first_name'), 'Alice');
  assert.equal(form.get('last_name'), 'Smith');
  assert.equal(form.get('invitation_token'), 'INV_TOKEN_SSR_1');
  assert.equal(form.get('receive_marketing_messages'), 'false');
  assert.equal(form.get('user_preferred_business_email'), 'invitee@example.com');
  assert.equal(form.get('join_id'), inviteJoinId);
  assert.notEqual(form.get('join_id'), urlJoinId);
  assert.ok(form.get('mma_qpl_join_id'));
  assert.notEqual(form.get('mma_qpl_join_id'), inviteJoinId);
  assert.notEqual(form.get('mma_qpl_join_id'), urlJoinId);
  assert.equal(form.get('__user'), '10001');
  assert.equal(form.get('__a'), '1');
  assert.ok(form.get('__req'));
  assert.equal(form.get('dpr'), '2');
  assert.equal(form.get('__hs'), 'hs_inv_1');
  assert.equal(form.get('__rev'), '10203040');
  assert.equal(form.get('__spin_r'), '10203040');
  assert.equal(form.get('__spin_b'), 'trunk');
  assert.equal(form.get('__spin_t'), '1735689600');
  assert.equal(form.get('fb_dtsg'), 'DTSG_INV_TEST');
  assert.ok(form.get('jazoest')?.startsWith('2'));
  assert.equal(form.get('lsd'), 'LSD_INV_TEST');

  // 严禁携带 Comet GraphQL 专用键
  for (const forbiddenKey of ['av', '__aaid', '__bid', '__csr', '__sjsp', '__comet_req', '__crn']) {
    assert.equal(form.has(forbiddenKey), false, `form must not contain Comet key ${forbiddenKey}`);
  }

  // 8c) finally 已清理缓存，再次直接调用缺少 inviteJoinId（即使传了 URL join_id）必须 fail-closed INVALID_INPUT
  const missingJoinRes = await transport({
    operation: 'acceptBmInvitation',
    input: {
      token: 'INV_TOKEN_SSR_1',
      join_id: urlJoinId,
      inviteeEmail: 'invitee@example.com',
      userName: 'Alice Smith'
    },
    context: accountCtx,
    contract: acceptContract
  });
  assert.equal(missingJoinRes.ok, false);
  assert.equal(missingJoinRes.code, 'INVALID_INPUT');

  // 无效邮箱与单字姓名阻断
  const badEmailRes = await transport({
    operation: 'acceptBmInvitation',
    input: {
      token: 'INV_TOKEN_SSR_1',
      inviteJoinId,
      inviteeEmail: 'not-an-email',
      userName: 'Alice Smith'
    },
    context: accountCtx,
    contract: acceptContract
  });
  assert.equal(badEmailRes.ok, false);
  assert.equal(badEmailRes.code, 'INVALID_INPUT');

  const badNameRes = await transport({
    operation: 'acceptBmInvitation',
    input: {
      token: 'INV_TOKEN_SSR_1',
      inviteJoinId,
      inviteeEmail: 'invitee@example.com',
      userName: '张'
    },
    context: accountCtx,
    contract: acceptContract
  });
  assert.equal(badNameRes.ok, false);
  assert.equal(badNameRes.code, 'INVALID_INPUT');

  // 8d) 数字 body.error 归一化 & 非 __ar:1 / 异常信封 fail-closed
  const validDirectInput = {
    token: 'INV_TOKEN_SSR_1',
    businessId: '20002',
    inviteJoinId,
    inviteeEmail: 'invitee@example.com',
    userName: 'Alice Smith'
  };

  for (const [bodyText, expectedCode] of [
    ['for (;;);{"__ar":1,"error":1357004,"errorSummary":"Denied"}', 'ITEM_FAILED'],
    ['for (;;);{"__ar":1,"error":2136001}', 'SECURITY_CHALLENGE'],
    ['for (;;);{"__ar":1,"error":190}', 'AUTH_EXPIRED'],
    ['for (;;);{"__ar":1,"error":613}', 'RATE_LIMITED'],
    ['for (;;);{"__ar":0,"payload":{}}', 'RESULT_UNKNOWN'],
    ['for (;;);{"__ar":1}', 'RESULT_UNKNOWN'],
    ['for (;;);{"__ar":1,"payload":{},"errorSummary":"Oops"}', 'RESULT_UNKNOWN'],
    ['for (;;);{"__ar":1,"payload":{"error":1}}', 'RESULT_UNKNOWN']
  ]) {
    postReply = () => new Response(bodyText, { status: 200 });
    const errRes = await transport({
      operation: 'acceptBmInvitation',
      input: validDirectInput,
      context: accountCtx,
      contract: acceptContract
    });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.code, expectedCode);
  }
  assert.ok(dtsgFallbackCalls >= 1);
});

test('9. removeBmMember：敏感动作预审 NONE 放行 vs 非 NONE 零写入阻断、扁平 3 键 variables 与回显 ID 强校验', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.writes.removeBmMember;
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  let reviewProcess = 'NONE';
  let mutationReply = {
    data: { business_settings_remove_business_user: { removed_business_user_id: '70002' } }
  };
  const calls = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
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
      return Response.json(mutationReply);
    }
  });

  // 9a) happy path: 先预审 NONE 再扁平 3 键 mutation
  const okRes = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '70002' },
    context: bmCtx,
    contract
  });
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.data, { bmId: '20001', memberId: '70002', removed: true });
  assert.equal(calls.length, 2);

  assert.equal(calls[0].friendlyName, 'GetBusinessSensitiveActionEnumQuery');
  assert.equal(calls[0].docId, '9664231750291365');
  assert.deepEqual(calls[0].variables, {
    reviewParams: {
      action_type: 'BUSINESS_REMOVE_USER',
      business_id: '20001',
      remove_user_params: { target_user_id: '70002' }
    },
    roleRequestId: '',
    isNotAddAdmin: true
  });

  assert.equal(calls[1].friendlyName, 'BizKitSettingsRemoveBusinessUserMutation');
  assert.equal(calls[1].docId, '23932916982960697');
  assert.equal(Object.hasOwn(calls[1].variables, 'input'), false);
  assert.deepEqual(calls[1].variables, {
    businessID: '20001',
    businessUserID: '70002',
    surfaceParams: {
      entry_point: 'BIZWEB_SETTINGS_PEOPLE_TAB',
      flow_source: 'BIZ_WEB',
      tab: 'BUSINESS_USERS'
    }
  });

  // 9b) 预审非 NONE（如 TWO_FACTOR / ADMIN_APPROVAL / 缺失）-> ITEM_FAILED 且零写入（不触发 mutation）
  for (const blockedProcess of ['TWO_FACTOR', 'ADMIN_APPROVAL', '']) {
    calls.length = 0;
    reviewProcess = blockedProcess;
    const blockedRes = await transport({
      operation: 'removeBmMember',
      input: { bmId: '20001', businessUserId: '70002' },
      context: bmCtx,
      contract
    });
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.code, 'ITEM_FAILED');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].friendlyName, 'GetBusinessSensitiveActionEnumQuery');
  }

  // 9c) mutation 回显 ID 错配、缺失或仅 success: true -> RESULT_UNKNOWN
  reviewProcess = 'NONE';
  for (const badPayload of [
    { data: { business_settings_remove_business_user: { removed_business_user_id: '99999' } } },
    { data: { business_settings_remove_business_user: {} } },
    { data: { success: true } }
  ]) {
    mutationReply = badPayload;
    const failRes = await transport({
      operation: 'removeBmMember',
      input: { bmId: '20001', businessUserId: '70002' },
      context: bmCtx,
      contract
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 'RESULT_UNKNOWN');
  }

  // 9d) 非数字 memberId 或缺失 surfaceParams -> 零请求阻断
  calls.length = 0;
  const nonNumericRes = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: 'abc_member' },
    context: bmCtx,
    contract
  });
  assert.equal(nonNumericRes.ok, false);
  assert.equal(nonNumericRes.code, 'INVALID_INPUT');
  assert.equal(calls.length, 0);

  const noSurfaceContract = structuredClone(contract);
  delete noSurfaceContract.constants;
  const missingSurfaceRes = await transport({
    operation: 'removeBmMember',
    input: { bmId: '20001', businessUserId: '70002' },
    context: bmCtx,
    contract: noSurfaceContract
  });
  assert.equal(missingSurfaceRes.ok, false);
  assert.equal(missingSurfaceRes.code, 'CONTRACT_UNCONFIGURED');
  assert.equal(calls.length, 0);
});

test('10. removeBmAdAccount：扁平 2 键纯数字 adAccountID、14 位 removed_admarket_id 双 ID 判据与缺失 RESULT_UNKNOWN', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.writes.removeBmAdAccount;
  const bmId = '2000000000020001';
  const adAccountId = '1000000000040002';
  const assetUiId = '14000000040002';
  const bmCtx = { mode: 'live', accountId: '10001', bmId };

  let serverReply = {
    data: { business_settings_remove_ad_account: { removed_admarket_id: assetUiId } }
  };
  const calls = [];

  const transport = createBmSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async (_url, init) => {
      const friendlyName = init.body.get('fb_api_req_friendly_name');
      const docId = init.body.get('doc_id');
      const variables = JSON.parse(init.body.get('variables'));
      calls.push({ friendlyName, docId, variables });
      return Response.json(serverReply);
    }
  });

  // 10a) happy path: 16 位纯数字 adAccountID（无 act_），回执 14 位 removed_admarket_id !== adAccountID
  const okRes = await transport({
    operation: 'removeBmAdAccount',
    input: { bmId, adAccountId, ownership: 'client' },
    context: bmCtx,
    contract
  });
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.data, {
    bmId,
    adAccountId,
    removedAdmarketId: assetUiId,
    removed: true
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].friendlyName, 'BizKitSettingsRemoveAdAccountMutation');
  assert.equal(calls[0].docId, '24277713691817857');
  assert.equal(Object.hasOwn(calls[0].variables, 'input'), false);
  assert.deepEqual(calls[0].variables, {
    adAccountID: adAccountId,
    businessID: bmId
  });
  assert.equal(calls[0].variables.adAccountID.startsWith('act_'), false);

  // 10b) removed_admarket_id 缺失、非数字或仅 success: true -> RESULT_UNKNOWN
  for (const badPayload of [
    { data: { business_settings_remove_ad_account: { removed_admarket_id: '' } } },
    { data: { business_settings_remove_ad_account: { removed_admarket_id: 'not_numeric' } } },
    { data: { business_settings_remove_ad_account: {} } },
    { data: { success: true } }
  ]) {
    serverReply = badPayload;
    const failRes = await transport({
      operation: 'removeBmAdAccount',
      input: { bmId, adAccountId, ownership: 'client' },
      context: bmCtx,
      contract
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.code, 'RESULT_UNKNOWN');
  }

  // 10c) owned 保护零网络请求
  calls.length = 0;
  const ownedRes = await transport({
    operation: 'removeBmAdAccount',
    input: { bmId, adAccountId, ownership: 'owned' },
    context: bmCtx,
    contract
  });
  assert.equal(ownedRes.ok, false);
  assert.equal(ownedRes.code, 'OWNED_ASSET_PROTECTED');
  assert.equal(calls.length, 0);
});

test('11. bm-workbench：bm_connect 端到端 ssr-viewer-session 流程、令牌零落盘与终态清除及 7–8 秒回查延迟提示', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });

  const storage = makeMemoryStorage();
  const { storageArea, values: sessionStorageValues } = makeStorageArea();
  const rawToken = 'LIVE_SSR_INVITE_TOKEN_11';
  const inviteJoinId = '11111111-1111-4111-8111-111111111111';
  const urlJoinId = '22222222-2222-4222-8222-222222222222';
  let joined = false;
  let acceptPostCount = 0;

  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Operator' });
      if (u.pathname === '/v16.0/me/businesses') {
        const items = joined
          ? [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'Target BM' }]
          : [{ id: '20001', name: 'BM1' }];
        return Response.json({ data: items });
      }
      if (u.pathname === '/invitation/') {
        return new Response(
          buildInvitationSsrHtml({
            viewerId: '10001',
            props: {
              businessID: '20002',
              businessName: 'Target BM',
              inviteID: '55011',
              inviteJoinID: inviteJoinId,
              joinID: inviteJoinId,
              inviteeEmail: 'invitee@example.com',
              token: rawToken,
              userName: 'Alice Smith'
            }
          }),
          { status: 200 }
        );
      }
      if (u.pathname === '/business/invitation/login/') {
        acceptPostCount += 1;
        assert.equal(init.body.get('join_id'), inviteJoinId);
        assert.equal(init.body.get('user_preferred_business_email'), 'invitee@example.com');
        assert.equal(init.body.get('first_name'), 'Alice');
        assert.equal(init.body.get('last_name'), 'Smith');
        joined = true;
        return new Response('for (;;);{"__ar":1,"rid":"r1","payload":{},"lid":"l1"}', { status: 200 });
      }
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  const session = new WorkbenchSession(env.adapterFor, { storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  const life = new AbortController();
  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    sessionStorageArea: storageArea,
    locks: null,
    random: () => 0,
    opsQueue
  });

  const link = `https://business.facebook.com/invitation/?token=${rawToken}&chosen_account_type=1&invite_join_id=${inviteJoinId}&biz_login_source=biz_unified_f3_fb_login_button&join_id=${urlJoinId}`;
  const plan = await wb.reviewBmConnect(link);
  assert.equal(plan.ok, true);
  assert.equal(plan.sendCount, 1);

  const started = wb.confirmBmConnect(plan);
  for (let i = 0; i < 6; i += 1) await settle();

  assert.equal(acceptPostCount, 1);
  const entry = opsQueue.snapshot().entries.find(e => e.batch.id === started.batchId);
  assert.equal(entry.displayStatus, 'finished');
  assert.equal(entry.batch.items[0].status, 'success');
  assert.match(entry.batch.items[0].reason, /20002/);

  // 令牌、fb_dtsg、lsd、inviteeEmail、userName 零落盘到批次记录，且终态后从 sessionStorageArea 清除
  const persistedDump = JSON.stringify(
    Array.from({ length: storage.length }, (_, idx) => storage.getItem(storage.key(idx)))
  );
  assert.equal(persistedDump.includes(rawToken), false);
  assert.equal(persistedDump.includes('DTSG_INV_TEST'), false);
  assert.equal(persistedDump.includes('LSD_INV_TEST'), false);
  assert.equal(persistedDump.includes('invitee@example.com'), false);
  assert.equal(persistedDump.includes('Alice Smith'), false);
  assert.equal(sessionStorageValues['bm.connect.session-tokens.v1.10001'], undefined);
  life.abort();

  // 11b) ssr-viewer-session 缺少或错配 viewerId / 缺 businessId 时 fail-closed，严禁调用 acceptBmInvitation
  let badAcceptCalled = false;
  const badStorage = makeMemoryStorage();
  const { storageArea: badSessionArea } = makeStorageArea();
  const badSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (op === 'readBmInvitation') {
          return {
            ok: true,
            data: {
              identityMatched: true,
              identityVerificationMode: 'ssr-viewer-session',
              viewerId: '99999',
              invitedUserId: null,
              businessId: '20002',
              status: 'PENDING'
            }
          };
        }
        if (op === 'acceptBmInvitation') {
          badAcceptCalled = true;
          return { ok: true, data: { outcome: 'accepted', acknowledged: true, businessId: '20002' } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage: badStorage }
  );
  await badSession.verify({ mode: 'live' });
  const badOps = createOpsQueueAggregator();
  badOps.setScope({ mode: 'live', accountId: '10001' });
  const badLife = new AbortController();
  const badWb = createBmWorkbench({
    session: badSession,
    context: badSession.context,
    sessionSignal: badLife.signal,
    storage: badStorage,
    sessionStorageArea: badSessionArea,
    locks: null,
    random: () => 0,
    opsQueue: badOps
  });
  const badPlan = await badWb.reviewBmConnect(
    'https://business.facebook.com/invitation/?token=TOK_SSR_MISMATCH'
  );
  const badStarted = badWb.confirmBmConnect(badPlan);
  for (let i = 0; i < 4; i += 1) await settle();
  assert.equal(badAcceptCalled, false);
  const badEntry = badOps.snapshot().entries.find(e => e.batch.id === badStarted.batchId);
  assert.equal(badEntry.batch.items[0].status, 'failed');
  badLife.abort();

  // 11c) ensureRemoveMemberQueue.check 与 ensureRemoveAdAccountQueue.check 回查仍见目标时保留 unknown 并提示 7–8 秒延迟
  const delayStorage = makeMemoryStorage();
  const delaySession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'verifyIdentity') {
          return { ok: true, data: { accountId: '10001', bmId: '20001', role: 'A', businesses: [{ id: '20001', name: 'BM1' }] } };
        }
        if (op === 'removeBmMember') return { ok: true, data: { bmId: '20001', memberId: '70002', removed: true } };
        if (op === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: [{ kind: 'member', id: '70002', businessUserID: '70002', name: 'Member', canViewerRemoveResult: true }],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'removeBmAdAccount') return { ok: true, data: { bmId: '20001', adAccountId: '41002', removed: true } };
        if (op === 'listBmAdAccounts') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: [{ adAccountId: '41002', ownership: 'client', name: 'Client Ad' }],
              owned: [],
              client: [{ adAccountId: '41002', ownership: 'client', name: 'Client Ad' }],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    }),
    { storage: delayStorage }
  );
  await delaySession.verify({ mode: 'live' });
  const delayOps = createOpsQueueAggregator();
  delayOps.setScope({ mode: 'live', accountId: '10001' });
  const delayLife = new AbortController();
  const delayWb = createBmWorkbench({
    session: delaySession,
    context: delaySession.context,
    sessionSignal: delayLife.signal,
    storage: delayStorage,
    locks: null,
    random: () => 0,
    opsQueue: delayOps
  });
  const mPlan = await delayWb.reviewBmRemoveMembers({
    bmId: '20001',
    items: [{ kind: 'member', id: '70002', businessUserID: '70002', name: 'Member', canViewerRemoveResult: true }]
  });
  const mStarted = delayWb.confirmBmRemoveMembers(mPlan);
  const aPlan = await delayWb.reviewBmRemoveAdAccounts({
    bmId: '20001',
    items: [{ adAccountId: '41002', name: 'Client Ad', ownership: 'client' }]
  });
  const aStarted = delayWb.confirmBmRemoveAdAccounts(aPlan);
  for (let i = 0; i < 4; i += 1) await settle();

  const mEntry = delayOps.snapshot().entries.find(e => e.batch.id === mStarted.batchId);
  const aEntry = delayOps.snapshot().entries.find(e => e.batch.id === aStarted.batchId);
  assert.equal(mEntry.batch.items[0].status, 'unknown');
  assert.match(mEntry.batch.items[0].reason, /7–8 秒/);
  assert.match(mEntry.batch.items[0].reason, /回查/);
  assert.equal(aEntry.batch.items[0].status, 'unknown');
  assert.match(aEntry.batch.items[0].reason, /7–8 秒/);
  assert.match(aEntry.batch.items[0].reason, /回查/);
  delayLife.abort();
});
