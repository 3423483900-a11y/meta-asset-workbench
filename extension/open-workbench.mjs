export function createWorkbenchLauncher(api) {
  const url = api.runtime.getURL('workbench.html');
  let opening;
  async function openWorkbench(tab) {
    const tabs = await api.runtime.getContexts({ contextTypes: ['TAB'] });
    const workbench = tabs.find((context) => context.documentUrl?.split(/[?#]/, 1)[0] === url);
    if (workbench) {
      await api.tabs.update(workbench.tabId, { active: true });
      await api.windows.update(workbench.windowId, { focused: true });
    } else {
      await api.tabs.create({ url, active: true, windowId: tab.windowId });
    }
  }
  return (tab) => {
    opening ??= openWorkbench(tab).finally(() => { opening = undefined; });
    return opening;
  };
}
