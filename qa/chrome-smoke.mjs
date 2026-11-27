import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(directory, async open => {
  const first = await open();
  await first.refocus();
  await first.close();
  const page = await open();
  assert.notEqual(first.id, page.id);
  console.log('图标首次打开、切换后聚焦原标签、关闭后重新打开均通过。');

  const text = id => page.evaluate('document.getElementById(' + JSON.stringify(id) + ').innerText');
  async function select(id, value) {
    await page.evaluate('(() => { const select = document.getElementById(' + JSON.stringify(id) + ');' +
      'select.value = ' + JSON.stringify(value) + '; select.dispatchEvent(new Event("change", { bubbles: true })); })()');
  }
  async function waitText(id, expected) {
    await waitFor(id + ' 出现 ' + expected, async () => (await text(id)).includes(expected));
  }
  async function expectIdentity(accountId, bmId) {
    await waitFor('账号与 BM 核验', async () =>
      (await text('account-id')) === accountId && (await text('bm-id')) === bmId);
  }
  await waitFor('初次环境核验完成', async () => !(await text('mode-badge')).includes('正在读取'));
  await select('mode', 'fixture');
  await select('identity', 'A');
  await select('scenario', 'verified');
  await waitText('mode-badge', '测试');
  await expectIdentity('10001', '20001');
  await select('identity', 'B');
  await expectIdentity('10002', '20002');
  for (const [scenario, message] of [['missing', '缺少账号授权'], ['expired', '账号授权已失效'], ['unknown-bm', '当前 BM 无法核实']]) {
    await select('scenario', scenario);
    await waitText('verification-message', message);
    await waitText('verification-status', '身份未核实');
    assert.equal(await text('bm-id'), '—');
    assert.equal(await text('account-id'), scenario === 'unknown-bm' ? '10002' : '—');
    assert.equal(await page.evaluate('document.querySelectorAll("#feature-nav button:enabled").length'), 0);
  }
  await select('scenario', 'verified');
  await expectIdentity('10002', '20002');
  await page.evaluate('document.getElementById("verify").click()');
  await expectIdentity('10002', '20002');
  console.log('A/B 身份切换、授权缺失、授权失效、当前 BM 无法核实和重新核验均通过。');

  await select('mode', 'live');
  await waitText('mode-badge', '真实');
  await waitText('verification-message', '契约未配置');
  assert.equal(await text('account-id'), '—');
  assert.equal(await text('bm-id'), '—');
  assert.equal(await page.evaluate('document.querySelectorAll("#feature-nav button:enabled").length'), 0);
  await page.close();
  const live = await open();
  await waitFor('重新打开后保留真实模式', async () => live.evaluate(
    'document.getElementById("mode").value === "live" && document.getElementById("verification-message").innerText.includes("契约未配置")'
  ));
  console.log('真实模式显示契约未配置、业务操作停用；重新打开后仍为真实模式。');
});
