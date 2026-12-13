import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';

import { createEnvironment } from '../extension/environment.mjs';
import { createBmWorkbench } from '../extension/features/bm-workbench.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { clearDiagnostics } from '../extension/session-diagnostics.mjs';
import { createSessionProvider } from '../extension/session-provider.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import {
  createBmSessionTransport,
  extractInvitationSsrContext
} from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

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

test('1. 门禁先于令牌拉取 + 异步拉取后二次门禁（callWwwGraphql / callBizGraphql / acceptBmInvitation）', async () => {
  const contracts = await readJSON('config/session-contracts.json');

  // 1a) page-session-transport callWwwGraphql
  {
    let currentUserId = '10001';
    let rev = 1;
    let dtsgCalls = 0;
    let fetchCalls = 0;
    let onDtsgFetch = null;

    const transport = createPageSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => currentUserId,
        getSessionRevision: () => rev,
        getDtsgTokens: async () => {
          dtsgCalls += 1;
          await onDtsgFetch?.();
          return { ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } };
        },
        invalidate: () => {}
      },
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({ data: { profile_switcher_comet_login: { id: '880001' } } });
      }
    });

    // Wrong scope, aborted signal, beforeSend stop -> zero dtsgCalls & zero fetchCalls
    const wrongScope = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880001' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(wrongScope.code, 'SCOPE_DENIED');
    assert.equal(dtsgCalls, 0);
    assert.equal(fetchCalls, 0);

    const ac1 = new AbortController();
    ac1.abort();
    const abortedPre = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880001' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      signal: ac1.signal,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(abortedPre.code, 'IDENTITY_UNVERIFIED');
    assert.equal(dtsgCalls, 0);
    assert.equal(fetchCalls, 0);

    const stoppedPre = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880001' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      beforeSend: () => ({ ok: false, code: 'RATE_LIMITED', message: 'paused' }),
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(stoppedPre.code, 'RATE_LIMITED');
    assert.equal(dtsgCalls, 0);
    assert.equal(fetchCalls, 0);

    // Account switch during async getDtsgTokens -> secondary gate blocks fetch
    onDtsgFetch = async () => { currentUserId = '10002'; };
    const raceSwitch = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880001' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(raceSwitch.code, 'IDENTITY_UNVERIFIED');
    assert.equal(dtsgCalls, 1);
    assert.equal(fetchCalls, 0);

    // Abort during async getDtsgTokens -> secondary gate blocks fetch
    currentUserId = '10001';
    const ac2 = new AbortController();
    onDtsgFetch = async () => { ac2.abort(); };
    const raceAbort = await transport({
      operation: 'switchPageProfile',
      input: { profileId: '880001' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      signal: ac2.signal,
      contract: contracts.writes.switchPageProfile
    });
    assert.equal(raceAbort.code, 'IDENTITY_UNVERIFIED');
    assert.equal(fetchCalls, 0);
  }

  // 1b) bm-session-transport callBizGraphql
  {
    let currentUserId = '10001';
    let rev = 1;
    let dtsgCalls = 0;
    let fetchCalls = 0;
    let onDtsgFetch = null;

    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => currentUserId,
        getSessionRevision: () => rev,
        getEaabToken: async () => {
          dtsgCalls += 1;
          await onDtsgFetch?.();
          return { ok: true, data: 'EAAB_TEST' };
        },
        getDtsgTokens: async () => {
          dtsgCalls += 1;
          await onDtsgFetch?.();
          return { ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } };
        },
        invalidate: () => {}
      },
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json({ success: true });
      }
    });

    const wrongScope = await transport({
      operation: 'cancelBmInvite',
      input: { bmId: '20002', inviteId: '90001' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      contract: contracts.writes.cancelBmInvite
    });
    assert.equal(wrongScope.code, 'SCOPE_DENIED');
    assert.equal(dtsgCalls, 0);
    assert.equal(fetchCalls, 0);

    const stoppedPre = await transport({
      operation: 'cancelBmInvite',
      input: { bmId: '20001', inviteId: '90001' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      beforeSend: () => ({ ok: false, code: 'SECURITY_CHALLENGE', message: 'paused' }),
      contract: contracts.writes.cancelBmInvite
    });
    assert.equal(stoppedPre.code, 'SECURITY_CHALLENGE');
    assert.equal(dtsgCalls, 0);
    assert.equal(fetchCalls, 0);

    // Revision bump during async getDtsgTokens -> secondary gate blocks fetch
    onDtsgFetch = async () => { rev = 2; };
    const raceRev = await transport({
      operation: 'cancelBmInvite',
      input: { bmId: '20001', inviteId: '90001' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      contract: contracts.writes.cancelBmInvite
    });
    assert.equal(raceRev.code, 'IDENTITY_UNVERIFIED');
    assert.equal(dtsgCalls, 1);
    assert.equal(fetchCalls, 0);
  }

  // 1c) bm-session-transport handleAcceptBmInvitation (strategy: 'form') race during getDtsgParams fallback
  {
    let currentUserId = '10001';
    let postCalls = 0;

    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => currentUserId,
        getSessionRevision: () => 1,
        getDtsgTokens: async () => {
          // Account switches while fetching fallback dtsg
          currentUserId = '10002';
          return { ok: true, data: { fbDtsg: 'NEW_USER_DTSG', lsd: 'NEW_USER_LSD' } };
        },
        invalidate: () => {}
      },
      fetchImpl: async () => {
        postCalls += 1;
        return Response.json({ __ar: 1, payload: { success: true } });
      }
    });

    const raceAccept = await transport({
      operation: 'acceptBmInvitation',
      input: {
        token: 'INV_TOKEN_1',
        businessId: '20002',
        inviteJoinId: 'ij_1',
        inviteeEmail: 'a@example.com',
        userName: 'Alice Smith'
      },
      context: { mode: 'live', accountId: '10001', bmId: 'ACCOUNT' },
      contract: contracts.writes.acceptBmInvitation
    });
    assert.equal(raceAccept.ok, false);
    assert.equal(raceAccept.code, 'IDENTITY_UNVERIFIED');
    assert.equal(postCalls, 0);
  }
});

test('2. 两处只读前置查询（GetBusinessSensitiveActionEnumQuery / ProfilePlusReauthPasswordStepQuery）传 GET 语义，HTTP 500 返 READ_FAILED', async () => {
  const contracts = await readJSON('config/session-contracts.json');

  // 2a) handleRemoveBmMember preflight GetBusinessSensitiveActionEnumQuery
  {
    let mode = 'http-500';
    let invalidated = 0;
    const calledOps = [];
    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 1,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => { invalidated += 1; }
      },
      fetchImpl: async (_url, init) => {
        const friendlyName = init.body.get('fb_api_req_friendly_name');
        calledOps.push(friendlyName);
        if (mode === 'http-500') return new Response('Server Error', { status: 500 });
        if (mode === 'bad-json') return new Response('not-json', { status: 200 });
        return Response.json({ error: { code: 2136001, challenge_type: 'reauth' } });
      }
    });

    for (const m of ['http-500', 'bad-json']) {
      mode = m;
      calledOps.length = 0;
      const res = await transport({
        operation: 'removeBmMember',
        input: { bmId: '20001', businessUserId: '90002' },
        context: { mode: 'live', accountId: '10001', bmId: '20001' },
        contract: contracts.writes.removeBmMember
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'READ_FAILED');
      assert.deepEqual(calledOps, ['GetBusinessSensitiveActionEnumQuery']);
    }

    mode = '2136001';
    const chgRes = await transport({
      operation: 'removeBmMember',
      input: { bmId: '20001', businessUserId: '90002' },
      context: { mode: 'live', accountId: '10001', bmId: '20001' },
      contract: contracts.writes.removeBmMember
    });
    assert.equal(chgRes.code, 'SECURITY_CHALLENGE');
    assert.equal(invalidated, 1);
  }

  // 2b) handleReauthPagePassword preflight ProfilePlusReauthPasswordStepQuery
  {
    let mode = 'http-500';
    let invalidated = 0;
    let encryptCalls = 0;
    const calledOps = [];
    const transport = createPageSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 1,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => { invalidated += 1; }
      },
      encryptPassword: async () => {
        encryptCalls += 1;
        return { ok: true, data: { envelope: '#PWD_BROWSER:5:1:ENV' } };
      },
      fetchImpl: async (_url, init) => {
        const friendlyName = init.body.get('fb_api_req_friendly_name');
        calledOps.push(friendlyName);
        if (mode === 'http-500') return new Response('Server Error', { status: 500 });
        if (mode === 'bad-json') return new Response('not-json', { status: 200 });
        return Response.json({ error: 2136001 });
      }
    });

    for (const m of ['http-500', 'bad-json']) {
      mode = m;
      calledOps.length = 0;
      const res = await transport({
        operation: 'reauthPagePassword',
        input: { profileId: '880001', password: 'secret' },
        context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
        contract: contracts.writes.reauthPagePassword
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, 'READ_FAILED');
      assert.deepEqual(calledOps, ['ProfilePlusReauthPasswordStepQuery']);
      assert.equal(encryptCalls, 0);
    }

    mode = '2136001';
    const chgRes = await transport({
      operation: 'reauthPagePassword',
      input: { profileId: '880001', password: 'secret' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      contract: contracts.writes.reauthPagePassword
    });
    assert.equal(chgRes.code, 'SECURITY_CHALLENGE');
    assert.equal(invalidated, 1);
  }
});

test('3. getActiveProfileId() 在 c_user 缺失时必须返回 null（不回退旧 previousAccount）', async () => {
  let cUserVal = null;
  let iUserVal = '880001';

  const provider = createSessionProvider({
    cookiesApi: {
      get: async ({ name }) => {
        if (name === 'c_user') return cUserVal ? { value: cUserVal } : null;
        if (name === 'i_user') return iUserVal ? { value: iUserVal } : null;
        return null;
      }
    }
  });

  // Fresh provider with missing c_user and stale i_user -> null
  assert.equal(await provider.getActiveProfileId(), null);

  // Logged in as 10001 with i_user 880001 -> returns 880001
  cUserVal = '10001';
  assert.equal(await provider.getCurrentUserId(), '10001');
  assert.equal(await provider.getActiveProfileId(), '880001');
  const revBefore = provider.getSessionRevision();

  // Logout: c_user disappears while stale i_user remains -> must return null without touching revision
  cUserVal = null;
  assert.equal(await provider.getActiveProfileId(), null);
  assert.equal(provider.getSessionRevision(), revBefore);
});

test('4. extractInvitationSsrContext 锚定 BusinessInvitationPageView 且 extractInvitationViewerId 全 "0" 不越界扫描', () => {
  // 4a) Unrelated module with bare businessID before BusinessInvitationPageView must not be matched
  const decoyPayload = {
    require: [
      ['OtherUnrelatedModule', 'init', [], [{ businessID: '99999', name: 'Decoy' }]],
      [
        'BusinessInvitationPageView.react',
        'render',
        [],
        [{
          businessID: '20002',
          businessName: 'Target BM',
          inviteID: '55001',
          inviteJoinID: 'ij-real-1',
          requestStatus: 1,
          inviteeEmail: 'invitee@example.com'
        }]
      ]
    ]
  };
  const nestedUserHtml = [
    '<!doctype html><html><head>',
    `<script type="application/json">${JSON.stringify({
      define: [['CurrentUserInitialData', [], { EXTRA: { nested: true }, USER_ID: '0', ACCOUNT_ID: '10001' }]]
    })}</script>`,
    `<script type="application/json">${JSON.stringify(decoyPayload)}</script>`,
    '</head></html>'
  ].join('');

  const extracted = extractInvitationSsrContext(nestedUserHtml);
  assert.ok(extracted);
  assert.equal(extracted.props.businessID, '20002');
  assert.equal(extracted.props.inviteID, '55001');
  assert.equal(extracted.viewerId, '10001');

  // 4b) Bare businessID without any invitation-specific keys must return null
  const bareBusinessOnlyHtml = `<script type="application/json">${JSON.stringify({
    require: [['BusinessInvitationPageView.react', 'render', [], [{ businessID: '99999' }]]]
  })}</script>`;
  assert.equal(extractInvitationSsrContext(bareBusinessOnlyHtml), null);

  // 4c) CurrentUserInitialData has all "0" -> viewerId MUST be null even if other parts of HTML contain USER_ID/ACCOUNT_ID
  const zeroViewerWithOtherIdsHtml = [
    '<!doctype html><html><head>',
    '<script type="application/json">{"define":[["CurrentUserInitialData",[],{"USER_ID":"0","ACCOUNT_ID":"0"}]]}</script>',
    '<script>var other = {"ACCOUNT_ID":"10001","USER_ID":"10001"};</script>',
    `<script type="application/json">${JSON.stringify({
      require: [['BusinessInvitationPageView.react', 'render', [], [{
        businessID: '20002',
        inviteID: '55001',
        inviteJoinID: 'ij-1',
        requestStatus: 1
      }]]]
    })}</script>`,
    '</head></html>'
  ].join('');
  const zeroRes = extractInvitationSsrContext(zeroViewerWithOtherIdsHtml);
  assert.ok(zeroRes);
  assert.equal(zeroRes.viewerId, null);
});

test('5. listBmPeopleAndInvites 续页 catch 遇 AbortError 或 revision 变更返回 IDENTITY_UNVERIFIED', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const contract = contracts.reads.listBmPeopleAndInvites;
  const bmCtx = { mode: 'live', accountId: '10001', bmId: '20001' };

  const ssrHtml = (() => {
    const payload = {
      require: [['RelayPrefetchedStreamCache', 'next', [], [{
        __bbox: {
          require: [['RelayPrefetchedStreamCache', 'next', [], {
            __bbox: {
              result: {
                data: {
                  business: {
                    id: '20001',
                    business_users_and_invitations: {
                      edges: [{
                        node: {
                          __typename: 'BusinessUser',
                          id: '70001',
                          businessUserID: '70001',
                          name: 'User 1',
                          roleColumn: { permitted_business_account_tasks: [{ task_id: '926381894526285' }] },
                          statusColumn: { can_viewer_remove_result: true },
                          actionsColumn: { email: 'u1@example.com' }
                        }
                      }],
                      page_info: { has_next_page: true, end_cursor: 'cur_p2' }
                    }
                  }
                }
              }
            }
          }]]
        }
      }]]]
    };
    return `<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`;
  })();

  const makePage1Json = () => Response.json({
    data: {
      node: {
        id: '20001',
        business_users_and_invitations: {
          edges: [{
            node: {
              __typename: 'BusinessUser',
              id: '70001',
              businessUserID: '70001',
              name: 'User 1',
              roleColumn: { permitted_business_account_tasks: [{ task_id: '926381894526285' }] },
              statusColumn: { can_viewer_remove_result: true },
              actionsColumn: { email: 'u1@example.com' }
            }
          }],
          page_info: { has_next_page: true, end_cursor: 'cur_p2' }
        }
      }
    }
  });

  // 5a) AbortError during page 2 GraphQL fetch -> IDENTITY_UNVERIFIED
  {
    const ac = new AbortController();
    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 1,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => {}
      },
      fetchImpl: async (_url, init) => {
        const vars = JSON.parse(init.body.get('variables'));
        if (vars.cursor === null) {
          return makePage1Json();
        }
        ac.abort();
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
    });

    const res = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      signal: ac.signal,
      contract
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'IDENTITY_UNVERIFIED');
  }

  // 5b) Session revision change during page 2 GraphQL fetch -> IDENTITY_UNVERIFIED
  {
    let rev = 1;
    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => rev,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => {}
      },
      fetchImpl: async (_url, init) => {
        const vars = JSON.parse(init.body.get('variables'));
        if (vars.cursor === null) {
          return makePage1Json();
        }
        rev = 2;
        throw new TypeError('network reset');
      }
    });

    const res = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'IDENTITY_UNVERIFIED');
  }

  // 5c) Normal network error (same revision, not aborted) preserves page 1 with complete: false
  {
    const transport = createBmSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 1,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => {}
      },
      fetchImpl: async (_url, init) => {
        const vars = JSON.parse(init.body.get('variables'));
        if (vars.cursor === null) {
          return makePage1Json();
        }
        throw new TypeError('transient socket error');
      }
    });

    const res = await transport({
      operation: 'listBmPeopleAndInvites',
      input: { bmId: '20001' },
      context: bmCtx,
      contract
    });
    assert.equal(res.ok, true);
    assert.equal(res.data.complete, false);
    assert.equal(res.data.items.length, 1);
  }
});

test('6. bm_connect 回查遇 INVALID/ALREADY_ACCEPTED 且带 businessId 时先查 listBusinesses 核验', async () => {
  const runCheckCase = async ({ inviteStatus, businessId, listResponse }) => {
    const storage = makeMemoryStorage();
    let listCalls = 0;
    let firstRead = true;
    const session = new WorkbenchSession(
      () => ({
        availability: () => ({ ok: true }),
        execute: async (operation, input) => {
          if (operation === 'verifyIdentity') {
            return {
              ok: true,
              data: {
                accountId: '10001',
                accountName: 'Operator',
                bmId: '20001',
                bmName: 'BM1',
                role: 'A',
                businesses: [{ id: '20001', name: 'BM1' }]
              }
            };
          }
          if (operation === 'readBmInvitation') {
            if (firstRead) {
              firstRead = false;
              // Initial submit readBmInvitation has no businessId (simulating legacy/partial evidence)
              // or returns PENDING, then acceptBmInvitation returns RESULT_UNKNOWN (disconnect).
              return {
                ok: true,
                data: {
                  identityMatched: true,
                  invitedUserId: '10001',
                  status: 'PENDING',
                  inviteJoinId: 'ij_1',
                  inviteeEmail: 'a@example.com',
                  userName: 'Alice Smith'
                }
              };
            }
            return {
              ok: true,
              data: {
                identityMatched: true,
                invitedUserId: '10001',
                ...(businessId ? { businessId } : {}),
                status: inviteStatus
              }
            };
          }
          if (operation === 'acceptBmInvitation') {
            return { ok: false, code: 'RESULT_UNKNOWN', message: '断连待核验' };
          }
          if (operation === 'listBusinesses') {
            listCalls += 1;
            assert.deepEqual(input, { bmIds: [businessId] });
            return listResponse;
          }
          return { ok: true, data: {} };
        }
      }),
      { storage }
    );

    const auth = await session.verify({ mode: 'live' });
    assert.equal(auth.ok, true);

    const opsQueue = createOpsQueueAggregator();
    opsQueue.setScope({ mode: 'live', accountId: '10001' });

    const wb = createBmWorkbench({
      session,
      context: auth.context,
      storage,
      locks: null,
      random: () => 0,
      opsQueue
    });

    const plan = await wb.reviewBmConnect('https://business.facebook.com/invitation/?token=TOK_CHECK_1');
    assert.equal(plan.ok, true);
    const { batchId } = await wb.confirmBmConnect(plan);
    await settle();
    await settle();

    // Re-check simulates reopening/manual check after disconnect
    const entry = opsQueue.snapshot().entries.find(e => e.batch.id === batchId);
    await entry.queue.check(batchId);
    const updatedEntry = opsQueue.snapshot().entries.find(e => e.batch.id === batchId);
    const row = updatedEntry.batch.items[0];
    return { row, listCalls };
  };

  // 6a) INVALID + businessId present in listBusinesses -> success
  {
    const { row, listCalls } = await runCheckCase({
      inviteStatus: 'INVALID',
      businessId: '20002',
      listResponse: { ok: true, data: { items: [{ id: '20002', name: 'Target BM' }], complete: true, page_info: { has_next_page: false } } }
    });
    assert.equal(listCalls, 1);
    assert.equal(row.status, 'success');
    assert.match(row.reason, /已加入（BM 20002）/);
  }

  // 6b) ALREADY_ACCEPTED + businessId NOT in complete listBusinesses -> item-error reason (过期/失效/已接受)
  {
    const { row, listCalls } = await runCheckCase({
      inviteStatus: 'ALREADY_ACCEPTED',
      businessId: '20002',
      listResponse: { ok: true, data: { items: [], complete: true, page_info: { has_next_page: false } } }
    });
    assert.equal(listCalls, 1);
    assert.equal(row.status, 'unknown');
    assert.match(row.reason, /过期\/失效\/已接受/);
  }

  // 6c) INVALID + businessId + incomplete listBusinesses -> remains unknown with pending-verify reason
  {
    const { row, listCalls } = await runCheckCase({
      inviteStatus: 'INVALID',
      businessId: '20002',
      listResponse: { ok: true, data: { items: [], complete: false, page_info: { has_next_page: true } } }
    });
    assert.equal(listCalls, 1);
    assert.equal(row.status, 'unknown');
    assert.match(row.reason, /暂未在 BM 列表中查到加入记录/);
  }

  // 6d) INVALID without businessId -> item-error reason directly without calling listBusinesses
  {
    const { row, listCalls } = await runCheckCase({
      inviteStatus: 'INVALID',
      businessId: null,
      listResponse: { ok: true, data: { items: [] } }
    });
    assert.equal(listCalls, 0);
    assert.equal(row.status, 'unknown');
    assert.match(row.reason, /过期\/失效\/已接受/);
  }
});

test('7. 主页取消邀请五项互证拦截、readMetaJsonResponse 安全整数收紧与 BM ADMIN 过时文案清理', async () => {
  const contracts = await readJSON('config/session-contracts.json');

  // 7a) page-workbench cancelPendingPageInvite 5-way identity check in live & fixture modes
  {
    const storage = makeMemoryStorage();
    const { storageArea } = makeStorageArea();
    let writeCalls = 0;
    const session = new WorkbenchSession(
      () => ({
        availability: () => ({ ok: true }),
        execute: async operation => {
          if (operation === 'verifyIdentity') {
            return {
              ok: true,
              data: {
                accountId: '10001',
                accountName: 'Owner',
                bmId: '20001',
                bmName: 'BM1',
                role: 'A',
                businesses: [{ id: '20001', name: 'BM1' }]
              }
            };
          }
          if (operation === 'listPages') {
            return {
              ok: true,
              data: {
                items: [{ pageInternalId: '770001', profileId: '880001', name: 'Page 1' }],
                pageCount: 1,
                page_info: { has_next_page: false, end_cursor: null },
                complete: true
              }
            };
          }
          if (operation === 'switchPageProfile' || operation === 'cancelPageAdminInvite') {
            writeCalls += 1;
          }
          return { ok: true, data: {} };
        }
      }),
      { storage }
    );

    await session.verify({ mode: 'live' });
    const model = createPageWorkbench({
      session,
      context: session.context,
      storage,
      storageArea,
      locks: null
    });
    await model.updatePages({ scope: 'all' });

    // Missing profileId in live mode -> READ_FAILED & zero write calls
    const missingProfile = await model.cancelPendingPageInvite({
      pageInternalId: '770999',
      invite: { inviteId: '91001', cancellable: true }
    });
    assert.equal(missingProfile.ok, false);
    assert.equal(missingProfile.code, 'READ_FAILED');

    // Mismatched (pageInternalId, profileId) against loaded pages -> READ_FAILED & zero write calls
    const mismatchLive = await model.cancelPendingPageInvite({
      pageInternalId: '770001',
      profileId: '880999',
      invite: { inviteId: '91001', cancellable: true }
    });
    assert.equal(mismatchLive.ok, false);
    assert.equal(mismatchLive.code, 'READ_FAILED');
    assert.equal(writeCalls, 0);

    // Fixture mode with mismatched dual IDs -> READ_FAILED & zero write calls
    await session.verify({ mode: 'fixture' });
    const fixModel = createPageWorkbench({
      session,
      context: session.context,
      storage,
      storageArea,
      locks: null
    });
    await fixModel.updatePages({ scope: 'all' });
    const mismatchFixture = await fixModel.cancelPendingPageInvite({
      pageInternalId: '770001',
      profileId: '880999',
      invite: { inviteId: '91001', cancellable: true }
    });
    assert.equal(mismatchFixture.ok, false);
    assert.equal(mismatchFixture.code, 'READ_FAILED');
    assert.equal(writeCalls, 0);
  }

  // 7b) handleCancelPageAdminInvite 5-way identity check + readMetaJsonResponse Number.isSafeInteger
  {
    let fetchCalls = 0;
    let bodyPayload = null;
    const transport = createPageSessionTransport({
      sessionProvider: {
        getCurrentUserId: async () => '10001',
        getSessionRevision: () => 1,
        getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
        invalidate: () => {}
      },
      fetchImpl: async () => {
        fetchCalls += 1;
        return Response.json(bodyPayload);
      }
    });

    const badInternalId = await transport({
      operation: 'cancelPageAdminInvite',
      input: { inviteId: '91001', profileId: '880001', pageInternalId: 'not-numeric' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      contract: contracts.writes.cancelPageAdminInvite
    });
    assert.equal(badInternalId.ok, false);
    assert.equal(badInternalId.code, 'READ_FAILED');
    assert.equal(fetchCalls, 0);

    // Non-safe-integer body.error (1.5) must NOT be treated as an error code
    bodyPayload = {
      error: 1.5,
      data: {
        cancel_profile_plus_admin_invite: {
          id: '880001',
          outgoing_core_app_admin_invites: [],
          outgoing_limited_access_role_admin_invites: []
        }
      }
    };
    const nonSafeRes = await transport({
      operation: 'cancelPageAdminInvite',
      input: { inviteId: '91001', profileId: '880001', pageInternalId: '770001' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      contract: contracts.writes.cancelPageAdminInvite
    });
    assert.equal(nonSafeRes.ok, true);

    // Safe integer 2136001 still triggers SECURITY_CHALLENGE
    bodyPayload = { error: 2136001 };
    const safeErrRes = await transport({
      operation: 'cancelPageAdminInvite',
      input: { inviteId: '91001', profileId: '880001', pageInternalId: '770001' },
      context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
      contract: contracts.writes.cancelPageAdminInvite
    });
    assert.equal(safeErrRes.ok, false);
    assert.equal(safeErrRes.code, 'SECURITY_CHALLENGE');
  }

  // 7c) bm-workbench reviewBmInvite updated ADMIN missing task_id message (no stale "待补全 10 个")
  {
    const storage = makeMemoryStorage();
    const { storageArea } = makeStorageArea();
    const env = await createEnvironment({
      readJSON: async file => {
        const data = await readJSON(file);
        if (file.endsWith('session-contracts.json')) {
          const cloned = structuredClone(data);
          delete cloned.writes.inviteBmMember.constants.roleTaskIds.ADMIN;
          return cloned;
        }
        return data;
      },
      storageArea,
      cookiesApi: { get: async () => ({ value: '10001' }) },
      fetchImpl: async (url, init) => {
        const u = new URL(String(url));
        if (u.pathname.includes('bootloader-endpoint')) {
          return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG"}] ["LSD",[],{"token":"LSD"}]');
        }
        if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Operator' });
        if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
        if (u.pathname === '/api/graphql/' && init?.body?.get?.('fb_api_req_friendly_name') === 'BizKitSettingsPeopleTableListPaginationQuery') {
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
        if (u.pathname === '/latest/settings/business_users') {
          const payload = {
            require: [['RelayPrefetchedStreamCache', 'next', [], [{
              __bbox: {
                require: [['RelayPrefetchedStreamCache', 'next', [], {
                  __bbox: {
                    result: {
                      data: {
                        business: {
                          id: '20001',
                          business_users_and_invitations: {
                            edges: [],
                            page_info: { has_next_page: false, end_cursor: null }
                          }
                        }
                      }
                    }
                  }
                }]]
              }
            }]]]
          };
          return new Response(`<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`, { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${u.href}`);
      }
    });

    const session = new WorkbenchSession(env.adapterFor, { storage });
    const auth = await session.verify({ mode: 'live' });
    assert.equal(auth.ok, true);

    const wb = createBmWorkbench({
      session,
      context: auth.context,
      storage,
      locks: null
    });
    const review = await wb.reviewBmInvite({
      bmIds: ['20001'],
      emailsText: 'new-admin@example.com',
      role: 'ADMIN'
    });
    assert.equal(review.ok, true);
    assert.equal(review.canConfirm, false);
    assert.equal(review.groups[0].gateMessage, '当前邀请契约缺少所选角色（ADMIN）的 task_id 配置，已保守阻断');
    assert.equal(review.groups[0].gateMessage.includes('待补全 10 个'), false);
  }
});
