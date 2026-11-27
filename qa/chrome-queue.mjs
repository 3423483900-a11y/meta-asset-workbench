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
  await act('restart','.click()');
  await waitFor('重开后可继续',async()=> (await progress()).includes('继续'));
  const sent = await act('sent','.textContent');
  await act('identity',".value='other'");
  await act('identity',".dispatchEvent(new Event('change'))");
  assert.ok(!(await progress()).includes('81001'), '不同账号不得显示原像素明细');
  await act('identity',".value='initial'");
  await act('identity',".dispatchEvent(new Event('change'))");
  await waitFor('放弃未执行项',async()=> (await progress()).includes('放弃未执行项'));
  await page.evaluate("[...document.querySelectorAll('#progress button')].find(b=>b.textContent.includes('放弃未执行项')).click()");
  assert.equal(await act('sent','.textContent'),sent,'放弃不增加提交');
  console.log('关闭、重新打开、账号隔离及放弃未执行项在真实 Chrome 工作台宿主通过。');
});
