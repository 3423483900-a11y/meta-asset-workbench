import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const ALLOWED_DOC_IDS = new Set([
  '27839253259098711',
  '28742733598710547',
  '27883096114632444',
  '28652392467728708'
]);

function assertNoSecretsOrUnexpectedLongIds(text, label, { allowDocIds = ALLOWED_DOC_IDS } = {}) {
  const tokenPattern = new RegExp('EAA[A-Za-z0-9_-]{8,}');
  const dtsgAssignPattern = new RegExp('fb_' + 'dtsg\\s*[:=]\\s*["\']?[A-Za-z0-9:_-]{4,}', 'i');
  const cUserAssignPattern = new RegExp('\\bc_' + 'user\\s*[:=]\\s*["\']?\\d+', 'i');
  const cookieAssignPattern = new RegExp('\\bcook' + 'ie\\s*[:=]\\s*["\']?[^"\'\\r\\n]{6,}', 'i');
  const accessTokenPattern = new RegExp('access_' + 'token\\s*[:=]\\s*["\']?[A-Za-z0-9_-]{6,}', 'i');
  const authBearerPattern = new RegExp('authorization\\s*:\\s*bearer\\s+[A-Za-z0-9._-]{8,}', 'i');

  for (const [name, re] of [
    ['EAA* token', tokenPattern],
    ['session token assignment', dtsgAssignPattern],
    ['numeric account cookie assignment', cUserAssignPattern],
    ['cookie value assignment', cookieAssignPattern],
    ['access token assignment', accessTokenPattern],
    ['bearer header value', authBearerPattern]
  ]) {
    assert.equal(re.test(text), false, `${label} must not contain ${name}`);
  }

  for (const match of text.matchAll(/\b\d{15,}\b/g)) {
    assert.equal(allowDocIds.has(match[0]), true, `${label} contains unexpected long numeric id: ${match[0]}`);
  }
}

test('S3-04 脱敏实证归档结构完整且正例编号齐备', async () => {
  const raw = await readFile(new URL('../.scratch/pixel-sharing/prototype-write-contracts.json', import.meta.url), 'utf8');
  const parsed = JSON.parse(raw);

  assert.equal(parsed.documented_candidates?.evidence_level, 'official_reference_only');
  assert.deepEqual(
    Object.keys(parsed.documented_candidates?.operations ?? {}),
    ['sharePixel', 'acceptAgreement', 'assignPixel']
  );

  const records = parsed.unverified_write_contract;
  assert.equal(Array.isArray(records), true);
  assert.equal(records.length, 3);

  const byTicket = new Map(records.map(entry => [entry.ticket, entry]));
  assert.deepEqual([...byTicket.keys()], ['01', '02', '03']);

  const share = byTicket.get('01');
  assert.equal(share.operation, '像素分享');
  assert.equal(share.channel, 'browser-session');
  assert.equal(share.positive_evidence_id, 'S3-LIVE-01-20261130');
  assert.equal(share.endpoint, 'https://business.facebook.com/api/graphql/');
  assert.equal(share.method, 'POST');
  assert.equal(share.fb_api_req_friendly_name, 'BizKitSettingsAddPartnerToAssetMutation');
  assert.equal(share.doc_id, '27839253259098711');
  assert.deepEqual(share.variables, [
    'businessID',
    'assetID',
    'surfaceParams',
    'toBusinessID',
    'taskIDs',
    'shouldFetchPartnerName',
    'qplJoinID'
  ]);
  assert.equal(share.error_mapping, null);

  const accept = byTicket.get('02');
  assert.equal(accept.operation, '接受共享协议');
  assert.equal(accept.channel, 'browser-session');
  assert.equal(accept.write_mode, 'native-guidance');
  assert.equal(accept.positive_evidence_id, 'S3-LIVE-02-20261130');
  assert.equal(accept.endpoint, null);
  assert.equal(accept.method, null);
  assert.equal(accept.doc_id, null);
  assert.equal(accept.success_response_path, null);
  assert.equal(accept.error_mapping, null);

  const assign = byTicket.get('03');
  assert.equal(assign.operation, '广告账户分配');
  assert.equal(assign.channel, 'browser-session');
  assert.equal(assign.positive_evidence_id, 'S3-LIVE-03-20261130');
  assert.equal(assign.endpoint, 'https://adsmanager-graph.facebook.com/v16.0/{pixelId}/shared_accounts');
  assert.equal(assign.method, 'POST');
  assert.deepEqual(assign.variables, ['business', 'account_id']);
  assert.equal(assign.success_response_path, '$.success === true');
  assert.equal(assign.error_mapping, null);

  assertNoSecretsOrUnexpectedLongIds(raw, 'prototype-write-contracts.json');
  const sensitiveWordCheck = new RegExp(`fb_${'dtsg'}|\\bc_${'user'}\\b|\\bcook` + 'ie\\b', 'i');
  assert.equal(sensitiveWordCheck.test(raw), false, 'prototype-write-contracts.json must not mention credential field names');
});

test('S3-04 新增与更新的归档及评审文档严格脱敏，无凭证或真实数字编号泄露', async () => {
  const files = [
    ['../docs/adr/0005-browser-session-bizkit-dataset-semantics.md', null],
    ['../.scratch/pixel-sharing/issues/01-share-permissions.md', '### 2026-11-30 真机单次正例归档'],
    ['../.scratch/pixel-sharing/issues/02-accept-agreement.md', '### 2026-11-30 真机单次正例归档'],
    ['../.scratch/pixel-sharing/issues/03-account-assignment.md', '### 2026-11-30 真机单次正例归档'],
    ['../docs/ANTIGRAVITY-V1-REVIEW.md', '## 阶段 3 实证闭环与 V1 放行评审材料'],
    ['../docs/STAGE3-DEV-PLAN.md', null]
  ];

  for (const [relPath, sectionStart] of files) {
    const content = await readFile(new URL(relPath, import.meta.url), 'utf8');
    if (sectionStart) {
      const idx = content.indexOf(sectionStart);
      assert.ok(idx >= 0, `${relPath} must include ${sectionStart}`);
      const section = content.slice(idx);
      assertNoSecretsOrUnexpectedLongIds(section, `${relPath} (${sectionStart})`);
      const sensitiveFieldRe = new RegExp(`fb_${'dtsg'}|\\bc_${'user'}\\b|\\bcook` + 'ie\\b', 'i');
      assert.equal(sensitiveFieldRe.test(section), false, `${relPath} archive section must remain sanitized`);
    } else {
      assertNoSecretsOrUnexpectedLongIds(content, relPath, {
        // ADR-0005 explicitly documents retired doc_id 24040566188906095; STAGE3-DEV-PLAN.md §S3-01/02 retains two pre-existing Stage 1/2 test pixel IDs.
        allowDocIds: relPath.endsWith('0005-browser-session-bizkit-dataset-semantics.md')
          ? new Set([...ALLOWED_DOC_IDS, '24040566188906095'])
          : relPath.endsWith('STAGE3-DEV-PLAN.md')
            ? new Set([...ALLOWED_DOC_IDS, '1891046008583650', '1550661071458704'])
            : ALLOWED_DOC_IDS
      });
    }
  }
});
