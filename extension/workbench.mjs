import { createEnvironment } from './environment.mjs';
import { WorkbenchSession } from './session.mjs';
import { CONNECTION_KEY, ENVIRONMENT_KEY, loadPreferences } from './runtime-config.mjs';

const byId = id => document.getElementById(id);
const readJSON = async path => {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) throw new Error('无法读取本地配置');
  return response.json();
};

async function loadFeatures() {
  const entries = await readJSON('features/registry.json');
  const localFile = (path, ext) => {
    if (typeof path !== 'string' || !/^\.\/(?:[\w-]+\/)*[\w.-]+$/.test(path) || !path.endsWith(ext)) {
      throw new Error('功能入口路径无效');
    }
    return new URL('features/' + path, import.meta.url);
  };
  return Promise.all(entries.map(async entry => {
    const [module, contracts] = await Promise.all([
      import(localFile(entry.module, '.mjs').href),
      entry.contracts ? readJSON(localFile(entry.contracts, '.json')) : null
    ]);
    return { ...module.default, fixtureHandlers: module.fixtureHandlers, contracts };
  }));
}

async function start() {
  const storageArea = chrome.storage.local;
  await storageArea.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  const features = await loadFeatures();
  const environment = await createEnvironment({readJSON, features, storageArea});
  const session = new WorkbenchSession(environment.adapterFor);
  const settings = ['mode', 'identity', 'scenario'];
  const prefs = await loadPreferences(storageArea, localStorage);
  for (const id of settings) {
    const control = byId(id);
    if ([...control.options].some(option => option.value === prefs?.[id])) control.value = prefs[id];
  }
  if (['A', 'B'].includes(prefs?.liveRole)) byId('live-role').value = prefs.liveRole;
  let preferredLiveBm = typeof prefs?.liveBmId === 'string' && /^\d+$/.test(prefs.liveBmId) ? prefs.liveBmId : '';
  let view, sessionLife, selectedFeature;
  const currentMode = () => byId('mode').value;
  const pageKey = () => {
    const { mode, accountId, bmId } = session.context;
    return ['pixel.workbench.view', mode, accountId, bmId].join('.');
  };
  function syncLiveControls(mode, context) {
    const container = byId('live-controls');
    const bmSelect = byId('live-bm');
    const businesses = mode === 'live' && Array.isArray(context?.businesses) ? context.businesses : null;
    if (!businesses?.length) {
      container.hidden = true;
      bmSelect.replaceChildren();
      return;
    }
    bmSelect.replaceChildren(...businesses.map(bm => {
      const option = document.createElement('option');
      option.value = bm.id;
      option.textContent = bm.name ? bm.name + '（' + bm.id + '）' : bm.id;
      return option;
    }));
    byId('live-role').value = context.role;
    bmSelect.value = context.bmId;
    preferredLiveBm = context.bmId;
    container.hidden = false;
  }
  function nav() {
    const host = byId('feature-nav');
    host.replaceChildren();
    for (const feature of features) {
      if (session.context && !feature.roles.includes(session.context.role)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = feature.label;
      button.disabled = !session.context;
      if (button.disabled) button.title = byId('verification-message').textContent;
      if (feature === selectedFeature) button.setAttribute('aria-current', 'page');
      button.addEventListener('click', () => navigate(feature));
      host.append(button);
    }
    if (selectedFeature) byId('home').removeAttribute('aria-current');
    else byId('home').setAttribute('aria-current', 'page');
  }
  function navigate(feature, remember = true) {
    view?.abort();
    view = new AbortController();
    selectedFeature = feature;
    byId('feature-root').replaceChildren();
    byId('overview').hidden = Boolean(feature);
    byId('feature-title').textContent = feature?.label ?? '工作台概览';
    nav();
    if (session.context && remember) localStorage.setItem(pageKey(), feature?.id ?? '');
    if (!feature || !session.context) return;
    const root = document.createElement('section');
    root.setAttribute('aria-label', feature.label);
    byId('feature-root').append(root);
    const props = {
      root, adapter: session.adapter, context: session.context, mode: currentMode(),
      signal: view.signal, sessionSignal: sessionLife.signal
    };
    Promise.resolve().then(() => {
      if (!props.signal.aborted) return feature.mount(props);
    }).catch(() => {
      if (!props.signal.aborted) root.textContent = '页面加载失败，请重新进入。';
    });
  }
  function identityPanel(info = {}) {
    byId('account-name').textContent = info.accountName || (info.accountId ? 'FB 账号' : '待核验');
    byId('account-id').textContent = info.accountId || '—';
    byId('bm-name').textContent = info.bmName || (info.bmId ? '当前 BM' : '待核验');
    byId('bm-id').textContent = info.bmId || '—';
    byId('session-role').textContent = {A:'A 端 · 分享方', B:'B 端 · 接收方'}[info.role] || '';
  }
  async function verify(restore = false, { allowBmFallback = true } = {}) {
    sessionLife?.abort();
    sessionLife = new AbortController();
    const lifecycle = sessionLife;
    const mode = currentMode();
    const role = byId('identity').value;
    const scenario = byId('scenario').value;
    const liveRole = byId('live-role').value === 'B' ? 'B' : 'A';
    const liveBmId = byId('live-bm').value || preferredLiveBm;
    const selection = mode === 'fixture'
      ? { mode, role, scenario }
      : { mode, role: liveRole, ...(liveBmId ? { bmId: liveBmId } : {}) };
    const checking = session.verify(selection, lifecycle.signal);
    const saved = storageArea.set({
      [ENVIRONMENT_KEY]: { mode, identity: role, scenario, liveRole, ...(liveBmId ? { liveBmId } : {}) }
    });
    navigate(null, false);
    identityPanel();
    const status = byId('verification-status');
    status.dataset.state = 'pending';
    status.textContent = '核验中';
    byId('verification-message').textContent = '正在核验当前 FB 账号和 BM…';
    byId('verify').disabled = true;
    byId('fixture-controls').hidden = mode !== 'fixture';
    if (mode !== 'live') byId('live-controls').hidden = true;
    byId('mode-badge').textContent = mode === 'fixture' ? '测试模式 · 本地样本' : '真实模式';
    let [result] = await Promise.all([checking, saved]);
    if (lifecycle.signal.aborted) return;
    if (mode === 'live' && allowBmFallback && liveBmId && !result.ok && result.code === 'BM_UNVERIFIED' && result.account) {
      preferredLiveBm = '';
      byId('live-bm').replaceChildren();
      return verify(restore, { allowBmFallback: false });
    }
    byId('verify').disabled = false;
    status.dataset.state = result.ok ? 'verified' : 'error';
    status.textContent = result.ok ? '身份已核实' : '身份未核实';
    identityPanel(result.context ?? result.account);
    syncLiveControls(mode, result.context);
    byId('verification-message').textContent = result.ok
      ? (mode === 'fixture' ? '已核实测试身份。本地样本操作仅保存在测试环境。' : '已核实当前操作身份。')
      : result.message + (result.code === 'CONTRACT_UNCONFIGURED' ? '。当前没有已核实的真实身份读取契约，业务操作已停用。' : '。业务操作已停用，可重新核验。');
    const feature = result.ok && restore && features.find(f => f.id === localStorage.getItem(pageKey()) && f.roles.includes(result.context.role));
    navigate(feature || null, false);
  }
  byId('home').addEventListener('click', () => navigate(null));
  for (const id of settings) byId(id).addEventListener('change', () => verify());
  byId('live-role').addEventListener('change', () => verify());
  byId('live-bm').addEventListener('change', () => {
    preferredLiveBm = byId('live-bm').value;
    verify(false, { allowBmFallback: false });
  });
  byId('verify').addEventListener('click', () => verify());
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, CONNECTION_KEY) && currentMode() === 'live') verify();
  });
  window.addEventListener('pagehide', () => { view?.abort(); sessionLife?.abort(); });
  window.addEventListener('pageshow', event => { if (event.persisted) verify(true); });
  await verify(true);
}

start().catch(error => {
  byId('verification-status').textContent = '初始化失败';
  byId('verification-status').dataset.state = 'error';
  byId('verification-message').textContent = '无法加载工作台配置。' + error.message;
  byId('verify').disabled = false;
  byId('verify').onclick = () => location.reload();
});
