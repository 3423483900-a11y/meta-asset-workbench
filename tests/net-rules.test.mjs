import test from 'node:test';
import assert from 'node:assert/strict';
import { META_NET_RULE_IDS, buildMetaNetRules, ensureMetaNetRules, registerMetaNetRules } from '../extension/net-rules.mjs';

test('buildMetaNetRules 为五个 Meta 域生成隔离到扩展自身 initiatorDomains 的动态请求头规则', () => {
  const extId = 'abcdefghijklmnopabcdefghijklmnop';
  const rules = buildMetaNetRules(extId);
  assert.equal(rules.length, 5);
  assert.deepEqual(rules.map(r => r.id), META_NET_RULE_IDS);

  const byFilter = new Map(rules.map(r => [r.condition.urlFilter, r]));
  const expected = [
    ['||business.facebook.com/', 'https://business.facebook.com', 'https://business.facebook.com/', 'none'],
    ['||www.facebook.com/', 'https://www.facebook.com', 'https://www.facebook.com/', 'none'],
    ['||adsmanager.facebook.com/', 'https://adsmanager.facebook.com', 'https://adsmanager.facebook.com/', 'none'],
    ['||adsmanager-graph.facebook.com/', 'https://adsmanager.facebook.com', 'https://adsmanager.facebook.com/', 'same-site'],
    ['||graph.facebook.com/', 'https://www.facebook.com', 'https://www.facebook.com/', 'same-site']
  ];
  for (const [filter, origin, referer, secFetchSite] of expected) {
    const rule = byFilter.get(filter);
    assert.ok(rule, filter);
    assert.equal(rule.action.type, 'modifyHeaders');
    assert.deepEqual(rule.condition.initiatorDomains, [extId]);
    assert.deepEqual(rule.condition.resourceTypes, ['xmlhttprequest'],
      '导航、子框架和其他资源必须不匹配扩展数据请求规则');
    const headers = Object.fromEntries(rule.action.requestHeaders.map(h => [h.header, h.value]));
    assert.deepEqual(headers, {
      Origin: origin,
      Referer: referer,
      'Sec-Fetch-Site': secFetchSite
    });
  }
});

test('registerMetaNetRules 幂等更新规则且在缺少 declarativeNetRequest 时安全跳过', async () => {
  assert.deepEqual(await registerMetaNetRules({}), { ok: false, skipped: true });
  const calls = [];
  const res = await registerMetaNetRules({
    runtime: { id: 'ext-123' },
    declarativeNetRequest: {
      async updateDynamicRules(payload) {
        calls.push(payload);
      }
    }
  });
  assert.deepEqual(res, { ok: true, ruleIds: META_NET_RULE_IDS });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].removeRuleIds, META_NET_RULE_IDS);
  assert.equal(calls[0].addRules.length, 5);
  assert.deepEqual(calls[0].addRules[0].condition.initiatorDomains, ['ext-123']);

  const ensured = await ensureMetaNetRules({
    runtime: { id: 'ext-456' },
    declarativeNetRequest: { async updateDynamicRules(payload) { calls.push(payload); } }
  });
  assert.deepEqual(ensured, { ok: true, ruleIds: META_NET_RULE_IDS });
  assert.equal(calls.length, 2);
});
