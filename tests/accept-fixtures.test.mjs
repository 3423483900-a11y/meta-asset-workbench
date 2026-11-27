import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureHandlers as accept} from '../extension/features/accept-fixtures.mjs';
import {fixtureHandlers as list} from '../extension/features/asset-lookup-fixtures.mjs';
import {fixtureHandlers as share} from '../extension/features/share-fixtures.mjs';

const A={mode:'fixture',role:'A',accountId:'10001',bmId:'20001'};
const B={mode:'fixture',role:'B',accountId:'10002',bmId:'20002'};
const agreement={agreementId:'50001',targetBmId:B.bmId,sourceBmId:A.bmId,pixelIds:['30001','30002']};
const state=new Map();
Object.defineProperty(globalThis,'localStorage',{value:{getItem:k=>state.get(k)??null,setItem:(k,v)=>state.set(k,v)},configurable:true});

test('接受只有一次本地写入，协议有独立回执且各像素分别返回权限',()=>{
  state.clear();
  assert.equal(accept.readAgreementStatus(agreement,B).status,'pending');
  const receipt=accept.acceptAgreement(agreement,B);
  assert.equal(receipt.status,'accepted');
  assert.ok(receipt.receiptId);
  assert.ok(accept.acceptAgreement(agreement,B).ok===false);
  assert.equal(accept.readAgreementStatus(agreement,B).receiptId,receipt.receiptId);
  assert.equal(list.listPendingAgreements({pixelId:'30001'},B).items.length,0);
  const right=pixelId=>accept.readReceiverPermissions({targetBmId:B.bmId,pixelId},B).permissions;
  assert.deepEqual(right('30001'),{advertise:true,analyzeEvents:true});
  assert.notEqual(right('30002').analyzeEvents,true);
  assert.deepEqual(right('30002'),{advertise:true,analyzeEvents:true});
  const observed=share.readShareEvidence({targetBmId:B.bmId,sourceBmId:A.bmId,pixelId:'30001'},A);
  assert.deepEqual(observed.permissions,right('30001'));
  assert.equal(observed.pendingAgreement,null);
});
test('模拟服务拒绝混合资产、清单变化、目标或身份不匹配',()=>{
  state.clear();
  for(const [input,context] of [[{...agreement,agreementId:'50002',pixelIds:['30004']},B],[{...agreement,pixelIds:['30001']},B],
    [{...agreement,targetBmId:A.bmId},B],[agreement,A],[agreement,{...B,mode:'live'}]]){
    assert.equal(accept.acceptAgreement(input,context).ok,false);
  }
  assert.equal(accept.readAgreementStatus(agreement,B).status,'pending');
});
