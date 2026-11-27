import { el, openDrawer } from '../ui/controls.js';
import { renderBatchProgress } from '../ui/batch-progress.mjs';
import { openShareWorkbench } from './share-workbench.mjs';
export { fixtureHandlers } from './share-fixtures.mjs';

const button = (id, label, onclick, primary = false) =>
  el('button', { id, type:'button', class:primary ? 'flow-primary' : undefined, onclick }, label);
const numeric = value => /^\d+$/.test(value);
const sourceLabel = context => (context.bmName || '当前 BM') + '（' + context.bmId + '）';
const fixedPermissions = '投放广告、查看和分析事件数据';
const table = (label, headings, rows) => el('div', { class:'flow-table-scroll' },
  el('table', { class:'flow-table', 'aria-label':label },
    el('thead', {}, el('tr', {}, headings.map(title => el('th', { scope:'col' }, title)))),
    el('tbody', {}, rows.map(cells => el('tr', {}, cells.map(value => el('td', {}, value)))))));

function shareDrawer({ model, context, signal, onSubmitted, onClose }) {
  let request;
  const drawer = openDrawer({ title:'BM 间分享', signal, onClose:() => {
    invalidate();
    model.endCorrection();
    onClose();
  }});
  function invalidate() {
    request?.abort();
    model.cancel();
  }
  const source = () => el('p', { class:'flow-summary' }, '来源 BM · ', sourceLabel(context));
  const alert = el('p', { id:'share-check-status', role:'status' });
  const cancel = () => button('share-cancel', '取消', drawer.close);

  function edit(value) {
    invalidate();
    drawer.heading.textContent = 'BM 间分享';
    const target = el('input', { id:'share-target', value, inputmode:'numeric', autocomplete:'off', placeholder:'输入目标 BM 的数字 ID' });
    const review = button('share-review', '核对分享', check, true);
    function changeTarget() {
      invalidate();
      review.disabled = !numeric(target.value.trim());
      alert.textContent = target.value.trim() && review.disabled ? '目标 BM ID 须为数字。' : '';
    }
    target.addEventListener('input', changeTarget);
    changeTarget();
    const picked = model.selection();
    drawer.body.replaceChildren(source(),
      el('label', { class:'flow-label' }, '目标 BM ID', target),
      el('p', {}, '所需投放权限 · ', fixedPermissions),
      el('h3', {}, '已选 ' + picked.length + ' 个像素'),
      table('已选像素', ['像素名称','像素 ID'], picked.map(item => [item.name || '名称未提供',item.pixelId])), alert);
    drawer.footer.replaceChildren(cancel(), review);
    target.focus();

    async function check() {
      if (review.disabled) return;
      invalidate();
      const active = new AbortController();
      request = active;
      review.disabled = true;
      alert.textContent = '正在核对目标 BM、所需投放权限和待接受协议…';
      try {
        const result = await model.review(target.value.trim(), {signal:active.signal});
        if (active.signal.aborted) return;
        if (result.ok) showReview(result);
        else { alert.textContent = result.message; review.disabled = false; }
      } catch (error) {
        if (!active.signal.aborted) { alert.textContent = error.message; review.disabled = false; }
      }
    }
  }

  function showReview(result) {
    drawer.heading.textContent = '确认 BM 间分享';
    const rows = result.rows.map(row => [row.name || '名称未提供',row.pixelId,
      el('div', {}, el('strong', {}, row.status === 'queued' ? '待提交' : '跳过'), el('p', {}, row.reason))]);
    alert.textContent = result.message || '';
    const confirm = button('share-confirm', '确认分享', () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        const batchId = model.confirm(result);
        drawer.close();
        onSubmitted(batchId);
      } catch (error) {
        alert.textContent = error.message;
      }
    }, true);
    confirm.disabled = !result.canConfirm;
    drawer.body.replaceChildren(source(),
      el('p', {}, '目标 BM ID · ', result.targetBmId),
      el('p', {}, '所需投放权限 · ', fixedPermissions),
      el('p', { class:'flow-summary' }, '已选 ' + rows.length + ' 个像素，待提交 ' + result.sendCount + ' 项，跳过 ' + (rows.length - result.sendCount) + ' 项。'),
      alert, table('逐项预查结果', ['像素名称','像素 ID','预查结果'], rows));
    drawer.footer.replaceChildren(cancel(), button('share-back', '返回修改', () => edit(result.targetBmId)), confirm);
  }
  edit('');
}

function showProgress({ model, context, signal, batchId, onCorrect }) {
  const life = new AbortController();
  const drawer = openDrawer({ title:'进度明细', signal, onClose:() => life.abort() });
  const host = el('div', {});
  const status = el('p', { role:'status' });
  drawer.body.replaceChildren(el('p', { class:'flow-summary' }, '来源 BM · ', sourceLabel(context)), status, host);
  const refresh = button('share-refresh', '刷新核验', async () => {
    refresh.disabled = true;
    status.textContent = '正在回查…';
    try { await model.refresh(batchId); status.textContent = '本次回查已结束。'; }
    catch (error) { status.textContent = error.message; }
    finally { refresh.disabled = false; }
  });
  drawer.footer.replaceChildren(button('share-close-progress', '关闭', drawer.close), refresh);
  renderBatchProgress(host, model.queue, { batchId, signal:life.signal, onCorrectTarget:batch => {
    try { model.correct(batch.id); }
    catch (error) { status.textContent = error.message; return; }
    drawer.close();
    onCorrect();
  }});
}

function mount({ root, adapter, context, signal, sessionSignal }) {
  const model = openShareWorkbench({ adapter, context, sessionSignal });
  const lifespan = AbortSignal.any([signal,sessionSignal]);
  const source = el('input', { id:'share-source', value:context.bmId, inputmode:'numeric', autocomplete:'off' });
  const pixel = el('input', { id:'share-pixel', type:'search', inputmode:'numeric', autocomplete:'off', placeholder:'留空查看全部' });
  const form = el('form', { id:'share-filter', class:'flow-toolbar', onsubmit:event => { event.preventDefault(); load(); } },
    el('label', { class:'flow-label' }, '来源 BM ID', source),
    el('label', { class:'flow-label' }, '像素 ID', pixel), el('button', { type:'submit' }, '查找 / 刷新'));
  const status = el('p', { id:'share-list-status', role:'status' });
  const list = el('div', {});
  const summary = el('span', { id:'share-selected-count', 'aria-live':'polite' });
  const other = el('p', { class:'progress-note' });
  const sourceControls = el('div', { class:'flow-toolbar' });
  const sourceStatus = el('p', { role:'status' });
  const progress = batchId => showProgress({ model, context, signal:lifespan, batchId, onCorrect:open });
  function open() {
    shareDrawer({ model, context, signal:lifespan, onSubmitted:progress, onClose:paintSelection });
  }
  const start = button('share-open', 'BM 间分享', open, true);
  const write = model.availability();
  let request;
  let loading = false;
  let checkingSource = false;
  const recheck = button('share-recheck-source','重新核实来源限制',async () => {
    if (checkingSource || recheck.disabled) return;
    checkingSource = true;
    recheck.disabled = true;
    sourceStatus.textContent = '正在核实来源限制…';
    try { sourceStatus.textContent = (await model.recheckSource()).message; }
    catch (error) { sourceStatus.textContent = error.message; }
    finally { checkingSource = false; if (!lifespan.aborted) paintSelection(); }
  });
  function paintSelection() {
    const count = model.selection().length;
    summary.textContent = '已选 ' + count + ' 个像素';
    const queue = model.queue.snapshot();
    if (queue.sourceRestriction) {
      const gate = model.sourceCheckAvailability();
      recheck.disabled = checkingSource || !!queue.busy || !gate.ok;
      sourceControls.replaceChildren(el('span', {}, '来源 BM 分享受限 · ', queue.sourceRestriction,
        gate.ok ? '' : ' · 来源限制核实不可用 · '+gate.message), recheck);
    } else sourceControls.replaceChildren();
    start.disabled = !count || loading || source.value.trim() !== context.bmId || !!queue.busy;
    other.hidden = !queue.hasOtherPaused;
    other.textContent = queue.hasOtherPaused ? '另一个账号或 BM 有暂停的批次。当前身份可新建批次。' : '';
  }
  root.replaceChildren(el('section', {class:'flow-panel'},
    el('h2', {}, '来源像素'), el('p', {class:'flow-summary'}, '来源 BM · ', sourceLabel(context)),
    form, status, list, sourceControls, sourceStatus,
    write.ok ? null : el('p', {class:'progress-note'}, '分享发送已停用 · ', write.message),
    el('div', {class:'flow-toolbar'}, summary, start, button('share-progress', '进度明细', () => progress())),
    other));
  const detach = model.queue.subscribe(paintSelection);
  lifespan.addEventListener('abort', () => { request?.abort(); detach(); }, {once:true});
  source.addEventListener('input', paintSelection);

  async function load() {
    request?.abort();
    const active = new AbortController();
    request = active;
    loading = true;
    paintSelection();
    list.replaceChildren();
    status.textContent = '正在读取像素列表…';
    try {
      const result = await model.load({sourceBmId:source.value.trim(), businessId:pixel.value.trim(), signal:active.signal});
      if (active.signal.aborted) return;
      status.textContent = result.message;
      const picked = new Set(model.selection().map(item => item.pixelId));
      const rows = result.items.map(item => {
        const id = item.businessId;
        const checkbox = el('input', { type:'checkbox', 'data-pixel-id':id, 'aria-label':'选择像素 ' + (id || '身份待核实'),
          checked:picked.has(id), disabled:!numeric(id || ''), onchange:() => {
            try { model.select(id, checkbox.checked); }
            catch (error) { checkbox.checked = false; status.textContent = error.message; }
            paintSelection();
          } });
        return [checkbox, item.name || '名称未提供', id || '身份待核实'];
      });
      if (rows.length) list.replaceChildren(table('可选择的来源像素', ['选择','像素名称','像素 ID'], rows));
    } catch (error) {
      if (!active.signal.aborted) status.textContent = error.message;
    } finally {
      if (!active.signal.aborted) { loading = false; paintSelection(); }
    }
  }
  return load();
}

export default { id:'share', label:'像素分享', roles:['A'], mount };
