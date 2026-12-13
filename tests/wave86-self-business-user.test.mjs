import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { BM_SESSION_OPERATIONS, ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { fixtureHandlers, resetBmFixtureState } from '../extension/features/bm-fixtures.mjs';
import { classifyBmRemovablePerson, createBmWorkbench } from '../extension/features/bm-workbench.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

const readJSON = async path => JSON.parse(await readFile(new URL('../extension/' + path, import.meta.url), 'utf8'));

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

test('1. readSelfBusinessUsers 双向契约校验、非法配置 fail-closed 与测试夹具', async () => {
  resetBmFixtureState();
  const [contracts, bmContracts] = await Promise.all([
    readJSON('config/session-contracts.json'),
    readJSON('features/bm-management.contracts.json')
  ]);

  assert.equal(BM_SESSION_OPERATIONS.has('readSelfBusinessUsers'), true);
  assert.equal(Object.hasOwn(bmContracts.fixture.reads, 'readSelfBusinessUsers'), true);

  const def = contracts.reads.readSelfBusinessUsers;
  assert.equal(def.channel, 'browser-session');
  assert.equal(def.operation, 'readSelfBusinessUsers');
  assert.equal(def.apiVersion, 'v18.0');
  assert.equal(def.method, 'GET');
  assert.equal(def.strategy, 'graph');
  assert.equal(def.token, 'EAAI');
  assert.deepEqual(def.fallbackTokens, ['EAAB']);
  assert.deepEqual(def.path, ['me', 'business_users']);

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: { readSelfBusinessUsers: def } },
    writes: { version: 1, operations: {} },
    transport: async () => ({ ok: true })
  });
  assert.equal(adapter.availability('readSelfBusinessUsers').ok, true);

  // 非法 strategy / path / method 必须 fail-closed 返回 CONTRACT_UNCONFIGURED
  for (const mutate of [
    c => { c.strategy = 'graphql'; },
    c => { c.path = ['me', 'businesses']; },
    c => { c.method = 'POST'; }
  ]) {
    const bad = structuredClone(def);
    mutate(bad);
    const badAdapter = new ContractTransportAdapter({
      mode: 'live',
      reads: { version: 1, operations: { readSelfBusinessUsers: bad } },
      writes: { version: 1, operations: {} },
      transport: async () => assert.fail('invalid contract must not reach transport')
    });
    assert.equal(badAdapter.availability('readSelfBusinessUsers').code, 'CONTRACT_UNCONFIGURED');
  }

  // 测试夹具校验
  const fixRes = fixtureHandlers.readSelfBusinessUsers({}, { mode: 'fixture', accountId: '10001' });
  assert.equal(fixRes.complete, true);
  assert.equal(fixRes.byBmId['20001'].businessUserId, '70001');
  assert.equal(fixRes.byBmId['20003'].businessUserId, '70201');
});

test('2. handleReadSelfBusinessUsers 分页、纯内存缓存命中、TTL/revision 失效、onAuthFailure 清空与停发', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const def = contracts.reads.readSelfBusinessUsers;

  let currentNow = 1_760_000_000_000;
  let currentRev = 1;
  let currentUserId = '10001';
  let fetchCount = 0;
  let mode = 'two-pages';

  const prevLs = globalThis.localStorage;
  const ls = makeMemoryStorage();
  globalThis.localStorage = ls;

  try {
    const transport = createBmSessionTransport({
      now: () => currentNow,
      sessionProvider: {
        getCurrentUserId: async () => currentUserId,
        getSessionRevision: () => currentRev,
        getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_SYNTH_TEST' } }),
        getEaabToken: async () => ({ ok: true, data: 'EAAB_SYNTH_TEST' }),
        invalidate: () => {}
      },
      fetchImpl: async (_url, init) => {
        fetchCount += 1;
        const after = init.body.get('after');
        if (mode === 'http-401') {
          return new Response('Unauthorized', { status: 401 });
        }
        if (mode === 'bad-paging') {
          return Response.json({
            data: [{ id: '70101', business: { id: '20001' }, email: 'a@fixture.test', name: 'A' }],
            paging: { cursors: { after: 'dup_cur' }, next: 'https://adsmanager-graph.facebook.com/v18.0/me/business_users?after=dup_cur' }
          });
        }
        if (mode === 'bad-paging-loop') {
          if (!after) {
            return Response.json({
              data: [{ id: '70101', business: { id: '20001' } }],
              paging: { cursors: { after: 'cur_loop' }, next: 'https://adsmanager-graph.facebook.com/v18.0/me/business_users?after=cur_loop' }
            });
          }
          return Response.json({
            data: [{ id: '70102', business: { id: '20003' } }],
            paging: { cursors: { after: 'cur_loop' }, next: 'https://adsmanager-graph.facebook.com/v18.0/me/business_users?after=cur_loop' }
          });
        }
        if (!after) {
          return Response.json({
            data: [
              { id: '70888', business: { id: '20001' }, email: 'bm1-self@fixture.test', name: 'BM Alias One' },
              { id: 'bad_id', business: { id: '20099' } }
            ],
            paging: { cursors: { after: 'cur_page_2' }, next: 'https://adsmanager-graph.facebook.com/v18.0/me/business_users?after=cur_page_2' }
          });
        }
        return Response.json({
          data: [
            { id: '70999', business: { id: '20003' }, email: 'bm3-self@fixture.test', name: 'BM Alias Three' }
          ],
          paging: { cursors: { after: 'cur_end' } }
        });
      }
    });

    const ctx = { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' };

    // 1) 并发请求走 inflight 去重，仅发起 2 次 HTTP（第 1 页 + 第 2 页），且不写 localStorage
    const [r1, r2] = await Promise.all([
      transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def }),
      transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def })
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(fetchCount, 2);
    assert.equal(r1.data.complete, true);
    assert.equal(r1.data.count, 2);
    assert.deepEqual(r1.data.byBmId['20001'], {
      businessUserId: '70888',
      bmId: '20001',
      email: 'bm1-self@fixture.test',
      name: 'BM Alias One'
    });
    assert.deepEqual(r1.data.byBmId['20003'], {
      businessUserId: '70999',
      bmId: '20003',
      email: 'bm3-self@fixture.test',
      name: 'BM Alias Three'
    });
    assert.equal(ls.length, 0);

    // 2) 缓存命中时不发 HTTP，但仍执行 verifyScopeAndGate / beforeSend
    const rCached = await transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def });
    assert.equal(rCached.ok, true);
    assert.equal(fetchCount, 2);

    const blockedByGate = await transport({
      operation: 'readSelfBusinessUsers',
      input: {},
      context: ctx,
      contract: def,
      beforeSend: () => ({ ok: false, code: 'RATE_LIMITED', message: '等待中' })
    });
    assert.equal(blockedByGate.ok, false);
    assert.equal(blockedByGate.code, 'RATE_LIMITED');

    // 3) TTL 到期后重新请求
    currentNow += 5 * 60 * 1000 + 1;
    const rExpired = await transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def });
    assert.equal(rExpired.ok, true);
    assert.equal(fetchCount, 4);

    // 4) revision 变更导致缓存键失效
    currentRev = 2;
    const rNewRev = await transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def });
    assert.equal(rNewRev.ok, true);
    assert.equal(fetchCount, 6);

    // 5) onAuthFailure（HTTP 401）触发时立即清空缓存与停发
    mode = 'http-401';
    const r401 = await transport({
      operation: 'readSelfBusinessUsers',
      input: { forceRefresh: true },
      context: ctx,
      contract: def
    });
    assert.equal(r401.ok, false);
    assert.equal(r401.code, 'AUTH_EXPIRED');
    assert.equal(fetchCount, 7);

    // 缓存已被清空，恢复正常后必须重新请求
    mode = 'two-pages';
    const rAfter401 = await transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def });
    assert.equal(rAfter401.ok, true);
    assert.equal(fetchCount, 9);

    // 6) 游标循环必须 fail-closed 返回 READ_FAILED
    currentRev = 3;
    mode = 'bad-paging-loop';
    const rLoop = await transport({ operation: 'readSelfBusinessUsers', input: {}, context: ctx, contract: def });
    assert.equal(rLoop.ok, false);
    assert.equal(rLoop.code, 'READ_FAILED');
  } finally {
    globalThis.localStorage = prevLs;
  }
});

test('3. BusinessUser.id !== c_user 且姓名不同/无邮箱时，准确识别当前账号（含叠加审批移除中）并阻断 SELF_REMOVAL_BLOCKED', async t => {
  const contracts = await readJSON('config/session-contracts.json');
  const storage = makeMemoryStorage();
  let peopleMode = 'normal';
  let selfUserMode = 'normal';
  let currentRev = 1;

  const bmTransport = createBmSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => '10001',
      getSessionRevision: () => currentRev,
      getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_SYNTH_TEST' } }),
      getEaabToken: async () => ({ ok: true, data: 'EAAB_SYNTH_TEST' }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      invalidate: () => {}
    },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith('/me/business_users')) {
        if (selfUserMode === 'challenge') {
          return Response.json({
            error: { code: 2136001, message: 'Security check required' }
          });
        }
        return Response.json({
          data: [
            {
              id: '70888',
              business: { id: '20001' },
              email: 'bm-alias@fixture.test',
              name: 'BM Alias Name'
            }
          ],
          paging: { cursors: {} }
        });
      }
      if (u.pathname.includes('/api/graphql/') && init?.body?.get?.('fb_api_req_friendly_name') === 'BizKitSettingsPeopleTableListPaginationQuery') {
        return Response.json({
          data: {
            node: {
              id: '20001',
              business_users_and_invitations: {
                edges: [
                  {
                    node: { __typename: 'BusinessUser', id: '70888' },
                    nameColumn: { name: 'BM Alias Name' },
                    roleColumn: { primary_access_summary: '完全访问权限' },
                    statusColumn: {
                      can_viewer_remove_result: true,
                      has_admin_removal_under_integrity_review: true,
                      pending_business_sars: [{ action_type: 'BUSINESS_REMOVE_USER', review_id: '9501' }]
                    },
                    actionsColumn: { businessUserID: '70888', email: '' }
                  },
                  {
                    node: { __typename: 'BusinessUser', id: '70900' },
                    nameColumn: { name: 'Colleague User' },
                    roleColumn: { primary_access_summary: '基本权限' },
                    statusColumn: { can_viewer_remove_result: true },
                    actionsColumn: { businessUserID: '70900', email: 'colleague@fixture.test' }
                  }
                ],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      throw new Error(`Unexpected URL: ${u.href}`);
    }
  });

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: {
      version: 1,
      operations: {
        verifyIdentity: contracts.reads.verifyIdentity,
        readSelfBusinessUsers: contracts.reads.readSelfBusinessUsers,
        listBmPeopleAndInvites: contracts.reads.listBmPeopleAndInvites
      }
    },
    writes: { version: 1, operations: { removeBmMember: contracts.writes.removeBmMember } },
    transport: async ({ operation, input, context, contract, signal }) => {
      if (operation === 'verifyIdentity') {
        // 注意：context 中故意不包含 accountEmail，且 accountName 与 BM 内姓名完全不同
        return {
          ok: true,
          data: {
            accountId: '10001',
            accountName: 'Personal Display Name',
            bmId: '20001',
            bmName: '星河工作室',
            role: 'A',
            businesses: [{ id: '20001', name: '星河工作室', permittedRoles: ['ADMIN'] }]
          }
        };
      }
      return bmTransport({ operation, input, context, contract, signal });
    }
  });

  const session = new WorkbenchSession(() => adapter, { storage });
  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const life = new AbortController();
  t.after(() => life.abort());

  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    opsQueue: createOpsQueueAggregator()
  });

  const loaded = await wb.loadBmPeopleAndInvites('20001');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.items.length, 2);

  const [selfRow, colleagueRow] = loaded.items;
  assert.equal(selfRow.id, '70888');
  assert.equal(selfRow.isCurrentAccount, true);
  assert.equal(selfRow.hasAdminRemovalUnderIntegrityReview, true);
  assert.equal(selfRow.removable, false);
  assert.equal(selfRow.blockCode, 'SELF_REMOVAL_BLOCKED');

  assert.equal(colleagueRow.isCurrentAccount, false);
  assert.equal(colleagueRow.removable, true);

  // 即使绕过 UI 传入未标注 isCurrentAccount 的原始行，reviewBmRemoveMembers 仍先注入 selfBusinessUserId 并拦截
  const directReviewSelf = await wb.reviewBmRemoveMembers({
    bmId: '20001',
    items: [{ kind: 'member', id: '70888', businessUserID: '70888', name: 'BM Alias Name' }]
  });
  assert.equal(directReviewSelf.ok, false);
  assert.equal(directReviewSelf.code, 'SELF_REMOVAL_BLOCKED');

  const directReviewColleague = await wb.reviewBmRemoveMembers({
    bmId: '20001',
    items: [colleagueRow]
  });
  assert.equal(directReviewColleague.ok, true);
  assert.equal(directReviewColleague.sendCount, 1);

  // GLOBAL_STOP_CODES 熔断透传测试（切换 revision 避开传输层缓存，新建工作台触发未缓存分支）
  currentRev = 2;
  const wbChallenge = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null,
    opsQueue: createOpsQueueAggregator()
  });
  selfUserMode = 'challenge';
  const challengeRes = await wbChallenge.loadBmPeopleAndInvites('20001');
  assert.equal(challengeRes.ok, false);
  assert.equal(challengeRes.code, 'SECURITY_CHALLENGE');

  // Real React BmRemoveAuthFlow UI check: 当前账号禁选，无重复红标「不可移除」
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();
  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => !app.byId('bm-action-remove-auth').disabled, { label: 'remove auth enabled' });
  app.click('#bm-action-remove-auth');
  await app.waitFor(() => app.$$('input[data-remove-key]').length > 0, { label: 'remove auth loaded' });

  const selfCheckbox = app.$$('input[data-remove-key]').find(cb => /当前账号/.test(cb.closest('label')?.textContent || ''));
  assert.ok(selfCheckbox, '当前账号复选框应存在');
  assert.equal(selfCheckbox.disabled, true);
  assert.equal(app.text(selfCheckbox.closest('label')).includes('不可移除'), false);
});

test('4. 未配置 readSelfBusinessUsers 或非致命 READ_FAILED 时，优雅降级不阻断人员列表与移除审核', async t => {
  const storage = makeMemoryStorage();
  const session = new WorkbenchSession(
    () => ({
      availability(op) {
        if (op === 'readSelfBusinessUsers') return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: '未配置' };
        return { ok: true };
      },
      async execute(operation) {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '操作员 A',
              bmId: '20001',
              bmName: '星河工作室',
              role: 'A',
              businesses: [{ id: '20001', name: '星河工作室', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: [
                { kind: 'member', id: '70001', businessUserID: '10001', name: '操作员 A', roleSummary: '完全访问权限' },
                { kind: 'member', id: '70002', businessUserID: '70002', name: '成员 B', roleSummary: '基本权限' }
              ],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: operation };
      }
    }),
    { storage }
  );

  const auth = await session.verify({ mode: 'live' });
  assert.equal(auth.ok, true);

  const life = new AbortController();
  t.after(() => life.abort());

  const wb = createBmWorkbench({
    session,
    context: auth.context,
    sessionSignal: life.signal,
    storage,
    locks: null
  });

  const loaded = await wb.loadBmPeopleAndInvites('20001');
  assert.equal(loaded.ok, true);
  assert.equal(loaded.items[0].isCurrentAccount, true);
  assert.equal(loaded.items[1].isCurrentAccount, false);

  const reviewed = await wb.reviewBmRemoveMembers({ bmId: '20001', items: [loaded.items[1]] });
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.sendCount, 1);

  // 非致命 READ_FAILED 同样优雅降级
  const nonFatalSession = new WorkbenchSession(
    () => ({
      availability: () => ({ ok: true }),
      async execute(operation) {
        if (operation === 'verifyIdentity') {
          return {
            ok: true,
            data: {
              accountId: '10001',
              accountName: '操作员 A',
              bmId: '20001',
              bmName: '星河工作室',
              role: 'A',
              businesses: [{ id: '20001', name: '星河工作室', permittedRoles: ['ADMIN'] }]
            }
          };
        }
        if (operation === 'readSelfBusinessUsers') {
          return { ok: false, code: 'READ_FAILED', message: '临时网络错误' };
        }
        if (operation === 'listBmPeopleAndInvites') {
          return {
            ok: true,
            data: {
              bmId: '20001',
              items: [{ kind: 'member', id: '70002', businessUserID: '70002', name: '成员 B', roleSummary: '基本权限' }],
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: operation };
      }
    }),
    { storage: makeMemoryStorage() }
  );

  const auth2 = await nonFatalSession.verify({ mode: 'live' });
  const wb2 = createBmWorkbench({
    session: nonFatalSession,
    context: auth2.context,
    sessionSignal: life.signal,
    storage: makeMemoryStorage(),
    locks: null
  });
  const loaded2 = await wb2.loadBmPeopleAndInvites('20001');
  assert.equal(loaded2.ok, true);
  assert.equal(loaded2.items.length, 1);
  assert.equal(loaded2.items[0].removable, true);
});
