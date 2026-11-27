import { el } from '../ui/controls.js';
import { readAssetList } from './asset-list.mjs';
export { fixtureHandlers } from './asset-lookup-fixtures.mjs';

const kindNames = { pixels: '像素', accounts: '广告账户' };

function showScope(host, context, kind, businessId) {
  const identity = (name, id) => name ? name + '（' + id + '）' : id;
  const fields = [
    ['数据来源', context.mode === 'fixture' ? '测试模式 · 本地脱敏样本' : '真实模式'],
    ['已核实的 FB 账号', identity(context.accountName, context.accountId)],
    ['当前 BM', identity(context.bmName, context.bmId)],
    ['查找列表', kindNames[kind] + '列表'],
    ['定位字段', kindNames[kind] + '业务编号'],
    ['筛选条件', businessId || '全部可见资产（未筛选）']
  ];
  host.replaceChildren(...fields.map(([label, value]) =>
    el('div', {}, el('dt', {}, label), el('dd', {}, value))));
}

function assetTable(result) {
  if (!result.items.length) {
    return el('p', { class: 'flow-empty' }, result.complete ? '当前范围没有匹配的资产' : '暂未取得可显示的资产');
  }
  const rows = result.items.map(item => el('tr', {},
    el('td', {}, kindNames[result.scope.kind]),
    el('td', {}, item.name || '名称未提供'),
    el('td', {}, item.businessId || '身份待核实')));
  return el('table', { class: 'flow-table', 'aria-label': '当前查找范围的资产' },
    el('thead', {}, el('tr', {}, ['资产类型', '资产名称', '界面业务编号'].map(title => el('th', { scope: 'col' }, title)))),
    el('tbody', {}, rows));
}

function readEvidence({ pages, reason }) {
  const entries = pages.map(({ hasNextPage, endCursor }, index) => {
    const flag = hasNextPage === true ? '有下一页' : hasNextPage === false ? '明确末页' : '分页标记未知';
    const cursor = typeof endCursor === 'string' && endCursor.trim() ? '游标可见' : '无可用游标';
    return el('li', {}, '第 ' + (index + 1) + ' 页 · ' + flag + ' · ' + cursor);
  });
  const summary = '已读取 ' + pages.length + ' 页 · ' + reason;
  return entries.length
    ? el('details', {}, el('summary', {}, summary), el('ul', {}, entries))
    : el('p', {}, summary);
}

function mount({ root, adapter, context, signal, sessionSignal }) {
  const kind = el('select', { id: 'lookup-kind' }, Object.entries(kindNames).map(([value, name]) =>
    el('option', { value }, name)));
  kind.value = 'pixels';
  const id = el('input', { id: 'lookup-id', type: 'search', inputmode: 'numeric', autocomplete: 'off',
    placeholder: '留空查看全部' });
  const form = el('form', { id: 'lookup-form', class: 'flow-toolbar' },
    el('label', { class: 'flow-label' }, '资产类型', kind),
    el('label', { class: 'flow-label' }, '界面业务编号', id),
    el('button', { id: 'lookup-search', class: 'flow-primary', type: 'submit' }, '查找'));
  const scope = el('dl', { id: 'lookup-scope' });
  const status = el('p', { id: 'lookup-status', role: 'status' });
  const results = el('div', { id: 'lookup-results', class: 'flow-table-scroll' });
  const evidence = el('div', { id: 'lookup-evidence', class: 'flow-hint' });
  root.replaceChildren(
    el('section', { class: 'flow-panel' }, el('h2', {}, '查找范围'), form, scope),
    el('section', { class: 'flow-panel' }, el('h2', {}, '查找结果'), status, results, evidence));

  let active, timer;
  function cancel() {
    clearTimeout(timer);
    active?.abort();
  }
  function search(typing = false) {
    cancel();
    if (signal.aborted || sessionSignal.aborted) return;
    const query = new AbortController();
    active = query;
    const selected = kind.value;
    const businessId = id.value.trim();
    const filters = businessId ? { businessId } : {};
    showScope(scope, context, selected, businessId);
    status.textContent = '正在读取' + kindNames[selected] + '列表…';
    results.replaceChildren();
    evidence.replaceChildren();

    async function read() {
      const result = await readAssetList({ adapter, context, kind: selected, filters, signal: query.signal });
      if (query.signal.aborted) return;
      status.textContent = result.message;
      results.replaceChildren(assetTable(result));
      evidence.replaceChildren(readEvidence(result));
    }
    if (typing) timer = setTimeout(read, 250);
    else return read();
  }
  signal.addEventListener('abort', cancel, { once: true });
  sessionSignal.addEventListener('abort', cancel, { once: true, signal });
  kind.addEventListener('change', () => search());
  id.addEventListener('input', () => search(true));
  form.addEventListener('submit', event => { event.preventDefault(); search(); });
  return search();
}

export default { id: 'lookup', label: '资产查找', roles: ['A', 'B'], mount };
