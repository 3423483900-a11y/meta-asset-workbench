import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ContractTransportAdapter} from '../extension/contract-adapter.mjs';
import {createGraphTransport} from '../extension/graph-transport.mjs';

const config = async name => JSON.parse(await readFile(new URL('../extension/config/'+name,import.meta.url),'utf8'));
const reads = await config('live-reads.json');
const writes = await config('live-writes.json');
const sender = {mode:'live',role:'A',accountId:'10',bmId:'20'};
const receiver = {mode:'live',role:'B',accountId:'11',bmId:'21'};
const scope = {sourceBmId:'20',targetBmId:'21'};
const share = {...scope,pixelId:'30',permissions:['advertise','analyzeEvents']};
const pair = {targetBmId:'21',pixelId:'30',adAccountId:'40'};
function graph(...responses) {
  const calls = [];
  const transport = createGraphTransport({authorize:async ()=>'sample',fetchImpl:async (url,init) => {
    calls.push({url:new URL(url),params:Object.fromEntries(init.body ?? new URL(url).searchParams),method:init.method});
    const next = responses.shift();
    assert.ok(next,'unexpected network call');
    return Response.json(next);
  }});
  return {calls,adapter:new ContractTransportAdapter({mode:'live',reads,writes,transport})};
}

test('官方分享只发送固定权限，根据写前关系及本次待处理编号区分分享回执', async () => {
  for (const [body,prior,outcome] of [
    [{success:true},undefined,'direct'],
    [{success:true,pending_request_id:'50'},{...scope,status:'none'},'new-pending'],
    [{success:true,pending_request_id:'50'},{...scope,status:'pending',requestId:'50'},'merged-pending'],
    [{success:true,pending_request_id:'50'},undefined,'pending-unclassified'],
    [{success:true,pending_request_id:'50'},{...scope,status:'pending',requestId:'51'},'pending-unclassified'],
    [{success:true,pending_request_id:'50'},{...scope,targetBmId:'22',status:'none'},'pending-unclassified']
  ]) {
    const {calls,adapter} = graph(body);
    const result = await adapter.execute('sharePixel',{...share,priorRelationship:prior},sender);
    assert.equal(result.data?.outcome,outcome);
    assert.equal(result.data.acknowledged,true);
    assert.equal(result.data.pendingRequestId,body.pending_request_id);
    assert.equal(result.data.permissions,undefined);
    assert.equal(calls[0].url.pathname,'/v24.0/30/agencies');
    assert.deepEqual(calls[0].params,{business:'21',permitted_tasks:'["ADVERTISE","ANALYZE"]'});
  }
});

test('接受与分配按官方字段提交，有明确确认时关联请求范围，保留后置核验', async () => {
  const {adapter,calls} = graph({success:true},{success:true});
  const agreement = {...scope,agreementId:'50',pixelIds:['30','31']};
  const accepted = await adapter.execute('acceptAgreement',agreement,receiver);
  assert.deepEqual(accepted.data,{...scope,agreementId:'50',acknowledged:true,status:'accepted'});
  assert.equal(calls[0].url.pathname,'/v24.0/50');
  assert.deepEqual(calls[0].params,{request_status:'APPROVE'});
  const assigned = await adapter.execute('assignPixel',pair,receiver);
  assert.deepEqual(assigned.data,{...pair,acknowledged:true});
  assert.equal(calls[1].url.pathname,'/v24.0/30/shared_accounts');
  assert.deepEqual(calls[1].params,{business:'21',account_id:'40'});
});

test('伙伴可见性不足以证明投放权限，账户关联支持全页核对及可验证缺项', async () => {
  const path='https://graph.facebook.com/v24.0/30/shared_accounts';
  const {adapter,calls} = graph({data:[{id:'21'}]},
    {data:[{account_id:'41'}],paging:{next:path+'?after=c1',cursors:{after:'c1'}}},
    {data:[{account_id:'40'}]}, {data:[],paging:{cursors:{after:'last'}}});
  const agency = await adapter.execute('readShareEvidence',share,sender);
  assert.equal(agency.data?.agencyListed,true);
  assert.deepEqual(agency.data.permissions,{});
  assert.equal(agency.data.pendingAgreement,undefined);
  assert.equal((await adapter.execute('readAssignmentRelation',pair,receiver)).data?.linked,true);
  assert.equal((await adapter.execute('readAssignmentRelation',pair,receiver)).data?.linked,false);
  assert.deepEqual(calls[2].params,{business:'21',fields:'account_id',after:'c1'});
});

test('账户列表损坏、游标重复或离开原接口均不判未关联', async () => {
  const repeat = {data:[],paging:{next:'https://graph.facebook.com/v24.0/30/shared_accounts?after=x',cursors:{after:'x'}}};
  for (const pages of [
    [{data:[{id:'act_40'}]}], [{data:[],paging:null}], [repeat, repeat],
    [{data:[],paging:{next:'https://example.com/page?after=x',cursors:{after:'x'}}}]
  ]) {
    const {adapter,calls} = graph(...pages);
    assert.equal((await adapter.execute('readAssignmentRelation',pair,receiver)).code,'READ_FAILED');
    assert.ok(calls.every(call => call.url.origin==='https://graph.facebook.com'));
  }
});

test('真实契约校验角色、当前 BM、数字业务编号、整份协议与固定分享权限', async () => {
  const {adapter,calls} = graph();
  for (const [name,input,actor] of [
    ['sharePixel',share,receiver],['sharePixel',{...share,sourceBmId:'99'},sender],
    ['sharePixel',{...share,permissions:['manage']},sender],
    ['assignPixel',{...pair,adAccountId:'bad'},receiver],
    ['acceptAgreement',{...scope,agreementId:'50',pixelIds:[]},receiver],
    ['acceptAgreement',{...scope,agreementId:'50',pixelIds:['30','30']},receiver]
  ]) assert.equal((await adapter.execute(name,input,actor)).ok,false);
  assert.equal(calls.length,0);
});

test('成功字段缺失、类型错误、空协议编号或弱错误均不生成成功回执', async () => {
  for (const body of [{},{success:'true'},{success:false},{success:true,pending_request_id:null},{error:{code:100}}]) {
    const {adapter} = graph(body);
    assert.equal((await adapter.execute('sharePixel',share,sender)).code,'RESULT_UNKNOWN');
  }
});

test('公开 Graph 鉴权、限流及账号检查点返回整批暂停原因，未证实业务范围的错误仍待核验',async () => {
  for (const [platform,expected] of [
    [{code:190},'AUTH_EXPIRED'],[{code:190,error_subcode:459},'SECURITY_CHALLENGE'],
    [{code:17},'RATE_LIMITED'],[{code:100,error_subcode:33},'RESULT_UNKNOWN']
  ]) {
    const {adapter} = graph({error:platform});
    assert.equal((await adapter.execute('assignPixel',pair,receiver)).code,expected);
  }
});
