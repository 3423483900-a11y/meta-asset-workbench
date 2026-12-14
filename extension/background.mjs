import { createWorkbenchLauncher } from './open-workbench.mjs';
import { registerMetaNetRules } from './net-rules.mjs';

const openWorkbench = createWorkbenchLauncher(chrome);
const syncNetRules = () => registerMetaNetRules(chrome).catch(() => {});

syncNetRules();
chrome.runtime?.onInstalled?.addListener(() => { syncNetRules(); });
chrome.runtime?.onStartup?.addListener(() => { syncNetRules(); });

chrome.action.onClicked.addListener((tab) => {
  openWorkbench(tab).catch((error) => console.error('工作台打开失败', error));
});
