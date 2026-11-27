import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {withWorkbench,waitFor} from './chrome-driver.mjs';
import {controls} from './workbench-actions.mjs';

const dir=process.argv[2]||fileURLToPath(new URL('../extension/',import.meta.url));
await withWorkbench(dir,async open=>{
  let page=await open();
  let ui=controls(page);
  await ui.identity('A');
  await ui.button('像素分享');
  await ui.contains('#feature-root','30007');
  for(const id of ['30001','30003','30005','30006','30007']) await ui.click('input[data-pixel-id="'+id+'"]');
  async function review(){
    await ui.click('#share-open');
    await ui.input('#share-target','20002');
    await ui.click('#share-review');
    await waitFor('已核对预查并允许确认',()=>page.evaluate('Boolean(document.querySelector("#share-confirm:not(:disabled)"))'));
    const preview=await ui.text('dialog[open]');
    for(const status of ['已具备权限','权限待核验','待 B 接受']) assert.ok(preview.includes(status),status);
  }
  await review();
  await ui.click('dialog[open] header button');
  await review();
  await ui.click('#share-confirm');
  const row=(id,label)=>page.evaluate('[...document.querySelectorAll("dialog[open] tr")].some(r=>r.innerText.includes('+JSON.stringify(id)+')&&r.innerText.includes('+JSON.stringify(label)+'))');
  await waitFor('首颗新分享取得目标协议证据',()=>row('30006','待 B 接受'));
  await page.close();
  page=await open();
  ui=controls(page);
  await ui.button('像素分享');
  await ui.click('#share-progress');
  await ui.contains('dialog[open]','已暂停');
  assert.ok(await row('30007','未提交'));
  await ui.button('继续');
  await waitFor('余项分享后回查',()=>row('30007','待 B 接受'),15000);
  await ui.click('#share-refresh');
  await ui.contains('dialog[open]','本次回查已结束');
  for(const [id,status] of [['30001','待 B 接受'],['30003','已具备权限'],['30005','权限待核验'],['30006','待 B 接受']])
    assert.ok(await row(id,status),id+' '+status);
  console.log('A 端用 5 个像素核对四种权限／协议结果，取消后重开，确认、关闭暂停、重开继续及逐项回查通过。');
});
