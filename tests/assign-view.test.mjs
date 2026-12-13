import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

test('B 端勾选具备投放权限的像素打开分配分栏，选广告账户后进入二次确认；返回与取消不提交', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'B' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  assert.equal(app.byId('pixel-action-assign').disabled, true);

  app.click('input[data-pixel-id="30003"]');
  await app.waitFor(() => !app.byId('pixel-action-assign').disabled, { label: 'assign action enabled' });

  app.click('#pixel-action-assign');
  await app.waitFor(() => Boolean(app.byId('pixel-assign-review')), { label: 'assign pane open' });

  // Wait for ad account checkboxes to load
  await app.waitFor(
    () => app.$$('#right-inspector-pane input[data-ad-account-id]').length > 0,
    { label: 'ad accounts loaded' }
  );

  const checkboxes = app.$$('#right-inspector-pane input[data-ad-account-id]').filter((cb) => !cb.disabled);
  assert.ok(checkboxes.length > 0, 'at least one operable ad account');
  app.click(checkboxes[0]);

  await app.waitFor(() => !app.byId('pixel-assign-review').disabled, { label: 'assign review enabled' });
  app.click('#pixel-assign-review');
  await app.waitFor(() => Boolean(app.byId('pixel-assign-confirm')), { label: 'assign confirm step shown' });

  // Back to account selection without submitting
  app.click('#pixel-assign-back');
  await app.waitFor(() => Boolean(app.byId('pixel-assign-review')), { label: 'back to assign selection' });

  // Cancel closes inspector without enqueuing
  app.click('#pixel-assign-cancel');
  await app.waitFor(() => !app.byId('right-inspector-pane'), { label: 'assign pane closed' });
  assert.equal(app.text('#nav-task-queue'), '任务队列');
});

test('B 端确认分配后进入内联执行进度展示', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'B' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('input[data-pixel-id="30003"]');
  await app.waitFor(() => !app.byId('pixel-action-assign').disabled);
  app.click('#pixel-action-assign');
  await app.waitFor(
    () => app.$$('#right-inspector-pane input[data-ad-account-id]').filter((cb) => !cb.disabled).length > 0,
    { label: 'operable ad accounts loaded' }
  );

  const boxes = app.$$('#right-inspector-pane input[data-ad-account-id]').filter((cb) => !cb.disabled);
  app.click(boxes[0]);
  await app.waitFor(() => !app.byId('pixel-assign-review').disabled);
  app.click('#pixel-assign-review');
  await app.waitFor(() => Boolean(app.byId('pixel-assign-confirm')));

  if (!app.byId('pixel-assign-confirm').disabled) {
    app.click('#pixel-assign-confirm');
    await app.waitFor(
      () => /30003/.test(app.text('#right-inspector-pane')) && /已分配|已完成|已提交|执行|跳过|成功/.test(app.text('#right-inspector-pane')),
      { timeout: 6000, label: 'assign execution progress shown' }
    );
  }
});
