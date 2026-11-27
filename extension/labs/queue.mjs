import { openBatchQueue } from '../batch-queue.mjs';
import { renderBatchProgress } from '../ui/batch-progress.mjs';

const get = id => document.getElementById(id);
let queue, viewLife;
const alias = {initial:['70001','80001'],other:['70002','80001'],'other-bm':['70001','80002']};
const items = ['81001','81002'].flatMap(pixelId =>
  ['91001','91002'].map(targetId => ({pixelId,targetId})));
let sent = 0;

function reopen() {
  viewLife?.abort();
  queue?.close();
  const [accountId,bmId] = alias[get('identity').value];
  queue = openBatchQueue({
    context:{mode:'fixture',accountId,bmId},kind:'assign',storage:localStorage,
    submit:async item => {
      get('sent').textContent = String(++sent);
      const kind = get('result').value;
      await new Promise(resolve => setTimeout(resolve,80));
      return {kind,reason:kind === 'success' ? '已回查关联' : '演练：' + kind};
    },
    check:async () => ({kind:'success',reason:'样本已回查关联'})
  });
  viewLife = new AbortController();
  renderBatchProgress(get('progress'),queue,{signal:viewLife.signal});
}
get('start').addEventListener('click',()=>queue.start(items.map(item=>({...item}))));
get('restart').addEventListener('click',reopen);
get('identity').addEventListener('change',reopen);
window.addEventListener('pagehide',()=>{viewLife?.abort();queue?.close()});
reopen();
document.body.dataset.ready = 'true';
