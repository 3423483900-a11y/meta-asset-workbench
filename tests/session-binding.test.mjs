import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createMetaSessionTransport } from '../extension/meta-session-transport.mjs';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import { createGraphTransport } from '../extension/graph-transport.mjs';
import { isGraphWrite } from './helpers/graph-request.mjs';

const contracts = JSON.parse(await readFile(new URL('../extension/config/session-contracts.json', import.meta.url)));

function makeBindingTest() {
  const state = { accountId:'101', switchAt:'', sends:0, failReadback:false, denyAt:'', attempts:0 };
  const changeAt = point => { if (state.switchAt === point) state.accountId = '102'; };
  const transport = createMetaSessionTransport({
    sessionProvider: {
      getCurrentUserId: async () => state.accountId,
      invalidate() {},
      getWebSession: async () => ({ok:true, data:{accountId:state.accountId, eaai:'test'}}),
      getEaagToken: async () => ({ok:true, data:'test'}),
      getEaabToken: async () => { changeAt('authorize'); return {ok:true, data:'test'}; }
    },
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      if (state.denyAt && path.endsWith('/' + state.denyAt)) {
        state.attempts++;
        return Response.json({error:{code:10}}, {status:403});
      }
      if (path.endsWith('/me')) return Response.json({id:state.accountId});
      if (path.endsWith('/me/businesses')) {
        changeAt('businesses');
        return Response.json({data:[{id:'201'}]});
      }
      if (isGraphWrite(init)) {
        state.sends++;
        changeAt('receipt');
        if (state.failReadback) throw new TypeError('offline response interrupted');
        return Response.json({success:true});
      }
      throw new Error('Unexpected offline operation');
    }
  });
  const verify = () => transport({operation:'verifyIdentity', contract:contracts.reads.verifyIdentity, input:{role:'B',bmId:'201'}});
  const assign = () => transport({operation:'assignPixel', contract:contracts.writes.assignPixel,
    context:{accountId:'101',bmId:'201',mode:'live',role:'B'}, input:{targetBmId:'201',pixelId:'301',adAccountId:'401'}});
  return {state,verify,assign};
}

test('核验 BM 清单返回时账号已切换，即使可见同一 BM 也不能完成核验', async () => {
  const {state,verify} = makeBindingTest();
  state.switchAt = 'businesses';
  assert.equal((await verify()).code, 'IDENTITY_UNVERIFIED');
});

test('已核实身份在等待授权期间改变，旧身份的业务写入数为零', async () => {
  const {state,verify,assign} = makeBindingTest();
  assert.equal((await verify()).ok, true);
  state.switchAt = 'authorize';
  const result = await assign();
  assert.equal(state.sends, 0);
  assert.equal(result.code, 'IDENTITY_UNVERIFIED');
});

test('发出后账号切换，回执不能为原身份确认成功', async () => {
  const {state,verify,assign} = makeBindingTest();
  assert.equal((await verify()).ok, true);
  state.switchAt = 'receipt';
  assert.equal((await assign()).code, 'IDENTITY_UNVERIFIED');
  assert.equal(state.sends, 1);
});

test('发出后回执读取失败，同时账号已改变时仍暂停原身份', async () => {
  const {state,verify,assign} = makeBindingTest();
  assert.equal((await verify()).ok, true);
  state.switchAt = 'receipt';
  state.failReadback = true;
  assert.equal((await assign()).code, 'IDENTITY_UNVERIFIED');
  assert.equal(state.sends, 1);
});

for (const denied of ['me','businesses']) {
  test('重新核验 ' + denied + ' 被拒后保留脱敏诊断，旧 BM 授权失效', async () => {
    const {state,verify,assign} = makeBindingTest();
    assert.equal((await verify()).ok, true);
    state.denyAt = denied;
    const rejected = await verify();
    assert.equal(rejected.code, 'READ_FAILED');
    assert.equal(rejected.diagnostic.status, 403);
    assert.equal(state.attempts, 1);
    assert.equal((await assign()).code, 'IDENTITY_UNVERIFIED');
    assert.equal(state.sends, 0);
  });
}

function stopHarness() {
  const state = {status:200, verifyCalls:0, writes:0, now:Date.now()};
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const discovered = Promise.withResolvers(), finishVerification = Promise.withResolvers();
  const entries = new Map();
  const storage = {
    getItem:key => entries.get(key) ?? null,
    setItem:(key,value) => entries.set(key,value),
    removeItem:key => entries.delete(key)
  };
  const open = () => {
    const transport = createMetaSessionTransport({
      sessionProvider:{
        getCurrentUserId:async () => '101', invalidate() {},
        getWebSession:async () => ({ok:true,data:{eaai:'offline'}}),
        getEaabToken:async () => {
          entered.resolve();
          await resume.promise;
          return {ok:true,data:'offline'};
        }
      },
      fetchImpl:async (url,init) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/me')) state.verifyCalls++;
        if (state.status !== 200) return new Response(null,{status:state.status,headers:{'Retry-After':'60'}});
        if (path.endsWith('/me')) return Response.json({id:'101'});
        if (path.endsWith('/businesses')) {
          if (state.waitForBusinesses) {
            discovered.resolve(); await finishVerification.promise;
          }
          return Response.json({data:[{id:'201'},{id:'202'}]});
        }
        if (isGraphWrite(init)) { state.writes++; return Response.json({success:true}); }
        throw new Error('Unexpected offline operation');
      }
    });
    const adapter = new ContractTransportAdapter({mode:'live', transport,
      reads:{version:1,operations:contracts.reads},writes:{version:1,operations:contracts.writes}});
    return new WorkbenchSession(() => adapter,{storage,now:() => state.now});
  };
  return {state,open,entered,resume,discovered,finishVerification};
}

const selected = {mode:'live',role:'B',bmId:'201'};
for (const otherTab of [false,true]) {
  test('等待授权期间' + (otherTab ? '另一工作台' : '同一工作台') + '收到限流，过期后旧写入仍不发送', async () => {
    const {state,open,entered,resume} = stopHarness();
    const writer = open(), reader = otherTab ? open() : writer;
    assert.equal((await writer.verify(selected)).ok,true);
    if (otherTab) assert.equal((await reader.verify(selected)).ok,true);
    const write = writer.adapter.execute('assignPixel',{targetBmId:'201',pixelId:'301',adAccountId:'401'},writer.context);
    await entered.promise;
    state.status = 429;
    const stop = await reader.adapter.execute('listAdAccounts',{},reader.context);
    assert.equal(stop.code,'RATE_LIMITED');
    state.status = 200;
    state.now = stop.retryAt + 1;
    resume.resolve();
    assert.equal((await write).code,'RATE_LIMITED');
    assert.equal(state.writes,0);
  });
}

test('身份核验遇 429，同一账号与 BM 的重试等到截止，其他 BM 可独立核验', async () => {
  const {state,open} = stopHarness(), tab = open();
  state.status = 429;
  const stop = await tab.verify(selected);
  assert.equal(stop.code,'RATE_LIMITED');
  assert.ok(stop.retryAt > state.now);
  state.status = 200;
  assert.equal((await open().verify(selected)).retryAt,stop.retryAt);
  assert.equal(state.verifyCalls,1);
  assert.equal((await tab.verify({...selected,bmId:'202'})).ok,true);
  state.now = stop.retryAt;
  state.status = 401;
  assert.equal((await tab.verify(selected)).code,'AUTH_EXPIRED');
});

test('公开 Graph 通道在授权完成后、发送前检查共享暂停', async () => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let blocked, sent = 0;
  const transport = createGraphTransport({authorize:async () => {
    entered.resolve(); await resume.promise; return 'offline';
  },fetchImpl:async () => { sent++; return Response.json({ok:true}); }});
  const result = transport({operation:'probe',input:{},beforeSend:() => blocked,
    contract:{apiVersion:'v1.0',path:['example'],method:'POST',params:[],responsePath:[]}});
  await entered.promise;
  blocked = {ok:false,code:'RATE_LIMITED',message:'平台暂停'};
  resume.resolve();
  assert.deepEqual(await result,blocked);
  assert.equal(sent,0);
});

test('同范围重新核验完成后，旧请求的身份变更回执不会重新暂停新核验', async () => {
  const {open,entered,resume,state} = stopHarness(), tab = open();
  await tab.verify(selected);
  const previous = tab.adapter.execute('assignPixel',{targetBmId:'201',pixelId:'301',adAccountId:'401'},tab.context);
  await entered.promise;
  assert.equal((await tab.verify(selected)).ok,true);
  resume.resolve();
  assert.equal((await previous).code,'IDENTITY_UNVERIFIED');
  assert.equal(state.writes,0);
  assert.equal(tab.adapter.availability('assignPixel').ok,true);
});

test('另一工作台收到身份熔断后，先前发出的核验成功回包不能解锁同范围', async () => {
  const {open,state,discovered,finishVerification} = stopHarness(), reader = open(), verifying = open();
  await reader.verify(selected);
  state.waitForBusinesses = true;
  const inFlight = verifying.verify(selected);
  await discovered.promise;
  state.status = 401;
  assert.equal((await reader.adapter.execute('listAdAccounts',{},reader.context)).code,'AUTH_EXPIRED');
  finishVerification.resolve();
  assert.equal((await inFlight).code,'AUTH_EXPIRED');
  assert.equal(reader.adapter.availability('assignPixel').code,'AUTH_EXPIRED');
});
