import test from 'node:test';
import assert from 'node:assert/strict';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { WorkbenchSession } from '../extension/session.mjs';
import * as flow from '../extension/features/accept-workbench.mjs';
import { readReceiverPermissions } from '../extension/features/receiver-permissions.mjs';

const B = {mode:'fixture',role:'B',accountId:'10002',bmId:'20002'};
const agreement = {agreementId:'50001',sourceBmId:'20001',sourceBmName:'分享方',pixelIds:['30001']};
const identity = {agreementId:'50001',sourceBmId:'20001',targetBmId:'20002'};
const asset = businessId => ({assetType:'pixel',businessId});
const receipt = {...identity,status:'accepted',receiptId:'receipt-1'};
const page = (items,more=false,end='terminal') => ({items,page_info:{has_next_page:more,end_cursor:end}});
function setup() {
  const values = new Map();
  const storage = {get length(){return values.size;},key:i=>[...values.keys()][i],
    getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
  const calls = [];
  const handlers = {
    listPendingAgreements:() => page([agreement]),
    listAgreementAssets:({cursor}) => ({agreementId:'50001',...(cursor ? page([asset('30002')]) : page([asset('30001')],true,'next'))}),
    readAgreementStatus:() => ({...identity,status:'pending'}),
    readReceiverPermissions:input => ({...input,permissions:{advertise:true,analyzeEvents:input.pixelId==='30001'}}),
    acceptAgreement:() => receipt
  };
  const adapter = new ContractTransportAdapter({mode:'fixture',
    reads:{version:1,operations:{listPendingAgreements:{},listAgreementAssets:{},readAgreementStatus:{},readReceiverPermissions:{}}},
    writes:{version:1,operations:{acceptAgreement:{}}},
    transport:async ({operation,input,context}) => {
      calls.push({operation,input,context});
      const result = await handlers[operation](input);
      return result?.ok===false ? result : {ok:true,data:result};
    }});
  const open = (context=B,sessionSignal=new AbortController().signal) => flow.openAcceptWorkbench({context,sessionSignal,storage,adapter});
  const model = open();
  async function verified() {
    const life = new AbortController();
    adapter.reads.operations.verifyIdentity = {};
    handlers.verifyIdentity = () => B;
    const session = new WorkbenchSession(() => adapter,{storage});
    const result = await session.verify({mode:'fixture',role:'B'},life.signal);
    assert.equal(result.ok,true);
    return flow.openAcceptWorkbench({adapter:session.adapter,context:result.context,storage,sessionSignal:life.signal});
  }
  const review = async () => model.inspect((await model.list({pixelId:'30001'})).items[0]);
  const writes = () => calls.filter(item=>item.operation==='acceptAgreement');
  return {model,review,writes,open,verified,adapter,handlers,calls,storage};
}

test('旧版真实接受记录重开先撤销未经核实的完成标记，核对两端 BM、协议和全量资产后才能恢复',async () => {
  const f = setup();
  const live = {...B,mode:'live'};
  const oldKey = 'pixel.accept.v1.live.10002.20002.50001';
  f.storage.setItem(oldKey,JSON.stringify({...identity,state:'accepted',verifiedState:'accepted',sentAt:7,
    receiptMessage:'旧版上游原文',pixels:[{pixelId:'30001',granted:true,reason:'已完成'}]}));
  const model = f.open(live);
  const [row] = model.records();
  assert.equal(row.state,'unknown');
  assert.equal(row.pixels[0].granted,false);
  assert.equal(row.sentAt,7);
  assert.equal(row.receiptMessage.includes('旧版上游原文'),false);
  assert.equal(f.storage.getItem(oldKey).includes('旧版上游原文'),false);
  assert.equal(f.calls.length,0);
  const previous = await model.inspect(agreement);
  assert.equal(model.arm(previous),false);
  f.handlers.readAgreementStatus = () => ({...receipt,targetBmId:'99999'});
  assert.equal((await model.refresh(identity.agreementId)).state,'unknown');
  f.handlers.readAgreementStatus = () => receipt;
  assert.equal((await model.refresh(identity.agreementId)).state,'unknown'); // extra pixel on page two
  assert.equal(f.calls.some(call=>call.operation==='readReceiverPermissions'),false);
  assert.equal(f.open(live).records()[0].pixels[0].granted,false);
  f.handlers.listAgreementAssets = () => ({agreementId:identity.agreementId,...page([asset('30001')])});
  const verified = await f.open(live).refresh(identity.agreementId);
  assert.equal(verified.state,'accepted');
  assert.equal(verified.pixels[0].granted,true);
  assert.equal(f.open(live).records()[0].state,'accepted');
  f.handlers.listAgreementAssets = () => ({agreementId:identity.agreementId,...page([asset('39999')])});
  const changed = await f.open(live).refresh(identity.agreementId);
  assert.equal(changed.state,'unknown');
  assert.equal(changed.pixels[0].granted,false);
  assert.equal(f.open(live).records()[0].sentAt,7);
  assert.equal(f.writes().length,0);
});

test('筛选候选后用未筛选首页读取整份协议，写前重读每页；按每颗像素的权限分别核验并可手动刷新',async () => {
  const f=setup();
  const reviewed=await f.review();
  assert.equal(reviewed.eligible,true);
  assert.deepEqual(reviewed.assets.map(a=>a.businessId),['30001','30002']);
  assert.equal(f.model.arm(reviewed),true);
  const {record,kind}=await f.model.confirm(reviewed);
  assert.equal(kind,'sent');
  assert.equal(record.state,'accepted');
  assert.equal(record.receiptId,'receipt-1');
  assert.deepEqual(record.pixels.map(p=>[p.pixelId,p.granted]),[['30001',true],['30002',false]]);
  assert.match(record.pixels[1].reason,/待验证/);
  assert.deepEqual(f.writes().map(c=>c.input),[{...identity,pixelIds:['30001','30002']}]);
  assert.equal(f.calls.filter(c=>c.operation==='readAgreementStatus').length,2);
  const assets=f.calls.filter(c=>c.operation==='listAgreementAssets').map(c=>c.input);
  assert.deepEqual(assets,[null,'next',null,'next'].map(cursor=>({agreementId:'50001',cursor})));
  f.handlers.readReceiverPermissions=input=>({...input,permissions:{advertise:true,analyzeEvents:true}});
  const fresh=f.open();
  assert.equal(fresh.records()[0].pixels[1].granted,false);
  assert.ok((await fresh.refresh('50001')).pixels.every(p=>p.granted));
  assert.deepEqual(f.open({...B,bmId:'20003'}).records(),[]);
  assert.deepEqual(f.open({...B,accountId:'10003'}).records(),[]);
  assert.deepEqual(f.open({...B,mode:'live'}).records(),[]);
});

test('按协议确认的公开回执可无独立回执编号，逐像素权限仍分别核验',async () => {
  const f = setup();
  f.handlers.acceptAgreement = () => ({...identity,acknowledged:true,status:'accepted'});
  const review = await f.review();
  assert.ok(f.model.arm(review));
  const {record} = await f.model.confirm(review);
  assert.equal(record.state,'accepted');
  assert.equal(record.receiptId,undefined);
  assert.deepEqual(record.pixels.map(p => p.granted),[true,false]);
});

for (const [label,rows,flag,pattern] of [
  ['混合资产',[asset('30001'),{assetType:'page',businessId:'111'}],false,/Meta 后台/],
  ['未知类型',[{businessId:'30001'}],false,/类型.*Meta 后台/],
  ['只有详情编号',[{assetType:'pixel',id:'OBJ1'}],false,/编号/],
  ['未到可靠末页',[asset('30001')],'false',/完整性|末页/],
  ['没有像素',[],false,/像素/]
]) test(label+'禁用接受并保持零写入',async () => {
  const f=setup();
  f.handlers.listAgreementAssets=()=>({agreementId:'50001',items:rows,page_info:{has_next_page:flag}});
  const r=await f.review();
  assert.equal(r.eligible,false);
  assert.match(r.message,pattern);
  assert.equal(f.model.arm(r),false);
  assert.equal((await f.model.confirm(r)).kind,'blocked');
  assert.deepEqual(f.writes(),[]);
});

test('同数替换必须展示增删，忽略旧确认并要求再次确认',async () => {
  const f=setup();
  const original=await f.review();
  f.model.arm(original);
  f.handlers.listAgreementAssets=()=>({agreementId:'50001',...page([asset('30002'),asset('30003')])});
  const next=await f.model.confirm(original);
  assert.equal(next.kind,'changed');
  assert.match(next.review.changes.join(' '),/30001/);
  assert.match(next.review.changes.join(' '),/30003/);
  assert.equal((await f.model.confirm(original)).kind,'blocked');
  assert.equal((await f.model.confirm(next.review)).kind,'blocked');
  assert.equal(f.writes().length,0);
  assert.equal(f.model.arm(next.review),true);
  await f.model.confirm(next.review);
  assert.deepEqual(f.writes().map(c=>c.input.pixelIds),[['30002','30003']]);
});

test('写前资产变为其他类型或协议 ID 改变时显示差异并停发', async () => {
  for (const changedId of [false,true]) {
    const f=setup(); const original=await f.review(); f.model.arm(original);
    if (changedId) f.handlers.readAgreementStatus=()=>({...identity,agreementId:'50099',status:'pending'});
    else f.handlers.listAgreementAssets=()=>({agreementId:'50001',...page([asset('30001'),{assetType:'page',businessId:'30002'}])});
    const result=await f.model.confirm(original);
    assert.equal(result.kind,'blocked');
    assert.equal(result.review.eligible,false);
    assert.match([...result.review.changes,result.review.message].join(' '),changedId?/50099/:/page|主页/);
    assert.equal(f.writes().length,0);
  }
});

test('二次确认取消及写前未过滤重读期间取消均零发送；快速重复确认只发一份',async () => {
  const f=setup(); const r=await f.review();
  assert.equal((await f.model.confirm(r)).kind,'blocked');
  f.model.arm(r); f.model.cancel();
  assert.equal((await f.model.confirm(r)).kind,'blocked');
  const again=await f.review(); f.model.arm(again);
  const delayed=Promise.withResolvers();
  f.handlers.readAgreementStatus=()=>delayed.promise;
  const waiting=f.model.confirm(again); f.model.cancel(); delayed.resolve({...identity,status:'pending'});
  assert.equal((await waiting).kind,'blocked');
  assert.equal(f.writes().length,0);
  const ready=await f.review(); f.model.arm(ready);
  const outcomes=await Promise.all([f.model.confirm(ready),f.model.confirm(ready)]);
  assert.deepEqual(outcomes.map(o=>o.kind).sort(),['blocked','sent']);
  assert.equal(f.writes().length,1);
});

test('明确拒绝可追溯，未知回执先回查协议再查权限，绝不因回执不明再发',async () => {
  for (const explicit of [true,false]) {
    const f=setup(); const r=await f.review(); f.model.arm(r);
    f.handlers.acceptAgreement=()=> explicit ? {ok:false,code:'AGREEMENT_REJECTED',message:'接收遭拒'} : Promise.reject(new Error('连接断开'));
    const {record}=await f.model.confirm(r);
    assert.equal(record.state,explicit?'rejected':'unknown');
    assert.equal(f.calls.some(c=>c.operation==='readReceiverPermissions'),false);
    const stored=f.open().records()[0]; assert.equal(stored.state,record.state);
    if (!explicit) {
      f.handlers.readAgreementStatus=()=>receipt;
      const before=f.calls.length; const checked=await f.open().refresh('50001');
      assert.equal(checked.state,'accepted');
      assert.deepEqual(f.calls.slice(before).map(c=>c.operation),['readAgreementStatus','readReceiverPermissions','readReceiverPermissions']);
    }
    assert.equal(f.writes().length,1);
  }
});

test('发送前持久化，旧会话迟到的回执不能覆盖重新打开后的核验',async () => {
  const f=setup(); const life=new AbortController(); const model=f.open(B,life.signal);
  const r=await model.inspect(agreement); model.arm(r);
  const started=Promise.withResolvers(), delayed=Promise.withResolvers();
  f.handlers.acceptAgreement=()=>{started.resolve();return delayed.promise;};
  const sending=model.confirm(r);
  await started.promise; assert.equal(f.open().records()[0].state,'unknown');
  life.abort();
  f.handlers.readAgreementStatus=()=>receipt;
  assert.equal((await f.open().refresh('50001')).state,'accepted');
  delayed.resolve({...identity,status:'rejected',receiptId:'other'}); await sending;
  assert.equal(f.open().records()[0].state,'accepted');
});

test('全局登录、限流和安全验证停止同一会话后续发送，平台等待时段重开也不能继续',async () => {
  for (const code of ['AUTH_EXPIRED','RATE_LIMITED','SECURITY_CHALLENGE']) {
    const f=setup(); const model=await f.verified();
    const r=await model.inspect(agreement); model.arm(r);
    f.handlers.acceptAgreement=()=>({ok:false,code,message:'需要暂停',retryAt:code==='RATE_LIMITED'?Date.now()+60000:undefined});
    await model.confirm(r);
    assert.equal(model.availability().ok,false);
    if (code==='RATE_LIMITED') assert.equal((await f.verified()).availability().ok,false);
    assert.equal(f.writes().length,1);
  }
});

test('未配置写契约、无效身份、跨业务证据均不可作为接受或投放权限的依据',async () => {
  const f=setup(); delete f.adapter.writes.operations.acceptAgreement;
  const r=await f.review(); assert.equal(r.eligible,false); assert.match(r.message,/契约/);
  assert.equal(f.model.arm(r),false); assert.equal(f.writes().length,0);
  assert.throws(()=>f.open({...B,bmId:''}));
  assert.throws(()=>f.open({...B,role:'A'}));
  for (const invalid of [{pixelId:'999'},{targetBmId:'999'},{permissions:{advertise:'true',analyzeEvents:true}}]) {
    f.handlers.readReceiverPermissions=input=>({...input,permissions:{advertise:true,analyzeEvents:true},...invalid});
    const evidence=await readReceiverPermissions({adapter:f.adapter,context:B,pixelId:'30001'});
    assert.equal(evidence.granted,false);
  }
});

test('写前续页失败时保留已读资产，未知的后页不能被报告为删除',async () => {
  const f=setup(); const first=await f.review(); f.model.arm(first);
  f.handlers.listAgreementAssets=({cursor}) => cursor ? {ok:false,code:'READ_FAILED',message:'读取下一页失败'} :
    {...page([asset('30001')],true,'next'),agreementId:'50001'};
  const result=await f.model.confirm(first);
  assert.equal(result.kind,'blocked');
  assert.match(result.review.message,/读取下一页失败/);
  assert.deepEqual(result.review.changes,[]);
  assert.equal(f.writes().length,0);
});

test('其他工作台已核实接受后，迟到的拒绝回执单独保留，不覆盖协议状态',async()=>{
  for(const late of [{ok:false,code:'AGREEMENT_REJECTED',message:'本次被拒绝'},
    {ok:false,code:'RESULT_UNKNOWN',message:'回执未知'},
    {...identity,status:'rejected',receiptId:'late-rejection'}]){
    const f=setup(),started=Promise.withResolvers(),delayed=Promise.withResolvers();
    f.handlers.acceptAgreement=()=>{started.resolve();return delayed.promise;};
    const review=await f.review(); f.model.arm(review);
    const sending=f.model.confirm(review);await started.promise;
    f.handlers.readAgreementStatus=()=>receipt;
    const observed=await f.open().refresh('50001');
    assert.equal(observed.state,'accepted');
    const reads=f.calls.length;
    delayed.resolve(late);await sending;
    assert.equal(f.calls.length,reads);
    const final=f.open().records()[0];
    assert.equal(final.state,'accepted');assert.equal(final.receiptId,receipt.receiptId);
    assert.equal(final.pixels[0].granted,true);
    assert.match(final.receiptMessage,/拒绝|未知/);
    if(late.receiptId) assert.ok(final.receiptMessage.includes(late.receiptId));
  }
});

test('缺少逐像素权限契约时保持协议清单可读并禁用接受',async()=>{
  const f=setup(); delete f.adapter.reads.operations.readReceiverPermissions;
  const review=await f.review();
  assert.equal(review.assets.length,2);
  assert.equal(review.eligible,false);
  assert.equal(f.model.arm(review),false);
  assert.deepEqual(f.writes(),[]);
});

test('同一协议在两个已打开的工作台同时确认，已发占位仅允许一次发送',async () => {
  const f=setup(); const other=f.open();
  const a=await f.review(), b=await other.inspect(agreement);
  f.model.arm(a); other.arm(b);
  const outcomes=await Promise.all([f.model.confirm(a),other.confirm(b)]);
  assert.deepEqual(outcomes.map(r=>r.kind).sort(),['blocked','sent']);
  assert.equal(f.writes().length,1);
  const reopened=f.open(); const after=await reopened.inspect(agreement);
  assert.equal(reopened.arm(after),false);
});

test('接受回读确认后，首项遇到全局错误时剩余项保留已接受待验证',async () => {
  const f=setup(); const r=await f.review(); f.model.arm(r);
  f.handlers.acceptAgreement=()=>{f.handlers.readAgreementStatus=()=>receipt; return {ok:false,code:'RESULT_UNKNOWN',message:'回执断连'};};
  f.handlers.readReceiverPermissions=()=>({ok:false,code:'RATE_LIMITED',message:'平台限流'});
  const {record}=await f.model.confirm(r);
  assert.equal(record.state,'accepted'); assert.equal(f.calls.filter(c=>c.operation==='readReceiverPermissions').length,1);
  assert.match(record.pixels[1].reason,/已接受，待验证/);
});
