import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {withWorkbench} from './chrome-driver.mjs';
import {controls} from './workbench-actions.mjs';

const dir=process.argv[2]||fileURLToPath(new URL('../extension/',import.meta.url));
await withWorkbench(dir,async open=>{
  const ui=controls(await open());
  await ui.identity('A');
  await ui.button('资产查找');
  await ui.input('#lookup-id','30006');
  await ui.click('#lookup-search');
  await ui.contains('#lookup-results','30006');
  assert.ok(!(await ui.text('#lookup-results')).includes('30001'));
  await ui.identity('B');
  await ui.button('资产查找');
  await ui.choose('#lookup-kind','accounts');
  await ui.input('#lookup-id','40003');
  await ui.click('#lookup-search');
  await ui.contains('#lookup-results','40003');
  assert.ok(!(await ui.text('#lookup-results')).includes('40001'));
  console.log('在独立工作台切换 A/B 身份，按业务编号筛选像素和广告账户均通过。');
});
