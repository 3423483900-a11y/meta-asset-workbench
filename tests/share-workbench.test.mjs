import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import {publicAcknowledgment} from '../extension/public-graph.mjs';

const feature = new URL('../extension/features/', import.meta.url);
const context = {role:'A',accountId:'10001',bmId:'20001',bmName:'来源',mode:'fixture'};
const ids = ['31','32','33','34','35','36'];
const ok = data => ({ok:true,data});
const error = (code,message) => ({ok:false,code,message});
const completePage = items => ok({items,page_info:{has_next_page:false,end_cursor:'terminal'}});
const evidence = (input, permissions = {advertise:false,analyzeEvents:true}, extra = {}) =>
  ok({...input,permissions,pendingAgreement:null,...extra});
const pending = input => ({sourceBmId:input.sourceBmId,targetBmId:input.targetBmId,
  agreementId:'50001',status:'pending',pixelIds:[input.pixelId]});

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
  sequence = 0;
  now = () => this.time;
  setTimeout = (fn,ms) => { this.timers.set(++this.sequence,{when:this.time+ms,fn}); return this.sequence; };
  clearTimeout = id => this.timers.delete(id);
  async advance(ms) {
    const end = this.time + ms;
    while (this.timers.size) {
      const [id,timer] = [...this.timers].sort((a,b) => a[1].when-b[1].when)[0];
      if (timer.when > end) break;
      this.time=timer.when;
      this.timers.delete(id);
      timer.fn();
      await settle();
    }
    this.time=end;
  }
}

async function host(t, handlers = {}, options = {}) {
  const module = await import(new URL('share-workbench.mjs',feature)).catch(e => {
    if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e;
    return {};
  });
  assert.equal(typeof module.openShareWorkbench,'function','操作员能进入分享工作台');
  const calls = [];
  const defaults = {
    listPixels: input => completePage(ids.filter(id => !input.businessId || id===input.businessId)
      .map(id => ({businessId:id,name:'像素 '+id}))),
    checkShareTarget: input => ok({...input,scope:'cross-business',exists:true}),
    readShareEvidence: input => evidence(input),
    sharePixel: input => ok({...input,receiptId:'receipt-1'})
  };
  const config = JSON.parse(await readFile(new URL('share.contracts.json',feature),'utf8'));
  const mode = options.context?.mode ?? 'fixture';
  const adapter = new ContractTransportAdapter({mode,
    reads:{version:1,operations:{listPixels:{},...config.fixture.reads}},writes:{version:1,operations:config.fixture.writes},
    transport: async ({operation,input,context}) => {
      calls.push([operation,structuredClone(input),context]);
      return (handlers[operation] ?? defaults[operation])(input,context);
    },...options.contracts});
  const clock = options.clock ?? new Clock();
  const storage = options.storage ?? new Records();
  const session = new AbortController();
  t.after(() => session.abort());
  const model = module.openShareWorkbench({context: options.context ?? context,adapter,clock,storage,
    random:() => 0,sessionSignal:session.signal});
  await model.queue.ready;
  await settle();
  const select = async (...values) => {
    await model.load();
    for (const id of values) model.select(id);
  };
  return { model, session, calls, clock, storage, select, batch: () => model.queue.snapshot().batches.at(-1),
    writes: () => calls.filter(([op]) => op==='sharePixel').map(([,input]) => input) };
}

test('分享勾选只接受当前来源 BM 已读到的像素业务编号，切换来源即清空',async t => {
  const h = await host(t);
  await h.select('31');
  assert.deepEqual(h.model.selection(),[{pixelId:'31',name:'像素 31'}]);
  assert.throws(() => h.model.select('999'));
  const wrong = await h.model.load({sourceBmId:'99999'});
  assert.match(wrong.message,/来源 BM/);
  assert.deepEqual(h.model.selection(),[]);
  assert.throws(() => h.model.select('31'));
  assert.equal(h.calls.length,1);
});


test('分享在途期间发生平台暂停，稍后到达的回执先保留到手动回查',async t => {
  const receipt = Promise.withResolvers();
  const h = await host(t,{sharePixel:async input => {
    await receipt.promise;
    return ok({...input,receiptId:'retained'});
  }});
  await h.select('31','32');
  h.model.confirm(await h.model.review('81'));
  await settle();
  const checks = () => h.calls.filter(([operation])=>operation==='readShareEvidence').length;
  const before = checks();
  h.model.queue.pauseForPlatform('平台限流',1200);
  await h.clock.advance(2500);
  receipt.resolve();
  await settle();
  assert.equal(checks(),before);
  const [first,second] = h.batch().items;
  assert.deepEqual([first.receiptId,first.status,second.status],['retained','unknown','queued']);
  assert.equal(h.batch().status,'paused');
});

test('非法目标不读取；只有跨账号预查确认目标不存在才报告查无', async t => {
  let scope = 'partners';
  const h = await host(t,{checkShareTarget: input => ok({...input,scope,exists:false})});
  await h.select('31');
  assert.equal(typeof h.model.review,'function','勾选后可以核对');
  const invalid = await h.model.review('5x');
  assert.equal(invalid.ok,false);
  assert.equal(h.calls.length,1);
  const partners = await h.model.review('81');
  assert.equal(partners.ok,true);
  assert.match(partners.message,/跨账号/);
  scope='cross-business';
  const absent = await h.model.review('81');
  assert.equal(absent.ok,false);
  assert.equal(absent.message,'查询不到对应的 BM ID');
  assert.deepEqual(h.writes(),[]);
});

test('目标临时错误禁止确认并允许重查，跨账号预查不可用仍可核对', async t => {
  let response = error('READ_FAILED','临时读取失败');
  const h = await host(t,{checkShareTarget:() => response});
  await h.select('31');
  assert.equal(typeof h.model.review,'function');
  assert.match((await h.model.review('81')).message,/临时读取失败/);
  assert.equal(h.calls.some(([op]) => op==='readShareEvidence'),false);
  response=error('CONTRACT_UNCONFIGURED','契约未配置');
  assert.equal((await h.model.review('81')).ok,true);
  response=ok({sourceBmId:'20',targetBmId:'82',scope:'cross-business',exists:false});
  assert.notEqual((await h.model.review('81')).message,'查询不到对应的 BM ID');
  assert.deepEqual(h.writes(),[]);
});

test('逐项核实指定目标的像素权限和协议，缺少业务编号或证据不全的项暂缓', async t => {
  const h=await host(t,{readShareEvidence: input => {
    switch (input.pixelId) {
      case '31': return evidence(input,{advertise:true,analyzeEvents:true});
      case '32': return evidence(input,{}, {pendingAgreement:pending(input)});
      case '33': return evidence(input,{advertise:null,analyzeEvents:null});
      case '34': return evidence(input,{advertise:true,analyzeEvents:false});
      case '35': return ok({...input,permissions:{advertise:false,analyzeEvents:false}});
      case '36': return evidence({...input,pixelId:'OBJ1'},{advertise:true,analyzeEvents:true});
    }
  }});
  await h.select(...ids);
  assert.equal(typeof h.model.review,'function');
  const result=await h.model.review('81');
  assert.equal(result.ok,true);
  assert.equal(result.sendCount,1);
  assert.equal(result.sourceBmId,'20001');
  assert.deepEqual(result.rows.map(r => r.status),['skipped','skipped','skipped','queued','skipped','skipped']);
  for (const [index,reason] of [/已具备权限/,/待 B 接受/,/权限待核验/,/分析事件数据/,/协议.*核验/,/权限待核验/].entries())
    assert.match(result.rows[index].reason,reason);
  assert.deepEqual(h.writes(),[]);
});


test('加载扩展后已核实的 A 身份有分享入口，外置测试契约可通过适配器读取目标', async () => {
  const registry = JSON.parse(await readFile(new URL('registry.json',feature),'utf8'));
  const entry = registry.find(row => row.module === './share.mjs');
  assert.ok(entry,'注册 A 端像素分享');
  const {default: share,fixtureHandlers} = await import(new URL(entry.module,feature));
  const contracts = JSON.parse(await readFile(new URL(entry.contracts,feature),'utf8'));
  const { createEnvironment } = await import('../extension/environment.mjs');
  const env = await createEnvironment({features:[{contracts,fixtureHandlers}],readJSON:async path =>
    JSON.parse(await readFile(new URL('../extension/'+path,import.meta.url),'utf8'))});
  assert.deepEqual(share.roles,['A']);
  const result = await env.adapterFor('fixture').execute('checkShareTarget',{sourceBmId:'20001',targetBmId:'20002'},context);
  assert.equal(result.data.targetBmId,'20002');
  assert.equal(env.adapterFor('live').availability('sharePixel').data.profile,'sharePixel');
  assert.equal(env.adapterFor('live').availability('listPixels').code,'CONTRACT_UNCONFIGURED');
});


test('取消、修改选择、迟到旧核对和重复确认均无法发起未经确认的分享',async t => {
  const pendingTarget=Promise.withResolvers();
  const h=await host(t,{checkShareTarget: input => input.targetBmId==='82' ? pendingTarget.promise : ok({...input,scope:'partners'})});
  await h.select('31');
  const first=await h.model.review('81');
  assert.equal(typeof h.model.cancel,'function','可撤销核对');
  h.model.cancel();
  assert.throws(() => h.model.confirm(first));
  const second=await h.model.review('81');
  h.model.select('32');
  assert.throws(() => h.model.confirm(second));
  const late=h.model.review('82');
  const latest=await h.model.review('81');
  pendingTarget.resolve(ok({sourceBmId:'20001',targetBmId:'82',scope:'partners'}));
  assert.equal((await late).ok,false);
  assert.deepEqual(h.writes(),[]);
  h.model.confirm(latest);
  assert.throws(() => h.model.confirm(latest));
  assert.equal(h.writes().length,1);
});

test('确认只发送明确缺项并请求整套固定权限，回执单独不能证明完成，回查须核实三元组',async t => {
  let sent=false;
  const h=await host(t,{
    readShareEvidence: input => input.pixelId==='31' ? evidence(input,{advertise:true,analyzeEvents:true}) :
      sent ? evidence({...input,targetBmId:'other'},{advertise:true,analyzeEvents:true}) : evidence(input),
    sharePixel: input => {sent=true; return ok({...input,receiptId:'r'});}
  });
  await h.select('31','32');
  const review=await h.model.review('81');
  assert.equal(typeof h.model.confirm,'function','操作员可二次确认');
  h.model.confirm(review);
  await settle();
  assert.deepEqual(h.writes(),[{sourceBmId:'20001',targetBmId:'81',pixelId:'32',permissions:['advertise','analyzeEvents']}]);
  assert.deepEqual(h.batch().items.map(row=>row.status),['skipped','unknown']);
  assert.match(h.batch().items[1].reason,/A 端暂无法核验/);
  assert.equal(h.batch().items[1].checkedAt,1000);
  assert.deepEqual(h.calls.map(call=>call[0]),['listPixels','checkShareTarget','readShareEvidence','readShareEvidence','sharePixel','readShareEvidence']);
});

test('待处理回执记录分享分支和请求编号，重开后仍回查权限与完整协议', async t => {
  const storage = new Records();
  const prior = {sourceBmId:'20001',targetBmId:'81',status:'none'};
  const h = await host(t,{
    readShareEvidence: input => evidence(input,{advertise:false},{priorRelationship:prior}),
    sharePixel: input => {
      assert.deepEqual(input.priorRelationship,prior);
      return ok({...input,acknowledged:true,outcome:'new-pending',pendingRequestId:'50'});
    }
  },{storage});
  await h.select('31');
  h.model.confirm(await h.model.review('81'));
  await settle();
  const first = h.batch().items[0];
  assert.equal(first.acknowledged,true);
  assert.equal(first.status,'unknown');
  assert.equal(first.receiptId,undefined);
  assert.equal(first.shareOutcome,'new-pending');
  assert.equal(first.pendingRequestId,'50');
  assert.equal(first.checkedAt,1000);
  h.session.abort();
  const reopened = await host(t,{}, {storage});
  assert.equal(reopened.batch().items[0].shareOutcome,'new-pending');
  assert.equal(reopened.batch().items[0].pendingRequestId,'50');
  assert.equal(reopened.writes().length,0);
});

test('同一批次返回同一协议编号时，即使写前仍读到旧空关系，后项也标记并入', async t => {
  const prior = {sourceBmId:'20001',targetBmId:'81',status:'none'};
  const h = await host(t,{
    readShareEvidence: input => evidence(input,{advertise:false},{priorRelationship:prior}),
    sharePixel: input => ok(publicAcknowledgment('sharePixel',input,{success:true,pending_request_id:'50'}))
  });
  await h.select('31','32');
  h.model.confirm(await h.model.review('81'));
  await settle();
  await h.clock.advance(2000);
  assert.deepEqual(h.batch().items.map(row=>row.shareOutcome),['new-pending','merged-pending']);
  assert.deepEqual(h.calls.map(([op])=>op),['listPixels','checkShareTarget','readShareEvidence','readShareEvidence',
    'readShareEvidence','sharePixel','readShareEvidence','readShareEvidence','sharePixel','readShareEvidence']);
});

test('恢复后写前重读无法核实 BM 关系时丢弃预览中的空关系', async t => {
  const storage = new Records();
  const prior = {sourceBmId:'20001',targetBmId:'81',status:'none'};
  const write = input => ok(publicAcknowledgment('sharePixel',input,{success:true,pending_request_id:input.pixelId}));
  const h = await host(t,{readShareEvidence: input => evidence(input,{advertise:false},{priorRelationship:prior}),
    sharePixel:write},{storage});
  await h.select('31','32');
  h.model.confirm(await h.model.review('81'));
  await settle();
  h.session.abort();
  const next = await host(t,{sharePixel:write},{storage});
  await next.model.queue.resume(next.batch().id);
  await next.clock.advance(2000);
  assert.equal(next.writes()[0]?.priorRelationship,undefined);
  assert.deepEqual(next.batch().items.map(row=>row.shareOutcome),['new-pending','pending-unclassified']);
});

test('分享写前核对失败保留未提交，暂停并继续期间迟到的核对也不能发送',async t => {
  const prior = {sourceBmId:'20001',targetBmId:'81',status:'none'};
  const delayed = Promise.withResolvers();
  let reads = 0;
  const h = await host(t,{readShareEvidence:input => {
    reads++;
    if (reads===2) return delayed.promise;
    if (reads===3) return error('READ_FAILED','读取失败');
    return evidence(input,{advertise:false},{priorRelationship:prior});
  }});
  await h.select('31');
  const id = h.model.confirm(await h.model.review('81'));
  await settle();
  h.model.queue.pause(id);
  h.model.queue.resume(id);
  delayed.resolve(evidence({sourceBmId:'20001',targetBmId:'81',pixelId:'31'},
    {advertise:false},{priorRelationship:prior}));
  await settle();
  assert.equal(h.writes().length,0);
  assert.equal(h.batch().status,'paused');
  assert.equal(h.batch().items[0].status,'queued');
  assert.equal(h.batch().items[0].sentAt,undefined);
  assert.equal(reads,3);
});

test('预览后其他操作员已添加同一像素时，写前核实后跳过，保留未发送状态',async t => {
  let reads = 0;
  const prior = {sourceBmId:'20001',targetBmId:'81',status:'none'};
  const h = await host(t,{readShareEvidence:input => {
    const extra = ++reads === 1 ? {priorRelationship:prior} : {pendingAgreement:pending(input)};
    return evidence(input,{advertise:false},extra);
  }});
  await h.select('31');
  h.model.confirm(await h.model.review('81'));
  await settle();
  assert.equal(h.writes().length,0);
  const item = h.batch().items[0];
  assert.equal(item.sentAt,undefined);
  assert.equal(item.status,'skipped');
  assert.match(item.reason,/待 B 接受/);
});

test('全部已具备权限的批次保留逐项跳过结果并且零发送', async t => {
  const h=await host(t,{readShareEvidence:input=>evidence(input,{advertise:true,analyzeEvents:true})});
  await h.select('31','32');
  const review=await h.model.review('81');
  assert.equal(typeof h.model.confirm,'function');
  assert.equal(review.sendCount,0);
  h.model.confirm(review);
  assert.equal(h.batch().status,'finished');
  assert.deepEqual(h.batch().items.map(row=>row.reason),['已具备权限','已具备权限']);
  assert.deepEqual(h.writes(),[]);
});

test('真实批次未携旧关系标记时，查询证据已失效也不能继续原排队项',async t => {
  const read = {verified:true,method:'GET',apiVersion:'v1.0',path:['example'],
    documentation:'https://developers.facebook.com/docs/example',params:[],responsePath:[]};
  let complete = true;
  const h = await host(t,{readShareEvidence:input=>complete ? evidence(input) :
    ok({...input,permissions:{},agencyListed:false})},{
    context:{...context,mode:'live'},contracts:{
      reads:{version:1,operations:{listPixels:read,checkShareTarget:read,readShareEvidence:read}},
      writes:{version:1,operations:{sharePixel:{...read,method:'POST'}}}
    }
  });
  await h.select('31');
  const review = await h.model.review('81');
  assert.equal(review.sendCount,1);
  complete = false;
  h.model.confirm(review);
  await settle();
  assert.deepEqual(h.writes(),[]);
  assert.equal(h.batch().items[0].sentAt,undefined);
});

test('未核实或版本不符的真实写契约阻止确认，有依据的读取仍可用',async t => {
  const doc={verified:true,method:'GET',apiVersion:'v1.0',path:['example'],documentation:'https://developers.facebook.com/docs/example',params:[],responsePath:[]};
  for (const writes of [{version:1,operations:{sharePixel:null}},{version:2,operations:{sharePixel:{}}}]) {
    const h=await host(t,{}, {context:{...context,mode:'live'}, contracts:{
      reads:{version:1,operations:{listPixels:doc,checkShareTarget:doc,readShareEvidence:doc}},writes}});
    await h.select('31');
    const review=await h.model.review('81');
    assert.equal(review.canConfirm,false);
    assert.match(review.message,/契约/);
    assert.equal(typeof h.model.confirm,'function');
    assert.throws(() => h.model.confirm(review));
    assert.deepEqual(h.writes(),[]);
    assert.equal(h.calls.filter(([op])=>op==='readShareEvidence').length,1);
  }
});


test('写后从匹配的证据识别权限已齐或等待目标协议，收据错配只能回查', async t => {
  for (const outcome of ['granted','pending','badReceipt']) {
    let sent=false;
    const h=await host(t,{
      readShareEvidence:input => !sent ? evidence(input) : outcome==='pending' ?
        evidence(input,{}, {pendingAgreement:pending(input)}) : evidence(input,{advertise:true,analyzeEvents:true}),
      sharePixel:input=>{sent=true; return ok({...input,pixelId:outcome==='badReceipt'?'OTHER':input.pixelId,receiptId:'r'});}
    });
    await h.select('31');
    assert.equal(typeof h.model.confirm,'function');
    h.model.confirm(await h.model.review('81'));
    await settle();
    const item=h.batch().items[0];
    if (outcome==='badReceipt') {
      assert.equal(item.status,'unknown');
      assert.match(item.reason,/回执/);
    } else {
      assert.equal(item.status,'success');
      assert.match(item.reason,outcome==='granted' ? /已完成/ : /待 B 接受/);
    }
    assert.equal(h.writes().length,1);
  }
});

test('提交逐项失败仅影响一项；目标查无、来源限制、登录失效、限流和安全验证阻止后续发送',async t => {
  const outcomes={
    ITEM_FAILED:['running','failed'],TARGET_BM_NOT_FOUND:['target-missing','failed'],
    SOURCE_RESTRICTED:['source-restricted','failed'],LOGIN_REQUIRED:['paused','unknown'],
    RATE_LIMITED:['paused','unknown'],SECURITY_CHALLENGE:['paused','unknown'],RESULT_UNKNOWN:['running','unknown']
  };
  for (const [code,[status,itemStatus]] of Object.entries(outcomes)) {
    const h=await host(t,{sharePixel:()=>error(code,'平台原因 '+code)});
    await h.select('31','32');
    assert.equal(typeof h.model.confirm,'function');
    h.model.confirm(await h.model.review('81'));
    await settle();
    const batch=h.batch();
    assert.equal(batch.status,status,code);
    assert.deepEqual(batch.items.map(i=>i.status),[itemStatus,'queued'],code);
    await h.clock.advance(1999);
    assert.equal(h.writes().length,1);
    await h.clock.advance(1);
    assert.equal(h.writes().length,status==='running' ? 2 : 1,code);
    if (code==='TARGET_BM_NOT_FOUND') assert.equal(batch.reason,'查询不到对应的 BM ID');
    if (code==='SOURCE_RESTRICTED') assert.match(batch.reason,/平台原因/);
  }
});


test('手动回查及同一账号同一 BM 重开核验待接受状态；静置与切换同会话页面不轮询', async t => {
  let sent=false;
  let granted=false;
  const handlers={readShareEvidence: i => granted ? evidence(i,{advertise:true,analyzeEvents:true}) :
    sent ? evidence(i,{}, {pendingAgreement:pending(i)}) : evidence(i),sharePixel:i=>{sent=true;return ok({...i,receiptId:'r'});}};
  const h=await host(t,handlers);
  await h.select('31');
  const id=h.model.confirm(await h.model.review('81'));
  await settle();
  assert.match(h.batch().items[0].reason,/待 B 接受/);
  const reads=h.calls.length;
  await h.clock.advance(60000);
  assert.equal(h.calls.length,reads);
  assert.equal(typeof h.model.refresh,'function');
  await h.model.refresh(id);
  assert.equal(h.calls.length,reads+1);
  assert.equal(h.batch().items[0].checkedAt,61000);
  const {openShareWorkbench}=await import(new URL('share-workbench.mjs',feature));
  openShareWorkbench({context,adapter:{execute:()=>assert.fail('同会话切换页面不能触发监控')},
    sessionSignal:h.session.signal, storage:h.storage,clock:h.clock});
  await settle();
  assert.equal(h.calls.length,reads+1);
  h.session.abort();
  granted=true;
  const reopened=await host(t,handlers,{storage:h.storage,clock:h.clock});
  assert.deepEqual(reopened.calls.map(([op])=>op),['readShareEvidence']);
  assert.match(reopened.batch().items[0].reason,/已完成/);
  assert.deepEqual(reopened.writes(),[]);
});

test('失去回执后重开先回查，隐藏其他身份的明细，继续时仅发送未执行项',async t => {
  const h=await host(t,{sharePixel:()=>error('RESULT_UNKNOWN','连接中断')});
  await h.select('31','32');
  const id=h.model.confirm(await h.model.review('81'));
  await settle();
  h.session.abort();
  for (const identity of [{...context,accountId:'10009'},{...context,bmId:'20009'}]) {
    const foreign=await host(t,{}, {storage:h.storage,clock:h.clock,context:identity});
    assert.equal(foreign.model.queue.snapshot().hasOtherPaused,true);
    assert.deepEqual(foreign.model.queue.snapshot().batches,[]);
    assert.deepEqual(foreign.calls,[]);
    foreign.session.abort();
  }
  const again=await host(t,{readShareEvidence:i=>evidence(i,{advertise:true,analyzeEvents:true})},{storage:h.storage,clock:h.clock});
  assert.deepEqual(again.calls.map(([op])=>op),['readShareEvidence']);
  assert.equal(again.batch().items[0].status,'success');
  await again.model.queue.resume(id);
  await h.clock.advance(2000);
  assert.deepEqual(again.writes().map(row=>row.pixelId),['32']);
});

test('修正目标 BM 必须重新逐项预查且只更新原批次未发送项，取消后可新建',async t => {
  const h=await host(t,{
    sharePixel:i=>i.targetBmId==='81'?error('TARGET_BM_NOT_FOUND','目标不存在'):ok({...i,receiptId:'r'}),
    readShareEvidence:i=>i.targetBmId==='82'&&i.pixelId==='32' ? evidence(i,{advertise:true,analyzeEvents:true}):evidence(i)
  });
  await h.select('31','32','33');
  const id=h.model.confirm(await h.model.review('81'));
  await settle();
  assert.equal(typeof h.model.correct,'function');
  h.model.correct(id);
  assert.deepEqual(h.model.selection().map(x=>x.pixelId),['32','33']);
  assert.equal((await h.model.review('81')).ok,false);
  const proposal=await h.model.review('82');
  assert.equal(proposal.sendCount,1);
  h.model.endCorrection();
  assert.deepEqual(h.model.selection().map(x=>x.pixelId),['31','32','33']);
  assert.throws(()=>h.model.confirm(proposal));
  h.model.correct(id);
  assert.equal(h.model.confirm(await h.model.review('82')),id);
  await h.clock.advance(2000);
  assert.deepEqual(h.batch().items.map(i=>[i.pixelId,i.targetId,i.status]),[['31','81','failed'],['32','82','skipped'],['33','82','unknown']]);
  assert.deepEqual(h.writes().map(i=>[i.pixelId,i.targetBmId]),[['31','81'],['33','82']]);
});

test('属于另一 BM 的协议不能证明本次目标没有待接受协议，整项跳过', async t => {
  const h=await host(t,{checkShareTarget:i=>ok({...i,scope:'partners',exists:false}),
    readShareEvidence:i=>evidence(i, {advertise:false,analyzeEvents:true},{pendingAgreement:{...pending(i),targetBmId:'82'}})});
  await h.select('31');
  const review=await h.model.review('81');
  assert.equal(review.ok,true);
  assert.equal(review.sendCount,0);
  assert.match(review.rows[0].reason,/协议.*核验/);
  h.model.confirm(review);
  assert.deepEqual(h.writes(),[]);
});

test('预查遇到登录、平台限流或安全验证立即停止读取，来源受限停止本来源已在运行的发送',async t => {
  for (const code of ['AUTH_EXPIRED','RATE_LIMITED','SECURITY_CHALLENGE','SOURCE_RESTRICTED']) {
    const h=await host(t,{readShareEvidence:i=>i.pixelId==='33'?error(code,'实际原因 '+code):evidence(i)});
    await h.select('31','32');
    h.model.confirm(await h.model.review('81'));
    await settle();
    await h.select('33','34');
    const result=await h.model.review('81');
    assert.equal(result.ok,false);
    assert.match(result.message,/实际原因/);
    assert.equal(h.calls.some(([op,input])=>op==='readShareEvidence'&&input.pixelId==='34'),false);
    await h.clock.advance(5000);
    assert.equal(h.writes().length,1);
  }
});


test('已核实业务编号在目标的协议中即足以跳过该像素，其他资产缺少编号不会触发重复分享',async t => {
  const h=await host(t,{readShareEvidence:i=>evidence(i,{},{
    pendingAgreement:{...pending(i),pixelIds:[null,i.pixelId]}
  })});
  await h.select('31');
  const result=await h.model.review('81');
  assert.equal(result.sendCount,0);
  assert.match(result.rows[0].reason,/待 B 接受/);
  assert.deepEqual(h.writes(),[]);
});

test('筛选像素时身份失效会暂停在途批次的后续项，保留读错原因',async t => {
  let expired=false;
  const h=await host(t,{listPixels:()=>expired ? error('AUTH_EXPIRED','登录过期，请核实') :
    completePage(ids.map(id=>({businessId:id,name:id})))});
  await h.select('31','32');
  h.model.confirm(await h.model.review('81'));
  await settle();
  expired=true;
  const refresh=await h.model.load({businessId:'33'});
  assert.match(refresh.message,/登录过期/);
  assert.equal(h.batch().status,'paused');
  await h.clock.advance(5000);
  assert.equal(h.writes().length,1);
});

test('同一业务项仍在原批次中时再次核对会跳过，不能重复发送',async t=>{
  const h=await host(t);
  await h.select('31','32');
  h.model.confirm(await h.model.review('81'));
  await settle();
  h.model.select('31',false);
  const review=await h.model.review('81');
  assert.equal(review.sendCount,0);
  assert.match(review.rows[0].reason,/批次/);
  h.model.confirm(review);
  await h.clock.advance(5000);
  assert.deepEqual(h.writes().map(i=>i.pixelId),['31','32']);
});

test('重开缺少权限及协议回查契约时保持余项未提交',async t=>{
  const first=await host(t);
  await first.select('31','32');
  const id=first.model.confirm(await first.model.review('81'));
  await settle(); first.session.abort();
  const next=await host(t,{},{storage:first.storage,clock:first.clock,contracts:{
    reads:{version:1,operations:{listPixels:{},checkShareTarget:{}}}
  }});
  assert.equal(next.model.availability().ok,false);
  await next.model.queue.resume(id);await first.clock.advance(5000);
  assert.equal(next.batch().items[1].status,'queued');
  assert.deepEqual(next.writes(),[]);
});

test('像素列表触发限流时继续按钮遵守平台等待时间',async t=>{
  let limited=false;
  const h=await host(t,{listPixels:()=>limited?{...error('RATE_LIMITED','请等待'),retryAt:90000}:
    completePage(['31','32'].map(businessId=>({businessId})))});
  await h.select('31','32');
  const id=h.model.confirm(await h.model.review('81'));
  await settle();
  limited=true;
  await h.model.load();
  assert.equal(h.batch().retryAt,90000);
  const reads=h.calls.length;
  assert.equal((await h.model.review('81')).ok,false);
  assert.equal((await h.model.load()).complete,false);
  assert.equal(h.calls.length,reads);
  h.model.queue.resume(id);
  await h.clock.advance(5000);
  assert.equal(h.writes().length,1);
});

test('逐像素读取明确告知目标 BM 不存在时，停止其余预查与全部发送',async t=>{
  const h=await host(t,{readShareEvidence:i=>i.pixelId==='31'?error('TARGET_BM_NOT_FOUND','明确查无'):evidence(i)});
  await h.select('31','32');
  const result=await h.model.review('81');
  assert.equal(result.ok,false);
  assert.match(result.message,/查询不到对应的 BM ID/);
  assert.equal(h.calls.filter(([op])=>op==='readShareEvidence').length,1);
  assert.equal(h.writes().length,0);
});
test('像素列表确认来源受限会停止该 BM 的待发项',async t=>{
  let denied=false;
  const h=await host(t,{listPixels:()=>denied?error('SOURCE_RESTRICTED','来源暂时受限'):
    completePage(['31','32'].map(businessId=>({businessId})))});
  await h.select('31','32');
  h.model.confirm(await h.model.review('81'));
  await settle();
  denied=true;
  await h.model.load();
  await h.clock.advance(5000);
  assert.equal(h.batch().status,'source-restricted');
  assert.equal(h.writes().length,1);
});

test('重新核实来源仅在受限时读取，同一来源明确获准后仍需手动继续旧批次', async t => {
  let source;
  const handlers = {
    sharePixel: input => error('SOURCE_RESTRICTED','来源尚无分享资格'),
    checkShareSource: () => ok(source)
  };
  const first = await host(t,handlers);
  assert.equal(typeof first.model.recheckSource,'function','来源受限可单独回查');
  await first.model.recheckSource();
  assert.deepEqual(first.calls,[]);
  await first.select('31','32');
  const id = first.model.confirm(await first.model.review('81'));
  await settle();
  first.session.abort();
  const options = {storage:first.storage,clock:first.clock};
  const independent = await host(t,{}, {...options,context:{...context,accountId:'10009'}});
  await independent.select('34');
  independent.model.confirm(await independent.model.review('81'));
  assert.equal(independent.writes().length,1);
  const again = await host(t,{checkShareSource:handlers.checkShareSource},options);
  assert.deepEqual(again.calls,[]);
  await again.select('33');
  assert.equal((await again.model.review('81')).canConfirm,false);
  for (source of [
    {sourceBmId:'20001',permissions:{advertise:true,analyzeEvents:true}},
    {sourceBmId:'20009',allowed:true}, {allowed:true},
    {sourceBmId:'20001',allowed:false}, {sourceBmId:'20001',allowed:'true'}
  ]) {
    assert.equal((await again.model.recheckSource()).ok,false);
    assert.equal(again.model.queue.snapshot().sourceRestriction,'来源尚无分享资格');
  }
  source = {sourceBmId:'20001',allowed:true};
  assert.equal((await again.model.recheckSource()).ok,true);
  assert.equal(again.batch().status,'paused');
  await again.clock.advance(6000);
  assert.deepEqual(again.writes(),[]);
  again.session.abort();
  const verified = await host(t,{},options);
  assert.equal(verified.model.queue.snapshot().sourceRestriction,undefined);
  await verified.model.queue.resume(id);
  assert.deepEqual(verified.writes().map(input=>input.pixelId),['32']);
});

test('来源核实在途中收到新的来源限制，旧的允许证据不能解除新限制',async t=>{
  const delayed = Promise.withResolvers();
  const h = await host(t,{checkShareSource:()=>delayed.promise});
  h.model.queue.restrictSource('来源分享受限');
  assert.equal(typeof h.model.recheckSource,'function');
  const checking = h.model.recheckSource();
  h.model.queue.restrictSource('来源分享受限');
  delayed.resolve(ok({sourceBmId:context.bmId,allowed:true}));
  assert.equal((await checking).ok,false);
  assert.equal(h.model.queue.snapshot().sourceRestriction,'来源分享受限');
});

test('再次手动核实明确仍受限后，先前迟到的允许回包无法解除限制',async t=>{
  const delayed = Promise.withResolvers();
  let response = delayed.promise;
  const h = await host(t,{checkShareSource:()=>response});
  h.model.queue.restrictSource('来源分享受限');
  const older = h.model.recheckSource();
  response = ok({sourceBmId:context.bmId,allowed:false});
  assert.equal((await h.model.recheckSource()).ok,false);
  delayed.resolve(ok({sourceBmId:context.bmId,allowed:true}));
  assert.equal((await older).ok,false);
  assert.equal(h.model.queue.snapshot().sourceRestriction,'来源分享受限');
});

test('来源受限期间确认目标 BM 不存在，解除来源限制后仍须修正目标',async t=>{
  const pending = Promise.withResolvers();
  const h = await host(t,{sharePixel:()=>pending.promise,checkShareSource:input=>ok({...input,allowed:true})});
  await h.select('31','32');
  const id = h.model.confirm(await h.model.review('81'));
  h.model.queue.restrictSource('来源暂停分享');
  pending.resolve(error('TARGET_BM_NOT_FOUND','目标 BM 不存在'));
  await settle();
  assert.equal((await h.model.recheckSource()).ok,true);
  assert.equal(h.batch().status,'target-missing');
  await h.model.queue.resume(id);
  await h.clock.advance(5000);
  assert.deepEqual(h.writes().map(input=>input.pixelId),['31']);
});

test('实时契约在确认后失效，恢复时保留所有未发项直到核实契约',async t => {
  const h=await host(t);
  await h.select('31','32');
  const id=h.model.confirm(await h.model.review('81'));
  await settle();
  h.session.abort();
  const again=await host(t,{},{
    contracts:{writes:{version:1,operations:{sharePixel:null}}},storage:h.storage,clock:h.clock});
  await again.model.queue.resume(id);
  await h.clock.advance(5000);
  const untouched=again.batch().items[1];
  assert.equal(untouched.status,'queued');
  assert.equal(untouched.sentAt,undefined);
  assert.equal(again.batch().status,'paused');
  assert.match(again.batch().reason,/契约/);
  assert.deepEqual(again.writes(),[]);
});
