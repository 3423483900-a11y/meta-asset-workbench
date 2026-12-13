import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(directory, async open => {
  let page = await open();
  let ui = controls(page);

  await ui.identity('B');
  await ui.openPixelsBlank();
  await ui.clickWhenReady('#pixel-action-accept');
  await ui.contains('#pixel-accept-list', '50002');

  await ui.click('button[data-agreement-id="50002"]:not([data-action="direct-accept"])');
  await ui.contains('#pixel-accept-status', 'Meta 后台');
  assert.equal(await page.evaluate('Boolean(document.querySelector("#pixel-accept-confirm:not(:disabled)"))'), false);

  await ui.input('#pixel-accept-pixel', '30002');
  await ui.click('#pixel-accept-search');
  await waitFor('按 30002 筛选出协议 50001 并排除 50002', () =>
    page.evaluate(`(() => {
      const txt = document.getElementById('pixel-accept-list')?.innerText ?? '';
      return txt.includes('50001') && !txt.includes('50002');
    })()`)
  );
  assert.equal(
    await page.evaluate('Boolean(document.querySelector(\'button[data-action="direct-accept"][data-agreement-id="50001"]:not(:disabled)\'))'),
    true,
    '纯像素待接收协议 50001 应提供插件内「一键接收」入口'
  );

  await ui.click('button[data-agreement-id="50001"]:not([data-action="direct-accept"])');
  await ui.contains('#pixel-accept-inspect-card', '30001');
  await ui.contains('#pixel-accept-inspect-card', '30002');
  await waitFor('允许确认接受协议 50001', () =>
    page.evaluate('Boolean(document.querySelector("#pixel-accept-confirm:not(:disabled)"))')
  );

  await ui.click('#pixel-accept-confirm');
  await ui.contains('#pixel-accept-records', '已接受·待验证');
  await ui.contains('#pixel-accept-records', '已完成');

  await ui.click('#pixel-accept-refresh');
  await waitFor('刷新后两颗像素均已完成', () =>
    page.evaluate('(document.getElementById("pixel-accept-records")?.innerText.split("已完成").length ?? 0) >= 3')
  );

  await page.close();
  page = await open();
  ui = controls(page);
  await waitFor('重开后像素管理入口就绪', () =>
    page.evaluate('Boolean(document.querySelector("#nav-pixel:not(:disabled)"))')
  );
  if (!(await page.evaluate('Boolean(document.getElementById("pixel-action-accept")?.getClientRects().length)'))) {
    await ui.nav('pixel');
  }
  await ui.clickWhenReady('#pixel-action-accept');
  await ui.contains('#pixel-accept-records', '50001');
  await waitFor('重开后保留两颗像素已完成记录', () =>
    page.evaluate('(document.getElementById("pixel-accept-records")?.innerText.split("已完成").length ?? 0) >= 3')
  );
  console.log('B 端在 V2 像素管理「待接受核验」抽屉拦截混合协议，按 30002 筛选核对协议 50001，接受、逐项回查至已完成及重开后进度保留均通过。');
});
