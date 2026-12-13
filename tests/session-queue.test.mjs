import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {WorkbenchSession} from '../extension/session.mjs';
import {openAssignWorkbench} from '../extension/features/assign-workbench.mjs';
import {openAcceptWorkbench} from '../extension/features/accept-workbench.mjs';

const receiver = {accountId:'10',bmId:'20',role:'B'};
const ok = data => ({ok:true,data});
const rows = ids => ok({items:ids.map(businessId=>({businessId})),page_info:{has_next_page:false}});

// Storage events go to the other documents. A suspended tab may receive them after its timers wake up.
function profile(t) {
  const data = new Map(), documents = new Set(), pendingEvents = [];
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  async function open(identity = receiver, mode = 'fixture') {
    const events = new EventTarget();
    const storage = {
      get length() { return data.size; },
      key: index => [...data.keys()][index] ?? null,
      getItem: key => data.get(key) ?? null,
      removeItem: key => data.delete(key),
      setItem(key,value) {
        if (data.get(key) === value) return;
        data.set(key,value);
        for (const other of documents) {
          if (other !== events) pendingEvents.push(() => other.dispatchEvent(Object.assign(new Event('storage'),{key})));
        }
      }
    };
    documents.add(events);
    const life = new AbortController(), sent = [];
    t.after(() => life.abort());
    let stop;
    const transport = {
      availability: () => ({ok:true}),
      execute(operation,input) {
        switch (operation) {
          case 'verifyIdentity': return ok(identity);
          case 'listPendingAgreements': return stop;
          case 'listPixels': return rows(['31','32']);
          case 'listAdAccounts': return rows(['41']);
          case 'readReceiverPermissions': return ok({...input,permissions:{advertise:true,analyzeEvents:true}});
          case 'readAssignmentAccount': return ok({...input,operable:true});
          case 'readAssignmentRelation': return ok({...input,scope:'pair',linked:sent.includes(input.pixelId)});
          case 'assignPixel': sent.push(input.pixelId); return ok({...input,receiptId:'receipt-'+input.pixelId});
          default: assert.fail(operation);
        }
      }
    };
    const session = new WorkbenchSession(() => transport,{storage,storageEvents:events});
    const {context} = await session.verify({mode},life.signal);
    const props = {adapter:session.adapter,context,sessionSignal:life.signal,storage,random:()=>0};
    return {sent,life,async report(code,retryAt) {
      stop = {ok:false,code,message:'平台要求暂停',retryAt};
      assert.equal((await openAcceptWorkbench(props).list()).code,code);
    },assign:()=>openAssignWorkbench(props)};
  }
  return {open,deliver:() => { for (const event of pendingEvents.splice(0)) event(); },
    tick:async ms => { t.mock.timers.tick(ms); await settle(); }};
}

async function begin(tab) {
  const model = tab.assign();
  await model.queue.ready;
  await model.loadPixels();
  model.selectPixel('31');
  model.selectPixel('32');
  await model.loadAccounts();
  const id = model.confirm(await model.review(['41']));
  await settle();
  assert.deepEqual(tab.sent,['31']);
  return {queue:model.queue,id,batch:()=>model.queue.snapshot().batches.find(row=>row.id===id)};
}

for (const where of ['当前工作台','另一标签页','后台标签页稍后处理通知']) {
  test(where+'的协议读取触发短期限流后，已有分配批次到期仍须手动继续',async t => {
    const p = profile(t);
    const owner = await p.open();
    const reader = where==='当前工作台' ? owner : await p.open();
    const {queue,id,batch} = await begin(owner);
    await reader.report('RATE_LIMITED',1200);
    if (where!=='后台标签页稍后处理通知') {
      p.deliver();
      assert.equal(batch().status,'paused');
      assert.equal(batch().retryAt,1200);
      queue.resume(id);
      assert.equal(batch().status,'paused');
    }
    await p.tick(2500);
    assert.equal(batch().status,'paused');
    assert.deepEqual(owner.sent,['31']);
    queue.resume(id);
    await settle();
    p.deliver();
    assert.deepEqual(owner.sent,['31','32']);
    assert.equal(batch().status,'finished');
  });
}

test('没有等待期限的安全验证暂停同范围批次，重开并核实身份后仍要手动继续',async t => {
  const p = profile(t), owner = await p.open(), reader = await p.open();
  const {id,queue,batch} = await begin(owner);
  await reader.report('SECURITY_CHALLENGE',null);
  p.deliver();
  assert.equal(batch().status,'paused');
  queue.resume(id);
  assert.equal(batch().status,'paused');
  owner.life.abort();
  const reopened = await p.open();
  const restored = reopened.assign().queue;
  await restored.ready;
  await p.tick(5000);
  assert.equal(restored.snapshot().batches[0].status,'paused');
  assert.deepEqual(reopened.sent,[]);
  restored.resume(id);
  await settle();
  assert.deepEqual(reopened.sent,['32']);
});

test('其他账号或模式报告登录失效、以及不同 BM 触发限流时，当前身份的分配照常调度；同账号不同 BM 的 AUTH_EXPIRED 联动暂停',async t => {
  const p = profile(t), owner = await p.open();
  const {batch} = await begin(owner);
  for (const [identity,mode,code,retryAt] of [
    [{...receiver,accountId:'11'},'fixture','AUTH_EXPIRED',null],
    [{...receiver,bmId:'21'},'fixture','RATE_LIMITED',5000],
    [receiver,'live','AUTH_EXPIRED',null]
  ]) {
    const other = await p.open(identity,mode);
    await other.report(code,retryAt);
    p.deliver();
    assert.equal(batch().status,'running');
  }
  await p.tick(2500);
  assert.deepEqual(owner.sent,['31','32']);
});

test('同账号+同模式下，另一 BM 报告 AUTH_EXPIRED 触发账号级联动暂停',async t => {
  const p2 = profile(t), owner2 = await p2.open();
  const {batch: batch2} = await begin(owner2);
  const sameAccountOtherBm = await p2.open({...receiver,bmId:'21'},'fixture');
  await sameAccountOtherBm.report('AUTH_EXPIRED',null);
  p2.deliver();
  assert.equal(batch2().status,'paused');
});
