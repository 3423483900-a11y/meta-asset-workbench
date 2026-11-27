import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraphTransport} from '../extension/graph-transport.mjs';
import {ContractTransportAdapter} from '../extension/contract-adapter.mjs';

const contract={
  verified:true, documentation:'https://developers.facebook.com/docs/graph-api/',
  apiVersion:'v23.0',path:['sample'],method:'GET',params:['businessId'],paramNames:{businessId:'asset_id'},
  responsePath:['sample'], responseFields:{
    items:{list:'assets',fields:{businessId:'asset_number',name:'display_name'}},
    page_info:{fields:{has_next_page:'paging.more',end_cursor:'paging.cursor'}}
  }
};
const call=(definition,fetchImpl)=>new ContractTransportAdapter({
  mode:'live',reads:{version:1,operations:{lookup:definition}},writes:{version:1,operations:{}},
  transport:createGraphTransport({authorize:async()=>'local-test',fetchImpl})
}).execute('lookup',{businessId:'17'},{});
test('外置字段映射将业务编号发给已核实的参数，按响应映射资产列表与末页证据',async()=>{
  let url;
  const result=await call(contract,async target=>{
    url=target;
    return Response.json({sample:{assets:[{asset_number:'17',display_name:'样本'},{id:'internal'}],paging:{more:false}}});
  });
  assert.equal(url.search,'?asset_id=17');
  assert.deepEqual(result.data,{items:[{businessId:'17',name:'样本'},{}],page_info:{has_next_page:false}});
});
test('无效的外置参数映射和字段路径在发送前拦截',async()=>{
  for (const extra of [{paramNames:{businessId:'access_token'}},{paramNames:{extra:'unused'}},
    {responseFields:{items:{list:'assets',fields:{name:'__proto__.name'}}}}]){
    const result=await call({...contract,...extra},()=>assert.fail('invalid definition reached transport'));
    assert.equal(result.code,'CONTRACT_UNCONFIGURED');
  }
});
test('明确映射的限流保留平台给定的最早重试时间',async()=>{
  const before=Date.now();
  const result=await call({...contract,errors:{'91':{code:'RATE_LIMITED',message:'请求限流'}}},async()=>
    Response.json({error:{code:91}},{status:429,headers:{'Retry-After':'60'}}));
  assert.equal(result.code,'RATE_LIMITED');
  assert.ok(result.retryAt>=before+60000);
});
test('重命名可选的协议详情时，查无、字段缺失及已存在是三种不同证据',async()=>{
  const definition={...contract,responseFields:{pendingAgreement:{from:'agreement',fields:{agreementId:'agreement_id'}}}};
  for(const [raw,expected] of [[{agreement:null},{pendingAgreement:null}],[{},{}],
    [{agreement:{agreement_id:'11'}},{pendingAgreement:{agreementId:'11'}}]]){
    const result=await call(definition,async()=>Response.json({sample:raw}));
    assert.deepEqual(result.data,expected);
  }
});
test('HTTP 429 即使响应体为空或未配置错误码仍保留限流和等待时间',async()=>{
  for(const body of ['',JSON.stringify({error:{code:901}})]){
    const result=await call(contract,async()=>new Response(body,{status:429,headers:{'Retry-After':'60'}}));
    assert.equal(result.code,'RATE_LIMITED');
    assert.ok(result.retryAt>Date.now()+55000);
  }
});
