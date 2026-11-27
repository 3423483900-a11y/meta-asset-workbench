import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {withWorkbench,waitFor} from './chrome-driver.mjs';
import {controls} from './workbench-actions.mjs';

const directory=process.argv[2]||fileURLToPath(new URL('../extension/',import.meta.url));
async function selectPairing(page,accounts) {
  const ui=controls(page);
  await ui.identity('B');
  await ui.choose('#scenario','history');
  await ui.button('接收共享协议');
  await ui.contains('#accept-list-status','未查到');
  await ui.button('分配给广告账户');
  await ui.contains('#feature-root','30004');
  await ui.input('#assign-pixel','30004');
  await page.evaluate('document.querySelector("#assign-filter").requestSubmit()');
  await waitFor('只列出筛选的像素',()=>page.evaluate('document.querySelectorAll("input[data-pixel-id]").length===1 && !!document.querySelector("input[data-pixel-id=\\"30004\\"]")'));
  await ui.input('#assign-pixel','');
  await page.evaluate('document.querySelector("#assign-filter").requestSubmit()');
  await ui.contains('#feature-root','30003');
  for(const id of ['30003','30004']) await ui.click('input[data-pixel-id="'+id+'"]');
  await ui.click('#assign-open');
  await ui.contains('dialog[open]','40004');
  assert.equal(await page.evaluate('document.querySelector(\'input[data-account-id="40003"]\').disabled'),true);
  for(const id of accounts) await ui.click('input[data-account-id="'+id+'"]');
  await waitFor('允许核对分配项',()=>page.evaluate('Boolean(document.querySelector("#assign-review:not(:disabled)"))'));
  await ui.click('#assign-review');
  await waitFor('允许确认分配',()=>page.evaluate('Boolean(document.querySelector("#assign-confirm:not(:disabled)"))'));
  return ui;
}
function row(page,pixel,account,outcome) {
  return page.evaluate('[...document.querySelectorAll("dialog[open] tr")].some(r=>'+
    [pixel,account,outcome].map(word=>'r.innerText.includes('+JSON.stringify(word)+')').join('&&')+')');
}

await withWorkbench(directory,async (open,openPeer)=>{
  let page=await open();
  let ui=await selectPairing(page,['40001','40002']);
  const preview=await ui.text('dialog[open]');
  assert.ok(preview.includes('已关联') && preview.includes('4') && preview.includes('3'));
  const peer=await openPeer();
  await ui.click('#assign-confirm');
  await waitFor('首个需要分配的组合已回查',async()=>await row(page,'30003','40002','已关联') || await row(page,'30004','40001','已关联'));
  const code=await peer.evaluate(`(async()=>{
    const {WorkbenchSession}=await import(chrome.runtime.getURL('session.mjs'));
    const session=new WorkbenchSession(()=>({
      availability:()=>({ok:true}),
      execute:async op=>op==='verifyIdentity' ? {ok:true,data:{role:'B',accountId:'10002',bmId:'20002'}} :
        {ok:false,code:'RATE_LIMITED',message:'测试平台要求暂停',retryAt:Date.now()+400}
    }));
    await session.verify({mode:'fixture'});
    return (await session.adapter.execute('readAgreementStatus',{agreementId:'50001'},session.context)).code;
  })()`);
  assert.equal(code,'RATE_LIMITED');
  await ui.contains('dialog[open]','已暂停',1300);
  await peer.close();
  await delay(5100);
  await ui.contains('dialog[open]','未提交');
  await page.close();
  page=await open();ui=controls(page);
  await ui.button('分配给广告账户');
  await ui.click('#assign-progress');
  await ui.contains('dialog[open]','已暂停');
  await ui.button('继续');
  await ui.contains('dialog[open]','执行结束',20000);
  for(const pixel of ['30003','30004']) for(const account of ['40001','40002'])
    assert.ok(await row(page,pixel,account,'已关联'));
  assert.ok(await row(page,'30003','40001','跳过'));
  console.log('无待接收协议的 B 端历史资产：两像素 × 两账户，跳过一个既有关联，另三项在重开继续后均回查到关联。');
});
await withWorkbench(directory,async open=>{
  const page=await open(),ui=await selectPairing(page,['40004','40002']);
  await ui.click('#assign-confirm');
  await ui.contains('dialog[open]','执行结束',22000);
  for(const pixel of ['30003','30004']) assert.ok(await row(page,pixel,'40002','已关联'));
  assert.ok(await row(page,'30003','40004','跳过') || await row(page,'30004','40004','跳过'));
  await ui.contains('dialog[open]','已停止接受分配');
  console.log('平台首次明确返回账户不可用后，剩余同账户项跳过，另一账户的两项均完成。');
});
