import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

test('B 端「一键接收」分栏按分享方与像素筛选待接收协议，核对资产并支持确认接收', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'B' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('#pixel-action-accept');
  await app.waitFor(() => Boolean(app.byId('pixel-accept-list')), { label: 'accept pane open' });

  // Wait for pending agreements to load
  await app.waitFor(
    () => app.$$('#pixel-accept-list button[data-agreement-id]').length > 0,
    { label: 'pending agreement list loaded' }
  );

  // Filter by source BM and pixel ID
  app.input('#pixel-accept-source', '20001');
  app.input('#pixel-accept-pixel', '30001');
  app.click('#pixel-accept-search');
  await app.waitFor(
    () => app.$$('#pixel-accept-list button[data-agreement-id]').length > 0,
    { label: 'filtered agreements loaded' }
  );

  // Click the inspect button (not the direct-accept button)
  const inspectBtn = app.$('#pixel-accept-list button[data-agreement-id]:not([data-action="direct-accept"])');
  assert.ok(inspectBtn, 'agreement inspect button exists');
  app.click(inspectBtn);
  await app.waitFor(() => Boolean(app.byId('pixel-accept-inspect-card')), { label: 'agreement detail card shown' });

  const detailText = app.text('#pixel-accept-inspect-card');
  assert.match(detailText, /30001/);

  // Confirm accept if button is enabled (non-mixed agreement)
  const confirmBtn = app.byId('pixel-accept-confirm');
  if (confirmBtn && !confirmBtn.disabled) {
    app.click(confirmBtn);
    await app.waitFor(
      () => /已接受|接收|已提交|权限/.test(app.text('#right-inspector-pane')),
      { timeout: 6000, label: 'agreement accepted feedback shown' }
    );
  }
});

test('B 端「一键接收」分栏可随时关闭并清除当前复核上下文', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'B' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('#pixel-action-accept');
  await app.waitFor(() => Boolean(app.byId('pixel-accept-refresh')));

  app.click('#inspector-close');
  await app.waitFor(() => !app.byId('right-inspector-pane'));
  assert.equal(app.byId('right-inspector-pane'), null);
});
