import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const dir = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(dir, async open => {
  let page = await open();
  let ui = controls(page);

  await ui.identity('A');
  await ui.openPixelsBlank();
  await ui.updatePixels();
  await ui.contains('#feature-root', '30007');

  for (const id of ['30001', '30003', '30005', '30006', '30007']) {
    await ui.click(`input[data-pixel-id="${id}"]`);
  }

  async function review() {
    await ui.clickWhenReady('#pixel-action-share');
    await waitFor('输入目标 BM ID', () => page.evaluate('Boolean(document.getElementById("pixel-share-target"))'));
    await ui.input('#pixel-share-target', '20002');
    await ui.clickWhenReady('#pixel-share-review');
    await waitFor('已核对预查并允许确认', () =>
      page.evaluate('Boolean(document.querySelector("#pixel-share-confirm:not(:disabled)"))')
    );
    const preview = await ui.text('#right-inspector-pane');
    for (const status of ['已具备权限', '权限待核验', '待 B 接受', '可提交']) {
      assert.ok(preview.includes(status), `预检抽屉缺少状态：${status}`);
    }
  }

  await review();
  await ui.click('#inspector-close');
  await waitFor('取消后关闭分享分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  await review();
  await ui.click('#pixel-share-confirm');

  await waitFor('确认分享后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('首颗新分享取得目标协议证据', () => ui.inlineRow(['30006', '待 B 接受']));

  await ui.button('暂停', 'document.getElementById("right-inspector-pane")');
  await ui.contains('#right-inspector-pane', '已暂停');
  assert.ok(await ui.inlineRow(['30007', '未提交']));

  await page.close();
  page = await open();
  ui = controls(page);
  await waitFor('重开后任务队列槽位自动回挂未完成批次计数', () =>
    page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount === "1"')
  );
  await ui.openOpsDrawer();
  await ui.contains('#right-inspector-pane', '已暂停');
  assert.ok(await ui.opsRow(['30007', '未提交']));

  await ui.button('恢复批次', 'document.getElementById("right-inspector-pane")');
  await waitFor('余项分享后回查', () => ui.opsRow(['30007', '待 B 接受']), 15000);
  await ui.contains('#right-inspector-pane', '已完成', 15000);

  await ui.button('回查结果', 'document.getElementById("right-inspector-pane")');
  await ui.contains('#right-inspector-pane', '回查完成');

  for (const [id, status] of [
    ['30001', '待 B 接受'],
    ['30003', '已具备权限'],
    ['30005', '权限待核验'],
    ['30006', '待 B 接受'],
    ['30007', '待 B 接受']
  ]) {
    assert.ok(await ui.opsRow([id, status]), `未观测到回查行 ${id} ${status}`);
  }
  await ui.button('↻ 刷新', 'document.getElementById("right-inspector-pane")');
  await ui.contains('#right-inspector-pane', '核验于');
  console.log('A 端在 V2.1 像素管理用 5 个像素核对 4 态预检，取消重开，确认后就地执行暂停、重开经右侧「操作记录」恢复、回查及单条刷新全部通过。');
});
