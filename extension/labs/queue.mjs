import { openBatchQueue } from '../batch-queue.mjs';
import { renderBatchProgress } from '../ui/batch-progress.mjs';
import {el,openDrawer} from '../ui/controls.js';

const get = id => document.getElementById(id);
let queue, viewLife;
const alias = {initial:['70001','80001'],other:['70002','80001'],'other-bm':['70001','80002']};
const items = ['81001','81002'].flatMap(pixelId =>
  ['91001','91002'].map(targetId => ({pixelId,targetId})));
const shareItems = ['81001','81002','81003'].map(pixelId=>({pixelId,targetId:'80009'}));
let sent = 0;

function correct(batch) {
  const panel=openDrawer({title:'修正目标 BM',signal:viewLife.signal});
  const field=el('input',{type:'text',inputmode:'numeric','aria-label':'新的目标 BM ID'});
  const note=el('p',{role:'status'});
  const remaining=batch.items.filter(i=>i.status==='queued').length;
  panel.body.append(el('label',{},'新的目标 BM ID ',field),note);
  let confirmed='';
  const apply=el('button',{type:'button'},'核对');
  apply.onclick=()=>{
    if(!/^\d+$/.test(field.value) || batch.items.some(i=>i.targetId===field.value)){
      note.textContent='请填写一个不同的数字 BM ID。';return;
    }
    if(confirmed!==field.value){
      confirmed=field.value; note.textContent='待提交 '+remaining+' 项，目标 BM '+confirmed;
      apply.textContent='确认并继续';return;
    }
    queue.correctTarget(batch.id,confirmed);panel.close();
  };
  panel.footer.append(apply);
}

function reopen() {
  delete document.body.dataset.ready;
  viewLife?.abort();
  queue?.close();
  const [accountId,bmId] = alias[get('identity').value];
  queue = openBatchQueue({
    context:{mode:'fixture',accountId,bmId},kind:get('kind').value,storage:localStorage,
    submit:async item => {
      get('sent').textContent = String(++sent);
      let kind = get('result').value;
      if(kind==='target-missing' && item.targetId!=='80009') kind='success';
      await new Promise(resolve => setTimeout(resolve,80));
      return {kind,reason:kind === 'success' ? '已回查关联' : '演练：' + kind};
    },
    check:async () => ({kind:get('check-result').value,reason:'样本回查：'+get('check-result').selectedOptions[0].text})
  });
  viewLife = new AbortController();
  renderBatchProgress(get('progress'),queue,{signal:viewLife.signal,onCorrectTarget:correct});
  const current = queue;
  function enable() {
    if (current!==queue) return;
    const busy=Boolean(current.snapshot().busy);
    get('start').disabled=busy;
    if (!busy) document.body.dataset.ready='true';
  }
  enable();
  viewLife.signal.addEventListener('abort',current.subscribe(enable),{once:true});
}
get('start').addEventListener('click',()=>queue.start((get('kind').value==='assign'?items:shareItems).map(item=>({...item}))));
get('restart').addEventListener('click',reopen);
get('identity').addEventListener('change',reopen);
get('kind').addEventListener('change',reopen);
window.addEventListener('pagehide',()=>{viewLife?.abort();queue?.close()});
reopen();
