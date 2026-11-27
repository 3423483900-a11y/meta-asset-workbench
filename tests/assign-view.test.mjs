import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {setImmediate as settle} from 'node:timers/promises';
import {ContractTransportAdapter} from '../extension/contract-adapter.mjs';

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  children = [];
  attributes = {};
  value = '';
  isConnected = true;
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name,value) { this.attributes[name] = String(value); }
  get textContent() { return this.children.map(child => child.textContent ?? child).join(' '); }
  set textContent(value) { this.replaceChildren(value); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() { this.isConnected = false; }
  focus() {}
  find(predicate) {
    if (!this.isConnected) return;
    if (predicate(this)) return this;
    for (const child of this.children) {
      const hit = child.find?.(predicate);
      if (hit) return hit;
    }
  }
}

async function openPage(t,{mode='fixture',records=new Map(),bmId='20002',accountId='10002'}={}) {
  const {default:feature} = await import('../extension/features/assign.mjs');
  assert.equal(feature.label,'分配给广告账户');
  assert.deepEqual(feature.roles,['B']);
  const body = new Element('body');
  const root = new Element('section');
  body.append(root);
  globalThis.document = {body,createElement:tag=>new Element(tag),createDocumentFragment:()=>new Element('fragment')};
  globalThis.localStorage = {get length(){return records.size;},key:i=>[...records.keys()][i],
    getItem:key=>records.get(key)??null,setItem:(key,value)=>records.set(key,value)};
  const session = new AbortController();
  const view = new AbortController();
  t.after(() => { view.abort(); session.abort(); delete globalThis.document; delete globalThis.localStorage; });
  const context = {mode,role:'B',bmId,bmName:'接收工作室',accountId};
  const page = items => ({items,page_info:{has_next_page:false}});
  const pairs = new Set(['30003/40001']);
  const calls = [];
  const controls = {};
  const assets = ids => ids.map(businessId=>({businessId,name:'资产 '+businessId}));
  const handlers = {
    listPixels:input=>page(assets(['30003','30004','30005']).filter(row=>!input.businessId||input.businessId===row.businessId)),
    readReceiverPermissions:input=>({...input,permissions:{advertise:true,analyzeEvents:input.pixelId!=='30005'}}),
    listAdAccounts:()=>page(assets(['40001','40002','40003'])),
    readAssignmentAccount:input=>({...input,operable:input.adAccountId!=='40003',reason:input.adAccountId==='40003'?'已停用':''}),
    async readAssignmentRelation(input) {
      if (controls.delayRelation) await controls.delayRelation.promise;
      return {...input,scope:'pair',linked:pairs.has(input.pixelId+'/'+input.adAccountId)};
    },
    assignPixel(input) {
      if (!controls.delayEvidence) pairs.add(input.pixelId+'/'+input.adAccountId);
      return {...input,receiptId:'receipt-1'};
    }
  };
  const read = mode === 'fixture' ? {} : {verified:true,method:'GET',apiVersion:'v1.0',
    documentation:'https://developers.facebook.com/docs/graph-api/',path:['example'],params:[],responsePath:[]};
  const adapter = new ContractTransportAdapter({mode,
    reads:{version:1,operations:Object.fromEntries(Object.keys(handlers).filter(op=>op!=='assignPixel').map(op=>[op,read]))},
    writes:mode === 'fixture' ? {version:1,operations:{assignPixel:{}}}
      : JSON.parse(await readFile(new URL('../extension/config/live-writes.json',import.meta.url),'utf8')),
    async transport({operation,input}) { calls.push({operation,input}); return {ok:true,data:await handlers[operation](input)}; }
  });
  await feature.mount({root,adapter,context,signal:view.signal,sessionSignal:session.signal});
  const by = id => body.find(node=>node.attributes.id===id);
  const box = (kind,id) => body.find(node=>node.attributes['data-'+kind+'-id']===id);
  const click = target => {
    const node=typeof target==='string'?by(target):target;
    assert.ok(node && !node.disabled,'按钮可操作 '+target);
    node.dispatchEvent(new Event('click'));
  };
  const select = (kind,id,on=true) => {
    const node=box(kind,id);
    assert.ok(node&&!node.disabled,'可选择 '+id);
    node.checked=on; node.dispatchEvent(new Event('change'));
  };
  const filter = async id => {
    by('assign-pixel').value=id;
    by('assign-filter').dispatchEvent(new Event('submit',{cancelable:true}));
    await settle();
  };
  const dialog = () => body.find(node=>node.tag==='dialog'&&node.open);
  return {root,by,box,filter,dialog,click,select,controls,handlers,pairs,calls,records,
    closePage:()=>{view.abort();session.abort();},
    writes:()=>calls.filter(row=>row.operation==='assignPixel')};
}

test('接收方可独立查找有投放权限的像素，筛选保留当前 BM 和查询范围',async t=>{
  const app=await openPage(t);
  assert.match(app.root.textContent,/接收工作室/);
  assert.equal(app.by('assign-open').disabled,true);
  assert.ok(app.box('pixel','30005').disabled);
  assert.match(app.root.textContent,/缺少/);
  await app.filter('30003');
  assert.ok(app.box('pixel','30003'));
  assert.ok(!app.box('pixel','30004'));
  assert.match(app.by('assign-scope').textContent,/30003/);
  assert.match(app.by('assign-scope').textContent,/20002/);
  app.select('pixel','30003');
  assert.equal(app.by('assign-open').disabled,false);
  await app.filter('999');
  assert.match(app.by('assign-list-status').textContent,/当前可见范围/);
  assert.equal(app.calls.some(row=>row.operation==='listPendingAgreements'),false);
  assert.equal(app.writes().length,0);
});

async function selectAccounts(app,pixels=['30003','30004'],accounts=['40001','40002']) {
  for (const id of pixels) app.select('pixel',id);
  app.click('assign-open');
  await settle();
  for (const id of accounts) app.select('account',id);
}

test('二次确认列出四个分配项及已关联的跳过项，返回修改和取消均不发送',async t=>{
  const app=await openPage(t);
  await selectAccounts(app,undefined,[]);
  assert.equal(app.by('assign-review').disabled,true);
  assert.equal(app.box('account','40003').disabled,true);
  app.select('account','40001'); app.select('account','40002');
  app.click('assign-review'); await settle();
  const summary=app.dialog().textContent;
  for (const text of ['接收工作室','30003','30004','40001','40002','2 个像素 × 2 个广告账户 = 4 个分配项',
      '已关联 1 项','实际待提交 3 项','跳过']) assert.ok(summary.includes(text),text);
  app.click('assign-back'); await settle();
  assert.equal(app.box('account','40002').checked,true);
  app.select('account','40002',false);
  app.click('assign-review'); await settle();
  assert.match(app.dialog().textContent,/2 个像素 × 1 个广告账户 = 2 个分配项/);
  app.click('assign-cancel'); await settle();
  assert.equal(app.dialog(),undefined);
  assert.deepEqual(app.writes(),[]);
});

test('确认后在进度明细回查已发分配项，关闭抽屉再打开仍能核对同一业务编号',async t=>{
  const app=await openPage(t);
  app.controls.delayEvidence=true;
  await selectAccounts(app,['30004'],['40002']);
  app.click('assign-review'); await settle();
  app.click('assign-confirm'); await settle();
  assert.deepEqual(app.writes().map(row=>row.input),[{targetBmId:'20002',pixelId:'30004',adAccountId:'40002'}]);
  for (const text of ['进度明细','30004','40002','结果待核验']) assert.ok(app.dialog().textContent.includes(text),text);
  app.click('assign-close-progress'); app.click('assign-progress');
  app.pairs.add('30004/40002');
  app.click(app.dialog().find(node=>node.tag==='button'&&node.textContent==='回查结果'));
  await settle();
  assert.match(app.dialog().textContent,/已关联/);
  assert.doesNotMatch(app.dialog().textContent,/结果待核验/);
  assert.equal(app.writes().length,1);
});

test('同身份重开提示暂停的分配批次，继续和放弃入口仅展示给匹配身份',async t=>{
  const original=await openPage(t);
  await selectAccounts(original,['30004'],['40001','40002']);
  original.click('assign-review'); await settle();
  original.click('assign-confirm'); await settle();
  original.closePage();
  const other=await openPage(t,{records:original.records,accountId:'10099'});
  assert.match(other.root.textContent,/另一个账号或 BM 有暂停的批次/);
  other.click('assign-progress');
  assert.doesNotMatch(other.dialog().textContent,/40001/);
  other.closePage();
  const restored=await openPage(t,{records:original.records});
  assert.match(restored.root.textContent,/1 个暂停的广告账户分配批次/);
  restored.click('assign-progress');
  const control=name=>restored.dialog().find(node=>node.tag==='button'&&node.textContent===name);
  assert.ok(control('继续'));
  restored.click(control('放弃未执行项')); await settle();
  assert.match(restored.dialog().textContent,/已放弃/);
  assert.match(restored.dialog().textContent,/已关联/);
  assert.equal(restored.writes().length,0);
});

test('修改账户或关闭抽屉会使正在读取的旧分配范围失效',async t=>{
  const app=await openPage(t);
  await selectAccounts(app,['30004'],['40001','40002']);
  app.controls.delayRelation=Promise.withResolvers();
  app.click('assign-review'); await settle();
  app.select('account','40001',false);
  app.controls.delayRelation.resolve(); await settle();
  assert.ok(!app.by('assign-confirm'));
  app.click('assign-review'); await settle();
  assert.ok(app.by('assign-confirm'));
  assert.match(app.dialog().textContent,/40002/);
  assert.doesNotMatch(app.dialog().textContent,/40001/);
  app.click('assign-back'); await settle();
  app.controls.delayRelation=Promise.withResolvers();
  app.click('assign-review'); await settle();
  app.click('assign-cancel');
  app.controls.delayRelation.resolve(); await settle();
  assert.ok(!app.dialog());
  assert.equal(app.writes().length,0);
});

test('缺少真实写契约时可用读取仍能核对到具体分配项，发送保持禁用',async t=>{
  const app=await openPage(t,{mode:'live'});
  await selectAccounts(app,['30003'],['40001','40002']);
  app.click('assign-review'); await settle();
  assert.match(app.root.textContent,/发送已停用/);
  assert.match(app.dialog().textContent,/已关联 1 项，实际待提交 1 项/);
  assert.match(app.dialog().textContent,/契约未配置/);
  const confirm=app.by('assign-confirm');
  assert.equal(confirm.disabled,true);
  confirm.dispatchEvent(new Event('click'));
  assert.equal(app.writes().length,0);
});

test('未发送的分配项写前关系待核验，进度抽屉能手动回查，关联明确后不补发',async t=>{
  const app=await openPage(t);
  const regular=app.handlers.readAssignmentRelation;
  let ready=false;
  app.handlers.readAssignmentRelation=i=>!ready && i.adAccountId==='40001' ?
    {...i,scope:'visible'} : regular(i);
  await selectAccounts(app,['30003'],['40001','40002']);
  app.click('assign-review'); await settle();
  app.click('assign-confirm'); await settle();
  assert.equal(app.writes().length,1);
  assert.match(app.dialog().textContent,/关联待核验/);
  const refresh=app.dialog().find(node=>node.tag==='button'&&node.textContent==='回查结果');
  assert.ok(refresh,'进度明细可刷新写前未知项');
  ready=true;
  const start=app.calls.length;
  app.click(refresh); await settle();
  assert.deepEqual(app.calls.slice(start),[{operation:'readAssignmentRelation',
    input:{targetBmId:'20002',pixelId:'30003',adAccountId:'40001'}}]);
  assert.doesNotMatch(app.dialog().textContent,/关联待核验/);
  assert.equal(app.writes().length,1);
});
