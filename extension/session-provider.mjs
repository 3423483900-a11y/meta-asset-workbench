import { failure } from './contract-adapter.mjs';
import { logLiveWarning } from './session-diagnostics.mjs';

const WEB_ENDPOINT = 'https://www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1';
const EAAB_ENDPOINT = 'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=';
const BIZ_SETTINGS_URL = 'https://business.facebook.com/latest/settings/';
const EAAG_ENDPOINT = bmId =>
  bmId
    ? `${BIZ_SETTINGS_URL}?business_id=${encodeURIComponent(bmId)}&global_scope_id=${encodeURIComponent(bmId)}`
    : BIZ_SETTINGS_URL;
const COOKIE_URL = 'https://www.facebook.com';
const numericId = value => typeof value === 'string' && /^\d+$/.test(value);

/** Compute Meta's jazoest checksum from fb_dtsg when not explicitly present in markup. */
export function computeJazoest(fbDtsg) {
  if (typeof fbDtsg !== 'string' || !fbDtsg) return '';
  let sum = 0;
  for (let i = 0; i < fbDtsg.length; i++) sum += fbDtsg.charCodeAt(i);
  return '2' + String(sum);
}

function cleanRuntimeToken(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== 'undefined' ? trimmed : '';
}

/** Extract fb_dtsg, lsd, computed jazoest, and BizKit runtime parameters from Meta web HTML responses. */
export function extractDtsgTokens(text) {
  if (typeof text !== 'string' || !text) {
    return { fbDtsg: '', lsd: '', jazoest: '' };
  }
  const fbDtsg = cleanRuntimeToken(
    /"DTSGInitialData",\[\],\{"token":"([^"]+)"/.exec(text)?.[1] ??
    /"DTSGInitData",\[\],\{"token":"([^"]+)"/.exec(text)?.[1] ??
    /"dtsg":\{"token":"([^"]+)"/.exec(text)?.[1] ??
    /"fb_dtsg","value":"([^"]+)"/.exec(text)?.[1] ??
    /name=["']fb_dtsg["'][^>]*value=["']([^"']+)["']/i.exec(text)?.[1] ??
    ''
  );
  const lsd = cleanRuntimeToken(
    /"LSD",\[\],\{"token":"([^"]+)"/.exec(text)?.[1] ??
    /"lsd","value":"([^"]+)"/.exec(text)?.[1] ??
    /name=["']lsd["'][^>]*value=["']([^"']+)["']/i.exec(text)?.[1] ??
    ''
  );
  const hs = cleanRuntimeToken(
    /"__hs"\s*:\s*"([^"]+)"/.exec(text)?.[1] ??
    /"haste_session"\s*:\s*"([^"]+)"/.exec(text)?.[1] ??
    ''
  );
  const rev = cleanRuntimeToken(
    /"__rev"\s*:\s*"?(\d+)"?/.exec(text)?.[1] ??
    /"client_revision"\s*:\s*"?(\d+)"?/.exec(text)?.[1] ??
    /"server_revision"\s*:\s*"?(\d+)"?/.exec(text)?.[1] ??
    ''
  );
  const spinR = cleanRuntimeToken(/"__spin_r"\s*:\s*"?(\d+)"?/.exec(text)?.[1] ?? '');
  const spinB = cleanRuntimeToken(/"__spin_b"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? '');
  const spinT = cleanRuntimeToken(/"__spin_t"\s*:\s*"?(\d+)"?/.exec(text)?.[1] ?? '');
  return {
    fbDtsg,
    lsd,
    jazoest: computeJazoest(fbDtsg),
    ...(hs ? { hs } : {}),
    ...(rev ? { rev } : {}),
    ...(spinR ? { spinR } : {}),
    ...(spinB ? { spinB } : {}),
    ...(spinT ? { spinT } : {})
  };
}

/** Extract EAAI, fb_dtsg, lsd, and jazoest from Facebook bootloader response text. */
export function extractWebTokens(text) {
  if (typeof text !== 'string' || !text) {
    return { eaai: '', fbDtsg: '', lsd: '', jazoest: '' };
  }
  const eaai =
    /"access_token":"(EAAI[^"]+)"/.exec(text)?.[1] ??
    /\\"access_token\\":\\"(EAAI[^"\\]+)\\"/.exec(text)?.[1] ??
    '';
  return { eaai, ...extractDtsgTokens(text) };
}

/** Extract window.location.replace(...) redirect target from Ads Manager bootstrap HTML. */
export function extractEaabRedirect(text) {
  if (typeof text !== 'string' || !text) return null;
  const match = /window\.location\.replace\(\s*"([^"]+)"\s*\)/.exec(text);
  if (!match) return null;
  return match[1].replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
}

/** Extract EAAB token from Ads Manager campaign page HTML. */
export function extractEaabToken(text) {
  if (typeof text !== 'string' || !text) return '';
  return (
    /__accessToken="(EAAB[^"]+)"/.exec(text)?.[1] ??
    /"accessToken":"(EAAB[^"]+)"/.exec(text)?.[1] ??
    ''
  );
}

/** Extract EAAG token from Business Manager settings page HTML. */
export function extractEaagToken(text) {
  if (typeof text !== 'string' || !text) return '';
  return (
    /,"accessToken":"(EAAG[^"]+)","context"/.exec(text)?.[1] ??
    /"accessToken":"(EAAG[^"]+)"/.exec(text)?.[1] ??
    ''
  );
}

function withRetryAfter(result, response, now) {
  const after = response?.headers?.get?.('Retry-After');
  if (after) {
    const time = /^\d+$/.test(after) ? now() + 1000 * Number(after) : Date.parse(after);
    if (Number.isFinite(time)) result.retryAt = time;
  }
  return result;
}

/**
 * Only a login or verification path/form, or an explicit HTTP status, can stop the session.
 */
export function detectAuthPageIssue(response, text, now = Date.now) {
  if (response?.status === 429) {
    return withRetryAfter(failure('RATE_LIMITED', '平台限流，请暂停操作'), response, now);
  }
  if (response?.status === 401) {
    return failure('AUTH_EXPIRED', '当前 Facebook 会话授权已失效，请重新登录');
  }
  let pathname = '';
  try {
    if (response?.url) pathname = new URL(String(response.url)).pathname;
  } catch {
    pathname = '';
  }
  const body = typeof text === 'string' ? text : '';
  const trimmed = body.trimStart();
  const isForLoopJson = trimmed.startsWith('for (;;);') || trimmed.startsWith('for(;;);');

  if (
    /^\/(?:checkpoint|two_step_verification|security\/twofactor\/reauth)(?:\/|$)/i.test(pathname) ||
    (!isForLoopJson && /<form\b[^>]*(?:action|id)\s*=\s*["'][^"']*(?:checkpoint|two_step_verification|security\/twofactor\/reauth)/i.test(body))
  ) {
    return failure('SECURITY_CHALLENGE', '当前身份需要完成平台安全验证');
  }
  if (
    /^\/login(?:\.php)?(?:\/|$)/i.test(pathname) ||
    (!isForLoopJson && /<form\b[^>]*(?:action\s*=\s*["'][^"']*\/login(?:\/|\.php|\?|["'])|id\s*=\s*["']login_form["'])/i.test(body))
  ) {
    return failure('LOGIN_REQUIRED', '当前浏览器 Facebook 登录已失效，请重新登录');
  }
  return null;
}

function sameOriginPageUrl(target, base) {
  try {
    const parsed = new URL(target, base);
    if (parsed.protocol === 'https:' && parsed.origin === new URL(base).origin && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {
    // Malformed response URLs are rejected.
  }
  return null;
}

/**
 * In-memory browser session credential provider.
 * Tokens are never persisted to storage, localStorage, or batch records.
 */
export function createSessionProvider({
  cookiesApi = globalThis.chrome?.cookies,
  fetchImpl = globalThis.fetch,
  ttlMs = 10 * 60 * 1000,
  now = Date.now,
  onSessionChange = null
} = {}) {
  const cache = new Map();
  const inflight = new Map();
  let previousAccount;
  let sessionRevision = 0;
  function notifySessionChange(previousAccountId, nextAccountId) {
    if (typeof onSessionChange !== 'function') return;
    try {
      onSessionChange({
        previousAccountId: previousAccountId ?? null,
        nextAccountId: nextAccountId ?? null,
        revision: sessionRevision
      });
    } catch {
      // Keep session provider resilient against listener errors.
    }
  }
  function changeSession(nextAccountId) {
    const previousAccountId = previousAccount ?? null;
    sessionRevision++;
    cache.clear();
    inflight.clear();
    notifySessionChange(previousAccountId, nextAccountId);
  }
  cookiesApi?.onChanged?.addListener(({cookie}) => {
    if (cookie?.name === 'c_user' && /(^|\.)facebook\.com$/i.test(cookie.domain)) {
      changeSession(numericId(cookie?.value) ? cookie.value : null);
    }
  });

  async function getCurrentUserId() {
    if (typeof cookiesApi?.get !== 'function') return null;
    let accountId = null;
    try {
      const cookie = await cookiesApi.get({ url: COOKIE_URL, name: 'c_user' });
      if (numericId(cookie?.value)) accountId = cookie.value;
    } catch {
      // Unreadable identity is handled as a lost session.
    }
    if (previousAccount !== undefined && accountId !== previousAccount) changeSession(accountId);
    previousAccount = accountId;
    return accountId;
  }

  async function getActiveProfileId() {
    if (typeof cookiesApi?.get !== 'function') return null;
    try {
      const [userCookie, profileCookie] = await Promise.all([
        cookiesApi.get({ url: COOKIE_URL, name: 'c_user' }),
        cookiesApi.get({ url: COOKIE_URL, name: 'i_user' })
      ]);
      const accountId = numericId(userCookie?.value) ? userCookie.value : null;
      const profileId = numericId(profileCookie?.value) ? profileCookie.value : null;
      if (!accountId || !profileId || profileId === accountId) return null;
      return profileId;
    } catch {
      return null;
    }
  }

  function invalidate(userId, bmId) {
    if (!userId) {
      cache.clear();
      notifySessionChange(previousAccount, null);
      return;
    }
    if (bmId) {
      cache.delete(`eaag:${userId}:${bmId}`);
      cache.delete(`biz:${userId}:${bmId}`);
      cache.delete(`dtsg:${userId}:${bmId}`);
      return;
    }
    for (const key of cache.keys()) {
      if (
        key === `web:${userId}` ||
        key === `eaab:${userId}` ||
        key === `dtsg:${userId}` ||
        key.startsWith(`dtsg:${userId}:`) ||
        key.startsWith(`eaag:${userId}:`) ||
        key.startsWith(`biz:${userId}:`)
      ) {
        cache.delete(key);
      }
    }
    notifySessionChange(userId, previousAccount === userId ? null : previousAccount);
  }

  function mergeDtsgEntry(prev = {}, next = {}) {
    const pick = (a, b) => cleanRuntimeToken(b) || cleanRuntimeToken(a);
    const fbDtsg = pick(prev.fbDtsg, next.fbDtsg);
    const lsd = pick(prev.lsd, next.lsd);
    const hs = pick(prev.hs, next.hs);
    const rev = pick(prev.rev, next.rev);
    const spinR = pick(prev.spinR, next.spinR);
    const spinB = pick(prev.spinB, next.spinB);
    const spinT = pick(prev.spinT, next.spinT);
    return {
      fbDtsg,
      lsd,
      jazoest: computeJazoest(fbDtsg),
      ...(hs ? { hs } : {}),
      ...(rev ? { rev } : {}),
      ...(spinR ? { spinR } : {}),
      ...(spinB ? { spinB } : {}),
      ...(spinT ? { spinT } : {})
    };
  }

  function rememberDtsg(userId, dtsg, bmId) {
    if (!dtsg) return;
    const cacheKey = numericId(bmId) ? `dtsg:${userId}:${bmId}` : `dtsg:${userId}`;
    const prev = cache.get(cacheKey)?.value ?? {};
    const merged = mergeDtsgEntry(prev, dtsg);
    if (!merged.fbDtsg && !merged.lsd && !merged.hs && !merged.rev && !merged.spinR && !merged.spinB && !merged.spinT) {
      return;
    }
    cache.set(cacheKey, {
      value: merged,
      fetchedAt: now()
    });
  }

  async function withCache(key, { signal, forceRefresh = false }, loader) {
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const revision = sessionRevision;
    if (!forceRefresh) {
      const hit = cache.get(key);
      if (hit && now() - hit.fetchedAt < ttlMs) {
        return { ok: true, data: hit.value };
      }
    }
    let promise = inflight.get(key);
    if (!promise) {
      promise = Promise.resolve()
        .then(loader)
        .then(result => {
          if (revision !== sessionRevision) return failure('IDENTITY_UNVERIFIED', '登录身份已变更，请重新核验');
          if (result.ok) cache.set(key, { value: result.data, fetchedAt: now() });
          return result;
        })
        .catch(() => {
          logLiveWarning(key.split(':')[0], { stage: 'fetch-exception' });
          return failure('READ_FAILED', '读取浏览器会话凭证失败');
        })
        .finally(() => { if (inflight.get(key) === promise) inflight.delete(key); });
      inflight.set(key, promise);
    }
    const result = await promise;
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return result;
  }

  async function fetchTextRaw(url, signal, accountId) {
    const revision = sessionRevision;
    const response = await fetchImpl(url, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow',
      signal
    });
    const reject = issue => {
      invalidate(accountId);
      return { ok: false, issue, response };
    };
    const preliminaryIssue = detectAuthPageIssue(response, '', now);
    if (response?.status === 401 || response?.status === 429) return reject(preliminaryIssue);
    if (response?.url && !sameOriginPageUrl(response.url, url)) {
      if (preliminaryIssue && sameOriginPageUrl(response.url, COOKIE_URL)) return reject(preliminaryIssue);
      return reject(failure('IDENTITY_UNVERIFIED', '会话页面来源不匹配，请重新核验'));
    }
    if (preliminaryIssue) return reject(preliminaryIssue);
    const text = await response.text();
    if (await getCurrentUserId() !== accountId || revision !== sessionRevision || signal?.aborted) {
      return { ok:false, issue:failure('IDENTITY_UNVERIFIED', '登录身份已变更，请重新核验'), response };
    }
    const issue = detectAuthPageIssue(response, text, now);
    if (issue) return reject(issue);
    if (!response.ok) return reject(failure('READ_FAILED', '读取浏览器会话页面失败'));
    return { ok: true, response, text };
  }

  function diagnoseMissingToken(operation, page, fallbackMessage) {
    logLiveWarning(operation, {
      stage: 'token-missing',
      status: page.response?.status,
      ok: page.response?.ok
    });
    return failure('AUTH_MISSING', fallbackMessage);
  }

  async function getWebSession({ signal, forceRefresh = false } = {}) {
    const userId = await getCurrentUserId();
    if (!userId) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    return withCache(`web:${userId}`, { signal, forceRefresh }, async () => {
      const page = await fetchTextRaw(WEB_ENDPOINT, signal, userId);
      if (!page.ok) {
        logLiveWarning('getWebSession', { stage: 'http-error', status: page.response?.status });
        return page.issue;
      }
      const tokens = extractWebTokens(page.text);
      rememberDtsg(userId, tokens);
      if (tokens.eaai) {
        return { ok: true, data: { accountId: userId, ...tokens } };
      }
      return diagnoseMissingToken('getWebSession', page, '无法提取当前 Facebook 会话凭证（EAAI），请确认登录状态');
    });
  }

  async function getEaabToken({ signal, forceRefresh = false } = {}) {
    const userId = await getCurrentUserId();
    if (!userId) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    return withCache(`eaab:${userId}`, { signal, forceRefresh }, async () => {
      let currentUrl = EAAB_ENDPOINT;
      let lastPage = null;
      for (let hop = 0; hop <= 3; hop++) {
        const page = await fetchTextRaw(currentUrl, signal, userId);
        if (!page.ok) {
          logLiveWarning('getEaabToken', { stage: 'http-error', status: page.response?.status });
          return page.issue;
        }
        lastPage = page;
        rememberDtsg(userId, extractDtsgTokens(page.text));
        const token = extractEaabToken(page.text);
        if (token) return { ok: true, data: token };
        const redirectTarget = extractEaabRedirect(page.text);
        if (!redirectTarget || hop === 3) break;
        const safeUrl = sameOriginPageUrl(redirectTarget, page.response?.url || currentUrl);
        if (!safeUrl) {
          logLiveWarning('getEaabToken', { stage: 'unsafe-redirect' });
          invalidate(userId);
          return failure('AUTH_EXPIRED', '广告管理跳转目标与请求来源不匹配');
        }
        currentUrl = safeUrl;
      }
      return diagnoseMissingToken(
        'getEaabToken',
        lastPage ?? { response: { url: currentUrl, status: 0, ok: false }, text: '' },
        '无法提取 Ads Manager 会话凭证（EAAB），请确认已开通广告管理访问权限'
      );
    });
  }

  async function getBusinessSettingsSession({ bmId, signal, forceRefresh = false } = {}) {
    if (bmId !== undefined && bmId !== '' && !numericId(bmId)) {
      return failure('INVALID_INPUT', '业务编号无效');
    }
    const userId = await getCurrentUserId();
    if (!userId) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    const scopeKey = bmId || 'default';
    return withCache(`biz:${userId}:${scopeKey}`, { signal, forceRefresh }, async () => {
      const targetUrl = EAAG_ENDPOINT(bmId);
      const page = await fetchTextRaw(targetUrl, signal, userId);
      if (!page.ok) {
        logLiveWarning('getBusinessSettingsSession', { stage: 'http-error', status: page.response?.status });
        return page.issue;
      }
      const eaag = extractEaagToken(page.text);
      const dtsg = extractDtsgTokens(page.text);
      rememberDtsg(userId, dtsg, bmId);
      if (eaag) {
        cache.set(`eaag:${userId}:${scopeKey}`, { value: eaag, fetchedAt: now() });
      }
      if (eaag || dtsg.fbDtsg || dtsg.lsd) {
        return { ok: true, data: { accountId: userId, eaag, ...dtsg } };
      }
      return diagnoseMissingToken(
        'getBusinessSettingsSession',
        page,
        '无法提取商务管理平台会话凭证（EAAG / fb_dtsg），请确认当前 BM 的管理权限'
      );
    });
  }

  async function getEaagToken(bmId, { signal, forceRefresh = false } = {}) {
    if (bmId !== undefined && bmId !== '' && !numericId(bmId)) {
      return failure('INVALID_INPUT', '业务编号无效');
    }
    const userId = await getCurrentUserId();
    if (!userId) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    const scopeKey = bmId || 'default';
    return withCache(`eaag:${userId}:${scopeKey}`, { signal, forceRefresh }, async () => {
      const targetUrl = EAAG_ENDPOINT(bmId);
      const page = await fetchTextRaw(targetUrl, signal, userId);
      if (!page.ok) {
        logLiveWarning('getEaagToken', { stage: 'http-error', status: page.response?.status });
        return page.issue;
      }
      rememberDtsg(userId, extractDtsgTokens(page.text), bmId);
      const token = extractEaagToken(page.text);
      if (token) return { ok: true, data: token };
      return diagnoseMissingToken(
        'getEaagToken',
        page,
        '无法提取商务管理平台会话凭证（EAAG），请确认当前 BM 的管理权限'
      );
    });
  }

  async function readForCurrentAccount(read, options = {}) {
    const userId = await getCurrentUserId();
    if (!userId) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    const revision = sessionRevision;
    const result = await read(userId, options);
    if (await getCurrentUserId() !== userId || revision !== sessionRevision || options.signal?.aborted) {
      return failure('IDENTITY_UNVERIFIED', '登录身份已变更，请重新核验');
    }
    return result;
  }

  async function getDtsgTokens(userId, { bmId, signal, forceRefresh = false } = {}) {
    if (bmId !== undefined && bmId !== '' && !numericId(bmId)) {
      return failure('INVALID_INPUT', '业务编号无效');
    }
    const readFresh = key => {
      const hit = cache.get(key);
      return hit && now() - hit.fetchedAt < ttlMs ? hit.value : null;
    };
    const readCached = () => {
      const accountHit = readFresh(`dtsg:${userId}`);
      const bmHit = numericId(bmId) ? readFresh(`dtsg:${userId}:${bmId}`) : null;
      if (!accountHit && !bmHit) return null;
      return mergeDtsgEntry(accountHit ?? {}, bmHit ?? {});
    };
    const isComplete = entry => Boolean(entry?.fbDtsg && entry?.lsd);
    if (!forceRefresh) {
      const hit = readCached();
      if (isComplete(hit)) {
        return { ok: true, data: { accountId: userId, ...hit } };
      }
    }
    let lastError = null;
    const webRes = await getWebSession({ signal, forceRefresh });
    if (!webRes.ok && webRes.code !== 'AUTH_MISSING') return webRes;
    const afterWeb = readCached();
    if (isComplete(afterWeb)) return { ok: true, data: { accountId: userId, ...afterWeb } };
    if (!webRes.ok) lastError = webRes;

    const bizRes = await getBusinessSettingsSession({ bmId, signal, forceRefresh });
    if (!bizRes.ok && bizRes.code !== 'AUTH_MISSING') return bizRes;
    const afterBiz = readCached();
    if (isComplete(afterBiz)) return { ok: true, data: { accountId: userId, ...afterBiz } };
    if (!bizRes.ok) lastError = bizRes;

    const eaabRes = await getEaabToken({ signal, forceRefresh });
    if (!eaabRes.ok && eaabRes.code !== 'AUTH_MISSING') return eaabRes;
    const afterEaab = readCached();
    if (isComplete(afterEaab)) return { ok: true, data: { accountId: userId, ...afterEaab } };
    if (!eaabRes.ok) lastError = eaabRes;

    if (afterEaab?.fbDtsg) {
      return { ok: true, data: { accountId: userId, ...afterEaab } };
    }
    return lastError ?? failure('AUTH_EXPIRED', '缺少 fb_dtsg 会话校验参数，请刷新 Facebook 登录态');
  }

  async function getIdentityToken(userId, { signal, forceRefresh = false }) {
    const webRes = await getWebSession({ signal, forceRefresh });
    if (webRes.ok) {
      return {
        ok: true,
        data: {
          accountId: userId,
          token: webRes.data.eaai,
          tokenType: 'EAAI',
          fbDtsg: webRes.data.fbDtsg,
          lsd: webRes.data.lsd,
          jazoest: webRes.data.jazoest
        }
      };
    }
    if (webRes.code !== 'AUTH_MISSING') return webRes;
    logLiveWarning('getIdentityToken', { stage: 'fallback-eaab', reason: webRes.code });

    const eaabRes = await getEaabToken({ signal, forceRefresh });
    if (eaabRes.ok) {
      const dtsg = cache.get(`dtsg:${userId}`)?.value ?? {};
      return {
        ok: true,
        data: {
          accountId: userId,
          token: eaabRes.data,
          tokenType: 'EAAB',
          fbDtsg: dtsg.fbDtsg || '',
          lsd: dtsg.lsd || '',
          jazoest: dtsg.jazoest || ''
        }
      };
    }
    if (eaabRes.code !== 'AUTH_MISSING') return eaabRes;
    logLiveWarning('getIdentityToken', { stage: 'fallback-biz-settings', reason: eaabRes.code });

    const bizRes = await getBusinessSettingsSession({ signal, forceRefresh });
    if (bizRes.ok) {
      return {
        ok: true,
        data: {
          accountId: userId,
          token: bizRes.data.eaag || '',
          tokenType: bizRes.data.eaag ? 'EAAG' : 'GRAPHQL_ONLY',
          fbDtsg: bizRes.data.fbDtsg || '',
          lsd: bizRes.data.lsd || '',
          jazoest: bizRes.data.jazoest || ''
        }
      };
    }
    return bizRes;
  }

  return {
    getCurrentUserId,
    getActiveProfileId,
    getSessionRevision: () => sessionRevision,
    getWebSession,
    getEaabToken,
    getEaagToken,
    getBusinessSettingsSession,
    getDtsgTokens: options => readForCurrentAccount(getDtsgTokens, options),
    getIdentityToken: options => readForCurrentAccount(getIdentityToken, options),
    invalidate
  };
}
