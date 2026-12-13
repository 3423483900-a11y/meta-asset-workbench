import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Window } from 'happy-dom';

const WORKBENCH_BUNDLE_PATH = fileURLToPath(
  new URL('../../extension/ui-dist/workbench.js', import.meta.url)
);

let mountSeq = 0;

function createMemoryStorageArea(initial = {}) {
  const store = new Map(Object.entries(initial));
  const listeners = new Set();
  const notify = (changes) => {
    for (const fn of listeners) {
      try {
        fn(changes, 'local');
      } catch {
        // ignore listener errors in tests
      }
    }
  };
  return {
    store,
    listeners,
    async setAccessLevel() {},
    async get(keys) {
      if (keys == null) return Object.fromEntries(store.entries());
      if (typeof keys === 'string') return store.has(keys) ? { [keys]: store.get(keys) } : {};
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) if (store.has(k)) out[k] = store.get(k);
        return out;
      }
      const out = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? store.get(k) : def;
      }
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = store.get(k);
        store.set(k, v);
        changes[k] = { oldValue, newValue: v };
      }
      notify(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes = {};
      for (const k of list) {
        if (store.has(k)) {
          changes[k] = { oldValue: store.get(k) };
          store.delete(k);
        }
      }
      notify(changes);
    },
  };
}

export function setInputValue(el, value) {
  if (!el) throw new Error('setInputValue: element is null');
  const win = el.ownerDocument?.defaultView || globalThis.window;
  const tag = String(el.tagName || '').toUpperCase();
  const proto =
    tag === 'TEXTAREA'
      ? win.HTMLTextAreaElement?.prototype
      : tag === 'SELECT'
        ? win.HTMLSelectElement?.prototype
        : win.HTMLInputElement?.prototype;
  const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, String(value));
  } else {
    el.value = String(value);
  }
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
}

export function clickEl(el) {
  if (!el) throw new Error('clickEl: element is null');
  const win = el.ownerDocument?.defaultView || globalThis.window;
  if (typeof el.click === 'function') {
    el.click();
  } else {
    el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  }
}

export async function waitFor(predicate, { timeout = 4000, interval = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  if (lastError) throw lastError;
  throw new Error(`waitFor timed out (${timeout}ms): ${label}`);
}

export async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

/**
 * Mounts the real compiled React workbench bundle (`extension/ui-dist/workbench.js`)
 * inside an isolated happy-dom Window with mocked chrome.storage, file:// fetch, clipboard, etc.
 */
export async function mountWorkbenchApp({
  initialStorage = {},
  mode = 'fixture',
  identity = 'A',
  scenario = 'verified',
  fetchHandler = null,
  autoVerifyFixture = true,
} = {}) {
  const win = new Window({
    url: 'http://localhost:3000/workbench.html',
    width: 1440,
    height: 900,
  });
  win.document.write('<!DOCTYPE html><html class="dark"><head></head><body><div id="root"></div></body></html>');
  win.document.close();

  // Polyfills for Radix UI / shadcn / ResizeObserver / PointerEvent / matchMedia
  if (!win.ResizeObserver) {
    win.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!win.IntersectionObserver) {
    win.IntersectionObserver = class IntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!win.matchMedia) {
    win.matchMedia = (query) => ({
      matches: query.includes('dark'),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    });
  }
  if (!win.PointerEvent) {
    win.PointerEvent = win.MouseEvent;
  }
  if (!win.DOMRect) {
    win.DOMRect = class DOMRect {
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
        this.top = y;
        this.left = x;
        this.right = x + width;
        this.bottom = y + height;
      }
      static fromRect(other = {}) {
        return new DOMRect(other.x ?? 0, other.y ?? 0, other.width ?? 0, other.height ?? 0);
      }
      toJSON() {
        return { x: this.x, y: this.y, width: this.width, height: this.height, top: this.top, left: this.left, right: this.right, bottom: this.bottom };
      }
    };
  }
  if (!win.DOMRectReadOnly) {
    win.DOMRectReadOnly = win.DOMRect;
  }
  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (!win.HTMLElement.prototype.hasPointerCapture) {
    win.HTMLElement.prototype.hasPointerCapture = () => false;
  }
  if (!win.HTMLElement.prototype.setPointerCapture) {
    win.HTMLElement.prototype.setPointerCapture = () => {};
  }
  if (!win.HTMLElement.prototype.releasePointerCapture) {
    win.HTMLElement.prototype.releasePointerCapture = () => {};
  }

  const clipboardWrites = [];
  const storageInitial = { ...initialStorage };
  if (autoVerifyFixture && !storageInitial['pixel.workbench.environment.v1']) {
    storageInitial['pixel.workbench.environment.v1'] = { mode, identity, scenario };
  }
  const localArea = createMemoryStorageArea(storageInitial);
  const sessionArea = createMemoryStorageArea({});

  const chromeMock = {
    storage: {
      local: localArea,
      session: sessionArea,
      onChanged: {
        addListener: (fn) => localArea.listeners.add(fn),
        removeListener: (fn) => localArea.listeners.delete(fn),
      },
    },
    runtime: {
      getURL: (rel) => {
        const clean = String(rel || '').replace(/^\/+/, '');
        return pathToFileURL(path.resolve(WORKBENCH_BUNDLE_PATH, '../../', clean)).href;
      },
      sendMessage: async () => ({ ok: false, code: 'NO_BACKGROUND' }),
    },
  };

  const origFetch = globalThis.fetch;
  const customFetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url || input);
    if (urlStr.startsWith('file:')) {
      const text = await readFile(new URL(urlStr), 'utf8');
      return new Response(text, {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }
    if (fetchHandler) {
      return fetchHandler(input, init);
    }
    throw new Error(`Unexpected network fetch in happy-dom test: ${urlStr}`);
  };

  const savedGlobals = new Map();
  const setGlobal = (key, val) => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, key);
    savedGlobals.set(key, { had: key in globalThis, desc });
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: val,
    });
  };

  const globalKeys = [
    ['window', win],
    ['document', win.document],
    ['location', win.location],
    ['localStorage', win.localStorage],
    ['sessionStorage', win.sessionStorage],
    ['navigator', {
      ...win.navigator,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0',
      clipboard: {
        writeText: async (text) => {
          clipboardWrites.push(String(text));
        },
      },
    }],
    ['HTMLElement', win.HTMLElement],
    ['HTMLInputElement', win.HTMLInputElement],
    ['HTMLTextAreaElement', win.HTMLTextAreaElement],
    ['HTMLSelectElement', win.HTMLSelectElement],
    ['HTMLButtonElement', win.HTMLButtonElement],
    ['HTMLFormElement', win.HTMLFormElement],
    ['SVGElement', win.SVGElement],
    ['Element', win.Element],
    ['Node', win.Node],
    ['EventTarget', win.EventTarget],
    ['Event', win.Event],
    ['CustomEvent', win.CustomEvent],
    ['MouseEvent', win.MouseEvent],
    ['KeyboardEvent', win.KeyboardEvent],
    ['PointerEvent', win.PointerEvent],
    ['FocusEvent', win.FocusEvent],
    ['InputEvent', win.InputEvent],
    ['MutationObserver', win.MutationObserver],
    ['ResizeObserver', win.ResizeObserver],
    ['IntersectionObserver', win.IntersectionObserver],
    ['DOMParser', win.DOMParser],
    ['DOMRect', win.DOMRect],
    ['DOMRectReadOnly', win.DOMRectReadOnly],
    ['NodeFilter', win.NodeFilter],
    ['getComputedStyle', win.getComputedStyle.bind(win)],
    ['requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0)],
    ['cancelAnimationFrame', (id) => clearTimeout(id)],
    ['matchMedia', win.matchMedia.bind(win)],
    ['chrome', chromeMock],
    ['fetch', customFetch],
    ['__WB_QA__', undefined],
  ];

  for (const [k, v] of globalKeys) {
    setGlobal(k, v);
  }
  win.fetch = customFetch;
  win.chrome = chromeMock;

  const bundleUrl = `${pathToFileURL(WORKBENCH_BUNDLE_PATH).href}?test_mount=${++mountSeq}_${Date.now()}`;
  await import(bundleUrl);

  // Wait for React runtime to attach __WB_QA__ and complete initial verification
  await waitFor(() => Boolean(globalThis.__WB_QA__), {
    timeout: 5000,
    label: '__WB_QA__ mounted',
  });
  await waitFor(
    () => {
      const btn = win.document.getElementById('verify');
      return btn && !btn.disabled;
    },
    { timeout: 5000, label: 'initial verification settled' }
  );

  const cleanup = async () => {
    try {
      Object.defineProperty(win.document, 'hidden', { configurable: true, value: true });
      Object.defineProperty(win.document, 'visibilityState', { configurable: true, value: 'hidden' });
      win.document.dispatchEvent(new win.Event('visibilitychange'));
    } catch {
      // ignore
    }
    try {
      await win.happyDOM.close();
    } catch {
      // ignore
    }
    for (const [key, { had, desc }] of savedGlobals.entries()) {
      if (!had) {
        delete globalThis[key];
      } else if (desc) {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    globalThis.fetch = origFetch;
  };

  return {
    window: win,
    document: win.document,
    chrome: chromeMock,
    localStorageStore: localArea.store,
    clipboardWrites,
    get qa() {
      return globalThis.__WB_QA__;
    },
    $: (sel) => win.document.querySelector(sel),
    $$: (sel) => Array.from(win.document.querySelectorAll(sel)),
    byId: (id) => win.document.getElementById(id),
    text: (sel) => {
      const el = typeof sel === 'string' ? win.document.querySelector(sel) : sel;
      return String(el?.textContent || '').replace(/\s+/g, ' ').trim();
    },
    click: (sel) => {
      const el = typeof sel === 'string' ? win.document.querySelector(sel) : sel;
      if (!el) throw new Error(`click: element not found: ${sel}`);
      clickEl(el);
    },
    input: (sel, value) => {
      const el = typeof sel === 'string' ? win.document.querySelector(sel) : sel;
      if (!el) throw new Error(`input: element not found: ${sel}`);
      setInputValue(el, value);
    },
    async switchIdentity(role, nextScenario = 'verified') {
      await globalThis.__WB_QA__.setEnvironment({ mode: 'fixture', identity: role, scenario: nextScenario });
      await waitFor(
        () => {
          const status = win.document.getElementById('verification-status');
          const btn = win.document.getElementById('verify');
          return btn && !btn.disabled && status && status.dataset.state !== 'pending';
        },
        { timeout: 5000, label: `switchIdentity(${role}, ${nextScenario})` }
      );
    },
    async openPixelsAndUpdate() {
      clickEl(win.document.getElementById('nav-pixel'));
      await waitFor(() => Boolean(win.document.getElementById('pixel-update-trigger')), {
        label: 'pixel view mounted',
      });
      const trigger = win.document.getElementById('pixel-update-trigger');
      const beforeSeq = Number(trigger.getAttribute('data-updated-seq') || 0);
      clickEl(trigger);
      await waitFor(
        () => {
          const btn = win.document.getElementById('pixel-update-trigger');
          return (
            btn &&
            Number(btn.getAttribute('data-updated-seq') || 0) > beforeSeq &&
            btn.getAttribute('aria-busy') !== 'true' &&
            !win.document.getElementById('pixel-blank-state')
          );
        },
        { label: 'pixels loaded' }
      );
    },
    async openBmAndUpdate() {
      clickEl(win.document.getElementById('nav-bm'));
      await waitFor(() => Boolean(win.document.getElementById('bm-update-trigger')), {
        label: 'bm view mounted',
      });
      const trigger = win.document.getElementById('bm-update-trigger');
      const beforeSeq = Number(trigger.getAttribute('data-updated-seq') || 0);
      clickEl(trigger);
      await waitFor(
        () => {
          const btn = win.document.getElementById('bm-update-trigger');
          return (
            btn &&
            Number(btn.getAttribute('data-updated-seq') || 0) > beforeSeq &&
            btn.getAttribute('aria-busy') !== 'true' &&
            !win.document.getElementById('bm-blank-state')
          );
        },
        { label: 'bms loaded' }
      );
    },
    async openPagesAndUpdate() {
      clickEl(win.document.getElementById('nav-page'));
      await waitFor(() => Boolean(win.document.getElementById('page-update-trigger')), {
        label: 'page view mounted',
      });
      const trigger = win.document.getElementById('page-update-trigger');
      const beforeSeq = Number(trigger.getAttribute('data-updated-seq') || 0);
      clickEl(trigger);
      await waitFor(
        () => {
          const btn = win.document.getElementById('page-update-trigger');
          return (
            btn &&
            Number(btn.getAttribute('data-updated-seq') || 0) > beforeSeq &&
            btn.getAttribute('aria-busy') !== 'true' &&
            !win.document.getElementById('page-blank-state')
          );
        },
        { label: 'pages loaded' }
      );
    },
    waitFor,
    cleanup,
  };
}
