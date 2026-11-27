import assert from 'node:assert/strict';
import test from 'node:test';
import { openBatchQueue } from '../extension/batch-queue.mjs';

const context = {mode:'live', accountId:'11', bmId:'22'};
const prefix = 'pixel.batch.v1.live.11.22.share.';
function journal() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i],
    setItem: (key, value) => entries.set(key, value),
    getItem: key => entries.get(key) ?? null
  };
}
function area(values = {}) {
  return {
    values,
    async get(keys) {
      assert.ok(keys, 'only read this queue’s named keys');
      return Object.fromEntries([].concat(keys).filter(k => k in values).map(k => [k,structuredClone(values[k])]));
    },
    async set(patch) { Object.assign(values, structuredClone(patch)); }
  };
}
const newQueue = (storage, area, submit = () => assert.fail('unexpected submission')) =>
  openBatchQueue({context, kind:'share', storage, area, submit, check:async () => ({kind:'unknown'})});

test('旧真实批次及两项暂停说明在恢复、镜像和展示前脱敏，原组合仍防重', async () => {
  const marker = 'PRIVATE_LEGACY_DIAGNOSTIC';
  const batch = {id:'older', kind:'share', status:'source-restricted', reason:marker,
    items:[{pixelId:'33',targetId:'44',status:'unknown',reason:marker,sentAt:100,checkedAt:300}]};
  const waitKey = 'pixel.platform-wait.v1.live.11.22.share';
  const sourceKey = 'pixel.source-restriction.v1.live.11.22.share';
  const retryAt = Date.now() + 30000;
  const entries = {[prefix+batch.id]:batch,[waitKey]:{retryAt,reason:marker},[sourceKey]:marker};
  for (const origin of ['journal','chrome','journal-only']) {
    const storage = journal(), writes = [];
    const chromeArea = area(origin === 'chrome' ? {...entries,[prefix+'ids']:[batch.id]} : {});
    const set = chromeArea.set.bind(chromeArea);
    chromeArea.set = async patch => { writes.push(structuredClone(patch)); await set(patch); };
    if (origin !== 'chrome') {
      for (const [key, value] of Object.entries(entries)) storage.setItem(key,JSON.stringify(value));
    }
    const queue = newQueue(storage, origin === 'journal-only' ? null : chromeArea);
    try {
      assert.equal(await queue.ready,true);
      const snapshot = queue.snapshot();
      assert.ok(!JSON.stringify(snapshot).includes(marker));
      assert.equal(snapshot.platformWait.retryAt,retryAt);
      assert.ok(snapshot.sourceRestriction);
      const item = snapshot.batches[0].items[0];
      assert.deepEqual([item.pixelId,item.targetId,item.status,item.sentAt,item.checkedAt],['33','44','unknown',100,300]);
      assert.match(queue.pendingReason('33','44'),/待核验/);
      for (const key of Object.keys(entries)) assert.ok(!storage.getItem(key).includes(marker));
      assert.ok(!JSON.stringify(writes).includes(marker),'旧诊断不能进入任何一次新存储写入');
      assert.ok(!JSON.stringify(chromeArea.values).includes(marker));
    } finally { queue.close(); }
  }
});

test('writes the scoped batch and in-flight item to extension storage before the transport can send', async () => {
  const chromeArea = area();
  let observe;
  const dispatched = new Promise(resolve => { observe = resolve; });
  const queue = newQueue(journal(), chromeArea, () => {
    observe(structuredClone(chromeArea.values));
    return new Promise(() => {});
  });
  await queue.ready;
  const id = queue.start([{pixelId:'33', targetId:'44'}]);
  try {
    const saved = await dispatched;
    assert.deepEqual(saved[prefix+'ids'], [id]);
    assert.equal(saved[prefix+id].items[0].status, 'in-flight');
  } finally { queue.close(); }
});

test('restores Chrome records into a new tab and recovers a dispatched item without resending', async () => {
  const id = 'previous';
  const chromeArea = area({
    [prefix+'ids']:[id],
    [prefix+id]:{id,kind:'share',status:'running',items:[{pixelId:'33',targetId:'44',status:'in-flight'}]}
  });
  const queue = newQueue(journal(), chromeArea);
  await queue.ready;
  try {
    const batch = queue.snapshot().batches[0];
    assert.equal(batch?.status, 'paused');
    assert.equal(batch.items[0].status, 'unknown');
  } finally { queue.close(); }
});

test('migrates old local records without replacing a newer dispatch journal with an older Chrome copy', async () => {
  const id = 'older-format';
  const storage = journal();
  const batch = {id,kind:'share',status:'paused',items:[]};
  storage.setItem(prefix+id, JSON.stringify(batch));
  const chromeArea = area({[prefix+'ids']:[id],[prefix+id]:{...batch,status:'finished'}});
  const queue = newQueue(storage, chromeArea);
  await queue.ready;
  try {
    assert.deepEqual(chromeArea.values[prefix+id], {...batch,diagnosticVersion:1});
    assert.equal(queue.snapshot().batches[0].status, 'paused');
  } finally { queue.close(); }
});

test('a failed durable save pauses unsent work and leaves it available for manual recovery', async () => {
  const chromeArea = area();
  let sent = 0;
  const queue = newQueue(journal(), chromeArea, () => { sent++; return {kind:'unknown'}; });
  await queue.ready;
  chromeArea.set = async () => { throw Error('quota exceeded'); };
  queue.start([{pixelId:'33',targetId:'44'}]);
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.equal(sent, 0);
    const batch = queue.snapshot().batches[0];
    assert.equal(batch.status, 'paused');
    assert.equal(batch.items[0].status, 'queued');
    assert.match(batch.reason, /保存/);
  } finally { queue.close(); }
});

test('closing during the durable save leaves an unsent item queued when the next tab takes the lock', async () => {
  const chromeArea = area(), storage = journal();
  const original = chromeArea.set.bind(chromeArea);
  let resume;
  const blocked = new Promise(resolve => { resume = resolve; });
  chromeArea.set = async patch => { await blocked; await original(patch); };
  let sends = 0;
  const first = newQueue(storage, chromeArea, () => { sends++; return {kind:'unknown'}; });
  await first.ready;
  first.start([{pixelId:'33', targetId:'44'}]);
  first.close();
  const next = newQueue(storage, chromeArea);
  resume();
  try {
    await next.ready;
    assert.equal(sends, 0);
    const [batch] = next.snapshot().batches;
    assert.equal(batch.status, 'paused');
    assert.equal(batch.items[0].status, 'queued');
    assert.equal(batch.items[0].sentAt, undefined);
  } finally { next.close(); }
});

test('closing during migration retains the scope lock until the old Chrome index has been committed', async () => {
  const storage = journal(), chromeArea = area();
  const id = 'legacy';
  storage.setItem(prefix+id,JSON.stringify({id,kind:'share',status:'paused',items:[]}));
  const original = chromeArea.set.bind(chromeArea);
  let entered, resume;
  const migrating = new Promise(resolve => {entered = resolve;});
  const blocked = new Promise(resolve => {resume = resolve;});
  let attempts = 0;
  chromeArea.set = async patch => {
    if (++attempts === 1) { entered(); await blocked; }
    return original(patch);
  };
  const first = newQueue(storage,chromeArea);
  await migrating;
  first.close();
  const next = newQueue(storage,chromeArea);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts,1,'second owner started a competing migration');
  } finally { resume(); await next.ready; next.close(); }
});

test('malformed stored batches leave a visible recovery error without blocking a different identity', async () => {
  const storage = journal();
  const brokenKey = prefix + 'broken';
  const chromeArea = area({[prefix+'ids']:['broken'],[brokenKey]:{id:'broken',kind:'share'}});
  const broken = newQueue(storage, chromeArea);
  try {
    assert.equal(await broken.ready, false);
    assert.match(broken.snapshot().restoreError,/批次记录/);
  } finally { broken.close(); }
  storage.setItem(brokenKey,'corrupt legacy value');
  const other = openBatchQueue({context:{...context,bmId:'99'},kind:'share',storage,area:chromeArea});
  try {
    assert.equal(await other.ready,true);
    assert.deepEqual(other.snapshot().batches,[]);
  } finally {other.close();}
});
