import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as settle} from 'node:timers/promises';
import {createEnvironment} from '../extension/environment.mjs';
import {WorkbenchSession} from '../extension/session.mjs';
import {openShareWorkbench} from '../extension/features/share-workbench.mjs';
import {openAcceptWorkbench} from '../extension/features/accept-workbench.mjs';
import {openAssignWorkbench} from '../extension/features/assign-workbench.mjs';

const extension = new URL('../extension/', import.meta.url);
const readJSON = async path => JSON.parse(await readFile(new URL(path, extension), 'utf8'));
const pixelId = '30006';
const adAccountId = '40002';

class Records {
  data = new Map();
  get length() { return this.data.size; }
  key(index) { return [...this.data.keys()][index] ?? null; }
  getItem(key) { return this.data.get(key) ?? null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}

async function loadFeatures() {
  const registry = await readJSON('features/registry.json');
  return Promise.all(registry.map(async entry => {
    const {fixtureHandlers} = await import(new URL('features/' + entry.module, extension));
    return {fixtureHandlers, contracts: await readJSON('features/' + entry.contracts)};
  }));
}

test('分享新像素后，B 接受整份共享协议并核实广告账户分配，A 手动刷新核实分享完成', async t => {
  const storage = new Records();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {value:storage, configurable:true});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const fetchImpl = t.mock.fn(() => assert.fail('本地样本流程不能发送网络请求'));
  const environment = await createEnvironment({features:await loadFeatures(), readJSON, fetchImpl});
  t.mock.timers.enable({apis:['Date', 'setTimeout'], now:1000});
  const writes = ['sharePixel', 'acceptAgreement', 'assignPixel'];
  const live = await readJSON('config/live-writes.json');
  for (const name of writes) {
    assert.equal(live.operations[name], null);
    assert.equal(environment.adapterFor('live').availability(name).code, 'CONTRACT_UNCONFIGURED');
  }

  async function openSide(role) {
    const life = new AbortController();
    t.after(() => life.abort());
    const session = new WorkbenchSession(environment.adapterFor, {storage});
    const result = await session.verify({mode:'fixture', role, scenario:'normal'}, life.signal);
    assert.equal(result.ok, true);
    const execute = t.mock.method(session.adapter, 'execute');
    return {context:result.context, adapter:session.adapter, storage, sessionSignal:life.signal, execute};
  }
  const a = await openSide('A');
  const b = await openSide('B');
  const sourceBmId = a.context.bmId;
  const targetBmId = b.context.bmId;
  const share = openShareWorkbench(a);
  const accept = openAcceptWorkbench(b);
  const assign = openAssignWorkbench(b);
  await Promise.all([share.queue.ready, assign.queue.ready]);
  assert.deepEqual((await accept.list({sourceBmId, pixelId})).items, []);

  await share.load({businessId:pixelId});
  share.select(pixelId);
  const shareReview = await share.review(targetBmId);
  assert.equal(shareReview.sendCount, 1);
  const shareId = share.confirm(shareReview);
  await settle();
  const shareItem = () => share.queue.snapshot().batches.find(batch => batch.id === shareId).items[0];
  assert.match(shareItem().reason, /待 B 接受/);

  const pending = await accept.list({sourceBmId, pixelId});
  assert.equal(pending.complete, true);
  assert.equal(pending.items.length, 1);
  const [agreement] = pending.items;
  assert.deepEqual(agreement.pixelIds, [pixelId]);
  const beforeAccept = await assign.loadPixels({businessId:pixelId});
  assert.equal(beforeAccept.complete, true);
  assert.deepEqual(beforeAccept.items, []);
  const agreementReview = await accept.inspect(agreement);
  assert.equal(agreementReview.fullAgreement, true);
  assert.equal(accept.arm(agreementReview), true);
  const accepted = await accept.confirm(agreementReview);
  assert.equal(accepted.record.state, 'accepted');
  assert.deepEqual(accepted.record.pixels.map(row => [row.pixelId, row.granted]), [[pixelId, true]]);
  assert.deepEqual((await accept.list({sourceBmId, pixelId})).items, []);

  const pixels = await assign.loadPixels({businessId:pixelId});
  assert.deepEqual(pixels.items.map(row => [row.businessId, row.eligible]), [[pixelId, true]]);
  assign.selectPixel(pixelId);
  const accounts = await assign.loadAccounts({businessId:adAccountId});
  assert.deepEqual(accounts.items.map(row => [row.businessId, row.eligible]), [[adAccountId, true]]);
  const review = await assign.review([adAccountId]);
  assert.deepEqual([review.linkedCount, review.sendCount, review.canConfirm], [0, 1, true]);
  const beforeDispatch = b.execute.mock.callCount();
  const assignId = assign.confirm(review);
  await settle();
  const pair = {targetBmId, pixelId, adAccountId};
  const dispatch = b.execute.mock.calls.slice(beforeDispatch);
  const sent = dispatch.findIndex(call => call.arguments[0] === 'assignPixel');
  assert.ok(sent >= 0);
  const checked = dispatch.slice(sent + 1).find(call => call.arguments[0] === 'readAssignmentRelation');
  assert.deepEqual(checked?.arguments[1], pair, '写后独立回查同一接收方、像素和账户');
  const [item] = assign.queue.snapshot().batches.find(batch => batch.id === assignId).items;
  assert.deepEqual([item.pixelId, item.targetId, item.status], [pixelId, adAccountId, 'success']);
  assert.match(item.reason, /已关联/);
  const repeat = await assign.review([adAccountId]);
  assert.deepEqual([repeat.linkedCount, repeat.sendCount, repeat.canConfirm], [1, 0, false]);

  const aCalls = a.execute.mock.callCount();
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(a.execute.mock.callCount(), aCalls);
  assert.match(shareItem().reason, /待 B 接受/);
  await share.refresh(shareId);
  assert.equal(shareItem().reason, '已完成');
  assert.equal(shareItem().checkedAt, Date.now());

  const writeCalls = side => side.execute.mock.calls.map(call => call.arguments.slice(0, 2))
    .filter(([operation]) => writes.includes(operation));
  assert.deepEqual(writeCalls(a), [
    ['sharePixel', {sourceBmId, targetBmId, pixelId, permissions:['advertise','analyzeEvents']}]
  ]);
  assert.deepEqual(writeCalls(b), [
    ['acceptAgreement', {agreementId:agreement.agreementId, sourceBmId, targetBmId, pixelIds:[pixelId]}],
    ['assignPixel', pair]
  ]);
  assert.equal(fetchImpl.mock.callCount(), 0);
});
