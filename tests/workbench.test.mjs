import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createEnvironment } from '../extension/environment.mjs';
import { WorkbenchSession } from '../extension/session.mjs';

const readJSON = async (path) => JSON.parse(await readFile(new URL('../extension/' + path, import.meta.url)));
const environment = await createEnvironment({ readJSON, features: [] });
const makeSession = () => new WorkbenchSession(environment.adapterFor);

test('抽屉取消和身份变更都能中止同一读取，已取消的操作不会到达传输',async()=>{
  const identity=new AbortController(),drawer=new AbortController(),requests=[];
  const session=new WorkbenchSession(()=>({execute(op,input,context,{signal}){
    if(op==='verifyIdentity') return {ok:true,data:{accountId:'1',bmId:'2',role:'A'}};
    requests.push(signal);
    return {ok:true,data:[]};
  }}));
  await session.verify({mode:'fixture'},identity.signal);
  await session.adapter.execute('read',{},session.context,{signal:drawer.signal});
  drawer.abort();
  assert.equal(requests[0].aborted,true);
  assert.equal((await session.adapter.execute('read',{},session.context,{signal:drawer.signal})).ok,false);
  await session.adapter.execute('read',{},session.context,{signal:new AbortController().signal});
  identity.abort();
  assert.equal(requests[1].aborted,true);
  assert.equal(requests.length,2);
});

test('从 A 切到 B 后显示各自核实的账号和 BM，授权缺失、失效和 BM 无法核实时停止业务操作', async () => {
  const session = makeSession();
  const choose = (role, scenario) => session.verify({mode:'fixture', role, scenario});
  assert.equal((await choose('A', 'verified')).context.bmId, '20001');
  const b = await choose('B', 'verified');
  assert.equal(b.context.accountId, '10002');
  assert.equal(b.context.bmId, '20002');
  for (const [scenario, code] of [['missing','AUTH_MISSING'], ['expired','AUTH_EXPIRED'], ['unknown-bm','BM_UNVERIFIED']]) {
    const failed = await choose('B', scenario);
    assert.equal(failed.code, code);
    assert.equal(session.context, null);
    assert.equal((await session.adapter.execute('probe', {}, b.context)).code, 'IDENTITY_UNVERIFIED');
  }
  assert.equal((await session.verify({mode:'live', role:'A'})).code, 'CONTRACT_UNCONFIGURED');
  assert.equal(session.context, null);
});


test('身份切换后，迟到的旧核验与先前的业务入口都不能恢复旧身份或继续发送', async () => {
  let finishA;
  let sends = 0;
  const session = new WorkbenchSession(() => ({
    availability: () => ({ok:true}),
    execute: async (op, input) => {
      if (op !== 'verifyIdentity') { sends++; return {ok:true, data:[]}; }
      if (input.scenario === 'slow') await new Promise(resolve => { finishA = resolve; });
      return {ok:true, data:{role:input.role, bmId:input.role === 'A'?'20001':'20002', accountId:'10001'}};
    }
  }));
  await session.verify({mode:'fixture', role:'A'});
  const old = session.adapter;
  const slow = session.verify({mode:'fixture', role:'A', scenario:'slow'});
  await session.verify({mode:'fixture', role:'B'});
  finishA();
  await slow;
  assert.equal(session.context.role, 'B');
  assert.equal((await old.execute('write', {}, session.context)).code, 'IDENTITY_UNVERIFIED');
  assert.equal(sends, 0);
});

test('同一业务入口在测试配置读出空清单、拒绝和未知回执，真实模式不采用测试配置', async () => {
  const feature = {
    contracts: { version:1, fixture:{ reads:{list:{}}, writes:{share:{}} } },
    fixtureHandlers: {
      list: () => [],
      share: ({scenario}) => scenario === 'reject' ? {ok:false,code:'DENIED',message:'测试拒绝'}
                                                  : {ok:false,code:'RESULT_UNKNOWN',message:'结果待核验'}
    }
  };
  const shared = await createEnvironment({readJSON, features:[feature]});
  const fixture = shared.adapterFor('fixture');
  assert.deepEqual(await fixture.execute('list', {}, {}), {ok:true,data:[]});
  assert.equal((await fixture.execute('share', {scenario:'reject'}, {})).code, 'DENIED');
  assert.equal((await fixture.execute('share', {scenario:'unknown'}, {})).code, 'RESULT_UNKNOWN');
  assert.equal((await shared.adapterFor('live').execute('share', {}, {})).code, 'CONTRACT_UNCONFIGURED');
});

test('任何一份配置损坏时，仅影响它所描述的能力，其他来源和读写配置仍然可用', async () => {
  const contract = {
    verified:true, documentation:'https://developers.facebook.com/docs/graph-api/', apiVersion:'v23.0',
    path:['me'],method:'GET',params:[],responsePath:[]
  };
  const reads = {version:1,operations:{verifyIdentity:contract}};
  const writes = {version:1,operations:{assign:{...contract,method:'POST'}}};
  for (const badFile of ['live-reads.json','live-writes.json','fixture.json']) {
    for (const broken of [false, true]) {
      const local = await createEnvironment({
        readJSON: path => {
          if (path.endsWith(badFile)) {
            if (broken) throw Error('unreadable');
            return { accidentally: 'corrupt' };
          }
          if (path.endsWith('live-reads.json')) return reads;
          if (path.endsWith('live-writes.json')) return writes;
          return readJSON(path);
        },
        liveTransport: async () => ({ok:true,data:'configured'})
      });
      const live = local.adapterFor('live');
      const fixture = local.adapterFor('fixture');
      for (const [file, adapter, operation] of [
        ['live-reads.json', live, 'verifyIdentity'], ['live-writes.json', live, 'assign'], ['fixture.json', fixture, 'verifyIdentity']
      ]) {
        const result = await adapter.execute(operation, {role:'A',scenario:'verified'}, {});
        if (file === badFile) {
          assert.equal(result.code, 'CONFIG_UNAVAILABLE');
          assert.ok(result.message.includes(file));
        } else assert.equal(result.ok, true);
      }
    }
  }
});

test('工作台启动从本地部署配置载入授权提供方，绑定实际读写以及当前身份；未配置保持零发送', async () => {
  const graph = {
    verified:true, documentation:'https://developers.facebook.com/docs/graph-api/', apiVersion:'v23.0',
    path:['me'], method:'GET', params:[], responsePath:[]
  };
  for (const provider of ['./providers/team-auth.mjs', null, 'https://outside.example/auth.mjs']) {
    const sent = [], loaded = [], grants = [];
    const env = await createEnvironment({
      readJSON: path => {
        if (path.endsWith('authorization.json')) return {version:1, module:provider};
        if (path.endsWith('live-reads.json')) return {version:1,operations:{verifyIdentity:graph}};
        if (path.endsWith('live-writes.json')) return {version:1,operations:{assign:{...graph,method:'POST'}}};
        return readJSON(path);
      },
      importProvider: async path => {
        loaded.push(path);
        return {authorize:async (context, operation) => {
          grants.push([context.bmId, operation]); return 'controlled-bearer';
        }};
      },
      fetchImpl: async (url, init) => {
        sent.push(init.method);
        return Response.json({accountId:'10001',bmId:'20001',role:'A'});
      }
    });
    const session = new WorkbenchSession(env.adapterFor);
    const result = await session.verify({mode:'live'});
    if (provider === './providers/team-auth.mjs') {
      assert.equal(result.ok,true);
      assert.equal((await session.adapter.execute('assign', {}, result.context)).ok,true);
      assert.deepEqual(loaded, [provider]);
      assert.deepEqual(sent, ['GET','POST']);
      assert.deepEqual(grants, [[undefined,'verifyIdentity'],['20001','assign']]);
    } else {
      assert.equal(result.code,'AUTH_MISSING');
      assert.deepEqual(loaded, []);
      assert.deepEqual(sent, []);
    }
  }
});
