function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value') node[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  node.append(...children.flat(Infinity).filter(c => c != null && c !== false));
  return node;
}

const batchLabels = {running:'执行中',paused:'已暂停','target-missing':'已停止发送',
  'source-restricted':'来源 BM 分享受限',finished:'执行结束',abandoned:'已放弃未执行项'};
const itemLabels = {queued:'未提交','in-flight':'进行中',unknown:'结果待核验',success:'已处理',failed:'失败',skipped:'已跳过',abandoned:'已放弃'};
const shareOutcomes = {direct:'直接共享','merged-pending':'并入已有待接受协议','new-pending':'新建待接受协议',
  'pending-unclassified':'已有待处理请求，是否新建待核验'};
const button = (text,action) => el('button',{type:'button',onclick:action},text);
const time = stamp => new Date(stamp).toLocaleString('zh-CN',{hour12:false});

/** A view subscribes to an existing queue. Leaving a view only detaches its listener. */
export function renderBatchProgress(root, queue, {signal,onCorrectTarget,batchId}={}) {
  const paint = () => {
    if (signal?.aborted) return;
    const {batches,hasOtherPaused,busy,restoreError} = queue.snapshot();
    const view = document.createDocumentFragment();
    if (restoreError || busy) view.append(el('p',{class:'progress-note',role:'status'},restoreError || '同一批次正在另一工作台打开，当前只可查看进度。'));
    if (hasOtherPaused) view.append(el('p',{class:'progress-note'},'另一个账号或 BM 有暂停的批次。当前身份可新建批次。'));
    const visible = batches.filter(batch => !batchId || batch.id === batchId).reverse();
    if (!visible.length) view.append(el('p',{},'当前身份暂无批次。'));
    for (const batch of visible) {
      const unstarted=batch.items.some(row=>row.status==='queued');
      const unresolved=batch.items.some(row=>row.status==='unknown');
      const unverifiedRelations=batch.kind==='assign' && batch.items.some(row=>row.status==='skipped' && row.recheck);
      const count=batch.items.filter(row=>!['queued','in-flight','unknown'].includes(row.status)).length;
      const controls=el('div',{class:'flow-toolbar'});
      if (batch.status==='running') controls.append(button('暂停',()=>queue.pause(batch.id)));
      if (batch.status==='paused') controls.append(button('继续',()=>queue.resume(batch.id)));
      if (onCorrectTarget && batch.status==='target-missing' && unstarted) controls.append(button('修正目标 BM',()=>onCorrectTarget(batch)));
      if (['paused','target-missing','source-restricted'].includes(batch.status) && unstarted) controls.append(button('放弃未执行项',()=>queue.abandon(batch.id)));
      if (unverifiedRelations) controls.append(button('回查结果',()=>queue.refresh(batch.id)));
      else if (unresolved) controls.append(button('回查结果',()=>queue.check(batch.id)));
      if (busy) controls.querySelectorAll('button').forEach(control=>{control.disabled=true});
      const rows=batch.items.map(row=>el('tr',{},
        el('td',{},row.pixelId),el('td',{},row.targetId),
        el('td',{},el('strong',{},itemLabels[row.status]??row.status),row.reason?el('div',{},row.reason):null,
          shareOutcomes[row.shareOutcome]?el('div',{},'分享回执 · '+shareOutcomes[row.shareOutcome]+
            (row.pendingRequestId?' · '+row.pendingRequestId:'')):null,
          Number.isFinite(row.checkedAt)?el('small',{},'最近核验 '+time(row.checkedAt)):null)));
      view.append(el('article',{class:'flow-progress-card'},
        el('h3',{},(batch.kind==='share'?'BM 间分享':'广告账户分配')+' · '+(batchLabels[batch.status]??batch.status)),
        el('p',{},'已判定 '+count+' / '+batch.items.length+' 项',batch.reason?' · '+batch.reason:''),
        batch.retryAt?el('p',{},'平台要求等待至 '+time(batch.retryAt)):null,
        el('div',{class:'flow-table-scroll'},el('table',{class:'flow-table'},
          el('thead',{},el('tr',{},el('th',{},'像素 ID'),el('th',{},batch.kind==='share'?'目标 BM':'广告账户'),el('th',{},'结果'))),
          el('tbody',{},rows))),controls));
    }
    root.replaceChildren(view);
  };
  paint();
  const stop=queue.subscribe(paint);
  signal?.addEventListener('abort',stop,{once:true});
  return stop;
}
