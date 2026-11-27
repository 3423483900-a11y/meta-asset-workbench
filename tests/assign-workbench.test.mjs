import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {ContractTransportAdapter} from '../extension/contract-adapter.mjs';

const dir = new URL('../extension/features/', import.meta.url);
const B = {role:'B',mode:'fixture',bmId:'20002',accountId:'10002'};
const ok = data => ({ok:true,data});
const fail = (code,message) => ({ok:false,code,message});
const page = (ids,filter) => ok({items:ids.filter(id => !filter || id === filter)
  .map(businessId => ({businessId,name:'资产 '+businessId})),page_info:{has_next_page:false,end_cursor:'terminal'}});

class Records {
  data = new Map();
  get length() { return this.data.size; }
  key(i) { return [...this.data.keys()][i]; }
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key,value) { this.data.set(key,String(value)); }
}

class Clock {
  time = 1000;
  timers = new Map();
  now = () => this.time;
  setTimeout = (fn,ms) => { const key = Symbol(); this.timers.set(key,{fn,at:this.time+ms}); return key; };
  clearTimeout = key => this.timers.delete(key);
  async advance(ms) {
    const end = this.time + ms;
    while (this.timers.size) {
      const [id,timer] = [...this.timers].sort((a,b) => a[1].at-b[1].at)[0];
      if (timer.at > end) break;
      this.time = timer.at;
      this.timers.delete(id);
      timer.fn();
      await settle();
    }
    this.time = end;
  }
}

async function host(t,options={}) {
  const flow = await import(new URL('assign-workbench.mjs',dir)).catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    return {};
  });
  assert.equal(typeof flow.openAssignWorkbench,'function','接收方可从独立入口分配');
  const context = options.context ?? B;
  const readConfig = async name => JSON.parse(await readFile(new URL(name+'.contracts.json',dir),'utf8'));
  const fixtureReads = {}, fixtureWrites = {};
  for (const name of ['asset-lookup','accept','assign']) {
    const {fixture} = await readConfig(name);
    Object.assign(fixtureReads,fixture.reads);
    Object.assign(fixtureWrites,fixture.writes);
  }
  const linked = new Set(['31.41']);
  const key = i => i.pixelId+'.'+i.adAccountId;
  const handlers = {
    listPixels: i => page(['31','32','33'],i.businessId),
    listAdAccounts: () => page(['41','42','43']),
    readReceiverPermissions: i => ok({...i,permissions:{advertise:true,analyzeEvents:i.pixelId!=='33'}}),
    readAssignmentAccount: i => ok({...i,operable:i.adAccountId!=='43',reason:i.adAccountId==='43'?'账户停用':''}),
    readAssignmentRelation: i => ok({...i,scope:'pair',linked:linked.has(key(i))}),
    assignPixel: i => { linked.add(key(i)); return ok({...i,receiptId:'receipt-'+key(i)}); }
  };
  const calls = [];
  const clock = options.clock ?? new Clock();
  const adapter = new ContractTransportAdapter({mode:context.mode,
    reads:{version:1,operations:fixtureReads},writes:{version:1,operations:fixtureWrites},
    transport:async ({operation,input,context}) => {
      calls.push({operation,input,context,time:clock.now()});
      return handlers[operation](input);
    },...options.contracts});
  const storage = options.storage ?? new Records();
  const life = new AbortController();
  const model = flow.openAssignWorkbench({adapter,context,storage,clock,random:()=>0,sessionSignal:life.signal});
  t.after(()=>life.abort());
  await model.queue.ready;
  const select = async (...ids) => {
    await model.loadPixels();
    for (const id of ids) model.selectPixel(id);
    await model.loadAccounts();
  };
  return {model,clock,life,storage,calls,handlers,linked,adapter,select,
    batch:() => model.queue.snapshot().batches.at(-1),
    sends:() => calls.filter(call=>call.operation==='assignPixel').map(call=>key(call.input))};
}

test('B 独立读取已共享像素和当前广告账户，只有核实投放权限与可操作状态才可选择',async t => {
  const h = await host(t);
  let pixels = await h.model.loadPixels();
  assert.deepEqual(pixels.items.map(row=>[row.businessId,row.eligible]),[['31',true],['32',true],['33',false]]);
  assert.match(pixels.items[2].reason,/缺少/);
  assert.throws(()=>h.model.selectPixel('33'));
  h.model.selectPixel('31');
  pixels = await h.model.loadPixels({businessId:'99'});
  assert.equal(pixels.scope.bmId,'20002');
  assert.equal(pixels.scope.filters.businessId,'99');
  assert.match(pixels.message,/可见范围/);
  assert.deepEqual(h.model.selection(),[{pixelId:'31',name:'资产 31'}]);
  const accounts = await h.model.loadAccounts();
  assert.deepEqual(accounts.items.map(row=>[row.businessId,row.eligible]),[['41',true],['42',true],['43',false]]);
  assert.match(accounts.items[2].reason,/停用/);
  assert.ok(!h.calls.some(call=>call.operation.includes('Agreement')));
});

test('二次确认展示唯一乘积、已关联和待提交数；无选择、停用账户与取消的确认均零发送',async t => {
  const h = await host(t);
  assert.equal((await h.model.review(['41'])).ok,false);
  await h.select('31','32');
  assert.equal((await h.model.review([])).ok,false);
  assert.equal((await h.model.review(['43'])).ok,false);
  const review = await h.model.review(['41','42','41']);
  assert.deepEqual([review.pixelCount,review.accountCount,review.total,review.linkedCount,review.sendCount],[2,2,4,1,3]);
  assert.deepEqual(review.rows.map(r=>[r.pixelId,r.targetId,r.status]),[
    ['31','41','skipped'],['31','42','queued'],['32','41','queued'],['32','42','queued']]);
  assert.match(review.rows[0].reason,/已关联/);
  assert.equal(review.canConfirm,true);
  h.model.cancel();
  assert.throws(()=>h.model.confirm(review));
  assert.deepEqual(h.sends(),[]);
});

test('2 × 2 分配跳过已有关系，串行提交。三字段回执和独立关联回查按 B、像素、账户核对',async t => {
  const h = await host(t);
  await h.select('31','32');
  const result = await h.model.review(['41','42']);
  let inFlight = 0, maximum = 0;
  const release = Promise.withResolvers();
  const original = h.handlers.assignPixel;
  h.handlers.assignPixel = async i => {
    maximum = Math.max(maximum,++inFlight);
    await release.promise;
    --inFlight;
    return i.pixelId === '32' && i.adAccountId === '42' ? ok({...i,acknowledged:true}) : original(i);
  };
  h.model.confirm(result);
  assert.throws(()=>h.model.confirm(result));
  await settle();
  assert.deepEqual(h.sends(),['31.42']);
  await h.clock.advance(10000);
  assert.equal(h.sends().length,1);
  release.resolve();
  await settle();
  await h.clock.advance(1999);
  assert.equal(h.sends().length,1);
  await h.clock.advance(2001);
  assert.deepEqual(h.sends(),['31.42','32.41','32.42']);
  assert.equal(maximum,1);
  const writes = h.calls.filter(c=>c.operation==='assignPixel');
  assert.deepEqual(writes.map(c=>c.time),[1000,13000,15000]);
  for (const write of writes) {
    const check = h.calls[h.calls.indexOf(write)+1];
    assert.equal(check.operation,'readAssignmentRelation');
    assert.deepEqual(check.input,write.input);
    assert.equal(check.input.targetBmId,'20002');
  }
  assert.deepEqual(h.batch().items.map(r=>r.status),['skipped','success','success','unknown']);
  assert.equal(h.batch().items[0].sentAt,undefined);
  assert.equal(h.batch().items[1].receiptId,'receipt-31.42');
  assert.match(h.batch().items[1].reason,/已关联/);
  assert.match(h.batch().items[3].reason,/待核验/);
  assert.equal(h.batch().items[3].acknowledged,true);
  assert.equal(h.batch().items[3].receiptId,undefined);
  const another = await h.model.review(['42']);
  assert.equal(another.sendCount,0);
  assert.match(another.rows[1].reason,/回查/);
  h.linked.add('32.42');
  await h.model.queue.refresh(h.batch().id);
  assert.equal(h.batch().items[3].status,'success');
  assert.equal(h.sends().length,3);
});

test('单项失败和明确账户错误作用域各自独立，保留同一账户此前已发不明、已关联和单项失败',async t => {
  const h = await host(t);
  const seven = ['51','52','53','54','55'];
  h.handlers.listPixels = () => page(seven);
  const normal = h.handlers.assignPixel;
  h.handlers.assignPixel = i => {
    if (i.adAccountId === '41') {
      if (i.pixelId === '51') throw new Error('回执中断');
      if (i.pixelId === '52') return fail('ITEM_FAILED','像素与账户组合无效');
      if (i.pixelId === '54') return fail('ACCOUNT_FORBIDDEN','当前操作员无权操作此账户');
    }
    return normal(i);
  };
  await h.select(...seven);
  h.model.confirm(await h.model.review(['41','42']));
  await settle(); await h.clock.advance(30000);
  assert.deepEqual(h.sends(),['51.41','51.42','52.41','52.42','53.41','53.42','54.41','54.42','55.42']);
  const batch = h.batch();
  assert.equal(batch.status,'finished');
  const account = batch.items.filter(row=>row.targetId==='41');
  assert.deepEqual(account.map(row=>row.status),['unknown','failed','success','failed','skipped']);
  assert.equal(account[4].sentAt,undefined);
  assert.match(account[4].reason,/无权操作/);
  assert.ok(batch.items.filter(row=>row.targetId==='42').every(row=>row.status==='success'));
});

test('登录、安全验证或限流在提交或写后回查出现即整批暂停，平台等待期禁止续发与读取',async t => {
  for (const operation of ['assignPixel','readAssignmentRelation']) {
    for (const code of ['AUTH_EXPIRED','SECURITY_CHALLENGE','RATE_LIMITED']) {
      const h = await host(t);
      await h.select('31','32');
      const review = await h.model.review(['42']);
      h.handlers[operation] = () => ({...fail(code,'平台要求暂停'),...(code==='RATE_LIMITED'?{retryAt:40000}:{})});
      const id = h.model.confirm(review);
      await settle(); await h.clock.advance(6000);
      assert.equal(h.batch().status,'paused',code+' '+operation);
      assert.deepEqual(h.batch().items.map(r=>r.status),['unknown','queued']);
      assert.equal(h.sends().length,1);
      if (code==='RATE_LIMITED') {
        const calls = h.calls.length;
        await h.model.queue.resume(id);
        assert.equal((await h.model.loadPixels()).complete,false);
        assert.equal((await h.model.review(['42'])).ok,false);
        assert.equal(h.calls.length,calls);
      }
    }
  }
});

test('写前出现明确账户错误，撤回该账户此前预查为可提交的组合，其他账户可提交',async t => {
  const h = await host(t);
  h.linked.clear();
  const read = h.handlers.readAssignmentRelation;
  h.handlers.readAssignmentRelation = i => i.pixelId==='32' && i.adAccountId==='41' ?
    fail('ACCOUNT_UNAVAILABLE','账户已停用') : read(i);
  await h.select('31','32');
  const result = await h.model.review(['41','42']);
  assert.deepEqual(result.rows.map(r=>r.status),['skipped','queued','skipped','queued']);
  assert.match(result.rows[0].reason,/账户已停用/);
  h.model.confirm(result);
  await settle(); await h.clock.advance(10000);
  assert.deepEqual(h.sends(),['31.42','32.42']);
});

test('回执已收到而独立回查未返回时关闭工作台，保存回执与待核验；仅匹配账号和 BM 恢复并先回查',async t => {
  const h = await host(t);
  await h.select('31','32');
  const review = await h.model.review(['42']);
  const checking = Promise.withResolvers(), delayed = Promise.withResolvers();
  h.handlers.readAssignmentRelation = async () => { checking.resolve(); return delayed.promise; };
  const id = h.model.confirm(review);
  await checking.promise;
  h.life.abort();
  for (const context of [{...B,accountId:'19999'},{...B,bmId:'29999'}]) {
    const other = await host(t,{context,storage:h.storage,clock:h.clock});
    assert.deepEqual(other.model.queue.snapshot().batches,[]);
    assert.equal(other.model.queue.snapshot().hasOtherPaused,true);
    other.life.abort();
  }
  const resumed = await host(t,{storage:h.storage,clock:h.clock});
  assert.equal(resumed.batch().items[0].receiptId,'receipt-31.42');
  assert.deepEqual(resumed.batch().items.map(r=>r.status),['unknown','queued']);
  resumed.linked.add('31.42');
  await resumed.model.queue.resume(id);
  await h.clock.advance(5000);
  assert.deepEqual(resumed.calls.slice(0,2).map(c=>[c.operation,c.input.pixelId,c.input.adAccountId]),[
    ['readAssignmentRelation','31','42'],['assignPixel','32','42']]);
  assert.deepEqual(resumed.sends(),['32.42']);
  assert.deepEqual(resumed.batch().items.map(r=>r.status),['success','success']);
  delayed.resolve(ok({}));
});

test('候选在确认前重查权限和可操作状态；详情对象编号、可见范围的空列表不能用于分配',async t => {
  const h = await host(t);
  await h.select('31','32');
  let relation = h.handlers.readAssignmentRelation;
  for (const patch of [{targetBmId:'20009'},{pixelId:'777'},{adAccountId:'888'},{scope:'visible'},{linked:null}]) {
    h.handlers.readAssignmentRelation = i => ok({...i,scope:'pair',linked:false,...patch});
    const r = await h.model.review(['42']);
    assert.equal(r.canConfirm,false);
    assert.match(r.rows[0].reason,/待核验/);
  }
  h.handlers.readAssignmentRelation = relation;
  h.handlers.readReceiverPermissions = i => ok({...i,permissions:{advertise:true,analyzeEvents:i.pixelId==='31'}});
  h.handlers.readAssignmentAccount = i => ok({...i,operable:i.adAccountId==='42',reason:'账户停用'});
  const review = await h.model.review(['41','42']);
  assert.deepEqual(review.rows.map(r=>r.status),['skipped','queued','skipped','skipped']);
  assert.deepEqual(h.sends(),[]);
});

test('写回执或后续关系的任一业务编号不匹配，保留已发不明；人工回查只读取原分配项',async t => {
  for (const operation of ['assignPixel','readAssignmentRelation']) {
    for (const patch of [{targetBmId:'20009'},{pixelId:'777'},{adAccountId:'888'}]) {
      const h = await host(t);
      await h.select('31');
      const review = await h.model.review(['42']);
      h.handlers[operation] = i=>ok({...i,scope:'pair',linked:true,receiptId:'r',...patch});
      h.model.confirm(review);
      await settle();
      assert.equal(h.batch().items[0].status,'unknown');
      h.handlers.readAssignmentRelation = i=>ok({...i,scope:'pair',linked:true});
      await h.model.queue.check(h.batch().id);
      assert.equal(h.batch().items[0].status,'success');
      assert.deepEqual(h.calls.at(-1).input,{targetBmId:'20002',pixelId:'31',adAccountId:'42'});
      assert.equal(h.sends().length,1);
    }
  }
});

test('契约版本在恢复时不匹配，剩余组合保持未发，放弃保留先前已发不明',async t => {
  const h = await host(t);
  await h.select('31','32');
  h.handlers.assignPixel = ()=>fail('RESULT_UNKNOWN','分配结果待核验');
  const id = h.model.confirm(await h.model.review(['42']));
  await settle();
  h.life.abort();
  const resumed = await host(t,{storage:h.storage,clock:h.clock,
    contracts:{writes:{version:2,operations:{assignPixel:{}}}}});
  await resumed.model.queue.resume(id);
  await h.clock.advance(10000);
  assert.equal(resumed.batch().status,'paused');
  assert.deepEqual(resumed.batch().items.map(r=>r.status),['unknown','queued']);
  resumed.model.queue.abandon(id);
  assert.deepEqual(resumed.batch().items.map(r=>r.status),['unknown','abandoned']);
  assert.equal(resumed.batch().items[1].sentAt,undefined);
  assert.deepEqual(resumed.sends(),[]);
});

test('确认及继续分配时逐项核实权限、账户、关联与写契约，缺失或版本变化停止发送',async t => {
  for (const operation of ['listPixels','listAdAccounts','readReceiverPermissions','readAssignmentAccount','readAssignmentRelation']) {
    const h = await host(t);
    await h.select('31','32');
    const result = await h.model.review(['42']);
    delete h.adapter.reads.operations[operation];
    assert.equal(h.model.availability().ok,false,operation);
    assert.throws(()=>h.model.confirm(result));
    assert.deepEqual(h.sends(),[]);
  }
  const h = await host(t);
  await h.select('31','32');
  const id = h.model.confirm(await h.model.review(['42']));
  await settle();
  h.life.abort();
  const restored = await host(t,{storage:h.storage,clock:h.clock});
  restored.adapter.reads.version = 2;
  await restored.model.queue.resume(id);
  await h.clock.advance(5000);
  assert.deepEqual(restored.sends(),[]);
  assert.deepEqual(restored.batch().items.map(row=>row.status),['success','queued']);
  assert.equal(restored.batch().items[1].sentAt,undefined);
  assert.match(restored.batch().reason,/版本/);
});

test('写前关系不明的未发送组合只在手动刷新时重读，确认已关联或明确可重新核对后均不盲发',async t => {
  const h = await host(t);
  const regular = h.handlers.readAssignmentRelation;
  let early = true;
  h.handlers.readAssignmentRelation = i => early && i.adAccountId==='41' ? ok({...i,scope:'visible'}) : regular(i);
  await h.select('31','32');
  const result = await h.model.review(['41','42']);
  assert.equal(result.sendCount,2);
  const id = h.model.confirm(result);
  await settle(); await h.clock.advance(6000);
  assert.deepEqual(h.sends(),['31.42','32.42']);
  early = false;
  const before = h.calls.length;
  await h.model.queue.refresh(id);
  assert.deepEqual(h.calls.slice(before).map(c=>[c.operation,c.input.pixelId,c.input.adAccountId]),[
    ['readAssignmentRelation','31','41'],['readAssignmentRelation','32','41']]);
  const [first,second] = h.batch().items.filter(item=>item.targetId==='41');
  assert.deepEqual([first.status,second.status],['skipped','skipped']);
  assert.equal(first.sentAt,undefined); assert.equal(second.sentAt,undefined);
  assert.equal(first.reason,'已关联'); assert.match(second.reason,/尚未关联.*重新核对/);
  assert.deepEqual(h.sends(),['31.42','32.42']);
});

test('像素权限读取的错误没有指定广告账户，仅该像素待核验，其他像素的目标账户继续参与',async t => {
  const h = await host(t);
  await h.select('31','32');
  h.handlers.readReceiverPermissions = i => i.pixelId==='31' ? fail('ACCOUNT_FORBIDDEN','无法核实权限') :
    ok({...i,permissions:{advertise:true,analyzeEvents:true}});
  const result = await h.model.review(['41','42']);
  assert.deepEqual(result.rows.map(r=>r.status),['skipped','skipped','queued','queued']);
  assert.ok(result.rows.slice(0,2).every(r=>r.reason.includes('权限')));
  h.model.confirm(result);
  await settle(); await h.clock.advance(6000);
  assert.deepEqual(h.sends(),['32.41','32.42']);
});

test('提交返回限流时，另一项正在读取的分页或核对完成当前响应后，停止续页、权限与关联读取',async t => {
  for (const entry of ['pages','permissions','accounts','relations']) {
    const h = await host(t);
    await h.select('31','32');
    const limited = Promise.withResolvers();
    h.handlers.assignPixel = ()=>limited.promise;
    h.model.confirm(await h.model.review(['42']));
    const reading = Promise.withResolvers(), release = Promise.withResolvers();
    const operation = {pages:'listPixels',permissions:'readReceiverPermissions',accounts:'readAssignmentAccount',
      relations:'readAssignmentRelation'}[entry];
    const original = h.handlers[operation];
    h.handlers[operation] = async i => {
      if (entry==='pages' && i.cursor) return page(['32']);
      reading.resolve();
      await release.promise;
      return entry==='pages' ? ok({items:[],page_info:{has_next_page:true,end_cursor:'page-2'}}) : original(i);
    };
    const activity = entry==='pages' || entry==='permissions' ? h.model.loadPixels() : h.model.review(['41','42']);
    await reading.promise;
    const calls = h.calls.length;
    limited.resolve({...fail('RATE_LIMITED','平台要求暂停'),retryAt:90000});
    await settle();
    release.resolve(); await activity;
    assert.deepEqual(h.calls.slice(calls),[],entry);
    assert.equal(h.batch().status,'paused');
  }
});
