import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { ContractTransportAdapter } from '../extension/contract-adapter.mjs';

// A detached surface exercises the same form events as the Chrome workbench.
class Element extends EventTarget {
  children = [];
  attributes = {};
  value = '';
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  get textContent() { return this.children.map(child => child.textContent ?? child).join(' '); }
  set textContent(value) { this.replaceChildren(value); }
  find(id) {
    if (this.attributes.id === id) return this;
    for (const child of this.children) {
      const match = child.find?.(id);
      if (match) return match;
    }
  }
}

async function openLookup(t, transport) {
  const features = new URL('../extension/features/', import.meta.url);
  const entries = JSON.parse(await readFile(new URL('registry.json', features)));
  const entry = entries.find(item => item.module === './asset-lookup.mjs');
  assert.ok(entry, '工作台应可进入资产查找');
  const { default: lookup } = await import(new URL(entry.module, features));
  const config = JSON.parse(await readFile(new URL(entry.contracts, features)));
  const adapter = new ContractTransportAdapter({
    mode: 'fixture', reads: { version: config.version, operations: config.fixture.reads },
    writes: { version: 1, operations: {} }, transport
  });
  globalThis.document = { createElement: () => new Element() };
  t.after(() => { delete globalThis.document; });
  const root = new Element();
  const view = new AbortController();
  const session = new AbortController();
  const context = { mode: 'fixture', role: 'A', accountId: '10001', bmId: '20001' };
  const ready = lookup.mount({ root, adapter, context, mode: 'fixture', signal: view.signal, sessionSignal: session.signal });
  await setImmediate();
  return { root, view, session, ready };
}

const page = (id, name) => ({
  ok: true, data: { items: [{ businessId: id, name }], page_info: { has_next_page: false, end_cursor: 'end' } }
});

test('从工作台按编号查找广告账户后，旧像素查询的迟到结果无法覆盖当前范围和资产', async t => {
  const old = Promise.withResolvers();
  const calls = [];
  const { root, ready } = await openLookup(t, async ({ operation, input }) => {
    calls.push({ operation, ...input });
    if (!input.businessId) return old.promise;
    return page('40003', '当前广告账户');
  });
  const kind = root.find('lookup-kind');
  kind.value = 'accounts';
  kind.dispatchEvent(new Event('change'));
  const id = root.find('lookup-id');
  id.value = '40003';
  id.dispatchEvent(new Event('input'));
  root.find('lookup-form').dispatchEvent(new Event('submit', { cancelable: true }));
  await setImmediate();
  assert.equal(calls[0].operation, 'listPixels');
  assert.equal(calls[0].cursor, null);
  assert.deepEqual(calls.at(-1), { operation: 'listAdAccounts', businessId: '40003', cursor: null });
  const results = root.find('lookup-results');
  assert.match(results.textContent, /当前广告账户/);
  assert.match(results.textContent, /40003/);
  const scope = root.find('lookup-scope').textContent;
  for (const value of ['10001', '20001', '40003', '广告账户', '脱敏样本']) assert.ok(scope.includes(value), value);
  assert.match(root.find('lookup-evidence').textContent, /末页/);
  assert.match(root.find('lookup-evidence').textContent, /游标/);
  const current = results.textContent;
  old.resolve(page('30001', '旧像素'));
  await ready;
  await setImmediate();
  assert.equal(results.textContent, current);
  assert.equal(root.find('lookup-scope').textContent, scope);
});

for (const lifecycle of ['view', 'session']) {
  test((lifecycle === 'view' ? '离开查找页面' : '工作台更换身份') + '后，未返回的读取不再更新界面', async t => {
    const pending = Promise.withResolvers();
    const lookup = await openLookup(t, () => pending.promise);
    const results = lookup.root.find('lookup-results');
    const before = results.textContent;
    lookup[lifecycle].abort();
    pending.resolve(page('30001', '上一范围的像素'));
    await lookup.ready;
    await setImmediate();
    assert.equal(results.textContent, before);
    assert.doesNotMatch(lookup.root.textContent, /上一范围的像素/);
  });
}

test('资产查找结果保留读取受限的具体原因，不将其报为查无资产', async t => {
  const { root, ready } = await openLookup(t, () => ({
    ok: false, code: 'CONTRACT_UNCONFIGURED', message: '契约未配置'
  }));
  await ready;
  const results = root.find('lookup-results').textContent;
  assert.match(results, /完整性未知/);
  assert.match(results, /读取能力受限/);
  assert.match(results, /契约未配置/);
  assert.doesNotMatch(results, /没有匹配|未查到/);
  assert.match(root.find('lookup-evidence').textContent, /0 页/);
});
