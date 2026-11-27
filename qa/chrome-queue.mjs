import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { withWorkbench, waitFor } from './chrome-driver.mjs';

const extension = process.argv[2] || fileURLToPath(new URL('../extension/',import.meta.url));
await withWorkbench(extension, async open => {
  const page = await open();
  await page.evaluate("location.assign(chrome.runtime.getURL('labs/queue.html'))");
  const act = async (id,action) => page.evaluate('document.getElementById('+JSON.stringify(id)+')'+action);
  const progress = () => act('progress','.innerText');
  await waitFor('批次演练入口',()=>page.evaluate("Boolean(document.getElementById('start') && globalThis.document.body.dataset.ready)"));
  await act('start','.click()');
  await waitFor('首项提交',()=>page.evaluate("document.getElementById('sent').textContent !== '0'"));
  assert.equal(await page.evaluate(`(async () => {
    const prefix = 'pixel.batch.v1.fixture.70001.80001.assign.';
    const index = (await chrome.storage.local.get(prefix+'ids'))[prefix+'ids'];
    const key = prefix + index[0];
    const record = (await chrome.storage.local.get(key))[key];
    return record.items[0].pixelId === '81001' && record.items[0].sentAt > 0;
  })()`), true, '首个已发项须落入当前账号和 BM 的 Chrome 批次记录');
  await page.evaluate("(()=>{const copy=document.createElement('iframe');copy.id='duplicate';copy.src=location.href;document.body.append(copy)})()");
  await waitFor('重复打开时第二个宿主只能查看',()=>page.evaluate(
    "document.querySelector('#duplicate').contentDocument?.getElementById('progress')?.innerText.includes('另一工作台') && document.querySelector('#duplicate').contentDocument.getElementById('start').disabled"));
  assert.equal(await page.evaluate("document.querySelector('#duplicate').contentDocument.getElementById('sent').textContent"),'0');
  await page.evaluate("document.querySelector('#duplicate').remove()");
  await act('restart','.click()');
  await waitFor('重开后可继续',()=>page.evaluate("[...document.querySelectorAll('#progress button:enabled')].some(b=>b.textContent==='继续')"));
  const sent = await act('sent','.textContent');
  await act('identity',".value='other'");
  await act('identity',".dispatchEvent(new Event('change'))");
  assert.ok(!(await progress()).includes('81001'), '不同账号不得显示原像素明细');
  await act('identity',".value='initial'");
  await act('identity',".dispatchEvent(new Event('change'))");
  await waitFor('放弃未执行项',()=>page.evaluate("[...document.querySelectorAll('#progress button:enabled')].some(b=>b.textContent==='放弃未执行项')"));
  await page.evaluate("[...document.querySelectorAll('#progress button')].find(b=>b.textContent.includes('放弃未执行项')).click()");
  assert.equal(await act('sent','.textContent'),sent,'放弃不增加提交');
  await act('kind',".value='share'");
  await act('kind',".dispatchEvent(new Event('change'))");
  await waitFor('分享宿主取得执行权',()=>page.evaluate("!document.getElementById('start').disabled"));
  await act('result',".value='target-missing'");
  await act('start','.click()');
  await waitFor('目标 BM 明确查无，停止后续分享',async()=> (await progress()).includes('查询不到对应的 BM ID'));
  await page.evaluate("[...document.querySelectorAll('#progress button')].find(b=>b.textContent==='修正目标 BM').click()");
  await page.evaluate("document.querySelector('dialog input').value='80010'; document.querySelector('dialog footer button').click()");
  assert.match(await page.evaluate("document.querySelector('dialog').innerText"),/待提交 2 项，目标 BM 80010/);
  await page.evaluate("document.querySelector('dialog footer button').click()");
  await waitFor('修正后的目标应用到尚未执行项',async()=> (await progress()).includes('80010'));
  console.log('关闭、重新打开、账号隔离及放弃未执行项在真实 Chrome 工作台宿主通过。');
});
