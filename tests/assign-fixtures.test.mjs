import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createEnvironment} from '../extension/environment.mjs';
import {fixtureHandlers as assign} from '../extension/features/assign-fixtures.mjs';
import {fixtureHandlers as lists} from '../extension/features/asset-lookup-fixtures.mjs';

const A={mode:'fixture',role:'A',accountId:'10001',bmId:'20001'};
const B={mode:'fixture',role:'B',accountId:'10002',bmId:'20002'};
const pair=(pixelId,adAccountId)=>({pixelId,adAccountId,targetBmId:B.bmId});
const state=new Map();
Object.defineProperty(globalThis,'localStorage',{value:{getItem:k=>state.get(k)??null,setItem:(k,v)=>state.set(k,v)},configurable:true});

test('既有关联、实际写入及独立查询按同一个接收方与组合确定',()=>{
  state.clear();
  assert.equal(assign.readAssignmentRelation(pair('30003','40001'),B).linked,true);
  const input=pair('30004','40001');
  assert.deepEqual(assign.readAssignmentRelation(input,B),{...input,scope:'pair',linked:false});
  const receipt=assign.assignPixel(input,B);
  assert.ok(receipt.receiptId);
  assert.equal(assign.readAssignmentRelation(input,B).linked,true);
  assert.equal(assign.readAssignmentRelation({...input,adAccountId:'40002'},B).linked,false);
  assert.equal(assign.assignPixel(pair('30002','40001'),B).ok,false);
  assert.equal(assign.readAssignmentRelation(input,A).ok,false);
  assert.equal(assign.assignPixel(input,{...B,mode:'live'}).ok,false);
});

test('停用账户与仅在分配时才发现不可用的账户分别返回已核实的信息',()=>{
  for(const [id,operable] of [['40003',false],['40004',true]]){
    const input=pair('30003',id);
    assert.equal(assign.readAssignmentAccount(input,B).operable,operable);
    assert.equal(assign.assignPixel(input,B).code,'ACCOUNT_UNAVAILABLE');
  }
});
test('历史共享场景提供两个有权像素、可分配的账户与确已为空的待接收清单',async()=>{
  const readJSON=async path=>JSON.parse(await readFile(new URL('../extension/'+path,import.meta.url),'utf8'));
  const {adapterFor}=await createEnvironment({readJSON});
  const selection=await adapterFor('fixture').execute('verifyIdentity',{role:'B',scenario:'history'},{});
  const context={...selection.data,mode:'fixture'};
  assert.deepEqual(lists.listPendingAgreements({},context).items,[]);
  assert.equal(lists.listPixels({cursor:'page-2'},context).items.length,2);
  assert.equal(lists.listAdAccounts({cursor:'page-2'},context).items.some(i=>i.businessId==='40004'),true);
  assert.equal(lists.listPendingAgreements({},B).items.length,2);
});
