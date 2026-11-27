import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import feature from '../extension/features/share.mjs';

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  attributes = {};
  children = [];
  value = '';
  isConnected = true;
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(key, value) { this.attributes[key] = value; }
  get textContent() { return this.children.map(child => child.textContent ?? child).join(' '); }
  set textContent(value) { this.replaceChildren(value); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() { this.isConnected = false; }
  focus() {}
  find(match) {
    if (!this.isConnected) return;
    if (match(this)) return this;
    for (const child of this.children) {
      const result = child.find?.(match);
      if (result) return result;
    }
  }
}

async function openWorkbench(t, { delayedTarget, mode = 'fixture', sourceRestricted = false } = {}) {
  assert.deepEqual(feature.roles, ['A']);
  const body = new Element('body');
  const root = new Element('section');
  body.append(root);
  const records = new Map();
  globalThis.document = { body, createElement: tag => new Element(tag), createDocumentFragment: () => new Element('fragment') };
  globalThis.localStorage = {
    get length() { return records.size; },
    key: index => [...records.keys()][index],
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value)
  };
  const view = new AbortController();
  const session = new AbortController();
  t.after(() => { view.abort(); session.abort(); delete globalThis.document; delete globalThis.localStorage; });
  const context = { role: 'A', accountId: '10001', bmId: '20001', bmName: '星河工作室', mode };
  const pixels = [{businessId:'30001', name:'商城结账'}, {businessId:'30004', name:'目录浏览'}, {businessId:'30006', name:'活动页'}];
  const calls = [];
  let rightsVisible = false;
  // Live reads here are injected responses; the write configuration comes from the shipped extension.
  const read = mode === 'fixture' ? {} : { verified:true, method:'GET', documentation:'https://developers.facebook.com/docs/graph-api/',
    apiVersion:'v1.0', path:['example'], params:[], responsePath:[] };
  const writes = mode === 'fixture' ? {version:1,operations:{sharePixel:{}}}
    : JSON.parse(await readFile(new URL('../extension/config/live-writes.json',import.meta.url),'utf8'));
  const adapter = new ContractTransportAdapter({
    mode, reads:{version:1,operations:{listPixels:read,checkShareTarget:read,readShareEvidence:read,
      ...(mode === 'fixture' ? {checkShareSource:{}} : {})}}, writes,
    async transport({operation,input}) {
      calls.push({operation,input});
      if (operation === 'listPixels' && sourceRestricted) {
        sourceRestricted = false;
        return {ok:false,code:'SOURCE_RESTRICTED',message:'当前来源尚无分享资格'};
      }
      if (operation === 'checkShareSource') return {ok:true,data:{sourceBmId:input.sourceBmId,allowed:true}};
      if (operation === 'listPixels') return {ok:true, data:{
        items:pixels.filter(row => !input.businessId || input.businessId === row.businessId), page_info:{has_next_page:false}
      }};
      if (operation === 'checkShareTarget') {
        if (delayedTarget) await delayedTarget.promise;
        return {ok:true, data:{...input,scope:'partners',exists:false}};
      }
      if (operation === 'sharePixel') {
        if (input.targetBmId === '29999') return {ok:false,code:'TARGET_BM_NOT_FOUND',message:'查询不到对应的 BM ID'};
        return {ok:true,data:{...input,receiptId:'80001'}};
      }
      assert.equal(operation, 'readShareEvidence');
      return {ok:true,data:{...input,permissions:{advertise:input.pixelId === '30001' || rightsVisible,analyzeEvents:true},pendingAgreement:null}};
    }
  });
  await feature.mount({root,adapter,context,mode,signal:view.signal,sessionSignal:session.signal});
  const by = id => body.find(node => node.attributes.id === id);
  const input = (id,value) => { const node = by(id); node.value = value; node.dispatchEvent(new Event('input')); };
  const click = id => { const node = by(id); assert.ok(node, id); assert.ok(!node.disabled, id); node.dispatchEvent(new Event('click')); };
  function select(id) {
    const box = root.find(node => node.attributes['data-pixel-id'] === id);
    assert.ok(box, '像素应可勾选 ' + id);
    box.checked = true;
    box.dispatchEvent(new Event('change'));
  }
  function begin() {
    select('30001'); select('30004'); click('share-open'); input('share-target','20002'); click('share-review');
  }
  const written = () => calls.filter(call => call.operation === 'sharePixel').map(call => call.input.pixelId);
  const activeDialog = () => body.find(node => node.tag === 'dialog' && node.open);
  return { root, by, input, click, select, begin, written, calls, activeDialog, revealRights:() => { rightsVisible = true; } };
}

test('A 端二次确认列出来源、目标、待提交与跳过，返回和取消均不发送', async t => {
  const app = await openWorkbench(t);
  assert.match(app.root.textContent, /星河工作室/);
  assert.equal(app.by('share-open').disabled, true);
  app.begin();
  await setImmediate();
  const review = app.activeDialog().textContent;
  for (const value of ['星河工作室','20001','20002','商城结账','目录浏览','已具备权限','投放广告','2','跳过']) assert.ok(review.includes(value), value);
  app.click('share-back');
  assert.deepEqual(app.written(), []);
  assert.equal(app.by('share-target').value, '20002');
  app.click('share-review'); await setImmediate();
  app.click('share-cancel'); await setImmediate();
  assert.deepEqual(app.written(), []);
  assert.ok(!app.activeDialog());
});

test('从分享抽屉确认后只写缺项像素，进度明细可手动回查', async t => {
  const app = await openWorkbench(t);
  app.begin(); await setImmediate();
  app.click('share-confirm'); await setImmediate();
  assert.deepEqual(app.written(), ['30004']);
  assert.match(app.activeDialog().textContent, /进度明细/);
  assert.match(app.activeDialog().textContent, /已具备权限/);
  const previous = app.calls.filter(call => call.operation === 'readShareEvidence').length;
  app.revealRights();
  app.click('share-refresh'); await setImmediate();
  assert.ok(app.calls.filter(call => call.operation === 'readShareEvidence').length > previous);
  assert.match(app.activeDialog().textContent, /已完成/);
});

test('无批次也可在 A 端重新核实来源限制，获准后不自动发送',async t=>{
  const app=await openWorkbench(t,{sourceRestricted:true});
  assert.match(app.root.textContent,/当前来源尚无分享资格/);
  const control=app.by('share-recheck-source');
  assert.ok(control,'受限来源须有手动核实入口');
  assert.equal(control.textContent,'重新核实来源限制');
  assert.equal(app.calls.filter(c=>c.operation==='checkShareSource').length,0);
  app.click('share-recheck-source');
  await setImmediate();
  assert.equal(app.calls.filter(c=>c.operation==='checkShareSource').length,1);
  assert.ok(!app.by('share-recheck-source'),'来源获准后不再提供此操作');
  assert.match(app.root.textContent,/当前来源已获准分享/);
  assert.deepEqual(app.written(),[]);
});

test('真实来源受限且缺少核实契约时，显示限制和只读契约原因',async t=>{
  const app=await openWorkbench(t,{sourceRestricted:true,mode:'live'});
  assert.match(app.root.textContent,/当前来源尚无分享资格/);
  assert.match(app.root.textContent,/来源限制核实.{0,20}契约未配置/);
  assert.equal(app.by('share-recheck-source')?.disabled,true);
  assert.equal(app.calls.filter(c=>c.operation==='checkShareSource').length,0);
  assert.deepEqual(app.written(),[]);
});

test('关闭等待预查的抽屉后，迟到结果无法打开确认或产生分享', async t => {
  const delayedTarget = Promise.withResolvers();
  const app = await openWorkbench(t, {delayedTarget});
  app.begin(); await setImmediate();
  app.click('share-cancel'); delayedTarget.resolve(); await setImmediate();
  assert.ok(!app.by('share-confirm'));
  assert.ok(!app.activeDialog());
  assert.deepEqual(app.written(), []);
});

test('目标 ID 修改后重新核对，迟到的旧预查和非法 ID 不会进入确认', async t => {
  const delayedTarget = Promise.withResolvers();
  const app = await openWorkbench(t, {delayedTarget});
  app.begin(); await setImmediate();
  app.input('share-target','旧 ID');
  assert.equal(app.by('share-review').disabled, true);
  assert.match(app.activeDialog().textContent, /数字/);
  delayedTarget.resolve(); await setImmediate();
  assert.ok(!app.by('share-confirm'));
  app.input('share-target','20009');
  app.click('share-review'); await setImmediate();
  assert.ok(app.by('share-confirm'));
  assert.match(app.activeDialog().textContent, /20009/);
  assert.doesNotMatch(app.activeDialog().textContent, /20002/);
  assert.deepEqual(app.written(), []);
});

test('真实模式已有读取能力但发布的写契约未配置时，仍能核对逐项详情且确认保持禁用', async t => {
  const app = await openWorkbench(t, {mode:'live'});
  app.begin(); await setImmediate();
  assert.match(app.activeDialog().textContent, /已具备权限/);
  assert.match(app.activeDialog().textContent, /契约未配置/);
  assert.equal(app.by('share-confirm').disabled, true);
  assert.deepEqual(app.written(), []);
});

test('修正目标时只带入未发像素；取消修正后从普通入口仍可选择原有像素', async t => {
  const app = await openWorkbench(t);
  app.select('30004'); app.select('30006'); app.click('share-open');
  app.input('share-target','29999'); app.click('share-review'); await setImmediate();
  app.click('share-confirm'); await setImmediate();
  const correct = app.activeDialog().find(node => node.tag === 'button' && node.textContent === '修正目标 BM');
  assert.ok(correct);
  correct.dispatchEvent(new Event('click'));
  assert.match(app.activeDialog().textContent, /30006/);
  assert.doesNotMatch(app.activeDialog().textContent, /30004/);
  app.click('share-cancel'); app.click('share-open');
  assert.match(app.activeDialog().textContent, /30004/);
  assert.match(app.activeDialog().textContent, /30006/);
  assert.deepEqual(app.written(), ['30004']);
});

test('切换来源、按业务编号查找通过资产读取，受限的写能力不影响查找', async t => {
  const app = await openWorkbench(t, {mode:'live'});
  app.input('share-pixel','30004');
  app.by('share-filter').dispatchEvent(new Event('submit', {cancelable:true}));
  await setImmediate();
  assert.ok(app.root.find(node => node.attributes['data-pixel-id'] === '30004'));
  assert.ok(!app.root.find(node => node.attributes['data-pixel-id'] === '30001'));
  assert.match(app.root.textContent, /契约未配置/);
  app.select('30004');
  app.input('share-source','20009');
  app.by('share-filter').dispatchEvent(new Event('submit', {cancelable:true}));
  await setImmediate();
  assert.equal(app.by('share-open').disabled,true);
  assert.deepEqual(app.written(), []);
});
