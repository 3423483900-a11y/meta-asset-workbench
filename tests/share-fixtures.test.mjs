import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureHandlers as share} from '../extension/features/share-fixtures.mjs';
import {fixtureHandlers as lists} from '../extension/features/asset-lookup-fixtures.mjs';

const A={mode:'fixture',role:'A',accountId:'10001',bmId:'20001'};
const B={mode:'fixture',role:'B',accountId:'10002',bmId:'20002'};
const item=pixelId=>({sourceBmId:A.bmId,targetBmId:B.bmId,pixelId});
const storage=new Map();
Object.defineProperty(globalThis,'localStorage',{value:{
  getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)
}, configurable:true});

test('A 的样本证据覆盖四类预查，不接受其他身份或线上上下文',()=>{
  assert.equal(share.readShareEvidence(item('30001'),A).pendingAgreement.agreementId,'50001');
  assert.deepEqual(share.readShareEvidence(item('30003'),A).permissions,{advertise:true,analyzeEvents:true});
  assert.equal(share.readShareEvidence(item('30005'),A).permissions.advertise,null);
  assert.equal(share.readShareEvidence(item('30006'),A).permissions.advertise,false);
  for(const context of [B,{...A,bmId:B.bmId},{...A,mode:'live'}])
    assert.equal(share.readShareEvidence(item('30003'),context).ok,false);
});

test('本地样本提交后，A 可回查、B 可以按业务编号查到包含同一像素的协议',()=>{
  storage.clear();
  const pair=item('30006');
  assert.equal(share.sharePixel(pair,A).ok,false,'缺少固定权限应拒绝');
  const receipt=share.sharePixel({...pair,permissions:['advertise','analyzeEvents']},A);
  assert.ok(receipt.receiptId);
  const evidence=share.readShareEvidence(pair,A);
  assert.deepEqual(evidence.pendingAgreement.pixelIds,['30006']);
  const page=lists.listPendingAgreements({cursor:'page-2',pixelId:'30006'},B);
  assert.deepEqual(page.items.map(a=>a.agreementId),[evidence.pendingAgreement.agreementId]);
  const assets=lists.listAgreementAssets({agreementId:evidence.pendingAgreement.agreementId},B);
  assert.deepEqual(assets.items.map(a=>[a.assetType,a.businessId]),[['pixel','30006']]);
});

test('伙伴范围未命中不是目标查无；明确的写错误不产生本地协议',()=>{
  storage.clear();
  const pair={...item('30007'),targetBmId:'99999'};
  assert.equal(share.checkShareTarget(pair,A).scope,'partners');
  assert.equal(share.sharePixel({...pair,permissions:['advertise','analyzeEvents']},A).code,'TARGET_BM_NOT_FOUND');
  assert.equal(storage.size,0);
});
