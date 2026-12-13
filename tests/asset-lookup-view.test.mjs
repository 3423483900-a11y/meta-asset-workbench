import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

test('在像素管理「分享查询」分栏中可执行只读分享核验，并按编号查找像素与展开分页证据', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  assert.match(app.text('#feature-root'), /30006/);

  app.click('#pixel-action-query');
  await app.waitFor(() => Boolean(app.byId('pixel-query-target-bm')), { label: 'query pane open' });

  // 1) Read-only share evidence check
  app.input('#pixel-query-target-bm', '20002');
  app.input('#pixel-query-pixel-id', '30003');
  app.click('#pixel-query-submit');
  await app.waitFor(
    () => app.text('#pixel-query-result').includes('已具备权限'),
    { label: 'share evidence shown' }
  );

  // 2) Exact pixel lookup + Collapsible pagination evidence
  app.input('#pixel-lookup-id', '30006');
  app.click('#pixel-lookup-submit');
  await app.waitFor(
    () => app.text('#pixel-lookup-result').includes('30006') && app.text('#pixel-lookup-result').includes('分页证据'),
    { label: 'pixel lookup result shown' }
  );
  assert.ok(!app.text('#pixel-lookup-result').includes('30001'));

  app.click('#pixel-lookup-result [data-slot="pagination-evidence"] [data-slot="collapsible-trigger"]');
  await app.waitFor(
    () => app.text('#pixel-lookup-result [data-slot="pagination-evidence"]').includes('明确末页'),
    { label: 'pagination evidence expanded' }
  );
});

test('切换至 B 身份后可按编号查找广告账户，且关闭分栏与切换身份不遗留旧查询结果', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'B' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('#pixel-action-query');
  await app.waitFor(() => Boolean(app.byId('pixel-lookup-kind')), { label: 'lookup kind select ready' });

  app.input('#pixel-lookup-kind', 'accounts');
  app.input('#pixel-lookup-id', '40003');
  app.click('#pixel-lookup-submit');
  await app.waitFor(
    () => app.text('#pixel-lookup-result').includes('40003') && app.text('#pixel-lookup-result').includes('分页证据'),
    { label: 'ad account lookup result shown' }
  );
  assert.ok(!app.text('#pixel-lookup-result').includes('40001'));

  app.click('#inspector-close');
  await app.waitFor(() => !app.byId('right-inspector-pane'), { label: 'inspector closed' });

  await app.switchIdentity('A');
  assert.equal(app.byId('right-inspector-pane'), null);
});
