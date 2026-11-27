import { createWorkbenchLauncher } from './open-workbench.mjs';

const openWorkbench = createWorkbenchLauncher(chrome);
chrome.action.onClicked.addListener((tab) => {
  openWorkbench(tab).catch((error) => console.error('工作台打开失败', error));
});
