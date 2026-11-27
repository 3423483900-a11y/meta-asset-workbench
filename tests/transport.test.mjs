import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';

const config = async (name) => JSON.parse(await readFile(new URL('../extension/config/' + name, import.meta.url)));
const accountA = { accountId: '10001', bmId: '20001', role: 'A', accountName: '测试账号 A', bmName: '星河工作室' };

test('未登记的写契约不会发出请求，即使同一安装包支持公开 Graph 操作', async () => {
  const sent = [];
  const adapter = new ContractTransportAdapter({
    mode: 'live', reads: await config('live-reads.json'), writes: {version:1,operations:{
      sharePixel:null, acceptAgreement:null, assignPixel:null
    }},
    transport: (request) => sent.push(request)
  });
  for (const operation of ['sharePixel', 'acceptAgreement', 'assignPixel']) {
    const result = await adapter.execute(operation, {}, accountA);
    assert.equal(result.code, 'CONTRACT_UNCONFIGURED');
    assert.equal(result.message, '契约未配置');
  }
  assert.equal(sent.length, 0);
});

test('已记录的公开操作只接受与业务名称相符的路径、方法和固定权限', async () => {
  const documented = {
    documented:true, profile:'sharePixel', apiVersion:'v24.0', method:'POST',
    documentation:'https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/',
    path:['{pixelId}','agencies'], params:['targetBmId'],paramNames:{targetBmId:'business'},
    constants:{permitted_tasks:['ADVERTISE','ANALYZE']}, responsePath:[]
  };
  for (const [operation,overrides,allowed] of [
    ['sharePixel',{},true], ['anotherOperation',{},false], ['sharePixel',{path:['me']},false],
    ['sharePixel',{constants:{permitted_tasks:['EDIT']}},false],
    ['sharePixel',{constants:{access_token:'test'}},false], ['sharePixel',{params:['extra']},false]
  ]) {
    const adapter = new ContractTransportAdapter({mode:'live',
      writes:{version:1,operations:{[operation]:{...documented,...overrides}}}});
    assert.equal(adapter.availability(operation).ok, allowed, operation);
  }
});


test('读取或写入配置版本不兼容时显示原因且不发送', async () => {
  let sends = 0;
  for (const kind of ['reads', 'writes']) {
    const adapter = new ContractTransportAdapter({
      mode: 'fixture', reads: { version: 1, operations: {} }, writes: { version: 1, operations: {} },
      [kind]: { version: 2, operations: { lookup: {} } }, transport: async () => { sends++; }
    });
    assert.equal((await adapter.execute('lookup', {}, accountA))?.code, 'CONTRACT_VERSION_MISMATCH');
  }
  assert.equal(sends, 0);
});

test('经核实的读取和写入共享授权传输，分别按外置版本、参数及回执映射处理', async () => {
  const { createGraphTransport } = await import('../extension/graph-transport.mjs');
  const network = [];
  const definition = {
    verified: true, documentation: 'https://developers.facebook.com/docs/graph-api/',
    apiVersion: 'v23.0', path: ['{bmId}', 'sample_assets'], params: ['pixelId'], responsePath: ['sample']
  };
  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: { lookup: { ...definition, method: 'GET' } } },
    writes: { version: 1, operations: { assign: { ...definition, method: 'POST' } } },
    transport: createGraphTransport({
      authorize: async context => context.accountId === accountA.accountId ? 'test-only' : null,
      fetchImpl: async (url, init) => {
        network.push({ url: new URL(url), ...init });
        return Response.json({ sample: init.method === 'GET' ? ['30001'] : { receipt: 'R1' } });
      }
    })
  });
  assert.deepEqual(await adapter.execute('lookup', { pixelId: '30001' }, accountA), { ok: true, data: ['30001'] });
  assert.deepEqual(await adapter.execute('assign', { pixelId: '30001' }, accountA), { ok: true, data: { receipt: 'R1' } });
  assert.equal(network[0].url.href, 'https://graph.facebook.com/v23.0/20001/sample_assets?pixelId=30001');
  assert.equal(network[1].url.search, '');
  assert.equal(new URLSearchParams(network[1].body).get('pixelId'), '30001');
  assert.deepEqual(network.map(r => r.headers.Authorization), ['Bearer test-only', 'Bearer test-only']);
  assert.equal(network[0].credentials, 'omit');
  assert.equal(network[0].redirect, 'error');
});

test('真实传输拒绝未核实、缺少文档、私有标识、路径异常及错误读写方法，发送数为零', async () => {
  const valid = {
    verified: true, documentation: 'https://developers.facebook.com/docs/graph-api/',
    apiVersion: 'v23.0', method: 'GET', path: ['me'], params: [], responsePath: []
  };
  let sent = 0;
  for (const patch of [
    { verified: false }, { documentation: null }, { doc_id: 'historical' }, { path: ['graphql'] },
    { path: ['..', 'me'] }, { params: ['access_token'] }, { method: 'POST' }, { apiVersion: 'latest' }
  ]) {
    const adapter = new ContractTransportAdapter({
      mode: 'live', reads: { version: 1, operations: { lookup: { ...valid, ...patch } } },
      transport: () => sent++
    });
    assert.equal((await adapter.execute('lookup', {}, accountA))?.code, 'CONTRACT_UNCONFIGURED');
  }
  assert.equal(sent, 0);
});

test('读取失败和写入结果不明均返回可判定失败，只有配置映射的拒绝才作为明确拒绝', async () => {
  const { createGraphTransport } = await import('../extension/graph-transport.mjs');
  const write = {
    verified: true, documentation: 'https://developers.facebook.com/docs/graph-api/', apiVersion: 'v23.0',
    path: ['{bmId}', 'sample_assets'], method: 'POST', params: [], responsePath: ['receipt'],
    errors: { '9001': { code: 'ACCOUNT_UNAVAILABLE', message: '测试账户已停用' } }
  };
  let next;
  const adapter = new ContractTransportAdapter({
    mode: 'live', reads: {version:1, operations: {read: {...write, method:'GET'}}},
    writes: {version:1, operations: {assign: write}},
    transport: createGraphTransport({authorize: async () => 'test-only', fetchImpl: async () => next()})
  });
  next = () => Response.json({error:{code:9001}}, {status:400});
  assert.equal((await adapter.execute('assign', {}, accountA)).code, 'ACCOUNT_UNAVAILABLE');
  next = () => Response.json({error:{code:9999}}, {status:200});
  assert.equal((await adapter.execute('assign', {}, accountA)).code, 'RESULT_UNKNOWN');
  next = () => Response.json({receipt:'unreliable'}, {status:503});
  assert.equal((await adapter.execute('assign', {}, accountA)).code, 'RESULT_UNKNOWN');
  next = () => Response.json({});
  assert.equal((await adapter.execute('assign', {}, accountA)).code, 'RESULT_UNKNOWN');
  next = () => { throw Error('network'); };
  assert.equal((await adapter.execute('assign', {}, accountA)).code, 'RESULT_UNKNOWN');
  assert.equal((await adapter.execute('read', {}, accountA)).code, 'READ_FAILED');
});

test('未取得授权或授权提供方不可用时，请求未发出，显示授权状态', async () => {
  const { createGraphTransport } = await import('../extension/graph-transport.mjs');
  const contract = {
    verified: true, documentation: 'https://developers.facebook.com/docs/graph-api/', apiVersion: 'v23.0',
    path: ['me'], method: 'GET', params: [], responsePath: ['id']
  };
  let sends = 0;
  for (const authorize of [async () => null, async () => { throw new Error('authorization unavailable'); }]) {
    const adapter = new ContractTransportAdapter({
      mode:'live', reads:{version:1,operations:{lookup:contract}},
      transport:createGraphTransport({authorize, fetchImpl:() => { sends++; }})
    });
    assert.equal((await adapter.execute('lookup', {}, accountA)).code, 'AUTH_MISSING');
  }
  assert.equal(sends, 0);
});

test('等待授权时环境终止，在实际请求之前拦截', async () => {
  const { createGraphTransport } = await import('../extension/graph-transport.mjs');
  let release, sends = 0;
  const life = new AbortController();
  const adapter = new ContractTransportAdapter({
    mode:'live', reads:{version:1,operations:{lookup:{
      verified:true, documentation:'https://developers.facebook.com/docs/graph-api/', apiVersion:'v23.0',
      path:['me'],method:'GET',params:[],responsePath:['id']
    }}},
    transport:createGraphTransport({
      authorize:() => new Promise(resolve => {release=resolve;}),
      fetchImpl:() => { sends++; return Response.json({id:'1'}); }
    })
  });
  const result = adapter.execute('lookup', {}, accountA, {signal:life.signal});
  life.abort();
  release('test-only');
  assert.equal((await result).code, 'IDENTITY_UNVERIFIED');
  assert.equal(sends, 0);
});
