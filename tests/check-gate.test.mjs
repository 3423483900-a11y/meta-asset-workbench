import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHROME_QA_SCRIPTS,
  parseArgs,
  runStaticChecks,
  scanChromeQaDrift,
  scanContractDrift,
  scanHardcodedDocIds,
  scanIssueCommentsIntegrity,
  scanSecretLeaks
} from '../scripts/check.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

async function withTempFixture(setupFn, testFn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'check-gate-fixture-'));
  try {
    await setupFn(dir);
    await testFn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function writeFixtureFile(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, relPath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, 'utf8');
}

function buildBaselineFixture({
  adapterOps = ['verifyIdentity', 'readShareEvidence', 'sharePixel'],
  retiredDocIds = ['24040566188906095'],
  contractsOverride = null
} = {}) {
  const adapterSource = [
    `const RETIRED_DOC_IDS = new Set([${retiredDocIds.map(id => `'${id}'`).join(', ')}]);`,
    `const sessionOperations = new Set([`,
    ...adapterOps.map(op => `  '${op}',`),
    `]);`,
    `export { RETIRED_DOC_IDS, sessionOperations };`
  ].join('\n');

  const contracts = contractsOverride ?? {
    version: 1,
    channel: 'browser-session',
    reads: {
      verifyIdentity: {
        channel: 'browser-session',
        operation: 'verifyIdentity',
        apiVersion: 'v16.0',
        method: 'GET',
        strategy: 'graph',
        path: ['me', 'businesses']
      },
      readShareEvidence: {
        channel: 'browser-session',
        operation: 'readShareEvidence',
        apiVersion: 'v16.0',
        method: 'GET',
        strategy: 'graphql',
        path: ['latest', 'settings', 'events_dataset_and_pixel'],
        graphql: {
          friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
          docId: '28742733598710547'
        }
      }
    },
    writes: {
      sharePixel: {
        channel: 'browser-session',
        operation: 'sharePixel',
        apiVersion: 'v16.0',
        method: 'POST',
        strategy: 'graphql',
        path: [],
        graphql: {
          friendlyName: 'BizKitSettingsAddPartnerToAssetMutation',
          docId: '27839253259098711'
        }
      }
    }
  };

  return { adapterSource, contractsJson: JSON.stringify(contracts, null, 2) };
}

test('实仓静态门禁自检全部通过且对既有脱敏夹具零误报', async () => {
  const result = await runStaticChecks(REPO_ROOT);
  assert.equal(result.ok, true, `预期实仓静态门禁通过，实际发现问题：${JSON.stringify(result.findings)}`);
  assert.equal(result.findings.length, 0);
  assert.equal(CHROME_QA_SCRIPTS.length, 9);
  assert.equal(CHROME_QA_SCRIPTS.includes('qa/chrome-bm.mjs'), true);
  assert.equal(CHROME_QA_SCRIPTS.includes('qa/chrome-page.mjs'), true);
  assert.equal(CHROME_QA_SCRIPTS.includes('qa/chrome-bm-add-page.mjs'), true);
});

test('命令行参数解析支持默认全量、--static-only、--unit-only、--help 及非法参数拦截', () => {
  assert.deepEqual(parseArgs([]), { mode: 'full', help: false });
  assert.deepEqual(parseArgs(['--static-only']), { mode: 'static-only', help: false });
  assert.deepEqual(parseArgs(['--unit-only']), { mode: 'unit-only', help: false });
  assert.deepEqual(parseArgs(['--help']), { mode: 'full', help: true });
  assert.ok(parseArgs(['--unknown']).error);
  assert.ok(parseArgs(['--static-only', '--unit-only']).error);
});

test('干净夹具通过五类静态扫描，允许退役黑名单、外置配置、显式脱敏占位符、完整 QA 登记与规范任务票', async () => {
  const { adapterSource, contractsJson } = buildBaselineFixture();
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'extension/contract-adapter.mjs', adapterSource);
      await writeFixtureFile(dir, 'extension/config/session-contracts.json', contractsJson);
      await writeFixtureFile(dir, 'extension/meta-session-transport.mjs', 'export function callGraph(docId) { return { doc_id: docId }; }\n');
      await writeFixtureFile(dir, 'docs/sample.md', [
        '占位符示例：@token@、{bm_id}、<auth_token>、615500000000001',
        '测试夹具 c_user=615500000000001，格式说明 `xs=[^;\\s]+` 与 `#PWD_BROWSER:5:<ts>:<base64>`'
      ].join('\n'));
      for (const scriptPath of CHROME_QA_SCRIPTS) {
        await writeFixtureFile(dir, scriptPath, '// QA stub\n');
      }
      await writeFixtureFile(dir, 'qa/chrome-driver.mjs', '// shared driver\n');
      await writeFixtureFile(dir, '.scratch/v2-workbench/issues/01-clean.md', [
        '# 01 干净任务票',
        '',
        '```markdown',
        '## Comments',
        '```',
        '',
        '## Comments',
        '',
        '实测通过'
      ].join('\n'));
    },
    async dir => {
      const result = await runStaticChecks(dir);
      assert.equal(result.ok, true, `预期干净夹具通过，实际 findings=${JSON.stringify(result.findings)}`);
      assert.equal(result.findings.length, 0);
    }
  );
});

test('doc_id 零硬编码扫描拦阻扩展源码中的硬编码数字常量与退役 ID', async () => {
  const { adapterSource, contractsJson } = buildBaselineFixture();
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'extension/contract-adapter.mjs', adapterSource);
      await writeFixtureFile(dir, 'extension/config/session-contracts.json', contractsJson);
      await writeFixtureFile(dir, 'extension/meta-session-transport.mjs', "const payload = { docId: '28742733598710547' };\n");
      await writeFixtureFile(dir, 'extension/features/share.mjs', "body.set('doc_id', '27839253259098711');\n");
      await writeFixtureFile(dir, 'extension/features/extra.mjs', "const SHARE_DOC_ID = '27839253259098711';\n");
      await writeFixtureFile(dir, 'extension/features/legacy.mjs', "const oldId = '24040566188906095';\nconst req = { doc_id: '24040566188906095' };\n");
    },
    async dir => {
      const res = await scanHardcodedDocIds(dir);
      assert.equal(res.ok, false);
      const files = new Set(res.findings.map(f => f.file));
      assert.equal(files.has('extension/meta-session-transport.mjs'), true);
      assert.equal(files.has('extension/features/share.mjs'), true);
      assert.equal(files.has('extension/features/extra.mjs'), true);
      assert.equal(files.has('extension/features/legacy.mjs'), true);
      assert.equal(files.has('extension/contract-adapter.mjs'), false);
    }
  );
});

test('契约漂移扫描拦阻操作名不一致与退役 doc_id', async () => {
  await withTempFixture(
    async dir => {
      const { adapterSource, contractsJson } = buildBaselineFixture({
        adapterOps: ['verifyIdentity', 'readShareEvidence', 'missingInConfigOp']
      });
      await writeFixtureFile(dir, 'extension/contract-adapter.mjs', adapterSource);
      await writeFixtureFile(dir, 'extension/config/session-contracts.json', contractsJson);
    },
    async dir => {
      const res = await scanContractDrift(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('contract-drift-missing-in-adapter'), true);
      assert.equal(rules.has('contract-drift-missing-in-config'), true);
    }
  );

  await withTempFixture(
    async dir => {
      const retiredContracts = {
        version: 1,
        channel: 'browser-session',
        reads: {
          verifyIdentity: {
            channel: 'browser-session',
            operation: 'verifyIdentity',
            apiVersion: 'v16.0',
            method: 'POST',
            strategy: 'graph',
            path: ['me', 'businesses']
          },
          readShareEvidence: {
            channel: 'browser-session',
            operation: 'readShareEvidence',
            apiVersion: 'v16.0',
            method: 'GET',
            strategy: 'graphql',
            path: ['latest', 'settings', 'events_dataset_and_pixel'],
            graphql: {
              friendlyName: 'BizKitSettingsBusinessAssetsListPaginationQuery',
              docId: '24040566188906095'
            }
          }
        },
        writes: {
          sharePixel: {
            channel: 'browser-session',
            operation: 'sharePixel',
            apiVersion: 'v16.0',
            method: 'POST',
            strategy: 'graphql',
            path: [],
            graphql: {
              friendlyName: 'BizKitSettingsAddPartnerToAssetMutation',
              docId: '27839253259098711'
            }
          }
        }
      };
      const { adapterSource, contractsJson } = buildBaselineFixture({ contractsOverride: retiredContracts });
      await writeFixtureFile(dir, 'extension/contract-adapter.mjs', adapterSource);
      await writeFixtureFile(dir, 'extension/config/session-contracts.json', contractsJson);
    },
    async dir => {
      const res = await scanContractDrift(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('contract-retired-doc-id'), true);
      assert.equal(rules.has('contract-method-mismatch'), true);
    }
  );
});

test('脱敏泄漏扫描拦阻真实 Cookie、Access Token、#PWD_BROWSER 及 Bearer 头并脱敏告警', async () => {
  const fakeCUser = 'c_' + 'user=100012345678901';
  const fakeXs = 'xs=' + '42%3AabcDEF123456%3A2%3A1700000000';
  const fakeTokenValue = 'EAA' + 'I1234567890abcdefghijklmnopqrstuvwxyzABCD1234';
  const fakePwd = '#PWD_' + 'BROWSER:5:1733000000:AbCdEf1234567890';
  const fakeBearerToken = 'tok_' + '1234567890abcdefghij1234567890';
  const fakeBearer = 'Authorization: ' + 'Bearer ' + fakeBearerToken;

  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, '.scratch/leak-cookie.md', `cookie: ${fakeCUser}; ${fakeXs}\n`);
      await writeFixtureFile(dir, 'scripts/leak-token.mjs', `const t = '${fakeTokenValue}';\n`);
      await writeFixtureFile(dir, '.scratch/leak-pwd.txt', `enc=${fakePwd}\n`);
      await writeFixtureFile(dir, 'docs/leak-header.md', `${fakeBearer}\n`);
    },
    async dir => {
      const res = await scanSecretLeaks(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('secret-cookie-c-user'), true);
      assert.equal(rules.has('secret-cookie-xs'), true);
      assert.equal(rules.has('secret-meta-access-token'), true);
      assert.equal(rules.has('secret-pwd-browser-envelope'), true);
      assert.equal(rules.has('secret-auth-bearer-header'), true);

      const joinedDetails = res.findings.map(f => f.detail).join('\n');
      assert.equal(joinedDetails.includes(fakeTokenValue), false);
      assert.equal(joinedDetails.includes(fakeBearerToken), false);
    }
  );
});

test('脱敏泄漏扫描拦阻真实长度 2FA encrypted_context / shared_prefs_data 载荷并放行占位符与 null', async () => {
  const fakeEncryptedCtx = 'Ctx' + '0123456789abcdef'.repeat(3);
  const fakeSharedPrefs = 'Pref' + 'abcdef0123456789'.repeat(3);

  await withTempFixture(
    async dir => {
      await writeFixtureFile(
        dir,
        'docs/two-step-leak.md',
        [
          `encrypted_context: "${fakeEncryptedCtx}"`,
          `encryptedContext = '${fakeEncryptedCtx}'`,
          `\\"encrypted_context\\":\\"${fakeEncryptedCtx}\\"`,
          `shared_prefs_data: "${fakeSharedPrefs}"`,
          `\\"shared_prefs_data\\":\\"${fakeSharedPrefs}\\"`
        ].join('\n')
      );
    },
    async dir => {
      const res = await scanSecretLeaks(dir);
      assert.equal(res.ok, false);
      const encFindings = res.findings.filter(f => f.rule === 'secret-two-step-encrypted-context');
      const prefsFindings = res.findings.filter(f => f.rule === 'secret-two-step-shared-prefs');
      assert.equal(encFindings.length, 3);
      assert.equal(prefsFindings.length, 2);

      const joinedDetails = res.findings.map(f => f.detail).join('\n');
      assert.equal(joinedDetails.includes(fakeEncryptedCtx), false);
      assert.equal(joinedDetails.includes(fakeSharedPrefs), false);
    }
  );

  await withTempFixture(
    async dir => {
      await writeFixtureFile(
        dir,
        'docs/two-step-clean.md',
        [
          'encrypted_context: "@opaque_context@"',
          'encryptedContext: "{encrypted_context}"',
          'shared_prefs_data: "@opaque_shared_prefs@"',
          'shared_prefs_data: null',
          '"encrypted_context": "short_test_ctx"'
        ].join('\n')
      );
    },
    async dir => {
      const cleanRes = await scanSecretLeaks(dir);
      assert.equal(cleanRes.ok, true, `预期占位符与 null 放行，实际 findings=${JSON.stringify(cleanRes.findings)}`);
      assert.equal(cleanRes.findings.length, 0);
    }
  );
});

test('Chrome QA 注册一致性扫描验证双向一致，允许驱动辅助文件并拦阻漏登记、缺失与重复', async () => {
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'qa/chrome-smoke.mjs', '// smoke\n');
      await writeFixtureFile(dir, 'qa/chrome-bm.mjs', '// bm\n');
      await writeFixtureFile(dir, 'qa/chrome-driver.mjs', '// helper\n');
      await writeFixtureFile(dir, 'qa/workbench-actions.mjs', '// helper\n');
      await writeFixtureFile(dir, 'qa/README.md', '# QA\n');
    },
    async dir => {
      const okRes = await scanChromeQaDrift(dir, ['qa/chrome-smoke.mjs', 'qa/chrome-bm.mjs']);
      assert.equal(okRes.ok, true, `预期正例通过，实际 findings=${JSON.stringify(okRes.findings)}`);
      assert.equal(okRes.findings.length, 0);

      const missingRes = await scanChromeQaDrift(dir, [
        'qa/chrome-smoke.mjs',
        'qa/chrome-bm.mjs',
        'qa/chrome-missing.mjs'
      ]);
      assert.equal(missingRes.ok, false);
      assert.equal(missingRes.findings.some(f => f.rule === 'qa-registry-missing-file'), true);

      const dupRes = await scanChromeQaDrift(dir, [
        'qa/chrome-smoke.mjs',
        'qa/chrome-smoke.mjs',
        'qa/chrome-bm.mjs'
      ]);
      assert.equal(dupRes.ok, false);
      assert.equal(dupRes.findings.some(f => f.rule === 'qa-registry-duplicate'), true);

      await writeFixtureFile(dir, 'qa/chrome-unregistered.mjs', '// new qa\n');
      const unregRes = await scanChromeQaDrift(dir, ['qa/chrome-smoke.mjs', 'qa/chrome-bm.mjs']);
      assert.equal(unregRes.ok, false);
      assert.equal(unregRes.findings.some(f => f.rule === 'qa-registry-unregistered-script' && f.file === 'qa/chrome-unregistered.mjs'), true);
    }
  );
});

test('任务票 Comments 完整性扫描允许单次或代码块示例，拦阻重复 ## Comments 章节', async () => {
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, '.scratch/v2-workbench/issues/01-single.md', [
        '# 01 单次 Comments',
        '',
        '```md',
        '## Comments',
        '```',
        '',
        '## Comments',
        '',
        '唯一结论'
      ].join('\n'));
      await writeFixtureFile(dir, '.scratch/v2-workbench/issues/02-none.md', '# 02 无 Comments 章节\n');
    },
    async dir => {
      const okRes = await scanIssueCommentsIntegrity(dir);
      assert.equal(okRes.ok, true, `预期规范任务票通过，实际 findings=${JSON.stringify(okRes.findings)}`);
      assert.equal(okRes.findings.length, 0);

      await writeFixtureFile(dir, '.scratch/v2-workbench/issues/03-duplicate.md', [
        '# 03 重复 Comments',
        '',
        '## Comments',
        '第一段',
        '',
        '## Comments',
        '第二段'
      ].join('\n'));

      const badRes = await scanIssueCommentsIntegrity(dir);
      assert.equal(badRes.ok, false);
      assert.equal(badRes.findings.length, 1);
      assert.equal(badRes.findings[0].rule, 'issue-duplicate-comments-heading');
      assert.equal(badRes.findings[0].file, '.scratch/v2-workbench/issues/03-duplicate.md');
      assert.equal(badRes.findings[0].line, 6);
    }
  );
});

test('契约漂移扫描拦截 HANDOFF-V2-ARCHITECTURE.md 中的读/写/BM 操作计数漂移', async () => {
  const { adapterSource, contractsJson } = buildBaselineFixture();
  const adapterWithBm = `${adapterSource}\nconst BM_SESSION_OPERATIONS = new Set(['sharePixel']);\n`;
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'extension/contract-adapter.mjs', adapterWithBm);
      await writeFixtureFile(dir, 'extension/config/session-contracts.json', contractsJson);
      await writeFixtureFile(
        dir,
        'docs/HANDOFF-V2-ARCHITECTURE.md',
        '已登记 2 项读操作与 1 项写操作，其中 1 项 `BM_SESSION_OPERATIONS`。\n'
      );
    },
    async dir => {
      const okRes = await scanContractDrift(dir);
      assert.equal(okRes.ok, true, `预期计数一致时通过，实际 findings=${JSON.stringify(okRes.findings)}`);

      await writeFixtureFile(
        dir,
        'docs/HANDOFF-V2-ARCHITECTURE.md',
        '已登记 9 项读操作与 8 项写操作，其中 7 项 `BM_SESSION_OPERATIONS`。\n'
      );
      const driftRes = await scanContractDrift(dir);
      assert.equal(driftRes.ok, false);
      const docFindings = driftRes.findings.filter(f => f.rule === 'contract-doc-count-drift');
      assert.equal(docFindings.length, 3);
      assert.equal(docFindings.every(f => f.file === 'docs/HANDOFF-V2-ARCHITECTURE.md' && f.line === 1), true);
    }
  );
});
