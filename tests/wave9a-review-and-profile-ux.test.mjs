import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { createMetaSessionTransport } from '../extension/meta-session-transport.mjs';
import {
  classifyBmRemovablePerson,
  createBmWorkbench
} from '../extension/features/bm-workbench.mjs';
import { createPageWorkbench } from '../extension/features/page-workbench.mjs';
import { createBmSessionTransport } from '../extension/transports/bm-session-transport.mjs';
import { createPageSessionTransport } from '../extension/transports/page-session-transport.mjs';
import { createOpsQueueAggregator } from '../extension/ui/ops-drawer.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

const settle = () => new Promise(resolve => setImmediate(resolve));

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  };
}

function makeFakeClock(start = 1000) {
  let now = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, delay) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    async advanceBy(ms) {
      now += ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, entry]) => entry.at <= now)
          .sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        for (const [id, entry] of due) {
          timers.delete(id);
          entry.fn();
          await settle();
        }
      }
    }
  };
}

function makeBmSessionProvider(overrides = {}) {
  let rev = 1;
  return {
    setRevision(next) { rev = next; },
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => rev,
    getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG', lsd: 'LSD' } }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
    getEaagToken: async () => ({ ok: true, data: 'EAAG_TEST' }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
    invalidate: () => {},
    ...overrides
  };
}

test('A.1 handleReadSelfBusinessUsers inflight 合并与返回前复检 revision / aborted / beforeSend，严禁返回旧身份数据', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const sessionProvider = makeBmSessionProvider();
  let releaseFirstFetch;
  let fetchCount = 0;

  const transport = createBmSessionTransport({
    sessionProvider,
    fetchImpl: async () => {
      fetchCount += 1;
      await new Promise(resolve => {
        releaseFirstFetch = resolve;
      });
      return Response.json({
        data: [{ id: '90001', business: { id: '20001' }, name: 'Self BM User' }],
        paging: { cursors: {} }
      });
    }
  });

  const ctx = { mode: 'live', accountId: '10001', bmId: '20001' };

  // Two callers share the same inflight request; then session revision changes before response settles
  const p1 = transport({
    operation: 'readSelfBusinessUsers',
    input: {},
    context: ctx,
    contract: contracts.reads.readSelfBusinessUsers
  });
  await settle();
  const p2 = transport({
    operation: 'readSelfBusinessUsers',
    input: {},
    context: ctx,
    contract: contracts.reads.readSelfBusinessUsers
  });
  await settle();
  assert.equal(fetchCount, 1);

  sessionProvider.setRevision(2);
  releaseFirstFetch();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, false);
  assert.equal(r1.code, 'IDENTITY_UNVERIFIED');
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'IDENTITY_UNVERIFIED');

  // Verify beforeSend stop is also enforced after awaiting inflight
  sessionProvider.setRevision(3);
  let releaseSecond;
  const transport2 = createBmSessionTransport({
    sessionProvider,
    fetchImpl: async () => {
      await new Promise(resolve => { releaseSecond = resolve; });
      return Response.json({
        data: [{ id: '90002', business: { id: '20001' }, name: 'Self BM User 2' }],
        paging: { cursors: {} }
      });
    }
  });
  const q1 = transport2({
    operation: 'readSelfBusinessUsers',
    input: {},
    context: ctx,
    contract: contracts.reads.readSelfBusinessUsers
  });
  await settle();
  let stopFollower = false;
  const q2 = transport2({
    operation: 'readSelfBusinessUsers',
    input: {},
    context: ctx,
    contract: contracts.reads.readSelfBusinessUsers,
    beforeSend: () => (stopFollower ? { ok: false, code: 'RATE_LIMITED', message: 'stopped' } : null)
  });
  await settle();
  stopFollower = true;
  releaseSecond();
  const [rq1, rq2] = await Promise.all([q1, q2]);
  assert.equal(rq1.ok, true);
  assert.equal(rq2.ok, false);
  assert.equal(rq2.code, 'RATE_LIMITED');
});

test('A.2 ensureRemoveMemberQueue 恢复持久化批次时注入 selfBusinessUserId 并在 beforeSubmit 阻断自移除及全局停发', async () => {
  const storage = makeMemoryStorage();
  const clock = makeFakeClock();
  const batchKey = 'pixel.batch.v1.live.10001.20001.bm_remove_member.b_resume_self';
  storage.setItem(batchKey, JSON.stringify({
    id: 'b_resume_self',
    kind: 'bm_remove_member',
    status: 'paused',
    createdAt: 100,
    nextAt: 0,
    items: [{
      itemKey: 'bm_remove_member:20001:member:90001',
      title: 'Different Name（移除成员 · 90001）',
      kind: 'member',
      bmId: '20001',
      id: '90001',
      memberRowId: '90001',
      businessUserID: '90001',
      businessUserId: '90001',
      targetId: '90001',
      name: 'Different Name',
      status: 'queued'
    }]
  }));

  let removeCalled = false;
  const opsQueue = createOpsQueueAggregator();
  opsQueue.setScope({ mode: 'live', accountId: '10001' });
  createBmWorkbench({
    session: {
      context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B' },
      contextForBm: id => ({ mode: 'live', accountId: '10001', bmId: id, role: 'B', businesses: [{ id: '20001', name: 'BM1' }] })
    },
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'readSelfBusinessUsers') {
          return {
            ok: true,
            data: {
              byBmId: { '20001': { businessUserId: '90001', bmId: '20001', name: 'Operator' } },
              count: 1,
              complete: true
            }
          };
        }
        if (op === 'removeBmMember') {
          removeCalled = true;
          return { ok: true, data: { removed: true } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B', businesses: [{ id: '20001', name: 'BM1' }] },
    storage,
    locks: null,
    clock,
    random: () => 0,
    opsQueue
  });

  for (let i = 0; i < 5; i += 1) await settle();
  const entry = opsQueue.snapshot().entries.find(e => e.batch.id === 'b_resume_self');
  await entry.queue.ready;
  entry.queue.resume('b_resume_self');
  await settle();
  await clock.advanceBy(100);
  await settle();

  assert.equal(removeCalled, false, '恢复持久化批次时必须在 beforeSubmit 注入 selfBusinessUserId 并阻断自身移除');
  const snap = entry.queue.snapshot();
  assert.equal(snap.batches[0].status, 'paused');
  assert.match(snap.batches[0].reason, /禁止移除自身/);

  // GLOBAL_STOP_CODES returned by readSelfBusinessUsers must halt beforeSubmit
  const storage2 = makeMemoryStorage();
  storage2.setItem('pixel.batch.v1.live.10001.20001.bm_remove_member.b_resume_stop', JSON.stringify({
    id: 'b_resume_stop',
    kind: 'bm_remove_member',
    status: 'paused',
    createdAt: 100,
    nextAt: 0,
    items: [{
      itemKey: 'bm_remove_member:20001:member:90002',
      kind: 'member',
      bmId: '20001',
      id: '90002',
      businessUserId: '90002',
      targetId: '90002',
      name: 'Other User',
      status: 'queued'
    }]
  }));
  const opsQueue2 = createOpsQueueAggregator();
  opsQueue2.setScope({ mode: 'live', accountId: '10001' });
  createBmWorkbench({
    session: {
      context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B' },
      contextForBm: id => ({ mode: 'live', accountId: '10001', bmId: id, role: 'B', businesses: [{ id: '20001', name: 'BM1' }] })
    },
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op) {
        if (op === 'readSelfBusinessUsers') {
          return { ok: false, code: 'SECURITY_CHALLENGE', message: '需要完成 2FA 验证' };
        }
        if (op === 'removeBmMember') {
          throw new Error('must not reach removeBmMember');
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: '20001', role: 'B', businesses: [{ id: '20001', name: 'BM1' }] },
    storage: storage2,
    locks: null,
    clock,
    random: () => 0,
    opsQueue: opsQueue2
  });
  for (let i = 0; i < 5; i += 1) await settle();
  const entryStop = opsQueue2.snapshot().entries.find(e => e.batch.id === 'b_resume_stop');
  await entryStop.queue.ready;
  entryStop.queue.resume('b_resume_stop');
  await settle();
  assert.equal(entryStop.queue.snapshot().batches[0].status, 'paused');
  assert.match(entryStop.queue.snapshot().batches[0].reason, /2FA/);
});

test('A.3 & A.4 isInvitationCancellable 三态保留与 listBmPeopleAndInvites 首续页 node.id 严格 fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const sessionProvider = makeBmSessionProvider();

  const cancellableTransport = createBmSessionTransport({
    sessionProvider,
    fetchImpl: async () => Response.json({
      data: {
        node: {
          id: '20001',
          business_users_and_invitations: {
            edges: [
              {
                node: { __typename: 'BusinessRoleRequest', id: '71001' },
                roleColumn: { role_request_status: 'PENDING' },
                actionsColumn: {}
              },
              {
                node: { __typename: 'BusinessRoleRequest', id: '71002' },
                roleColumn: { role_request_status: 'PENDING' },
                actionsColumn: { is_invitation_cancellable: false }
              }
            ],
            page_info: { has_next_page: false, end_cursor: null }
          }
        }
      }
    })
  });
  const cancellableRes = await cancellableTransport({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.reads.listBmPeopleAndInvites
  });
  assert.equal(cancellableRes.ok, true);
  assert.equal(cancellableRes.data.items[0].isInvitationCancellable, null);
  assert.equal(classifyBmRemovablePerson(cancellableRes.data.items[0], { accountId: '10001' }).removable, true);
  assert.equal(cancellableRes.data.items[1].isInvitationCancellable, false);
  assert.equal(classifyBmRemovablePerson(cancellableRes.data.items[1], { accountId: '10001' }).blockCode, 'INVITE_NOT_CANCELLABLE');

  // First page missing node.id -> READ_FAILED (scope-mismatch)
  const missingFirstNodeId = createBmSessionTransport({
    sessionProvider,
    fetchImpl: async () => Response.json({
      data: {
        node: {
          business_users_and_invitations: {
            edges: [],
            page_info: { has_next_page: false, end_cursor: null }
          }
        }
      }
    })
  });
  const firstFail = await missingFirstNodeId({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.reads.listBmPeopleAndInvites
  });
  assert.equal(firstFail.ok, false);
  assert.equal(firstFail.code, 'READ_FAILED');

  // Second page missing node.id -> complete: false
  let pageNo = 0;
  const missingSecondNodeId = createBmSessionTransport({
    sessionProvider,
    fetchImpl: async () => {
      pageNo += 1;
      if (pageNo === 1) {
        return Response.json({
          data: {
            node: {
              id: '20001',
              business_users_and_invitations: {
                edges: [{ node: { __typename: 'BusinessUser', id: '71010', name: 'A' } }],
                page_info: { has_next_page: true, end_cursor: 'cur_2' }
              }
            }
          }
        });
      }
      return Response.json({
        data: {
          node: {
            business_users_and_invitations: {
              edges: [{ node: { __typename: 'BusinessUser', id: '71011', name: 'B' } }],
              page_info: { has_next_page: false, end_cursor: null }
            }
          }
        }
      });
    }
  });
  const secondPartial = await missingSecondNodeId({
    operation: 'listBmPeopleAndInvites',
    input: { bmId: '20001' },
    context: { mode: 'live', accountId: '10001', bmId: '20001' },
    contract: contracts.reads.listBmPeopleAndInvites
  });
  assert.equal(secondPartial.ok, true);
  assert.equal(secondPartial.data.complete, false);
  assert.equal(secondPartial.data.items.length, 1);
});

test('A.5 callBizGraphql 网络异常隔离进 partialFailures，且 readPageAdsEligibility 按 pageIdsByBm 精确核对覆盖', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const bizCalls = [];
  const transport = createPageSessionTransport({
    sessionProvider: makeBmSessionProvider(),
    fetchImpl: async (_url, init) => {
      const fn = init.body.get('fb_api_req_friendly_name');
      const vars = JSON.parse(init.body.get('variables'));
      if (fn === 'AccountQualityUserPagesWrapper_UserPageQuery') {
        return Response.json({
          data: {
            userData: {
              id: '10001',
              pages_can_administer: [
                {
                  id: '31001',
                  owner_business: { id: '20001', name: 'BM1' },
                  advertising_restriction_info: { is_restricted: false, status: 'NOT_RESTRICTED' }
                },
                {
                  id: '31002',
                  owner_business: { id: '20002', name: 'BM2' },
                  advertising_restriction_info: { is_restricted: false, status: 'NOT_RESTRICTED' }
                }
              ]
            }
          }
        });
      }
      if (fn === 'AccountQualityBusinessAdvertisingIssuesQuery') {
        bizCalls.push(vars.assetOwnerId);
        if (vars.assetOwnerId === '20002') {
          throw new TypeError('network reset');
        }
        return Response.json({
          data: {
            assetOwnerData: {
              id: vars.assetOwnerId,
              owned_pages: {
                nodes: [{
                  id: '31004',
                  advertising_restriction_info: { is_restricted: true, status: 'VANILLA_RESTRICTED' }
                }]
              },
              client_pages: { nodes: [] }
            }
          }
        });
      }
      throw new Error(`Unexpected query: ${fn}`);
    }
  });

  // 20001 is fully covered (31001), 20002 is only partially covered (has 31002 & 31003, missing 31003) and throws,
  // 20003 has no user-level hit (31004)
  const res = await transport({
    operation: 'readPageAdsEligibility',
    input: {
      bmIds: ['20001', '20002', '20003'],
      pageIdsByBm: {
        '20001': ['31001'],
        '20002': ['31002', '31003'],
        '20003': ['31004']
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.reads.readPageAdsEligibility
  });

  assert.equal(res.ok, true);
  assert.deepEqual(bizCalls.sort(), ['20002', '20003']);
  assert.equal(res.data.byPageId['31001'].status, 'NOT_RESTRICTED');
  assert.equal(res.data.byPageId['31004'].status, 'VANILLA_RESTRICTED');
  assert.equal(res.data.partialFailures.length, 1);
  assert.equal(res.data.partialFailures[0].bmId, '20002');

  // Omitting pageIdsByBm conservatively queries all bmIds
  bizCalls.length = 0;
  const conservativeRes = await transport({
    operation: 'readPageAdsEligibility',
    input: { bmIds: ['20001', '20003'] },
    context: { mode: 'live', accountId: '10001', bmId: 'PERSONAL' },
    contract: contracts.reads.readPageAdsEligibility
  });
  assert.equal(conservativeRes.ok, true);
  assert.deepEqual(bizCalls.sort(), ['20001', '20003']);

  // page-workbench.updatePages forwards pageIdsByBm to readPageAdsEligibility
  const seenInputs = [];
  const pageWb = createPageWorkbench({
    adapter: {
      availability: () => ({ ok: true }),
      async execute(op, input) {
        if (op === 'listPages') {
          return {
            ok: true,
            data: {
              items: [
                { pageInternalId: '31001', profileId: '61500001001', ownerBmId: '20001', name: 'P1' },
                { pageInternalId: '31002', profileId: '61500001002', ownerBmId: '20001', name: 'P2' },
                { pageInternalId: '31003', profileId: '61500001003', ownerBmId: '20002', name: 'P3' }
              ],
              pageCount: 1,
              page_info: { has_next_page: false, end_cursor: null },
              complete: true
            }
          };
        }
        if (op === 'readPageAdsEligibility') {
          seenInputs.push(input);
          return { ok: true, data: { byPageId: {}, partialFailures: [] } };
        }
        return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
      }
    },
    context: { mode: 'live', accountId: '10001', bmId: '20001', businesses: [{ id: '20001', name: 'BM1' }] },
    storage: makeMemoryStorage(),
    locks: null
  });
  await pageWb.updatePages();
  await settle();
  assert.deepEqual(seenInputs[0]?.pageIdsByBm, {
    '20001': ['31001', '31002'],
    '20002': ['31003']
  });
});

test('A.6 meta-session-transport 缓存写回竞态修补：失效或身份变更后禁止回填 datasetCache / bannerCache', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  let activeAccount = '10001';
  let revision = 1;
  let markDatasetStarted;
  let markBannerStarted;
  const datasetStarted = new Promise(resolve => { markDatasetStarted = resolve; });
  const bannerStarted = new Promise(resolve => { markBannerStarted = resolve; });
  let releaseDataset;
  let releaseBanner;
  let datasetFetchCount = 0;
  let bannerFetchCount = 0;

  const transport = createMetaSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => activeAccount,
      getSessionRevision: () => revision,
      getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI', fbDtsg: 'DTSG', lsd: 'LSD' } }),
      getEaabToken: async () => ({ ok: true, data: 'EAAB' }),
      getEaagToken: async () => ({ ok: true, data: 'EAAG' }),
      getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG', lsd: 'LSD' } }),
      invalidate: () => {}
    },
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      if (u.pathname === '/v16.0/me') {
        return Response.json({ id: '10001', name: 'Operator' });
      }
      if (u.pathname === '/v16.0/me/businesses') {
        return Response.json({ data: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }] });
      }
      const fn = init?.body?.get?.('fb_api_req_friendly_name');
      if (fn === 'BizKitSettingsBusinessAssetsListPaginationQuery') {
        datasetFetchCount += 1;
        if (datasetFetchCount === 1) {
          markDatasetStarted();
          await new Promise(resolve => { releaseDataset = resolve; });
        }
        return Response.json({
          data: {
            node: {
              id: '20001',
              connected_objects: {
                edges: [{
                  node: {
                    __typename: 'OffsiteSignalContainerBusinessObject',
                    id: '55001',
                    business_object_id: '55001',
                    assetType: 'EVENTS_DATASET_NEW',
                    relationshipToBusiness: 'OWNER'
                  }
                }],
                page_info: { has_next_page: false, end_cursor: null }
              }
            }
          }
        });
      }
      if (fn === 'BizKitSettingsAssetStatusBannerQuery') {
        bannerFetchCount += 1;
        if (bannerFetchCount === 1) {
          markBannerStarted();
          await new Promise(resolve => { releaseBanner = resolve; });
        }
        return Response.json({
          data: {
            business_object_rendered_in_ui: {
              __typename: 'OffsiteSignalContainerBusinessObject',
              id: '55001',
              primary_container_id: '44001'
            }
          }
        });
      }
      throw new Error(`Unexpected query: ${fn}`);
    }
  });

  const env = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport
  });

  // 1) In-flight dataset read invalidated by acceptAgreement before resolving -> must not populate datasetCache
  const receiverCtx = {
    mode: 'live',
    accountId: '10001',
    bmId: '20001',
    role: 'B',
    businesses: [{ id: '20001', name: 'BM1' }, { id: '20002', name: 'BM2' }]
  };
  const verifyRes = await env.execute(
    'verifyIdentity',
    {},
    receiverCtx,
    { signal: new AbortController().signal }
  );
  assert.equal(verifyRes.ok, true);
  const sharedSignal = new AbortController().signal;
  // 1) In-flight dataset read encounters account change before resolving -> must not populate datasetCache
  const p1 = env.execute(
    'readReceiverPermissions',
    { targetBmId: '20001', pixelId: '44001' },
    receiverCtx,
    { signal: sharedSignal }
  );
  await Promise.race([
    datasetStarted,
    p1.then(r => { throw new Error(`readReceiverPermissions exited early: ${JSON.stringify(r)}`); })
  ]);
  activeAccount = '10002';
  releaseDataset();
  const r1 = await p1;
  assert.equal(r1.ok, false);

  // 2) Restore account with same sharedSignal -> datasetCache must miss (datasetFetchCount becomes 2);
  //    then trigger account change during banner fetch -> must not populate bannerCache
  activeAccount = '10001';
  const p2 = env.execute(
    'readReceiverPermissions',
    { targetBmId: '20001', pixelId: '44001' },
    receiverCtx,
    { signal: sharedSignal }
  );
  await Promise.race([
    bannerStarted,
    p2.then(r => { throw new Error(`readReceiverPermissions skipped banner: ${JSON.stringify(r)}`); })
  ]);
  assert.equal(datasetFetchCount, 2, '身份变更后的在途 dataset 请求不得回填缓存');
  activeAccount = '10002';
  releaseBanner();
  await p2;

  // 3) Restore account with same sharedSignal -> bannerCache must miss (bannerFetchCount becomes 2)
  activeAccount = '10001';
  const p3 = await env.execute(
    'readReceiverPermissions',
    { targetBmId: '20001', pixelId: '44001' },
    receiverCtx,
    { signal: sharedSignal }
  );
  assert.equal(p3.ok, true);
  assert.equal(bannerFetchCount, 2, '身份变更后的在途 banner 请求不得回填缓存');
});

test('A.7 clearRememberedBtn 保留 CONFIG_UNAVAILABLE 告警且 index.css reduced-motion 不重置 transform', async t => {
  const indexCss = await readFile(new URL('../ui-src/src/index.css', import.meta.url), 'utf8');
  const reducedMotionMatch = indexCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?\})\s*\}/);
  assert.ok(reducedMotionMatch, 'ui-src/src/index.css 应包含 prefers-reduced-motion 规则');
  assert.equal(reducedMotionMatch[1].includes('transform: none'), false);
  assert.match(reducedMotionMatch[1], /transition-duration:\s*0\.01ms/);
  assert.match(reducedMotionMatch[1], /animation-duration:\s*0\.01ms/);

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  const prevFormEl = globalThis.HTMLFormElement;
  globalThis.HTMLFormElement = app.window.HTMLFormElement;
  t.after(() => {
    if (prevFormEl === undefined) delete globalThis.HTMLFormElement;
    else globalThis.HTMLFormElement = prevFormEl;
    return app.cleanup();
  });

  await app.openPagesAndUpdate();
  app.click('input[data-page-id="31001"]');
  await app.waitFor(() => !app.byId('page-action-auth').disabled, { label: 'page auth enabled' });
  app.click('#page-action-auth');
  await app.waitFor(() => Boolean(app.byId('page-bulk-clear-remembered')), { label: 'bulk auth mounted' });

  // Submit once with rememberPassword enabled so remembered password is stored
  app.input('#page-bulk-targets', '88001');
  app.input('#page-bulk-password', 'ValidPass!123');
  app.click('#page-bulk-remember');
  await app.waitFor(() => !app.byId('page-bulk-review').disabled, { label: 'review enabled' });
  app.click('#page-bulk-review');
  await app.waitFor(() => Boolean(app.byId('page-bulk-confirm')), { label: 'confirm shown' });
  app.click('#page-bulk-confirm');
  await app.waitFor(() => app.localStorageStore.size > 0, { label: 'remembered password stored' });

  // Re-open page-auth inspector so loadRememberedPassword enables #page-bulk-clear-remembered
  app.click('#inspector-close');
  await app.waitFor(() => !app.byId('right-inspector-pane'), { label: 'inspector closed' });
  app.click('#page-action-auth');
  await app.waitFor(
    () => {
      const btn = app.byId('page-bulk-clear-remembered');
      return btn && !btn.disabled;
    },
    { label: 'clear remembered enabled' }
  );

  // Inject storage failure on remove so clearRememberedPassword returns CONFIG_UNAVAILABLE
  app.chrome.storage.local.remove = async () => {
    throw new Error('storage unavailable');
  };
  app.click('#page-bulk-clear-remembered');
  await app.waitFor(
    () => app.byId('page-auth-status')?.getAttribute('data-tone') === 'error',
    { label: 'CONFIG_UNAVAILABLE error shown' }
  );
  assert.match(app.text('#page-auth-status'), /无法|清除|CONFIG_UNAVAILABLE|失败/);
});

test('B.1 & B.2 resolvePageTargetUser 自动兼容任意主页视角，handleSwitchPageProfile 支持受控切回个人主号与刷新 dtsg', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const sessionProvider = makeBmSessionProvider();
  let activeProfileId = null;
  let dtsgRefreshCalls = 0;
  const seenRequests = [];

  const transport = createPageSessionTransport({
    sessionProvider: {
      ...sessionProvider,
      getActiveProfileId: async () => activeProfileId,
      getDtsgTokens: async ({ forceRefresh } = {}) => {
        if (forceRefresh) dtsgRefreshCalls += 1;
        return { ok: true, data: { fbDtsg: forceRefresh ? 'DTSG_FRESH' : 'DTSG', lsd: 'LSD' } };
      }
    },
    fetchImpl: async (_url, init) => {
      const fn = init.body.get('fb_api_req_friendly_name');
      const vars = JSON.parse(init.body.get('variables'));
      seenRequests.push({
        fn,
        av: init.body.get('av'),
        user: init.body.get('__user'),
        fbDtsg: init.body.get('fb_dtsg'),
        vars
      });
      if (fn === 'useProfilePlusAddPermissionsSearchDataSourceQuery') {
        return Response.json({
          data: { profile_plus_user_search: [{ user_id: '88001', name: 'Target' }] }
        });
      }
      if (fn === 'CometProfileSwitchMutation') {
        return Response.json({
          data: { profile_switcher_comet_login: { id: vars.profile_id } }
        });
      }
      throw new Error(`Unexpected query: ${fn}`);
    }
  });

  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  // B.1: 1) personal view -> av=10001; 2) same page view -> av=61500001001; 3) third-party page view -> av=61500009999
  for (const [cookieId, expectedAv] of [[null, '10001'], ['61500001001', '61500001001'], ['61500009999', '61500009999']]) {
    activeProfileId = cookieId;
    const res = await transport({
      operation: 'resolvePageTargetUser',
      input: { target: '88001', profileId: '61500001001' },
      context: personalCtx,
      contract: contracts.reads.resolvePageTargetUser
    });
    assert.equal(res.ok, true);
    assert.equal(seenRequests.at(-1).av, expectedAv);
    assert.equal(seenRequests.at(-1).user, expectedAv);
  }

  // B.2: restorePersonal rejects non-account profileId with zero network calls
  const countBeforeBadRestore = seenRequests.length;
  const badRestore = await transport({
    operation: 'switchPageProfile',
    input: { profileId: '61500001001', restorePersonal: true },
    context: personalCtx,
    contract: contracts.writes.switchPageProfile
  });
  assert.equal(badRestore.ok, false);
  assert.equal(badRestore.code, 'INVALID_INPUT');
  assert.equal(seenRequests.length, countBeforeBadRestore);

  // Switch to page first, then restorePersonal to 10001 omitting pageInternalId
  activeProfileId = null;
  const toPage = await transport({
    operation: 'switchPageProfile',
    input: { profileId: '61500001001', pageInternalId: '31001' },
    context: personalCtx,
    contract: contracts.writes.switchPageProfile
  });
  assert.equal(toPage.ok, true);

  activeProfileId = '61500001001';
  const backPersonal = await transport({
    operation: 'switchPageProfile',
    input: { profileId: '10001', restorePersonal: true },
    context: personalCtx,
    contract: contracts.writes.switchPageProfile
  });
  assert.equal(backPersonal.ok, true);
  assert.equal(backPersonal.data.restoredPersonal, true);
  assert.equal(seenRequests.at(-1).av, '61500001001');
  assert.deepEqual(seenRequests.at(-1).vars, { profile_id: '10001' });

  // Next GraphQL call refreshes dtsg and falls back to personal 10001 (activeProfileState.profileId cleared)
  activeProfileId = null;
  const afterRestore = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: '88001' },
    context: personalCtx,
    contract: contracts.reads.resolvePageTargetUser
  });
  assert.equal(afterRestore.ok, true);
  assert.equal(dtsgRefreshCalls, 2);
  assert.equal(seenRequests.at(-1).fbDtsg, 'DTSG_FRESH');
  assert.equal(seenRequests.at(-1).av, '10001');
});

test('B.3 ensureAuthQueue 批次完成或手动放弃自动切回个人主号（失败不改写终态），2FA 暂停与放弃保留主页视角', async () => {
  const createHarness = ({ failRestore = false, triggerChallenge = false } = {}) => {
    const storage = makeMemoryStorage();
    const clock = makeFakeClock();
    const opsQueue = createOpsQueueAggregator();
    opsQueue.setScope({ mode: 'live', accountId: '10001' });
    const switchCalls = [];

    const wb = createPageWorkbench({
      adapter: {
        availability: () => ({ ok: true }),
        async execute(op, input) {
          if (op === 'listPages') {
            return {
              ok: true,
              data: {
                items: [{
                  pageInternalId: '31001',
                  profileId: '61500001001',
                  name: 'Test Page',
                  tasks: ['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'ADVERTISE', 'ANALYZE'],
                  isPublished: true
                }],
                pageCount: 1,
                page_info: { has_next_page: false, end_cursor: null },
                complete: true
              }
            };
          }
          if (op === 'readPageAdminPermissions') {
            return { ok: true, data: { profileId: '61500001001', pageInternalId: '31001', admins: [], pendingInvites: [], complete: true } };
          }
          if (op === 'resolvePageTargetUser') {
            return { ok: true, data: { userId: input.target || input.uid || '88001', name: 'Target' } };
          }
          if (op === 'switchPageProfile') {
            switchCalls.push(input);
            if (input.restorePersonal && failRestore) {
              return { ok: false, code: 'RESULT_UNKNOWN', message: 'restore failed' };
            }
            return { ok: true, data: { profileId: input.profileId, switched: true } };
          }
          if (op === 'reauthPagePassword') {
            return { ok: true, data: { reauthIsSuccessful: true, reauth_is_successful: true } };
          }
          if (op === 'invitePagePersonalAdmin') {
            if (triggerChallenge) {
              return { ok: false, code: 'SECURITY_CHALLENGE', message: '需要安全验证 (2136001)' };
            }
            return { ok: true, data: { is_invite_sent: true, isInviteSent: true } };
          }
          return { ok: false, code: 'CONTRACT_UNCONFIGURED', message: op };
        }
      },
      context: { mode: 'live', accountId: '10001', bmId: '20001', businesses: [{ id: '20001', name: 'BM1' }] },
      storage,
      locks: null,
      clock,
      random: () => 0,
      opsQueue
    });
    return { wb, opsQueue, switchCalls, clock };
  };

  // 1) Finished batch triggers best-effort restorePersonal even if restore fails; status remains finished
  const h1 = createHarness({ failRestore: true });
  await h1.wb.updatePages();
  const plan1 = await h1.wb.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001',
    password: 'pass-word-1'
  });
  const sub1 = await h1.wb.confirmPageBulkAuth(plan1);
  await settle();
  await settle();
  assert.equal(h1.opsQueue.snapshot().entries.find(e => e.batch.id === sub1.batchId).batch.status, 'finished');
  assert.equal(h1.switchCalls.filter(c => c.restorePersonal === true).length, 1);
  assert.equal(h1.switchCalls.at(-1).profileId, '10001');

  // 2) Manual pause followed by abandon triggers restorePersonal
  const h2 = createHarness();
  await h2.wb.updatePages();
  const plan2 = await h2.wb.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001\n88002',
    password: 'pass-word-1'
  });
  const sub2 = await h2.wb.confirmPageBulkAuth(plan2);
  await settle();
  const entry2 = h2.opsQueue.snapshot().entries.find(e => e.batch.id === sub2.batchId);
  entry2.queue.pause(sub2.batchId);
  await settle();
  assert.equal(h2.switchCalls.filter(c => c.restorePersonal === true).length, 0);
  entry2.queue.abandon(sub2.batchId);
  await settle();
  const abandonedBatch = h2.opsQueue.snapshot().entries.find(e => e.batch.id === sub2.batchId).batch;
  assert.equal(abandonedBatch.status, 'finished');
  assert.equal(abandonedBatch.reason, '已放弃未执行项');
  assert.equal(abandonedBatch.items[1].status, 'abandoned');
  assert.equal(h2.switchCalls.filter(c => c.restorePersonal === true).length, 1);

  // 3) SECURITY_CHALLENGE (2136001) pause & subsequent abandon keeps page profile (no restorePersonal)
  const h3 = createHarness({ triggerChallenge: true });
  await h3.wb.updatePages();
  const plan3 = await h3.wb.reviewPageBulkAuth({
    pageIds: ['31001'],
    targetsText: '88001',
    password: 'pass-word-1'
  });
  const sub3 = await h3.wb.confirmPageBulkAuth(plan3);
  await settle();
  await settle();
  const entry3 = h3.opsQueue.snapshot().entries.find(e => e.batch.id === sub3.batchId);
  assert.equal(entry3.batch.status, 'paused');
  assert.equal(h3.switchCalls.filter(c => c.restorePersonal === true).length, 0);
  entry3.queue.abandon(sub3.batchId);
  await settle();
  assert.equal(h3.switchCalls.filter(c => c.restorePersonal === true).length, 0);
});
