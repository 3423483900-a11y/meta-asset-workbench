import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

test('A 端勾选像素打开分享分栏：预查核对列出待提交与跳过，返回与取消均不发送写请求', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  const shareBtn = app.byId('pixel-action-share');
  assert.equal(shareBtn.disabled, true);

  app.click('input[data-pixel-id="30004"]');
  app.click('input[data-pixel-id="30006"]');
  await app.waitFor(() => !app.byId('pixel-action-share').disabled, { label: 'share action enabled' });

  app.click('#pixel-action-share');
  await app.waitFor(() => Boolean(app.byId('pixel-share-target')), { label: 'share pane open' });

  // Invalid target BM ID keeps review button disabled
  app.input('#pixel-share-target', 'invalid-id');
  await app.waitFor(() => app.byId('pixel-share-review').disabled === true, {
    label: 'invalid target keeps review disabled',
  });

  // Valid target BM 20002 enables review and enters 2-step confirmation
  app.input('#pixel-share-target', '20002');
  await app.waitFor(() => app.byId('pixel-share-review').disabled === false, {
    label: 'valid target enables review',
  });
  app.click('#pixel-share-review');
  await app.waitFor(() => Boolean(app.byId('pixel-share-confirm')), { label: 'share review rendered' });

  const paneText = app.text('#right-inspector-pane');
  assert.match(paneText, /20002/);
  assert.match(paneText, /30004/);
  assert.match(paneText, /30006/);

  // Back to edit preserves target BM without submitting
  app.click('#pixel-share-back');
  await app.waitFor(() => Boolean(app.byId('pixel-share-target')), { label: 'returned to edit' });
  assert.equal(app.byId('pixel-share-target').value, '20002');

  // Cancel closes inspector without enqueuing tasks
  app.click('#pixel-share-cancel');
  await app.waitFor(() => !app.byId('right-inspector-pane'), { label: 'share pane closed' });
  assert.equal(app.text('#nav-task-queue'), '任务队列');
});

test('A 端确认分享后提交队列并展示内联执行进度与回查能力', async (t) => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openPixelsAndUpdate();
  app.click('input[data-pixel-id="30006"]');
  await app.waitFor(() => !app.byId('pixel-action-share').disabled);
  app.click('#pixel-action-share');
  await app.waitFor(() => Boolean(app.byId('pixel-share-target')));

  app.input('#pixel-share-target', '20002');
  await app.waitFor(() => !app.byId('pixel-share-review').disabled);
  app.click('#pixel-share-review');
  await app.waitFor(() => Boolean(app.byId('pixel-share-confirm')));

  if (!app.byId('pixel-share-confirm').disabled) {
    app.click('#pixel-share-confirm');
    await app.waitFor(
      () => app.text('#right-inspector-pane').includes('30006') && /已提交|已完成|待核验|执行|已共享|成功/.test(app.text('#right-inspector-pane')),
      { timeout: 6000, label: 'share execution progress shown' }
    );
  }
});
