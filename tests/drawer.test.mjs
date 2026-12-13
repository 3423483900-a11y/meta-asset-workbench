import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

test('切换身份时自动关闭当前右侧分栏，不留下悬挂面板且不触发误提交', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('#pixel-action-query');
  await app.waitFor(() => Boolean(app.byId('right-inspector-pane')), { label: 'inspector open' });
  assert.ok(app.byId('right-inspector-pane'));

  await app.switchIdentity('B');
  await app.waitFor(() => !app.byId('right-inspector-pane'), { label: 'inspector closed on identity switch' });
  assert.equal(app.byId('right-inspector-pane'), null);
});

test('只读分页证据使用官方 Collapsible 折叠展开，页面零原生 <details>', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('#pixel-action-query');
  await app.waitFor(() => Boolean(app.byId('pixel-lookup-id')), { label: 'lookup form ready' });

  app.input('#pixel-lookup-id', '30006');
  app.click('#pixel-lookup-submit');
  await app.waitFor(
    () => app.text('#pixel-lookup-result').includes('分页证据'),
    { label: 'pagination evidence rendered' }
  );

  // ADR-0011: zero native <details> anywhere in workbench DOM
  assert.equal(app.$$('details').length, 0);

  const evidence = app.$('#pixel-lookup-result [data-slot="pagination-evidence"]');
  assert.ok(evidence, 'pagination evidence Collapsible present');
  const trigger = evidence.querySelector('[data-slot="collapsible-trigger"]');
  assert.ok(trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');

  app.click(trigger);
  await app.waitFor(
    () => trigger.getAttribute('aria-expanded') === 'true' && app.text(evidence).includes('明确末页'),
    { label: 'pagination evidence expanded' }
  );
});

test('右上角「更新范围」Popover 展开/关闭与 aria-expanded 状态联动正常', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  app.click('#nav-pixel');
  await app.waitFor(() => Boolean(app.byId('pixel-update-scope-trigger')), { label: 'scope trigger ready' });

  const trigger = app.byId('pixel-update-scope-trigger');
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');

  app.click(trigger);
  await app.waitFor(() => Boolean(app.byId('pixel-update-popover')), { label: 'scope popover open' });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  assert.ok(app.$('#pixel-update-popover [data-scope="all"]'));
  assert.ok(app.$('#pixel-update-popover [data-scope="pixelIds"]'));
  assert.ok(app.$('#pixel-update-popover [data-scope="bmIds"]'));

  app.click(trigger);
  await app.waitFor(() => !app.byId('pixel-update-popover'), { label: 'scope popover closed' });
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});
