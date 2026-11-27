import {el, openDrawer} from '../ui/controls.js';
import {openAcceptWorkbench} from './accept-workbench.mjs';
import {permissionNames} from './receiver-permissions.mjs';
export {fixtureHandlers} from './accept-fixtures.mjs';

const button = (id, label, onclick, attrs = {}) => el('button', {type:'button', id, onclick, ...attrs}, label);
const labelBm = (name, id) => name ? name + '（' + id + '）' : id || '待核实';
const assetTypes = new Map([['pixel','像素'],['page','主页'],['adAccount','广告账户']]);

function table(label, headings, rows) {
  return el('div', {class:'flow-table-scroll'}, el('table', {class:'flow-table', 'aria-label':label},
    el('thead', {}, el('tr', {}, headings.map(title => el('th', {scope:'col'}, title)))),
    el('tbody', {}, rows.map(cells => el('tr', {}, cells.map(value => el('td', {}, value)))))));
}

function receipt(record) {
  const permission = value => value === true ? '已具备' : value === false ? '缺少' : '待核验';
  const accepted = record.state === 'accepted';
  const rejected = record.state === 'rejected';
  const protocolState = accepted ? '协议已接受' : rejected ? '明确拒绝' : '结果待核验';
  const rows = record.pixels.map(pixel => {
    const state = accepted ? pixel.granted ? '已完成' : '已接受，待验证' : '未确认接受';
    const reason = (pixel.reason || '').replace(/^已接受，待验证 · /u, '');
    return [el('div', {}, pixel.name || '名称未提供', el('p', {}, pixel.pixelId)),
      el('div', {}, el('strong', {}, state), reason && reason !== state ? el('p', {}, reason) : null),
      el('div', {}, Object.entries(permissionNames).map(([key,name]) =>
        el('p', {}, name + ' · ' + permission(pixel.permissions?.[key]))))];
  });
  const time = stamp => new Date(stamp).toLocaleString('zh-CN', {hour12:false});
  return el('article', {class:'flow-progress-card'},
    el('h3', {}, '协议 ' + record.agreementId),
    el('p', {}, '分享方 BM ' + record.sourceBmId + ' → 接收方 BM ' + record.targetBmId),
    el('p', {class:'flow-summary'}, el('strong', {}, protocolState), el('br'), record.message || ''),
    el('p', {}, '回执编号 · ' + (record.receiptId || '未取得')),
    record.receiptMessage && record.receiptMessage !== record.message ?
      el('p', {}, '提交时回执 · ' + record.receiptMessage) : null,
    el('small', {}, '提交时间 · ' + time(record.sentAt),
      record.checkedAt ? '　最近核验 · ' + time(record.checkedAt) : ''),
    el('h4', {}, '逐像素权限'), table('像素投放权限', ['像素','状态','权限明细'], rows));
}

function showProgress(model, signal, agreementId) {
  const drawer = openDrawer({title:'进度明细', signal});
  const content = el('div', {});
  const status = el('p', {role:'status'});
  const records = () => model.records().filter(row => !agreementId || row.agreementId === agreementId);
  const refresh = button('accept-refresh', '刷新核验', async () => {
    if (refresh.disabled) return;
    refresh.disabled = true;
    status.textContent = '正在回查协议及像素权限…';
    try {
      for (const record of records()) {
        if (!drawer.dialog.open || signal.aborted) return;
        await model.refresh(record.agreementId);
      }
      status.textContent = '本次回查已结束。';
    } catch (error) { status.textContent = error.message; }
    finally { if (drawer.dialog.open) render(); }
  });
  function render() {
    const entries = records();
    refresh.disabled = !entries.length;
    content.replaceChildren(...(entries.length ? entries.map(receipt) :
      [el('p', {class:'flow-empty'}, '当前账号和 BM 暂无协议接受记录。')]));
  }
  drawer.body.replaceChildren(status,content);
  drawer.footer.replaceChildren(button('accept-close-progress', '关闭', drawer.close), refresh);
  render();
}

function showAgreement({model, context, item, signal, onSubmitted}) {
  const life = new AbortController();
  const drawer = openDrawer({title:'核对共享协议', signal, onClose:() => {
    life.abort(); model.cancel();
  }});
  const status = el('p', {id:'accept-status',role:'status'});
  const cancel = () => button('accept-cancel','取消',drawer.close);
  const reload = () => button('accept-reload','刷新清单',inspect);
  function title(text) {
    drawer.heading.textContent = text;
    drawer.dialog.setAttribute('aria-label', text);
  }
  function scope(review) {
    return el('div', {class:'flow-summary'},
      el('strong', {}, '协议 ' + review.agreementId),
      el('p', {}, '分享方 BM · ' + labelBm(review.sourceBmName,review.sourceBmId)),
      el('p', {}, '接收方 BM · ' + labelBm(context.bmName,context.bmId)));
  }
  function renderReview(review, confirmStep = false) {
    title(confirmStep ? '确认接受整份协议' : '核对共享协议');
    const write = model.availability();
    const permitted = review.eligible && write.ok;
    const arm = () => {
      if (permitted && model.arm(review)) renderReview(review,true);
      else status.textContent = model.availability().message || '核对已过期，请刷新清单。';
    };
    const accept = '接受此协议（' + review.assets.filter(asset => asset.assetType === 'pixel').length + ' 个像素）';
    const submit = button(confirmStep ? 'accept-confirm' : 'accept-review', accept,
      confirmStep ? () => confirm(review,submit) : arm, {disabled:!permitted,class:'flow-primary'});
    const details = table('整份协议资产清单', ['资产类型','名称','业务编号'], review.assets.map(asset => [
      assetTypes.get(asset.assetType) || asset.assetType || '类型待核实', asset.name || '名称未提供', asset.businessId || '编号待核实'
    ]));
    const changes = review.changes?.length ? el('section', {class:'progress-note',role:'status'},
      el('h3', {}, '协议内容已变化'), el('ul', {}, review.changes.map(change => el('li', {}, change)))) : null;
    status.textContent = review.message || (write.ok ? '' : '协议接受不可用 · ' + write.message);
    drawer.body.replaceChildren(scope(review), ...(changes ? [changes] : []), el('h3', {}, '整份协议的资产清单'), details, status);
    drawer.footer.replaceChildren(cancel(), ...(confirmStep ? [] : [reload()]), submit);
    if (confirmStep) submit.focus();
  }
  async function confirm(review, submit) {
    if (submit.disabled || life.signal.aborted) return;
    submit.disabled = true;
    status.textContent = '正在重读协议和整份资产清单…';
    try {
      const result = await model.confirm(review,{signal:life.signal});
      if (life.signal.aborted) return;
      if (result.kind === 'sent') {
        drawer.close();
        onSubmitted(result.record.agreementId);
      } else if (result.review) {
        const confirmAgain = result.kind === 'changed' && result.review.eligible && model.arm(result.review);
        renderReview(result.review,confirmAgain);
      } else {
        status.textContent = result.message || '核对已过期，请刷新清单。';
        drawer.footer.replaceChildren(cancel(),reload());
      }
    } catch (error) {
      if (!life.signal.aborted) {
        status.textContent = error.message;
        drawer.footer.replaceChildren(cancel(),reload());
      }
    }
  }
  async function inspect() {
    status.textContent = '正在读取协议和整份资产清单…';
    drawer.body.replaceChildren(scope(item), status);
    drawer.footer.replaceChildren(cancel());
    try {
      const review = await model.inspect(item,{signal:life.signal});
      if (!life.signal.aborted) renderReview(review);
    } catch (error) {
      if (life.signal.aborted) return;
      status.textContent = error.message;
      drawer.footer.replaceChildren(cancel(),reload());
    }
  }
  return inspect();
}

function mount({root,adapter,context,signal,sessionSignal}) {
  const model = openAcceptWorkbench({adapter,context,sessionSignal});
  const lifespan = AbortSignal.any([signal,sessionSignal]);
  const field = id => el('input', {id,type:'search',inputmode:'numeric',autocomplete:'off',placeholder:'留空查看全部'});
  const source = field('accept-source');
  const pixel = field('accept-pixel');
  const form = el('form', {id:'accept-filter',class:'flow-toolbar',
    onsubmit:event => { event.preventDefault(); load(); }},
    el('label', {class:'flow-label'}, '分享方 BM ID', source), el('label', {class:'flow-label'}, '像素 ID', pixel),
    el('button', {type:'submit',class:'flow-primary'}, '查找 / 刷新'));
  const status = el('p', {id:'accept-list-status',role:'status'});
  const results = el('div', {id:'accept-list'});
  const progress = id => showProgress(model,lifespan,id);
  const write = model.availability();
  root.replaceChildren(el('section', {class:'flow-panel'}, el('h2', {}, '待接收协议'),
    el('p', {class:'flow-summary'}, '接收方 BM · ' + labelBm(context.bmName, context.bmId)), form,
    status, results, write.ok ? null : el('p', {class:'progress-note'}, '协议接受不可用 · ' + write.message),
    button('accept-progress','进度明细',() => progress())));
  let request;
  lifespan.addEventListener('abort', () => request?.abort(), {once:true});
  async function load() {
    request?.abort();
    const active = new AbortController();
    request = active;
    const options = {signal:active.signal,sourceBmId:source.value.trim(),pixelId:pixel.value.trim()};
    status.textContent = '正在读取待接收协议…';
    results.replaceChildren();
    try {
      const response = await model.list(options);
      if (active.signal.aborted) return;
      status.textContent = response.message;
      const existing = new Set(model.records().map(record => record.agreementId));
      const rows = response.items.map(item => {
        const record = existing.has(item.agreementId);
        const open = button(null,record ? '查看进度' : '核对协议', () => {
          if (record) return progress(item.agreementId);
          showAgreement({model,context,item,signal:lifespan,onSubmitted:id => { progress(id); load(); }});
        }, {'data-agreement-id':item.agreementId,disabled:!item.agreementId});
        return [item.agreementId || '编号待核实', labelBm(item.sourceBmName,item.sourceBmId),
          item.pixelIds.join('、') || '未提供像素编号', open];
      });
      if (rows.length) results.replaceChildren(table('待接收协议', ['协议 ID','分享方 BM','像素 ID','操作'], rows));
    } catch (error) { if (!active.signal.aborted) status.textContent = error.message; }
  }
  return load();
}

export default {id:'accept',label:'接收共享协议',roles:['B'],mount};
