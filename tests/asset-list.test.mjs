import assert from 'node:assert/strict';
import test from 'node:test';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';
import { readAssetList } from '../extension/features/asset-list.mjs';

const A = { mode: 'fixture', role: 'A', accountId: '10001', bmId: '20001' };
const B = { mode: 'fixture', role: 'B', accountId: '10002', bmId: '20002' };
const operations = { listPixels: {}, listAdAccounts: {}, listPendingAgreements: {}, listAgreementAssets: {} };
const page = (items, flag, cursor) => ({ items, page_info: { has_next_page: flag, end_cursor: cursor } });

function sample(respond) {
  const calls = [];
  const adapter = new ContractTransportAdapter({
    mode: 'fixture', reads: { version: 1, operations }, writes: { version: 1, operations: {} },
    transport: async ({ operation, input, context }) => {
      calls.push({ operation, input, context });
      const data = await respond(input, context);
      return data?.ok === false ? data : { ok: true, data };
    }
  });
  return { adapter, calls };
}

for (const [kind, operation, assetType, id] of [
  ['pixels', 'listPixels', 'pixel', '30004'],
  ['accounts', 'listAdAccounts', 'adAccount', '40003']
]) {
  test(kind + ' 查找第二页的业务编号，末页游标不触发第三次读取', async () => {
    const { calls, adapter } = sample(({ cursor }) => cursor === null
      ? page([], true, '第二页')
      : page([{ businessId: id, name: '秋季投放' }], false, '末页游标'));
    const found = await readAssetList({ kind, filters: { businessId: id }, context: A, adapter });
    assert.equal(found.complete, true);
    assert.deepEqual(found.items.map(row => [row.assetType, row.businessId, row.name]), [[assetType, id, '秋季投放']]);
    assert.deepEqual(calls.map(c => [c.operation, c.input.businessId, c.input.cursor, c.context.bmId]), [
      [operation, id, null, '20001'], [operation, id, '第二页', '20001']
    ]);
    assert.equal(found.pages[1].endCursor, '末页游标');
    assert.equal(found.scope.locator, 'businessId');
  });
}

for (const kind of ['pixels', 'accounts']) {
  for (const [label, steps, expectedRequests] of [
    ['缺少布尔标志', [page([], undefined, 'x')], 1],
    ['非布尔标志', [page([], 'false', 'x')], 1],
    ['缺少可用游标', [page([], true, ' ')], 1],
    ['跨页游标循环', [page([], true, 'x'), page([], true, 'y'), page([], true, 'x')], 3],
    ['续页读取失败', [page([], true, 'x'), {ok: false, code: 'READ_FAILED', message: '样本读取失败'}], 2],
    ['响应缺少条目列表', [{ page_info: {has_next_page: false} }], 1]
  ]) {
    test(kind + ' ' + label + ' 保留已读项目和终止原因', async () => {
      const responses = structuredClone(steps);
      if (responses[0].items) responses[0].items.push({ businessId: '111', name: '已读取' });
      const { adapter, calls } = sample(() => {
        if (!responses.length) throw new Error('超出响应范围');
        return responses.shift();
      });
      const result = await readAssetList({ adapter, context: B, kind });
      assert.equal(result.complete, false);
      assert.match(result.message, /完整性未知/);
      assert.ok(result.reason);
      assert.equal(calls.length, expectedRequests);
      assert.deepEqual(result.items.map(row => row.businessId), steps[0].items ? ['111'] : []);
    });
  }
}

for (const [kind, assetType] of [['pixels', 'pixel'], ['accounts', 'adAccount']]) {
  test(kind + ' 详情对象 ID 只随已明确建立的映射用于详情，未知行保留', async () => {
    const detailMapping = { assetType, objectId: '991', businessId: '305', accountId: A.accountId, bmId: A.bmId };
    const { adapter } = sample(() => page([
      { id: '305', name: '只有内部编号' },
      { businessId: '305', id: '991', detailMapping },
      { businessId: '306', id: '991', detailMapping }
    ], false, 'unused'));
    const result = await readAssetList({ kind, context: A, adapter });
    assert.deepEqual(result.items.map(row => [row.businessId, row.detailObjectId]), [
      [null, null], ['305', '991'], ['306', null]
    ]);
    assert.equal(result.complete, false);
    assert.match(result.message, /身份待核实/);
  });
}

test('筛选范围内未命中、精确查无来源像素和读取受限各自给出独立证据', async () => {
  const filters = { businessId: '31999' };
  const scopedAbsence = { businessId: '31999', accountId: A.accountId, bmId: A.bmId, assetType: 'pixel' };
  const lookup = async (context, extra = {}, kind = 'pixels') => readAssetList({
    adapter: sample(() => ({ ...page([], false, 'terminal'), ...extra })).adapter, context, kind, filters
  });
  assert.match((await lookup(B)).message, /当前可见范围/);
  assert.match((await lookup(B, { confirmedAbsent: scopedAbsence })).message, /当前可见范围/);
  assert.match((await lookup(A, { confirmedAbsent: scopedAbsence })).message, /查询不到对应的像素 ID/);
  assert.match((await lookup(B, {}, 'accounts')).message, /当前可见范围/);
  const { adapter } = sample(() => ({ok:false,code:'CONTRACT_UNCONFIGURED',message:'契约未配置'}));
  const result = await readAssetList({adapter,kind:'pixels',context:B,filters});
  assert.match(result.message, /读取能力受限.*契约未配置/);
  assert.equal(result.scope.bmId, '20002');
});

test('按分享方和像素筛选候选协议，两页只证明本次可见范围', async () => {
  const { calls, adapter } = sample(({cursor}) => cursor === null ? page([], true, '后页') :
    page([{agreementId:'50001',sourceBmId:'20001',sourceBmName:'星河',pixelIds:['30001','30002']}], false, 'end'));
  const filters = { sourceBmId: '20001', pixelId: '30002' };
  const result = await readAssetList({ adapter, context:B, kind:'agreements', filters });
  assert.equal(result.complete, true);
  assert.equal(result.fullAgreement, false);
  assert.equal(result.scope.locator, 'agreementId');
  assert.deepEqual(result.items.map(row => [row.agreementId,row.sourceBmId,row.pixelIds]), [['50001','20001',['30001','30002']]]);
  assert.deepEqual(calls.map(c => [c.operation,c.input.sourceBmId,c.input.pixelId,c.input.cursor]), [
    ['listPendingAgreements','20001','30002',null],['listPendingAgreements','20001','30002','后页']
  ]);
});

test('整份协议需从指定协议的未过滤首页到末页，逐项类型及编号均可核对', async () => {
  const read = async (rows, filters, echoed = '50001', final = false) => {
    const { adapter } = sample(({cursor}) => ({
      ...(cursor === null ? page([],true,'next') : page(rows,final,'terminal')), agreementId: echoed
    }));
    return readAssetList({adapter,context:B,kind:'agreementAssets',filters});
  };
  const filters = {agreementId:'50001'};
  const rows = [{assetType:'pixel',businessId:'30001'}, {assetType:'adAccount',businessId:'40002'}];
  const all = await read(rows,filters);
  assert.equal(all.fullAgreement,true);
  assert.equal(all.items[1].assetType,'adAccount');
  assert.equal((await read(rows,{...filters,businessId:'30001'})).fullAgreement,false);
  assert.equal((await read(rows,{...filters,assetType:'pixel'})).fullAgreement,false);
  assert.equal((await read([{assetType:'pixel'}],filters)).fullAgreement,false);
  assert.equal((await read([{businessId:'30002'}],filters)).fullAgreement,false);
  assert.equal((await read(rows,filters,'50002')).items.length,0);
  assert.equal((await read(rows,filters,'50002')).complete,false);
  assert.equal((await read(rows,filters,'50001','true')).fullAgreement,false);
});

test('切换账号、BM 或筛选时每次重新读取首页；旧页未完成时不会继续拉取', async () => {
  const previous = new AbortController();
  let deliver;
  const { adapter,calls } = sample(({cursor},context) => {
    if (context.bmId === A.bmId && cursor === null) return new Promise(resolve => { deliver = resolve; });
    return page([{businessId:'30002'}],false,'cursor-on-last');
  });
  const oldFilters = { businessId:'30001' };
  const oldRead = readAssetList({kind:'pixels',adapter,context:A,filters:oldFilters,signal:previous.signal});
  oldFilters.businessId = '30002';
  previous.abort();
  const fresh = await readAssetList({kind:'pixels',adapter,context:B,filters:oldFilters});
  deliver(page([{businessId:'30001'}],true,'late-page'));
  const old = await oldRead;
  assert.equal(old.complete,false);
  assert.equal(old.scope.accountId,'10001');
  assert.equal(old.scope.filters.businessId,'30001');
  assert.deepEqual(fresh.items.map(i => i.businessId),['30002']);
  assert.deepEqual(calls.map(c => [c.context.accountId,c.input.businessId,c.input.cursor]), [
    ['10001','30001',null],['10002','30002',null]
  ]);
});

test('未核实的账号或 BM 不发起资产读取，仍保留当次可知的范围', async () => {
  const { adapter,calls } = sample(() => page([],false,null));
  for (const context of [null, { ...A, accountId:'' }, { ...A,bmId:'' }]) {
    const result = await readAssetList({kind:'pixels',context,adapter});
    assert.equal(result.code,'IDENTITY_UNVERIFIED');
    assert.equal(result.complete,false);
    assert.equal(result.scope.accountId,context?.accountId ?? null);
  }
  assert.equal(calls.length,0);
});

test('输入的业务编号在工作台再次核对，同编号其它类型和未映射对象不能充当命中',async () => {
  const { adapter } = sample(() => page([
    {businessId:'30001',name:'第一颗'}, {businessId:'30002',name:'第二颗'},
    {businessId:'30001',assetType:'adAccount',name:'不同类型'}
  ],false,null));
  const result = await readAssetList({kind:'pixels',adapter,context:A,filters:{businessId:'30001'}});
  assert.deepEqual(result.items.filter(i => i.businessId).map(i => [i.name,i.businessId]),[['第一颗','30001']]);
  assert.equal(result.complete,false);
});

test('筛选候选协议时重新核对返回条目；未知资产类型不能证明整份清单', async () => {
  const rows = [
    {agreementId:'50001',sourceBmId:'20001',pixelIds:['30001']},
    {agreementId:'50002',sourceBmId:'20003',pixelIds:['30001']},
    {agreementId:'50003',sourceBmId:'20001',pixelIds:['30003']}
  ];
  const result = await readAssetList({kind:'agreements',context:B,
    adapter:sample(() => page(rows,false,null)).adapter,filters:{sourceBmId:'20001',pixelId:'30001'}});
  assert.deepEqual(result.items.map(item => item.agreementId),['50001']);
  const exact = await readAssetList({kind:'agreements',context:B,
    adapter:sample(() => page(rows,false,null)).adapter,filters:{agreementId:'50002'}});
  assert.deepEqual(exact.items.map(item => item.agreementId),['50002']);
  const unknown = await readAssetList({kind:'agreementAssets',context:B,filters:{agreementId:'50001'},
    adapter:sample(() => ({agreementId:'50001',...page([{assetType:'unknown',businessId:'30001'}],false,null)})).adapter});
  assert.equal(unknown.fullAgreement,false);
});

for (const [kind, known, unverified] of [
  ['pixels', {businessId:'30001'}, {id:'OBJ1'}],
  ['accounts', {businessId:'40001'}, {id:'C1_OBJ'}],
  ['agreements', {agreementId:'50001'}, {id:'50001'}],
  ['agreementAssets', {assetType:'pixel',businessId:'30001'}, {assetType:'unknown',businessId:'30001'}]
]) {
  test(kind + ' 跨页重复的已核实编号仅计一次，未核实条目逐行保留', async () => {
    const mixed = kind === 'agreementAssets' ? [{assetType:'page',businessId:'30001'}] : [];
    const { adapter } = sample(({cursor}) => ({
      ...page([known, unverified, ...mixed], cursor === null, cursor === null ? 'second' : null),
      agreementId:'50001'
    }));
    const result = await readAssetList({ kind, context:B, adapter,
      filters: kind === 'agreementAssets' ? {agreementId:'50001'} : {} });
    assert.equal(result.items.length, 3 + mixed.length);
    assert.equal(result.items.filter(item => item.businessId === null || item.agreementId === null ||
      item.assetType === null).length, 2);
    assert.equal(result.complete,false);
    assert.equal(result.pages.length,2);
  });
}

for (const [filters, rows] of [
  [{sourceBmId:'20001'}, [{agreementId:'50009'}, {agreementId:'50001',sourceBmId:'20001'}]],
  [{pixelId:'30001'}, [{agreementId:'50009'}, {agreementId:'50001',pixelIds:['30001']}]],
  [{pixelId:'30001'}, [{agreementId:'50009',pixelIds:[null]}, {agreementId:'50001',pixelIds:['30001']}]]
]) {
  test('协议筛选所需字段缺失时只列可核对的结果，并保留完整性未知 ' + JSON.stringify(rows[0]) + JSON.stringify(filters), async () => {
    const { adapter } = sample(() => page(rows,false,null));
    const result = await readAssetList({kind:'agreements',adapter,context:B,filters});
    assert.deepEqual(result.items.map(i => i.agreementId),['50001']);
    assert.equal(result.complete,false);
    assert.match(result.message,/完整性未知.*筛选/);
  });
}

test('协议内按类型筛选仅返回符合的资产，类型缺失时保留未知完整性', async () => {
  const rows = [{assetType:'page',businessId:'60001'}, {assetType:'pixel',businessId:'30001'}];
  const run = async () => readAssetList({kind:'agreementAssets',context:B,filters:{agreementId:'50001',assetType:'pixel'},
    adapter:sample(() => ({...page(rows,false,null),agreementId:'50001'})).adapter});
  const result = await run();
  assert.deepEqual(result.items.map(i => i.businessId),['30001']);
  assert.equal(result.complete,true);
  assert.equal(result.fullAgreement,false);
  rows.push({businessId:'30002'});
  const unknown = await run();
  assert.equal(unknown.complete,false);
  assert.match(unknown.message,/完整性未知.*筛选/);
  assert.deepEqual(unknown.items.map(i => i.businessId),['30001']);
});
