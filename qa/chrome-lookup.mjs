import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const dir = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(dir, async open => {
  const page = await open();
  const ui = controls(page);

  await ui.identity('A');
  await ui.openPixelsBlank();
  await ui.updatePixels();
  await ui.contains('#feature-root', '30006');

  await ui.clickWhenReady('#pixel-action-query');
  await waitFor('分享查询分栏打开', () =>
    page.evaluate('Boolean(document.getElementById("right-inspector-pane"))')
  );

  // Read-only share evidence check in default tab
  await ui.input('#pixel-query-target-bm', '20002');
  await ui.input('#pixel-query-pixel-id', '30003');
  await ui.click('#pixel-query-submit');
  await ui.contains('#pixel-query-result', '已具备权限');

  // Query pixel 30006 with pagination evidence in asset lookup section
  await ui.input('#pixel-lookup-id', '30006');
  await ui.click('#pixel-lookup-submit');
  await ui.contains('#pixel-lookup-result', '30006');
  await ui.contains('#pixel-lookup-result', '分页证据');
  await ui.click('#pixel-lookup-result [data-slot="pagination-evidence"] [data-slot="collapsible-trigger"]');
  await ui.contains('#pixel-lookup-result [data-slot="pagination-evidence"]', '明确末页');
  assert.ok(!(await ui.text('#pixel-lookup-result')).includes('30001'));
  await ui.click('#inspector-close');

  await ui.identity('B');
  await ui.openPixelsBlank();
  await ui.updatePixels();
  await ui.contains('#feature-root', '30003');

  await ui.clickWhenReady('#pixel-action-query');
  await waitFor('分享查询分栏打开', () =>
    page.evaluate('Boolean(document.getElementById("right-inspector-pane"))')
  );
  await ui.choose('#pixel-lookup-kind', 'accounts');
  await ui.input('#pixel-lookup-id', '40003');
  await ui.click('#pixel-lookup-submit');
  await ui.contains('#pixel-lookup-result', '40003');
  await ui.contains('#pixel-lookup-result', '分页证据');
  await ui.click('#pixel-lookup-result [data-slot="pagination-evidence"] [data-slot="collapsible-trigger"]');
  await ui.contains('#pixel-lookup-result [data-slot="pagination-evidence"]', '明确末页');
  assert.ok(!(await ui.text('#pixel-lookup-result')).includes('40001'));
  await ui.click('#inspector-close');

  console.log('在 V2 像素管理留白按需更新后，切换 A/B 身份并经「分享查询」验证只读分享核验、像素与广告账户业务编号查找及分页完整度证据均通过。');
});
