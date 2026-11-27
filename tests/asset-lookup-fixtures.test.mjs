import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createEnvironment} from '../extension/environment.mjs';
import {fixtureHandlers} from '../extension/features/asset-lookup-fixtures.mjs';

const readJSON=async path=>JSON.parse(await readFile(new URL('../extension/'+path,import.meta.url),'utf8'));
const A={mode:'fixture',role:'A',accountId:'10001',bmId:'20001'};
const B={mode:'fixture',role:'B',accountId:'10002',bmId:'20002'};
const contracts=await readJSON('features/asset-lookup.contracts.json');
const {adapterFor}=await createEnvironment({readJSON,features:[{contracts,fixtureHandlers}]});
const adapter=adapterFor('fixture');
test('B can find its second-page ad account and inspect the unfiltered assets of a matched agreement',async()=>{
  const accounts=await adapter.execute('listAdAccounts',{businessId:'40003',cursor:'page-2'},B);
  assert.equal(accounts.data?.items[0]?.businessId,'40003');
  const agreements=await adapter.execute('listPendingAgreements',{pixelId:'30002'},B);
  assert.deepEqual(agreements.data?.items.map(a=>a.agreementId),['50001']);
  const assets=await adapter.execute('listAgreementAssets',{agreementId:'50001'},B);
  assert.equal(assets.data.agreementId,'50001');
  assert.deepEqual(assets.data.items.map(i=>[i.assetType,i.businessId]),[['pixel','30001'],['pixel','30002']]);
});
test('a cross-page pixel lookup retains the scope and the filtering evidence',async()=>{
  const first=await adapter.execute('listPixels',{cursor:null,businessId:'30003'},A);
  assert.deepEqual(first.data.items,[]);
  assert.equal(first.data.page_info.has_next_page,true);
  const next=await adapter.execute('listPixels',{cursor:first.data.page_info.end_cursor,businessId:'30003'},A);
  assert.equal(next.data.items[0].businessId,'30003');
  assert.equal((await adapter.execute('listPixels',{cursor:null},{...A,bmId:B.bmId})).ok,false);
});
