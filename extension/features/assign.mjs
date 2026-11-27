import {el, openDrawer} from '../ui/controls.js';
import {renderBatchProgress} from '../ui/batch-progress.mjs';
import {openAssignWorkbench} from './assign-workbench.mjs';
export {fixtureHandlers} from './assign-fixtures.mjs';

const button = (id,text,onclick,primary=false) =>
  el('button',{id,type:'button',onclick,class:primary?'flow-primary':undefined},text);
const bmLabel = context => context.bmName ? context.bmName+'（'+context.bmId+'）' : context.bmId;
const bmSummary = context => el('p',{class:'flow-summary'},'接收方 BM · '+bmLabel(context));

function table(label,headings,rows) {
  return el('div',{class:'flow-table-scroll'},el('table',{class:'flow-table','aria-label':label},
    el('thead',{},el('tr',{},headings.map(title=>el('th',{scope:'col'},title)))),
    el('tbody',{},rows.map(cells=>el('tr',{},cells.map(cell=>el('td',{},cell)))))));
}

function assignmentDrawer({model,context,signal,onSubmitted}) {
  let request;
  const chosen=new Set();
  function invalidate() {
    request?.abort();
    model.cancel();
  }
  const drawer=openDrawer({title:'选择广告账户',signal,onClose:invalidate});
  const cancel=button('assign-cancel','取消',drawer.close);
  const status=el('p',{role:'status'});

  async function edit() {
    invalidate();
    const active=new AbortController();
    request=active;
    drawer.heading.textContent='选择广告账户';
    const pixels=model.selection();
    const accounts=el('div',{});
    const review=button('assign-review','核对分配项',inspect,true);
    review.disabled=true;
    status.textContent='正在读取当前 BM 的广告账户及状态…';
    drawer.body.replaceChildren(bmSummary(context),el('h3',{},'已选像素'),
      table('本批像素',['名称','业务编号'],pixels.map(row=>[row.name||'名称未提供',row.pixelId])),
      el('h3',{},'目标广告账户'),status,accounts);
    drawer.footer.replaceChildren(cancel,button('assign-refresh-accounts','刷新账户',edit),review);
    try {
      const result=await model.loadAccounts({signal:active.signal});
      if (active.signal.aborted) return;
      const eligible=new Set(result.items.filter(item=>item.eligible).map(item=>item.businessId));
      for (const id of chosen) if (!eligible.has(id)) chosen.delete(id);
      const rows=result.items.map(item=>{
        const id=item.businessId;
        const box=el('input',{type:'checkbox','data-account-id':id,'aria-label':'选择广告账户 '+(id||'身份待核实'),
          checked:chosen.has(id),disabled:!item.eligible,onchange:()=>{
            invalidate();
            if (box.checked) chosen.add(id); else chosen.delete(id);
            status.textContent=result.message;
            review.disabled=!chosen.size;
          }});
        return [box,item.name||'名称未提供',id||'身份待核实',item.reason];
      });
      status.textContent=result.message;
      if (rows.length) accounts.replaceChildren(table('当前 BM 的广告账户',['选择','账户名称','业务编号','状态'],rows));
      review.disabled=!chosen.size;
    } catch (error) {if (!active.signal.aborted) status.textContent=error.message;}

    async function inspect() {
      if (review.disabled) return;
      invalidate();
      const read=new AbortController();
      request=read;
      review.disabled=true;
      status.textContent='正在核对分配项及写前关联…';
      try {
        const result=await model.review([...chosen],{signal:read.signal});
        if (read.signal.aborted) return;
        if (result.ok) showReview(result);
        else {status.textContent=result.message;review.disabled=!chosen.size;}
      } catch (error) {
        if (!read.signal.aborted) {status.textContent=error.message;review.disabled=!chosen.size;}
      }
    }
  }

  function showReview(result) {
    drawer.heading.textContent='确认分配给广告账户';
    const confirm=button('assign-confirm','确认分配',()=>{
      if (confirm.disabled) return;
      confirm.disabled=true;
      try {
        const batchId=model.confirm(result);
        drawer.close();
        onSubmitted(batchId);
      } catch (error) { status.textContent=error.message; }
    },true);
    confirm.disabled=!result.canConfirm;
    status.textContent=result.message;
    const rows=result.rows.map(row=>[
      el('div',{},row.name||'名称未提供',el('div',{},row.pixelId)),
      el('div',{},row.accountName||'名称未提供',el('div',{},row.targetId)),
      el('div',{},el('strong',{},row.status==='queued'?'待提交':'跳过'),el('div',{},row.reason))
    ]);
    drawer.body.replaceChildren(bmSummary(context),
      el('p',{class:'flow-summary',id:'assign-summary'},
        result.pixelCount+' 个像素 × '+result.accountCount+' 个广告账户 = '+result.total+' 个分配项',el('br'),
        '已关联 '+result.linkedCount+' 项，实际待提交 '+result.sendCount+' 项。'),
      table('分配项及写前关联',['像素','广告账户','写前核对'],rows),status);
    drawer.footer.replaceChildren(cancel,button('assign-back','返回修改',edit),confirm);
  }
  edit();
}

function progressDrawer({model,context,signal,batchId}) {
  const life=new AbortController();
  const drawer=openDrawer({title:'进度明细',signal,onClose:()=>life.abort()});
  const host=el('div',{});
  drawer.body.replaceChildren(bmSummary(context),host);
  drawer.footer.replaceChildren(button('assign-close-progress','关闭',drawer.close));
  renderBatchProgress(host,model.queue,{batchId,signal:life.signal});
}

function mount({root,adapter,context,signal,sessionSignal}) {
  const model=openAssignWorkbench({adapter,context,sessionSignal});
  const life=AbortSignal.any([signal,sessionSignal]);
  const pixel=el('input',{id:'assign-pixel',type:'search',inputmode:'numeric',autocomplete:'off',placeholder:'留空查看全部'});
  const form=el('form',{id:'assign-filter',class:'flow-toolbar',onsubmit:event=>{event.preventDefault();load();}},
    el('label',{class:'flow-label'},'像素业务编号',pixel),
    el('button',{id:'assign-search',type:'submit'},'查找 / 刷新'));
  const scope=el('p',{id:'assign-scope',class:'flow-hint'});
  const status=el('p',{id:'assign-list-status',role:'status'});
  const list=el('div',{id:'assign-list'});
  const summary=el('span',{'aria-live':'polite'});
  const paused=el('p',{class:'progress-note'});
  const other=el('p',{class:'progress-note'});
  const progress=batchId=>progressDrawer({model,context,signal:life,batchId});
  const open=button('assign-open','选择广告账户',()=>assignmentDrawer({model,context,signal:life,onSubmitted:progress}),true);
  const limitation=el('p',{class:'progress-note'});
  let request;
  let loading=false;
  function selectionChanged() {
    const count=model.selection().length;
    summary.textContent='已选 '+count+' 个像素';
    const state=model.queue.snapshot();
    open.disabled=!count || loading || !!state.busy;
    const pausedCount=state.batches.filter(batch=>batch.status==='paused').length;
    paused.hidden=!pausedCount;
    paused.textContent=pausedCount?'当前身份有 '+pausedCount+' 个暂停的广告账户分配批次。在进度明细中可继续或放弃未执行项。':'';
    other.hidden=!state.hasOtherPaused;
    other.textContent=state.hasOtherPaused?'另一个账号或 BM 有暂停的批次。当前身份可新建批次。':'';
    const gate=model.availability();
    limitation.hidden=gate.ok;
    limitation.textContent=gate.ok?'':'广告账户分配发送已停用 · '+gate.message;
  }
  root.replaceChildren(el('section',{class:'flow-panel'},el('h2',{},'接收方像素'),bmSummary(context),
    form,scope,status,list,limitation,el('div',{class:'flow-toolbar'},summary,open,
      button('assign-progress','进度明细',()=>progress())),paused,other));
  const detach=model.queue.subscribe(selectionChanged);
  life.addEventListener('abort',()=>{request?.abort();detach();},{once:true});

  async function load() {
    request?.abort();
    const active=new AbortController();
    request=active;
    const businessId=pixel.value.trim();
    loading=true;
    selectionChanged();
    list.replaceChildren();
    scope.textContent='接收方 BM '+context.bmId+' · '+(businessId?'像素业务编号 '+businessId:'当前可见的全部像素');
    status.textContent='正在读取像素及投放权限…';
    try {
      const result=await model.loadPixels({businessId,signal:active.signal});
      if (active.signal.aborted) return;
      const selected=new Set(model.selection().map(item=>item.pixelId));
      const rows=result.items.map(item=>{
        const id=item.businessId;
        const check=el('input',{type:'checkbox','data-pixel-id':id,'aria-label':'选择像素 '+(id||'身份待核实'),
          checked:selected.has(id),disabled:!item.eligible,onchange:()=>{
            try { model.selectPixel(id,check.checked); }
            catch (error) { check.checked=false;status.textContent=error.message; }
            selectionChanged();
          }});
        return [check,item.name||'名称未提供',id||'身份待核实',item.reason];
      });
      status.textContent=result.message;
      if (rows.length) list.replaceChildren(table('接收方可见像素',['选择','像素名称','业务编号','投放权限'],rows));
    } catch (error) { if (!active.signal.aborted) status.textContent=error.message; }
    finally { if (!active.signal.aborted) {loading=false;selectionChanged();} }
  }
  return load();
}

export default {id:'assign',label:'分配给广告账户',roles:['B'],mount};
