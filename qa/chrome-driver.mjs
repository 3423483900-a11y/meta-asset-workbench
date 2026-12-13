import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function waitFor(description, read, timeout = 10000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(75);
  } while (Date.now() < deadline);
  throw new Error('等待超时：' + description);
}

// Chrome uses two inherited pipes containing NUL-terminated JSON messages.
function connect(browser, onEvent) {
  const pending = new Map();
  let buffer = Buffer.alloc(0);
  let lastId = 0;
  const failPending = error => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  browser.on('error', failPending);
  browser.on('exit', code => failPending(new Error('Chrome 退出 ' + code)));
  browser.stdio[3].on('error', failPending);
  browser.stdio[4].on('data', data => {
    buffer = Buffer.concat([buffer, data]);
    let boundary;
    while ((boundary = buffer.indexOf(0)) >= 0) {
      const message = JSON.parse(buffer.subarray(0, boundary).toString('utf8'));
      buffer = buffer.subarray(boundary + 1);
      if (!message.id) {
        onEvent(message);
        continue;
      }
      const request = pending.get(message.id);
      if (!request) continue;
      if (message.error) request.reject(new Error(request.method + '：' + message.error.message));
      else request.resolve(message.result);
    }
  });
  return async function send(method, params = {}, sessionId) {
    const id = ++lastId;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        timer = setTimeout(() => reject(new Error(method + ' 超时')), 10000);
        browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
}

export async function withWorkbench(directory, test) {
  const extension = await realpath(directory);
  const manifest = JSON.parse(await readFile(path.join(extension, 'manifest.json'), 'utf8'));
  assert.equal(manifest.name, '像素资产工作台');
  assert.equal(manifest.manifest_version, 3);
  const chrome = process.env.CHROME_PATH ||
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe');
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(path.join(temp, 'pixel-chrome-qa-'));
  const browser = spawn(chrome, [
    '--user-data-dir=' + profile, '--headless=new', '--window-size=1440,960',
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-quic',
    '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const closed = once(browser, 'close').catch(() => []);
  const observedSessions = new Set();
  const network = [];
  const pageErrors = [];
  const send = connect(browser, ({ sessionId, method, params }) => {
    if (!observedSessions.has(sessionId)) return;
    if (method === 'Network.requestWillBeSent' && /^https?:/i.test(params.request.url)) {
      network.push(params.request.method);
    }
    if (method === 'Runtime.exceptionThrown') {
      pageErrors.push(params.exceptionDetails.exception?.className || 'Runtime.exceptionThrown');
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      pageErrors.push('console.error');
    }
  });
  async function attach(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    observedSessions.add(sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Network.enable', {}, sessionId);
    return async function evaluate(expression) {
      const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result.value;
    };
  }
  try {
    const { product } = await send('Browser.getVersion');
    const { id } = await send('Extensions.loadUnpacked', { path: extension });
    const { extensions } = await send('Extensions.getExtensions');
    assert(extensions.some(item => item.id === id && item.enabled && item.version === manifest.version));
    const base = 'chrome-extension://' + id + '/';
    const targets = async filter => (await send('Target.getTargets', { filter })).targetInfos;
    const worker = await waitFor('扩展后台', async () => (await targets()).find(item =>
      item.url === base + manifest.background.service_worker && item.type === 'service_worker'));
    const workerEval = await attach(worker.targetId);
    await waitFor('图标监听器', async () => workerEval('Boolean(globalThis.chrome?.action?.onClicked?.hasListeners())'));
    const blank = await waitFor('空白页', async () => (await targets()).find(item =>
      item.type === 'page' && item.url === 'about:blank'));
    const blankTab = await waitFor('空白标签', async () => (await targets([{ type: 'tab' }])).find(item =>
      item.url === 'about:blank'));
    const pages = async () => (await targets()).filter(item =>
      item.type === 'page' && item.url === base + 'workbench.html');
    async function triggerAction() {
      await send('Extensions.triggerAction', { id, targetId: blankTab.targetId });
    }
    async function open() {
      await send('Target.activateTarget', { targetId: blank.targetId });
      await triggerAction();
      const page = await waitFor('扩展工作台标签', async () => (await pages())[0]);
      const evaluate = await attach(page.targetId);
      await waitFor('工作台加载', async () => evaluate("document.readyState === 'complete' && (document.title === 'Meta 资产工作台' || document.title === '像素资产工作台')"));
      return {
        id: page.targetId, evaluate,
        async close() {
          await send('Target.closeTarget', { targetId: page.targetId });
          await waitFor('工作台关闭', async () => (await pages()).every(item => item.targetId !== page.targetId));
        },
        async refocus() {
          await send('Target.activateTarget', { targetId: blank.targetId });
          await waitFor('工作台转入后台', async () => evaluate('!document.hasFocus()'));
          await triggerAction();
          await waitFor('图标聚焦工作台', async () => evaluate('document.hasFocus()'));
          assert.deepEqual((await pages()).map(item => item.targetId), [page.targetId]);
        }
      };
    }
    console.log(product + '，已启用 MV3 扩展 ' + manifest.version + '，后台 ' + manifest.background.service_worker);
    async function openPeer() {
      const url=base+'workbench.html?qa-peer';
      const {targetId}=await send('Target.createTarget',{url});
      const evaluate=await attach(targetId);
      await waitFor('同配置第二个工作台',()=>evaluate('location.href==='+JSON.stringify(url)+' && document.readyState==="complete"'));
      return {evaluate,close:()=>send('Target.closeTarget',{targetId})};
    }
    await test(open,openPeer);
    assert.deepEqual(pageErrors, [], '工作台或扩展后台出现错误');
    assert.deepEqual(network, [], '监测到工作台或扩展后台发起 HTTP(S) 请求');
    console.log('观测窗口内，工作台与扩展后台发起的 HTTP(S) 请求 0，脚本错误 0。');
  } finally {
    if (browser.pid && browser.exitCode === null) {
      await send('Browser.close').catch(() => {});
      await Promise.race([closed, delay(2000, undefined, { ref: false })]);
      if (browser.exitCode === null) browser.kill();
    }
    await closed;
    const resolved = await realpath(profile);
    assert.equal(path.dirname(resolved), temp);
    assert(path.basename(resolved).startsWith('pixel-chrome-qa-'));
    await rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  }
}
