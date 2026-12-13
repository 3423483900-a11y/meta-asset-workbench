import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

async function selectPairing(page, accounts) {
  const ui = controls(page);
  await ui.identity('B', 'history');
  await ui.openPixelsBlank();

  await ui.clickWhenReady('#pixel-action-accept');
  await ui.contains('#pixel-accept-status', '未查到');
  await ui.click('#inspector-close');

  await ui.updatePixels();
  await ui.contains('#feature-root', '30004');

  await ui.input('#pixel-table-search', '30004');
  await waitFor('只列出筛选的像素 30004', () =>
    page.evaluate('document.querySelectorAll("input[data-pixel-id]").length === 1 && Boolean(document.querySelector("input[data-pixel-id=\\"30004\\"]"))')
  );
  await ui.input('#pixel-table-search', '');
  await ui.contains('#feature-root', '30003');

  for (const id of ['30003', '30004']) {
    await ui.click(`input[data-pixel-id="${id}"]`);
  }
  await ui.clickWhenReady('#pixel-action-assign');
  await ui.contains('#right-inspector-pane', '40004');
  assert.equal(await page.evaluate('document.querySelector(\'input[data-ad-account-id="40003"]\').disabled'), true);

  for (const id of accounts) {
    await ui.click(`input[data-ad-account-id="${id}"]`);
  }
  await waitFor('允许核对分配项', () =>
    page.evaluate('Boolean(document.querySelector("#pixel-assign-review:not(:disabled)"))')
  );
  await ui.click('#pixel-assign-review');
  await waitFor('允许确认分配', () =>
    page.evaluate('Boolean(document.querySelector("#pixel-assign-confirm:not(:disabled)"))')
  );
  return ui;
}

await withWorkbench(directory, async (open, openPeer) => {
  let page = await open();
  let ui = await selectPairing(page, ['40001', '40002']);
  const preview = await ui.text('#right-inspector-pane');
  assert.ok(preview.includes('已关联') && preview.includes('2 像素 × 2 广告账户') && preview.includes('待提交 3'));

  const peer = await openPeer();
  await ui.click('#pixel-assign-confirm');
  await waitFor('确认分配后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('首个需要分配的组合已回查', async () =>
    (await ui.inlineRow(['30003', '40002', '已关联'])) || (await ui.inlineRow(['30004', '40001', '已关联']))
  );

  const code = await peer.evaluate(`(async () => {
    const { WorkbenchSession } = await import(chrome.runtime.getURL('session.mjs'));
    const session = new WorkbenchSession(() => ({
      availability: () => ({ ok: true }),
      execute: async op => op === 'verifyIdentity'
        ? { ok: true, data: { role: 'B', accountId: '10002', bmId: '20002' } }
        : { ok: false, code: 'RATE_LIMITED', message: '测试平台要求暂停', retryAt: Date.now() + 400 }
    }));
    await session.verify({ mode: 'fixture' });
    return (await session.adapter.execute('readAgreementStatus', { agreementId: '50001' }, session.context)).code;
  })()`);
  assert.equal(code, 'RATE_LIMITED');
  await ui.contains('#right-inspector-pane', '已暂停', 1300);
  await peer.close();
  await delay(5100);
  await ui.contains('#right-inspector-pane', '未提交');

  await page.close();
  page = await open();
  ui = controls(page);
  await waitFor('重开后任务队列槽位自动回挂未完成分配批次', () =>
    page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount === "1"')
  );
  await ui.openOpsDrawer();
  await ui.contains('#right-inspector-pane', '已暂停');
  await ui.button('恢复批次', 'document.getElementById("right-inspector-pane")');
  await ui.contains('#right-inspector-pane', '已完成', 20000);

  for (const pixel of ['30003', '30004']) {
    for (const account of ['40001', '40002']) {
      assert.ok(await ui.opsRow([pixel, account, '已关联']), `${pixel}×${account} 应为已关联`);
    }
  }
  assert.ok(await ui.opsRow(['30003', '40001', '跳过']));
  console.log('无待接收协议的 B 端历史资产：两像素 × 两账户，跳过既有关联，限流暂停后经右侧「操作记录」抽屉恢复并全部回查到关联。');
});

await withWorkbench(directory, async open => {
  const page = await open();
  const ui = await selectPairing(page, ['40004', '40002']);
  await ui.click('#pixel-assign-confirm');
  await waitFor('确认分配后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await ui.contains('#right-inspector-pane', '执行结束', 22000);
  for (const pixel of ['30003', '30004']) {
    assert.ok(await ui.inlineRow([pixel, '40002', '已关联']), `${pixel}×40002 应为已关联`);
  }
  assert.ok((await ui.inlineRow(['30003', '40004', '跳过'])) || (await ui.inlineRow(['30004', '40004', '跳过'])));
  await ui.contains('#right-inspector-pane', '已停止接受分配');
  console.log('平台首次明确返回账户不可用后，剩余同账户项跳过，另一账户的两项均完成。');
});
