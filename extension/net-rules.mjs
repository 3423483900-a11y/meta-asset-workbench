export const META_NET_RULE_IDS = [1001, 1002, 1003, 1004, 1005];

const headerRule = (id, urlFilter, origin, referer, secFetchSite, extensionId) => ({
  id,
  priority: 1,
  action: {
    type: 'modifyHeaders',
    requestHeaders: [
      { header: 'Origin', operation: 'set', value: origin },
      { header: 'Referer', operation: 'set', value: referer },
      { header: 'Sec-Fetch-Site', operation: 'set', value: secFetchSite }
    ]
  },
  condition: {
    urlFilter,
    initiatorDomains: [extensionId],
    resourceTypes: ['xmlhttprequest']
  }
});

/** Build dynamic declarativeNetRequest rules scoped strictly to this extension's requests. */
export function buildMetaNetRules(extensionId) {
  if (typeof extensionId !== 'string' || !extensionId.trim()) {
    throw new Error('Extension ID is required for declarativeNetRequest rules');
  }
  return [
    headerRule(1001, '||business.facebook.com/', 'https://business.facebook.com', 'https://business.facebook.com/', 'none', extensionId),
    headerRule(1002, '||www.facebook.com/', 'https://www.facebook.com', 'https://www.facebook.com/', 'none', extensionId),
    headerRule(1003, '||adsmanager.facebook.com/', 'https://adsmanager.facebook.com', 'https://adsmanager.facebook.com/', 'none', extensionId),
    headerRule(1004, '||adsmanager-graph.facebook.com/', 'https://adsmanager.facebook.com', 'https://adsmanager.facebook.com/', 'same-site', extensionId),
    headerRule(1005, '||graph.facebook.com/', 'https://www.facebook.com', 'https://www.facebook.com/', 'same-site', extensionId)
  ];
}

/** Idempotently register dynamic request-header rules in the extension background worker. */
export async function registerMetaNetRules(api = globalThis.chrome) {
  const update = api?.declarativeNetRequest?.updateDynamicRules;
  const extensionId = api?.runtime?.id;
  if (typeof update !== 'function' || typeof extensionId !== 'string' || !extensionId.trim()) {
    return { ok: false, skipped: true };
  }
  await update.call(api.declarativeNetRequest, {
    removeRuleIds: META_NET_RULE_IDS,
    addRules: buildMetaNetRules(extensionId)
  });
  return { ok: true, ruleIds: [...META_NET_RULE_IDS] };
}

let readyPromise = null;

/** Ensure dynamic DNR rules are registered in the current extension context before live fetches. */
export async function ensureMetaNetRules(api = globalThis.chrome) {
  if (api !== globalThis.chrome) {
    return registerMetaNetRules(api).catch(() => ({ ok: false, skipped: true }));
  }
  if (!readyPromise) {
    readyPromise = registerMetaNetRules(api)
      .then(result => {
        if (!result?.ok) readyPromise = null;
        return result;
      })
      .catch(() => {
        readyPromise = null;
        return { ok: false, skipped: true };
      });
  }
  return readyPromise;
}
