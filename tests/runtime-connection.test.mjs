import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createEnvironment} from '../extension/environment.mjs';
import {WorkbenchSession} from '../extension/session.mjs';
import {CONNECTION_KEY, ENVIRONMENT_KEY, loadPreferences, setGraphConnection, getGraphConnectionInfo,
  clearGraphConnection} from '../extension/runtime-config.mjs';

const config = {graphBaseUrl:'https://graph.facebook.com/v24.0', accountId:'11', bmId:'22', accessToken:'unit-only', role:'B'};
const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url)));
const identityContract = {verified:true, documentation:'https://developers.facebook.com/docs/graph-api/reference/user/',
  method:'GET', apiVersion:'v24.0', path:['me'], params:[], responsePath:[]};
function setup(connection, bodies) {
  const values = {[CONNECTION_KEY]:connection};
  const storageArea = {
    get:async key => ({[key]:values[key]}),
    set:async entries => Object.assign(values, entries),
    setAccessLevel:async ({accessLevel}) => assert.equal(accessLevel,'TRUSTED_CONTEXTS'),
    remove:async key => { delete values[key]; }
  };
  const sent = [];
  const adapter = createEnvironment({
    storageArea,
    readJSON: file => file.endsWith('live-reads.json')
      ? {version:1, operations:{verifyIdentity:identityContract, probe:{...identityContract,path:['me']}}}
      : readJSON(file),
    fetchImpl:async (url, init) => {
      sent.push({url:new URL(url),init});
      const body = bodies.shift();
      assert.ok(body, 'unexpected request');
      return Response.json(body);
    }
  }).then(environment => environment.adapterFor('live'));
  return {adapter, values, storageArea, sent};
}

test('真实配置校验身份及 BM 所属范围，续页保持官方来源且只发送游标', async () => {
  const {adapter,sent,values} = setup(config, [
    {id:'11',name:'账户'}, {data:[],paging:{next:'https://foreign.invalid/page',cursors:{after:'a'}}},
    {data:[{id:'22',name:'团队'}]}, {id:'11'}
  ]);
  const live = await adapter;
  const {data:identity} = await live.execute('verifyIdentity',{},{});
  assert.deepEqual(identity, {accountId:'11',accountName:'账户',bmId:'22',bmName:'团队',role:'B'});
  const context = {...identity, mode:'live'};
  assert.equal((await live.execute('probe',{},{...context,accountId:'99'})).code,'IDENTITY_UNVERIFIED');
  assert.equal((await live.execute('sharePixel',{sourceBmId:'22',targetBmId:'77',pixelId:'9'},context)).code,'IDENTITY_UNVERIFIED');
  assert.equal((await live.execute('assignPixel',{targetBmId:'77',pixelId:'9',adAccountId:'99'},context)).code,'IDENTITY_UNVERIFIED');
  assert.equal((await live.execute('probe',{},context)).ok,true);
  assert.deepEqual(sent.map(({url}) => url.pathname), ['/v24.0/me','/v24.0/me/businesses','/v24.0/me/businesses','/v24.0/me']);
  assert.equal(sent[2].url.searchParams.get('after'),'a');
  for (const {url,init} of sent) {
    assert.equal(url.origin,'https://graph.facebook.com');
    assert.equal(init.headers.Authorization, 'Bearer unit-only');
    assert.equal(init.credentials,'omit');
    assert.equal(init.redirect,'error');
    assert.ok(!url.href.includes(config.accessToken));
  }
  values[CONNECTION_KEY] = {...config,accessToken:'rotated-test'};
  assert.equal((await live.execute('probe',{},context)).code,'IDENTITY_UNVERIFIED');
  assert.equal(sent.length,4);
});

test('授权、端点、账号和 BM 需与宿主配置和远端证据一致', async () => {
  for (const [connection,bodies,code,max] of [
    [null, [],'AUTH_MISSING',0],
    [{...config,accessToken:''}, [],'AUTH_MISSING',0],
    [{...config,graphBaseUrl:'https://graph.facebook.com@elsewhere.invalid/v24.0'}, [],'CONFIG_INVALID',0],
    [{...config,graphBaseUrl:'https://graph.facebook.com/v23.0'}, [],'CONTRACT_VERSION_MISMATCH',0],
    [{...config,graphqlUrl:'https://business.facebook.com/api/graphql/'}, [],'CONFIG_INVALID',0],
    [{...config,fbDtsg:'private-test-field'}, [],'CONFIG_INVALID',0],
    [config, [{error:{code:190,error_subcode:459}}], 'SECURITY_CHALLENGE',1],
    [config, [{error:{code:190}}], 'AUTH_EXPIRED',1],
    [config, [{id:'91'}], 'IDENTITY_UNVERIFIED',1],
    [config, [{id:'11'},{data:[{id:'23'}]}], 'BM_UNVERIFIED',2],
    [config, [{id:'11'},{data:[],paging:{next:'page'}}], 'BM_UNVERIFIED',2],
    [config, [{id:'11'},{data:[],paging:{next:'page',cursors:{after:'x'}}},{data:[],paging:{next:'page',cursors:{after:'x'}}}], 'BM_UNVERIFIED',3]
  ]) {
    const {adapter,sent} = setup(connection, bodies);
    assert.equal((await (await adapter).execute('verifyIdentity',{},{})).code,code);
    assert.equal(sent.length,max);
  }
});

test('工作台迁移旧数据来源偏好，仅在 chrome.storage.local 缺少该键时读取旧值', async () => {
  const {storageArea,values} = setup(null,[]);
  const old = new Map([[ENVIRONMENT_KEY,JSON.stringify({mode:'live',identity:'B',scenario:'history',accessToken:'discard'})]]);
  const legacy = {getItem:key => old.get(key), removeItem:key => old.delete(key)};
  const expected = {mode:'live',identity:'B',scenario:'history'};
  assert.deepEqual(await loadPreferences(storageArea,legacy),expected);
  assert.deepEqual(values[ENVIRONMENT_KEY],expected);
  assert.equal(old.size,0);
  values[ENVIRONMENT_KEY] = {...expected,mode:'fixture'};
  assert.equal((await loadPreferences(storageArea, {getItem:()=>assert.fail('old value reused')})).mode,'fixture');
});

test('受信扩展页可设置、查看和清除连接，结果只含公开配置字段', async () => {
  const {storageArea,values} = setup(null,[]);
  const options = {storageArea};
  assert.equal((await setGraphConnection({...config,fbDtsg:'private-test'},options)).code,'CONFIG_INVALID');
  assert.equal(values[CONNECTION_KEY],null);
  const saved = await setGraphConnection({...config,graphqlUrl:null,extra:'unrelated'},options);
  const {accessToken,...visible} = config;
  assert.deepEqual(saved, {ok:true,data:visible});
  assert.deepEqual(values[CONNECTION_KEY],config);
  assert.deepEqual(await getGraphConnectionInfo(options),saved);
  await clearGraphConnection(options);
  assert.equal((await getGraphConnectionInfo(options)).code,'AUTH_MISSING');
});

test('两个工作台从安装包操作表读取各自的 Chrome 连接并通过会话调用五个公开操作', async () => {
  const sharing = {sourceBmId:'21',targetBmId:'22',pixelId:'31'};
  const pair = {targetBmId:'22',pixelId:'31',adAccountId:'41'};
  const agreement = {agreementId:'51',sourceBmId:'21',targetBmId:'22',pixelIds:['31']};
  async function side(role, accountId, bmId, responses) {
    const {storageArea} = setup(null, []);
    const saved = await setGraphConnection({...config, role, accountId, bmId}, {storageArea});
    assert.ok(saved.ok);
    const bodies = [{id:accountId},{data:[{id:bmId}]},...responses];
    const env = await createEnvironment({readJSON, storageArea, fetchImpl:async () => Response.json(bodies.shift())});
    const session = new WorkbenchSession(env.adapterFor);
    const verified = await session.verify({mode:'live'});
    assert.ok(verified.ok);
    return (name, input) => session.adapter.execute(name,input,verified.context);
  }
  const a = await side('A','10','21', [{data:[]},{success:true,pending_request_id:'51'}]);
  const b = await side('B','11','22', [{success:true},{success:true},{data:[{account_id:'41'}]}]);
  assert.equal((await a('readShareEvidence', sharing)).data.agencyListed,false);
  assert.equal((await a('sharePixel', sharing)).data.pendingRequestId,agreement.agreementId);
  assert.equal((await b('acceptAgreement', agreement)).data.status,'accepted');
  assert.equal((await b('assignPixel', pair)).data.acknowledged,true);
  assert.deepEqual((await b('readAssignmentRelation', pair)).data,{...pair,scope:'pair',linked:true});
});
