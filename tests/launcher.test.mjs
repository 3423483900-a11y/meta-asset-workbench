import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbenchLauncher } from '../extension/open-workbench.mjs';

const url = 'chrome-extension://test/workbench.html';

function browser() {
  const tabs = new Map();
  let nextId = 1;
  const state = { selected: null, focusedWindow: null };
  const api = {
    runtime: {
      getURL: (path) => new URL(path, url).href,
      getContexts: async ({ documentUrls }) => [...tabs.values()]
        .filter((tab) => !documentUrls || documentUrls.includes(tab.url))
        .map((tab) => ({
          contextType: 'TAB', documentUrl: tab.url, tabId: tab.id, windowId: tab.windowId
        }))
    },
    tabs: {
      create: async ({ url, windowId }) => {
        const tab = { id: nextId++, url, windowId };
        tabs.set(tab.id, tab);
        state.selected = tab.id;
        state.focusedWindow = windowId;
        return tab;
      },
      update: async (id, { active }) => {
        assert.ok(tabs.has(id));
        if (active) state.selected = id;
        return tabs.get(id);
      }
    },
    windows: {
      update: async (id, { focused }) => {
        if (focused) state.focusedWindow = id;
      }
    }
  };
  return { api, tabs, state };
}

test('首次点击图标打开工作台，切换窗口后再次点击返回原标签，关闭后可重新打开', async () => {
  const { api, tabs, state } = browser();
  const click = createWorkbenchLauncher(api);
  await click({ windowId: 7 });
  assert.equal(tabs.size, 1);
  assert.equal(tabs.get(state.selected).url, url);
  const first = state.selected;
  state.selected = null;
  state.focusedWindow = 10;
  // The service worker may have been suspended between clicks.
  await createWorkbenchLauncher(api)({ windowId: 10 });
  assert.equal(state.selected, first);
  assert.equal(state.focusedWindow, 7);
  assert.equal(tabs.size, 1);
  tabs.delete(first);
  await click({ windowId: 10 });
  assert.equal(tabs.size, 1);
  assert.notEqual(state.selected, first);
  assert.equal(tabs.get(state.selected).url, url);
});

test('快速连点图标时只打开一个工作台', async () => {
  const { api, tabs } = browser();
  const click = createWorkbenchLauncher(api);
  await Promise.all([click({ windowId: 7 }), click({ windowId: 7 })]);
  assert.equal(tabs.size, 1);
});

test('使用跳到主内容链接后再次点击图标仍能聚焦当前工作台', async () => {
  const { api, tabs, state } = browser();
  const click = createWorkbenchLauncher(api);
  await click({ windowId: 7 });
  const first = state.selected;
  tabs.get(first).url += '#workspace';
  await click({ windowId: 10 });
  assert.equal(state.selected, first);
  assert.equal(tabs.size, 1);
});
