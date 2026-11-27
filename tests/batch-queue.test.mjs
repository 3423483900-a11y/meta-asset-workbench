import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { openBatchQueue } from '../extension/batch-queue.mjs';
import { renderBatchProgress } from '../extension/ui/batch-progress.mjs';

class LocalRecords {
  values = new Map();
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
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

const pairs = ['11', '12', '13', '14'].map(pixelId => ({ pixelId, targetId: '81' }));
test('confirmed account failure skips that account in previously queued sibling batches only',async()=>{
  const h=host();
  h.queue.start([pairs[0]]);
  const second=h.queue.start([pairs[1],{...pairs[2],targetId:'82'}]);
  h.replies.shift()({kind:'account-error',reason:'账户已停用'});
  await settle(); await h.clock.advance(5000);
  const next=h.queue.snapshot().batches.find(b=>b.id===second);
  assert.equal(next.items[0].status,'skipped');
  assert.match(next.items[0].reason,/账户已停用/);
  assert.deepEqual(h.calls.map(call=>call.slice(0,2)),[['11','81'],['13','82']]);
});
test('a receipt arriving after a platform stop is saved without another relation read',async()=>{
  for(const deadline of [90000,undefined]){
    const h=host();
    const id=h.queue.start(pairs.slice(0,2));
    h.replies.shift()({kind:'unknown'});
    await settle();await h.clock.advance(2000);
    h.queue.pauseForPlatform('平台要求暂停',deadline);
    h.replies.shift()({kind:'receipt',receiptId:'late'});
    await settle();
    assert.equal(h.batch().status,'paused');
    assert.equal(h.batch().items[1].receiptId,'late');
    assert.equal(h.batch().items[1].status,'unknown');
    assert.deepEqual(h.checks,[]);
    if(deadline) await h.clock.advance(90000);
    await h.queue.resume(id);
    assert.deepEqual(h.checks,[['11','81'],['12','81']]);
  }
});
test('queue ownership works with the Promise constructor available in the minimum Chrome version', async t => {
  t.mock.method(Promise, 'withResolvers', () => { throw new Error('not available'); });
  const instance = host();
  assert.equal(await instance.queue.ready, true);
  instance.queue.close();
});
const success = { kind: 'success', reason: '已关联' };
function host(overrides = {}) {
  const calls = [], checks = [], replies = [];
  const options = {
    context: {mode: 'fixture', accountId: '1', bmId: '2'}, kind: 'assign',
    storage: new LocalRecords(), clock: new Clock(), random: () => 0,
    submit(item) {
      calls.push([item.pixelId, item.targetId, options.clock.now()]);
      return new Promise(resolve => replies.push(resolve));
    },
    check(item) { checks.push([item.pixelId, item.targetId]); return success; },
    ...overrides
  };
  const queue = openBatchQueue(options);
  const batch = () => queue.snapshot().batches.at(-1);
  return { queue, calls, checks, replies, options, batch, clock: options.clock };
}

test('a platform stop during a pending read pauses the unsent row even without a stop observer', async () => {
  const gate = Promise.withResolvers();
  let current, gates=0;
  const h = host({platformStops:{current:()=>current},beforeSubmit:()=>{ gates++; return gate.promise; }});
  await h.queue.ready;
  h.queue.start([pairs[0]]);
  current = {message:'需要重新核实身份'};
  gate.resolve({ok:true});
  await settle();
  assert.equal(gates,1);
  assert.equal(h.calls.length,0);
  assert.equal(h.batch().status,'paused');
  assert.equal(h.batch().items[0].sentAt,undefined);
  assert.equal(h.batch().items[0].status,'queued');
});

test('confirmed pairs submit one at a time, waiting 2–5 seconds from each reply', async () => {
  const random = [0, 1];
  const h = host({random: () => random.shift()});
  const id = h.queue.start(pairs.slice(0, 3));
  assert.equal(id, h.batch().id);
  assert.deepEqual(h.batch().items.map(x => x.status), ['in-flight', 'queued', 'queued']);
  await h.clock.advance(7000);
  assert.equal(h.calls.length, 1);
  h.replies.shift()(success);
  await settle();
  await h.clock.advance(1999);
  assert.equal(h.calls.length, 1);
  await h.clock.advance(1);
  h.replies.shift()(success);
  await settle();
  await h.clock.advance(4999);
  assert.equal(h.calls.length, 2);
  await h.clock.advance(1);
  h.replies.shift()(success);
  await settle();
  assert.deepEqual(h.calls, [['11', '81', 1000], ['12', '81', 10000], ['13', '81', 15000]]);
  assert.equal(h.batch().status, 'finished');
  assert.deepEqual(h.batch().items.map(x => x.reason), ['已关联', '已关联', '已关联']);
});

test('different batches of the same scope wait for the preceding reply and its interval, including after reopening', async () => {
  const h = host({random: () => 1});
  h.queue.start([pairs[0]]);
  h.queue.start([pairs[1]]);
  await h.clock.advance(9000);
  assert.deepEqual(h.calls, [['11', '81', 1000]]);
  h.replies.shift()(success);
  await settle();
  await h.clock.advance(4999);
  assert.equal(h.calls.length, 1);
  await h.clock.advance(1);
  assert.deepEqual(h.calls[1], ['12', '81', 15000]);
  h.replies.shift()(success);
  await settle();
  h.queue.close();
  const next = host({storage: h.options.storage, clock: h.clock});
  next.queue.start([pairs[2]]);
  await next.clock.advance(4999);
  assert.deepEqual(next.calls, []);
  await next.clock.advance(1);
  assert.deepEqual(next.calls, [['13', '81', 20000]]);
});

test('pause preserves a reply, closing in the gap persists the remaining wait and never auto-resumes', async () => {
  const h = host();
  const id = h.queue.start(pairs.slice(0, 3));
  h.queue.pause(id);
  h.replies.shift()(success);
  await settle();
  assert.deepEqual(h.batch().items.map(x => x.status), ['success', 'queued', 'queued']);
  await h.clock.advance(1000);
  h.queue.resume(id);
  h.queue.close();
  const next = host({ storage: h.options.storage, clock: h.clock });
  assert.equal(next.batch().status, 'paused');
  await next.clock.advance(900);
  assert.equal(next.calls.length, 0);
  next.queue.resume(id);
  next.queue.resume(id);
  await next.clock.advance(99);
  assert.equal(next.calls.length, 0);
  await next.clock.advance(1);
  assert.deepEqual(next.calls, [['12', '81', 3000]]);
  await next.clock.advance(5000);
  assert.equal(h.calls.length, 1);
});

test('reopening recovers a sent pair as unknown, checks it once before continuing and never sends it again', async () => {
  const h = host();
  const id = h.queue.start(pairs.slice(0, 2));
  h.queue.close();
  const session = new AbortController();
  let answer;
  const checks = [];
  const next = host({ storage: h.options.storage, clock: h.clock, sessionSignal: session.signal,
    check(item) { checks.push(item.pixelId); return new Promise(resolve => { answer = resolve; }); } });
  assert.deepEqual(next.batch().items.map(x => x.status), ['unknown', 'queued']);
  next.queue.resume(id);
  next.queue.resume(id);
  await next.clock.advance(10000);
  assert.deepEqual(checks, ['11']);
  assert.equal(next.calls.length, 0);
  answer({kind: 'unknown', reason: '关联尚未核实'});
  await settle();
  assert.deepEqual(next.calls, [['12', '81', 11000]]);
  assert.equal(next.batch().items[0].status, 'unknown');
  assert.equal(next.batch().items[0].checkedAt, 11000);
  session.abort();
  next.replies.shift()(success);
  h.replies.shift()(success);
  await settle();
  const last = host({storage: h.options.storage, clock: h.clock});
  assert.deepEqual(last.batch().items.map(x => x.status), ['unknown', 'unknown']);
  await last.queue.check(id);
  assert.deepEqual(last.checks, [['11','81'], ['12','81']]);
  assert.deepEqual(last.batch().items.map(x => x.status), ['success', 'success']);
  assert.equal(last.calls.length, 0);
});

test('an item failure affects only that pair; a disabled account skips only its own unsent pairs', async () => {
  const h = host();
  const rows = [...pairs, {pixelId:'15',targetId:'81'}, {pixelId:'11',targetId:'82'}];
  h.queue.start(rows);
  for (const reply of [success, {kind:'unknown',reason:'等待回查'}, {kind:'item-error',reason:'单项失败'},
    {kind:'account-error',reason:'目标广告账户停用'}]) {
    h.replies.shift()(reply);
    await settle();
    await h.clock.advance(2000);
  }
  assert.deepEqual(h.batch().items.map(x => x.status), ['success','unknown','failed','failed','skipped','in-flight']);
  assert.equal(h.batch().items[4].reason, '目标广告账户停用');
  assert.deepEqual(h.calls.map(x => x.slice(0,2)), [['11','81'],['12','81'],['13','81'],['14','81'],['11','82']]);
});

test('a missing target BM blocks the batch until a different target is reviewed; sent rows keep the original BM', async () => {
  const h = host({kind:'share'});
  const id = h.queue.start(pairs.slice(0, 3));
  h.replies.shift()({kind:'target-missing'});
  await settle();
  assert.equal(h.batch().status, 'target-missing');
  assert.equal(h.batch().reason, '查询不到对应的 BM ID');
  assert.deepEqual(h.batch().items.map(x => x.status), ['failed','queued','queued']);
  h.queue.resume(id);
  await h.clock.advance(10000);
  assert.equal(h.calls.length, 1);
  assert.throws(() => h.queue.correctTarget(id, '81'));
  assert.throws(() => h.queue.correctTarget(id, 'x'));
  h.queue.correctTarget(id, '82');
  assert.deepEqual(h.batch().items.map(x => x.targetId), ['81','82','82']);
  assert.deepEqual(h.calls.map(x => x.slice(0,2)), [['11','81'],['12','82']]);
});

test('rate limits, expired login and security checks pause the entire batch until an explicit allowed resume', async () => {
  for (const reason of ['平台限流','登录失效','安全验证']) {
    const h = host();
    const id = h.queue.start(pairs.slice(0,2));
    h.replies.shift()({kind:'global-error',reason,retryAt:7000});
    await settle();
    assert.equal(h.batch().status, 'paused');
    assert.equal(h.batch().reason, reason);
    h.queue.resume(id);
    await h.clock.advance(5999);
    assert.equal(h.calls.length, 1);
    await h.clock.advance(1);
    assert.equal(h.batch().status, 'paused');
    assert.equal(h.calls.length, 1);
    await h.queue.resume(id);
    assert.deepEqual(h.calls.map(x => x[0]), ['11','12']);
  }
});

test('a different account or BM sees only a paused-batch hint; modes and Chrome environments remain separate', () => {
  const h = host();
  const id = h.queue.start(pairs.slice(0,2));
  h.queue.close();
  for (const override of [{accountId:'3'},{bmId:'4'}]) {
    const other = host({storage:h.options.storage, context:{...h.options.context,...override}});
    assert.deepEqual(other.queue.snapshot(), {batches:[],hasOtherPaused:true});
    other.queue.start(pairs.slice(0,1));
    assert.equal(other.calls.length, 1);
    other.queue.resume(id);
    other.queue.close();
  }
  const live = host({storage:h.options.storage,context:{...h.options.context,mode:'live'}});
  assert.deepEqual(live.queue.snapshot(), {batches:[],hasOtherPaused:false});
  assert.deepEqual(host().queue.snapshot(), {batches:[],hasOtherPaused:false});
  const original = host({storage:h.options.storage});
  assert.equal(original.batch().id,id);
  assert.equal(original.batch().items.length,2);
});

test('each platform stop pauses sibling batches and needs an explicit resume before another pair is sent', async () => {
  for (const reason of ['平台限流', '登录失效', '安全验证']) {
    const h = host();
    h.queue.start([pairs[0]]);
    const sibling = h.queue.start([pairs[1]]);
    h.replies.shift()({kind: 'global-error', reason});
    await settle();
    const batches = h.queue.snapshot().batches;
    assert.deepEqual(batches.map(row => [row.status, row.reason]), [['paused', reason], ['paused', reason]]);
    await h.clock.advance(10000);
    assert.deepEqual(h.calls.map(call => call[0]), ['11']);
    h.queue.resume(sibling);
    assert.deepEqual(h.calls.map(call => call[0]), ['11', '12']);
  }
});

test('abandon ends only unsent rows and preserves success, failure and missing receipts', async () => {
  const h = host();
  const id = h.queue.start(pairs);
  for (const result of [success,{kind:'item-error',reason:'单项拒绝'},undefined]) {
    h.replies.shift()(result);
    await settle();
    if (result) await h.clock.advance(2000);
  }
  h.queue.abandon(id);
  h.queue.resume(id);
  await h.clock.advance(10000);
  assert.equal(h.calls.length,3);
  assert.equal(h.batch().status,'finished');
  assert.deepEqual(h.batch().items.map(x => x.status), ['success','failed','unknown','abandoned']);
  const reopened = host({storage:h.options.storage});
  assert.deepEqual(reopened.batch().items.map(x => x.status), ['success','failed','unknown','abandoned']);
});

test('navigating away and back reuses the session queue and releases only view subscriptions', async () => {
  const session = new AbortController();
  const h = host({sessionSignal:session.signal});
  const updates = [];
  const unsubscribe = h.queue.subscribe(() => updates.push(h.batch()?.items[0].status));
  const id = h.queue.start(pairs.slice(0,2));
  assert.ok(updates.includes('in-flight'));
  unsubscribe();
  const originalUpdates = updates.length;
  const reentered = host({...h.options});
  assert.strictEqual(h.queue,reentered.queue);
  h.replies.shift()(success);
  await settle();
  assert.equal(updates.length,originalUpdates);
  assert.equal(reentered.batch().status,'running');
  await h.clock.advance(2000);
  assert.equal(h.calls.length,2);
  session.abort();
  assert.deepEqual(reentered.batch().items.map(x => x.status),['success','unknown']);
  assert.throws(() => h.queue.start(pairs.slice(2)));
  assert.equal(h.batch().id,id);
});

test('an abrupt browser exit during submission leaves an unknown record; no write precedes durable storage', async () => {
  let restart;
  const h = host({submit() {
    // A fresh browser process gets the disk state at the instant transport was first invoked.
    const disk = new LocalRecords();
    for (const [key,value] of h.options.storage.values) disk.setItem(key,value);
    restart = host({storage:disk,clock:h.clock});
    return new Promise(() => {});
  }});
  const id = h.queue.start(pairs.slice(0,2));
  assert.equal(restart.batch().status,'paused');
  assert.deepEqual(restart.batch().items.map(x => x.status),['unknown','queued']);
  assert.equal(restart.calls.length,0);
  await restart.queue.resume(id);
  await restart.clock.advance(2000);
  assert.deepEqual(restart.checks,[['11','81']]);
  assert.deepEqual(restart.calls.map(x => x.slice(0,2)),[['12','81']]);
  assert.equal(restart.batch().items[0].sentAt,1000);
});

test('confirmed pairs retain preflight skips and reject duplicate pairs or a mixed-target share before sending', async () => {
  const h = host({kind:'share'});
  assert.throws(() => h.queue.start([pairs[0],pairs[0]]));
  assert.throws(() => h.queue.start([pairs[0],{pixelId:'12',targetId:'82'}]));
  assert.throws(() => h.queue.start([{pixelId:'',targetId:'81'}]));
  assert.throws(() => host({context:{mode:'fixture',accountId:null,bmId:'2'}}));
  assert.equal(h.calls.length,0);
  h.queue.start([{...pairs[0],status:'skipped',reason:'已具备权限'},pairs[1]]);
  assert.deepEqual(h.calls.map(x => x[0]),['12']);
  assert.equal(h.batch().items[0].reason,'已具备权限');
  assert.equal(h.batch().items[0].status,'skipped');
  assert.equal(h.batch().items[0].sentAt,undefined);
});

test('platform waiting also suspends manual rechecks while leaving progress visible', async () => {
  const h = host();
  const id = h.queue.start(pairs.slice(0,2));
  h.replies.shift()({kind:'global-error',reason:'请稍后重试',retryAt:16000});
  await settle();
  await h.queue.check(id);
  assert.deepEqual(h.checks,[]);
  await h.clock.advance(15000);
  await h.queue.check(id);
  assert.deepEqual(h.checks,[['11','81']]);
  assert.equal(h.batch().status,'paused');
  assert.equal(h.calls.length,1);
});

test('a duplicate workbench cannot recover, check or submit until the active workbench releases ownership', async () => {
  const h = host();
  const id = h.queue.start(pairs.slice(0,3));
  const second = host({storage:h.options.storage,clock:h.clock});
  assert.equal(second.queue.snapshot().busy,true);
  assert.equal(second.batch().items[0].status,'in-flight');
  assert.throws(() => second.queue.start(pairs.slice(0,2)));
  second.queue.resume(id);
  second.queue.abandon(id);
  await second.queue.check(id);
  h.replies.shift()(success);
  await settle();
  await h.clock.advance(2000);
  assert.deepEqual(h.calls.map(x => x[0]), ['11','12']);
  assert.deepEqual(second.checks,[]);
  h.queue.close();
  await second.queue.ready;
  assert.equal(second.batch().status,'paused');
  assert.deepEqual(second.batch().items.map(x => x.status),['success','unknown','queued']);
  await second.queue.resume(id);
  await h.clock.advance(2000);
  assert.deepEqual(second.checks,[['12','81']]);
  assert.deepEqual(second.calls.map(x => x[0]),['13']);
  second.queue.close();
});

test('a failed read cannot settle an ambiguous write; account and BM errors still affect pending work in scope', async () => {
  for (const error of ['account-error','target-missing','item-error']) {
    const h = host({kind:error === 'target-missing' ? 'share':'assign', check() {
      return {kind:error,reason:'平台在回查时报告错误'};
    }});
    const id = h.queue.start(pairs.slice(0,2));
    h.replies.shift()({kind:'unknown',reason:'缺少回执'});
    await settle();
    h.queue.pause(id);
    await h.queue.check(id);
    assert.equal(h.batch().items[0].status,'unknown');
    assert.match(h.batch().items[0].reason,/回查/);
    assert.equal(h.batch().items[1].status,error === 'account-error' ? 'skipped' : 'queued');
    if (error === 'target-missing') assert.equal(h.batch().status,'target-missing');
    assert.equal(h.calls.length,1);
  }
});

test('when a previous reply arrives during a resume check, later work waits for that check to finish', async () => {
  let finishCheck;
  const h = host({check:() => new Promise(resolve => { finishCheck = resolve; })});
  const id = h.queue.start(pairs.slice(0,3));
  h.replies.shift()({kind:'unknown',reason:'缺少回执'});
  await settle();
  await h.clock.advance(2000);
  h.queue.pause(id);
  h.queue.resume(id);
  h.replies.shift()(success);
  await settle();
  await h.clock.advance(2000);
  assert.deepEqual(h.calls.map(x => x[0]),['11','12']);
  finishCheck(success);
  await settle();
  assert.deepEqual(h.calls.map(x => x[0]),['11','12','13']);
});

test('the browser Web Locks API releases a cancelled waiting tab and transfers ownership to the next one', async () => {
  const h = host({locks:navigator.locks});
  await h.queue.ready;
  const id = h.queue.start(pairs.slice(0,2));
  const sibling = () => host({storage:h.options.storage,clock:h.clock,locks:navigator.locks});
  const cancelled = sibling();
  cancelled.queue.close();
  assert.equal(await cancelled.queue.ready,false);
  const waiting = sibling();
  assert.equal(waiting.queue.snapshot().busy,true);
  assert.throws(() => waiting.queue.start(pairs));
  h.queue.close();
  assert.equal(await waiting.queue.ready,true);
  assert.deepEqual(waiting.batch().items.map(row => row.status),['unknown','queued']);
  await waiting.queue.resume(id);
  await h.clock.advance(2000);
  assert.deepEqual(waiting.calls.map(x => x[0]),['12']);
  waiting.queue.close();
});

test('refresh rechecks pending shares and skipped pixels without converting a skip into a submission', async () => {
  const reads = [];
  const h = host({kind: 'share', check(row) {
    reads.push([row.pixelId, row.sentAt]);
    if (row.pixelId === '12') return {kind: 'unknown', reason: 'A 端暂无法核验', recheck: true};
    return {kind: 'success', reason: '已具备权限'};
  }});
  const id = h.queue.start([
    {...pairs[0], status: 'skipped', reason: '权限待核验', recheck: true},
    pairs[1],
    {...pairs[2], status: 'skipped', reason: '已具备权限'}
  ]);
  h.replies.shift()({kind: 'success', reason: '待 B 接受', recheck: true, checked: true});
  await settle();
  assert.equal(h.batch().items[1].checkedAt, 1000);
  await h.queue.check(id);
  assert.deepEqual(reads, []);
  await h.clock.advance(100);
  await h.queue.refresh(id);
  assert.deepEqual(reads, [['11', undefined], ['12', 1000]]);
  const rows = h.batch().items;
  assert.deepEqual(rows.map(row => row.status), ['skipped', 'unknown', 'skipped']);
  assert.deepEqual(rows.map(row => row.checkedAt), [1100, 1100, undefined]);
  assert.deepEqual(rows.map(row => row.reason), ['已具备权限', 'A 端暂无法核验', '已具备权限']);
  await h.queue.refresh(id);
  assert.deepEqual(reads.slice(2), [['12', 1000]]);
  assert.equal(h.calls.length, 1);
});

test('source BM sharing restriction preserves unsent shares through reopen and permits only abandonment', async () => {
  const h = host({kind: 'share'});
  const id = h.queue.start(pairs);
  h.replies.shift()({kind: 'source-restricted', reason: '新 BM 暂时无法分享此资产'});
  await settle();
  assert.deepEqual(h.batch().items.map(row => row.status), ['failed', 'queued', 'queued', 'queued']);
  assert.equal(h.batch().status, 'source-restricted');
  assert.equal(h.batch().reason, '新 BM 暂时无法分享此资产');
  h.queue.close();
  const reopened = host({kind: 'share', storage: h.options.storage, clock: h.clock});
  reopened.queue.resume(id);
  await reopened.clock.advance(5000);
  assert.deepEqual(reopened.calls, []);
  reopened.queue.abandon(id);
  assert.deepEqual(reopened.batch().items.map(row => row.status), ['failed', 'abandoned', 'abandoned', 'abandoned']);
});

test('a full refresh joining an unfinished recovery covers preflight skips and reads the sent pixel once', async () => {
  const reads = [], unknown = Promise.withResolvers();
  const h = host({kind: 'share', check(row) {
    reads.push(row.pixelId);
    return row.pixelId === '12' ? unknown.promise : {kind: 'success', reason: '已具备权限'};
  }});
  const id = h.queue.start([{...pairs[0], status: 'skipped', recheck: true}, pairs[1], pairs[2]]);
  h.replies.shift()({kind: 'unknown', reason: '缺少回执'});
  await settle();
  h.queue.pause(id);
  const recovery = h.queue.resume(id);
  const refresh = h.queue.refresh(id);
  await h.clock.advance(5000);
  assert.equal(h.calls.length, 1);
  unknown.resolve({kind: 'success', reason: '已完成'});
  await Promise.all([recovery, refresh]);
  assert.deepEqual(reads, ['12', '11']);
  assert.deepEqual(h.batch().items.map(row => row.status), ['skipped', 'success', 'in-flight']);
});

test('an expired read session during refresh cannot unlock shares blocked by a source BM restriction', async () => {
  const h = host({kind: 'share', check: () => ({kind: 'global-error', reason: '登录失效'})});
  const id = h.queue.start([{...pairs[0], status: 'skipped', recheck: true}, pairs[1], pairs[2]]);
  h.replies.shift()({kind: 'source-restricted', reason: '新 BM 暂时无法分享'});
  await settle();
  await h.queue.refresh(id);
  h.queue.resume(id);
  await h.clock.advance(5000);
  assert.deepEqual(h.calls.map(call => call[0]), ['12']);
  assert.equal(h.batch().status, 'source-restricted');
  assert.equal(h.batch().reason, '新 BM 暂时无法分享');
  assert.equal(h.batch().items[0].reason, '登录失效');
});

function progressSurface(t) {
  class Surface extends EventTarget {
    constructor(tag) { super(); this.tag = tag; }
    children = [];
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute() {}
    get textContent() { return this.children.map(node => node.textContent ?? node).join(' '); }
    get buttons() { return this.tag === 'button' ? [this.textContent] : this.children.flatMap(node => node.buttons ?? []); }
  }
  globalThis.document = {createDocumentFragment: () => new Surface(), createElement: tag => new Surface(tag)};
  t.after(() => { delete globalThis.document; });
  return new Surface();
}

test('progress shows a share in flight, then the source restriction and an action for its unsent rows', async t => {
  const root = progressSurface(t);
  const h = host({kind: 'share'});
  h.queue.start([{...pairs[0], status: 'skipped', reason: '待 B 接受', checkedAt: 0}, pairs[1], pairs[2]]);
  const unsubscribe = renderBatchProgress(root, h.queue);
  assert.match(root.textContent, /进行中/);
  assert.match(root.textContent, /最近核验/);
  h.replies.shift()({kind: 'source-restricted', reason: '须等来源 BM 满足平台要求'});
  await settle();
  assert.match(root.textContent, /来源 BM 分享受限/);
  assert.match(root.textContent, /须等来源 BM 满足平台要求/);
  assert.match(root.textContent, /放弃未执行项/);
  assert.doesNotMatch(root.textContent, /继续|source-restricted/);
  unsubscribe();
});

test('target correction is offered only for a missing target with remaining unsent pixels', async t => {
  const root = progressSurface(t);
  const h = host({kind: 'share'});
  const stop = renderBatchProgress(root, h.queue, {onCorrectTarget() {}});
  h.queue.start(pairs.slice(0,1));
  h.replies.shift()({kind: 'target-missing'});
  await settle();
  assert.deepEqual(root.buttons, []);
  assert.doesNotMatch(root.textContent, /请修正目标 BM/);
  h.queue.start(pairs.slice(1));
  await h.clock.advance(2000);
  h.replies.shift()({kind: 'target-missing'});
  await settle();
  assert.deepEqual(root.buttons, ['修正目标 BM', '放弃未执行项']);
  stop();
});

test('a missing BM during receipt verification stops later shares and labels the sent row as awaiting verification', async t => {
  const root = progressSurface(t);
  const h = host({kind: 'share'});
  const stop = renderBatchProgress(root, h.queue);
  h.queue.start(pairs);
  h.replies.shift()({kind: 'target-missing', reason: '查询不到对应的 BM ID', checked: true});
  await settle();
  assert.equal(h.batch().status, 'target-missing');
  assert.deepEqual(h.batch().items.map(row => row.status), ['unknown', 'queued', 'queued', 'queued']);
  assert.match(h.batch().items[0].reason, /回查/);
  assert.equal(root.textContent.match(/查询不到对应的 BM ID/g).length, 1);
  stop();
});

test('correcting a target requires a review of every remaining pixel at that target before any state changes', async () => {
  const h = host({kind: 'share'});
  const id = h.queue.start(pairs.slice(0, 3));
  h.replies.shift()({kind: 'target-missing'});
  await settle();
  const before = h.batch();
  const reviewed = [{pixelId: '13', targetId: '82', status: 'queued'},
    {pixelId: '12', targetId: '82', status: 'skipped', reason: '待 B 接受', recheck: true, checkedAt: 1000}];
  for (const invalid of [reviewed.slice(0, 1), [reviewed[0], reviewed[0]],
    [reviewed[0], {...reviewed[1], pixelId: '11'}], reviewed.map(row => ({...row, targetId: '84'}))]) {
    assert.throws(() => h.queue.correctTarget(id, '82', invalid));
    assert.deepEqual(h.batch(), before);
  }
  assert.equal(h.queue.correctTarget(id, '82', reviewed), id);
  await h.clock.advance(2000);
  assert.deepEqual(h.calls.map(call => call.slice(0, 2)), [['11', '81'], ['13', '82']]);
  const rows = h.batch().items;
  assert.deepEqual(rows[0], before.items[0]);
  assert.deepEqual(rows[1], reviewed[1]);
  h.replies.shift()(success);
  await settle();
  assert.equal(h.batch().status, 'finished');
});

test('an unavailable original target cannot stop the separately reviewed shares going to a corrected target', async () => {
  const h = host({kind: 'share', check: () => ({kind: 'target-missing', reason: '旧目标无法回查'})});
  const id = h.queue.start(pairs);
  h.replies.shift()({kind: 'unknown'});
  await settle();
  await h.clock.advance(2000);
  h.replies.shift()({kind: 'target-missing'});
  await settle();
  h.queue.correctTarget(id, '82', pairs.slice(2).map(row => ({...row, targetId: '82'})));
  await settle();
  await h.clock.advance(2000);
  assert.deepEqual(h.calls.map(call => call.slice(0, 2)), [['11', '81'], ['12', '81'], ['13', '82']]);
  assert.equal(h.batch().items[0].status, 'unknown');
  assert.match(h.batch().items[0].reason, /旧目标/);
});

test('a source restriction stops outstanding shares and rejects new writes after reopening the same identity', async () => {
  const h = host({kind: 'share'});
  const first = h.queue.start(pairs.slice(0,2));
  const sibling = h.queue.start(pairs.slice(2));
  h.replies.shift()({kind: 'source-restricted', reason: '来源 BM 尚未获准分享'});
  await settle();
  assert.deepEqual(h.queue.snapshot().batches.map(batch => batch.status), ['source-restricted', 'source-restricted']);
  assert.equal(h.queue.snapshot().sourceRestriction, '来源 BM 尚未获准分享');
  assert.throws(() => h.queue.start(pairs), /来源 BM 尚未获准分享/);
  h.queue.start([{...pairs[0], status: 'skipped', reason: '已具备权限'}]);
  assert.equal(h.calls.length, 1);
  h.queue.close();
  const reopened = host({kind: 'share', storage: h.options.storage, clock: h.clock});
  assert.equal(reopened.queue.snapshot().sourceRestriction, '来源 BM 尚未获准分享');
  for (const id of [first, sibling]) reopened.queue.resume(id);
  await reopened.clock.advance(5000);
  assert.deepEqual(reopened.calls, []);
  const recovered = reopened.queue.snapshot().batches.find(batch => batch.id === sibling);
  assert.equal(recovered.status, 'source-restricted');
  assert.deepEqual(recovered.items.map(row => row.status), ['queued', 'queued']);
  assert.throws(() => reopened.queue.start(pairs.slice(0,1)), /来源 BM 尚未获准分享/);
  assert.deepEqual(reopened.calls, []);
});

test('an older source-restricted batch restores the scope restriction even after its pending shares are abandoned', async () => {
  const storage = new LocalRecords();
  storage.setItem('pixel.batch.v1.fixture.1.2.share.old', JSON.stringify({
    id:'old',kind:'share',status:'source-restricted',reason:'旧批次记录的来源限制',
    items:[{pixelId:'11',targetId:'81',status:'queued'}]
  }));
  const first = host({kind:'share',storage});
  assert.equal(first.queue.snapshot().sourceRestriction, '旧批次记录的来源限制');
  first.queue.abandon('old');
  first.queue.close();
  const reopened = host({kind:'share',storage});
  assert.throws(() => reopened.queue.start(pairs), /旧批次记录的来源限制/);
});

test('reopening preserves a target-missing stop while an already sent item remains ambiguous',async()=>{
  const h=host({kind:'share',check:()=>({kind:'target-missing',reason:'目标 BM 不存在'})});
  const id=h.queue.start([{...pairs[0],status:'skipped',recheck:true},...pairs.slice(1)]);
  await h.queue.refresh(id);
  assert.equal(h.batch().status,'target-missing');
  h.queue.close();
  const reopened=host({kind:'share',storage:h.options.storage,clock:h.clock});
  assert.equal(reopened.batch().status,'target-missing');
  reopened.queue.resume(id);
  await h.clock.advance(5000);
  assert.deepEqual(reopened.calls,[]);
});

test('a restriction identified during receipt verification preserves the sent outcome as unknown', async () => {
  const h = host({kind: 'share', check: () => ({kind: 'source-restricted', reason: '当前来源分享受限'})});
  const historical = h.queue.start([{...pairs[0], status: 'skipped', recheck: true}]);
  h.queue.start(pairs.slice(1));
  await h.queue.refresh(historical);
  assert.equal(h.batch().status, 'source-restricted');
  h.replies.shift()({kind: 'source-restricted', reason: '当前来源分享受限', checked: true});
  await settle();
  assert.deepEqual(h.batch().items.map(row => row.status), ['unknown', 'queued', 'queued']);
  assert.equal(h.batch().items[0].checkedAt, h.clock.now());
  await h.clock.advance(5000);
  assert.equal(h.calls.length, 1);
});

test('a source restriction during preflight pauses an active share without altering an ongoing account assignment', async () => {
  const sharing = host({kind: 'share'});
  const assigning = host({kind: 'assign', storage: sharing.options.storage, clock: sharing.clock});
  sharing.queue.start(pairs);
  assigning.queue.start(pairs);
  assert.equal(typeof sharing.queue.restrictSource, 'function');
  sharing.queue.restrictSource('来源 BM 分享受限');
  sharing.replies.shift()(success);
  assigning.replies.shift()(success);
  await settle();
  await sharing.clock.advance(5000);
  assert.deepEqual(sharing.calls.map(call => call[0]), ['11']);
  assert.deepEqual(assigning.calls.map(call => call[0]), ['11', '12']);
  assert.equal(sharing.batch().items[0].status, 'success');
});

test('a platform deadline detected during preflight survives pause, a shorter update, and reopening', async () => {
  const h = host({kind: 'share'});
  const id = h.queue.start(pairs);
  h.queue.pause(id, '预查触发平台限流', 11000);
  h.queue.pause(id, '平台要求继续等待', 16000);
  h.queue.pause(id, '预查触发平台限流', 3000);
  h.replies.shift()({kind: 'unknown'});
  await settle();
  h.queue.close();
  const reopened = host({kind: 'share', storage: h.options.storage, clock: h.clock});
  assert.equal(reopened.batch().retryAt, 16000);
  await reopened.clock.advance(14999);
  await reopened.queue.refresh(id);
  reopened.queue.resume(id);
  assert.deepEqual(reopened.checks, []);
  assert.deepEqual(reopened.calls, []);
  await reopened.clock.advance(1);
  await reopened.queue.resume(id);
  assert.deepEqual(reopened.checks, [['11','81']]);
  assert.deepEqual(reopened.calls.map(call => call[0]), ['12']);
});

test('a platform deadline with no batches blocks new writes until the same deadline after reopening', async () => {
  const h = host();
  h.queue.pauseForPlatform('请等待平台限流解除', 11000);
  h.queue.pauseForPlatform('较短等待', 3000);
  assert.throws(() => h.queue.start([pairs[0]]), /等待平台限流解除/);
  h.queue.close();
  const next = host({storage: h.options.storage, clock: h.clock});
  await next.clock.advance(9999);
  assert.deepEqual(next.queue.snapshot().platformWait, {reason: '请等待平台限流解除', retryAt: 11000});
  assert.throws(() => next.queue.start([pairs[0]]), /等待平台限流解除/);
  const otherKind = host({kind: 'share', storage: h.options.storage, clock: h.clock});
  otherKind.queue.start([pairs[0]]);
  assert.equal(otherKind.calls.length, 1);
  await next.clock.advance(1);
  next.queue.start([pairs[0]]);
  assert.deepEqual(next.calls, [['11', '81', 11000]]);
});

test('a platform deadline from a submission also blocks rechecks of earlier batches', async () => {
  const h = host();
  const first = h.queue.start([pairs[0]]);
  h.replies.shift()({kind: 'unknown'});
  await settle();
  await h.clock.advance(2000);
  h.queue.start([pairs[1]]);
  h.replies.shift()({kind: 'global-error', reason: '请稍后重试', retryAt: 16000});
  await settle();
  await h.queue.check(first);
  assert.deepEqual(h.checks, []);
  await h.clock.advance(13000);
  await h.queue.check(first);
  assert.deepEqual(h.checks, [['11', '81']]);
});
