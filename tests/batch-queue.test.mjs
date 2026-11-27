import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { openBatchQueue } from '../extension/batch-queue.mjs';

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
