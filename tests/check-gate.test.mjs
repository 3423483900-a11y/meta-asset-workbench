import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APPROVED_RELEASE_BINARY_EXTENSIONS,
  CHROME_QA_SCRIPTS,
  CONTROLLED_SYNTHETIC_CANARIES,
  DEFAULT_MAX_TEXT_SCAN_BYTES,
  EXCLUDED_SCAN_DIRS,
  REQUIRED_PACKAGE_ENTRIES,
  computeCanaryDigest,
  formatStaticStage,
  parseArgs,
  runStaticChecks,
  scanChromeQaDrift,
  scanContractDrift,
  scanForbiddenAndPackage,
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
  assert.equal(result.skipped.length, 0);
  assert.equal(result.results.packageAndArtifacts.ok, true);
  assert.equal(CHROME_QA_SCRIPTS.length, 9);
  assert.equal(CHROME_QA_SCRIPTS.includes('qa/chrome-bm.mjs'), true);
  assert.equal(CHROME_QA_SCRIPTS.includes('qa/chrome-page.mjs'), true);
  assert.equal(CHROME_QA_SCRIPTS.includes('qa/chrome-bm-add-page.mjs'), true);
  assert.equal(EXCLUDED_SCAN_DIRS.has('.git'), true);
  assert.equal(EXCLUDED_SCAN_DIRS.has('node_modules'), true);
  assert.equal(EXCLUDED_SCAN_DIRS.has('ui-src/node_modules'), true);
  assert.ok(DEFAULT_MAX_TEXT_SCAN_BYTES >= 5 * 1024 * 1024);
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
      const result = await runStaticChecks(dir, { requireReleaseEntries: false });
      assert.equal(result.ok, true, `预期显式放行非发布夹具时通过，实际 findings=${JSON.stringify(result.findings)}`);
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
      // OPT-001：诊断只留文件、行、规则名与静态说明，严禁回显任何匹配值前缀或片段
      assert.equal(joinedDetails.includes('10001234'), false);
      assert.equal(joinedDetails.includes('42%3A'), false);
      assert.equal(joinedDetails.includes(fakeTokenValue.slice(0, 6)), false);
      assert.equal(joinedDetails.includes('1733000000'), false);
      assert.equal(joinedDetails.includes(fakeBearerToken.slice(0, 4)), false);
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
      assert.equal(joinedDetails.includes(fakeEncryptedCtx.slice(0, 6)), false);
      assert.equal(joinedDetails.includes(fakeSharedPrefs.slice(0, 6)), false);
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

test('OPT-001：全目录枚举覆盖根文件/extension/ui-src/tests/qa/docs/scripts/.scratch，精确排除依赖与 Git 内部，且不回显值前缀', async () => {
  const fakeToken = 'EAA' + 'Z9876543210zyxwvutsrqponmlkjihgfedcbaABCD5678';
  const fakeDtsg = 'fb_' + 'dtsg=NAfy6O3TK-WxNCNaoN45q_NkPigmUe0fFnKfGD';

  await withTempFixture(
    async dir => {
      // 各业务与工程目录分别写入假数据，均应被命中
      await writeFixtureFile(dir, 'root-leak.txt', `token=${fakeToken}\n`);
      await writeFixtureFile(dir, 'extension/leak.mjs', `const t = '${fakeToken}';\n`);
      await writeFixtureFile(dir, 'extension/ui-dist/workbench.js', `const b = '${fakeToken}';\n`);
      await writeFixtureFile(dir, 'ui-src/src/leak.ts', `export const x = '${fakeDtsg}';\n`);
      await writeFixtureFile(dir, 'tests/uncontrolled-leak.test.mjs', `const t = '${fakeToken}';\n`);
      await writeFixtureFile(dir, 'qa/leak.mjs', `const t = '${fakeToken}';\n`);
      await writeFixtureFile(dir, 'docs/leak.md', `sample ${fakeToken}\n`);
      await writeFixtureFile(dir, 'scripts/leak.mjs', `const t = '${fakeToken}';\n`);
      await writeFixtureFile(dir, '.scratch/leak.md', `${fakeDtsg}\n`);

      // 精确排除的依赖与 Git 内部目录应跳过
      await writeFixtureFile(dir, '.git/config-leak', `token=${fakeToken}\n`);
      await writeFixtureFile(dir, '.worktrees/wt1/leak.txt', `token=${fakeToken}\n`);
      await writeFixtureFile(dir, 'node_modules/pkg/index.js', `const t = '${fakeToken}';\n`);
      await writeFixtureFile(dir, 'ui-src/node_modules/pkg/index.js', `const t = '${fakeToken}';\n`);

      // 非精确排除路径（如 extension/node_modules）仍必须被扫描命中
      await writeFixtureFile(dir, 'extension/node_modules/evil/index.js', `const t = '${fakeToken}';\n`);
    },
    async dir => {
      const res = await scanSecretLeaks(dir);
      assert.equal(res.ok, false);
      const hitFiles = new Set(res.findings.map(f => f.file));

      for (const expected of [
        'root-leak.txt',
        'extension/leak.mjs',
        'extension/ui-dist/workbench.js',
        'ui-src/src/leak.ts',
        'tests/uncontrolled-leak.test.mjs',
        'qa/leak.mjs',
        'docs/leak.md',
        'scripts/leak.mjs',
        '.scratch/leak.md',
        'extension/node_modules/evil/index.js'
      ]) {
        assert.equal(hitFiles.has(expected), true, `预期目录文件被命中：${expected}`);
      }

      for (const excluded of [
        '.git/config-leak',
        '.worktrees/wt1/leak.txt',
        'node_modules/pkg/index.js',
        'ui-src/node_modules/pkg/index.js'
      ]) {
        assert.equal(hitFiles.has(excluded), false, `预期精确排除路径不命中：${excluded}`);
      }

      const formatted = formatStaticStage('全仓脱敏泄漏扫描', res);
      const allOutput = [formatted.header, ...formatted.findingLines].join('\n');
      assert.equal(allOutput.includes(fakeToken.slice(0, 6)), false);
      assert.equal(allOutput.includes('NAfy6O'), false);
    }
  );
});

test('OPT-001：受控测试仅按精确文件与合成探针哈希放行，同文件新增同类未登记匹配或跨文件复用均阻断且零回显', async () => {
  const controlledFile = 'tests/session-diagnostics.test.mjs';
  const approvedCUser = 'c_' + 'user=1000100010001';
  const approvedXs = 'xs=' + 'secret_xs';
  const approvedPwd = '#PWD_' + 'BROWSER:5:1700000000:';
  assert.equal(
    CONTROLLED_SYNTHETIC_CANARIES.get(controlledFile)?.has(computeCanaryDigest('secret-cookie-xs', approvedXs)),
    true
  );

  const unregisteredCUser = 'c_' + 'user=999888777666555';
  const unregisteredXs = 'xs=' + 'unregistered_prod_999';
  const unregisteredPwd = '#PWD_' + 'BROWSER:5:1799999999:AbCdEf';

  await withTempFixture(
    async dir => {
      await writeFixtureFile(
        dir,
        controlledFile,
        `const ok = '${approvedCUser}; ${approvedXs}; ${approvedPwd}cipher';\n`
      );
    },
    async dir => {
      const okRes = await scanSecretLeaks(dir);
      assert.equal(okRes.ok, true, `已登记合成探针应放行，实际 findings=${JSON.stringify(okRes.findings)}`);

      // 同文件新增同类未登记匹配必须全部阻断
      await writeFixtureFile(
        dir,
        controlledFile,
        [
          `const ok = '${approvedCUser}; ${approvedXs}; ${approvedPwd}cipher';`,
          `const bad1 = '${unregisteredCUser}';`,
          `const bad2 = '${unregisteredXs}';`,
          `const bad3 = '${unregisteredPwd}';`
        ].join('\n') + '\n'
      );
      const badRes = await scanSecretLeaks(dir);
      assert.equal(badRes.ok, false);
      assert.equal(badRes.findings.length, 3);
      assert.deepEqual(
        badRes.findings.map(f => ({ file: f.file, line: f.line, rule: f.rule })),
        [
          { file: controlledFile, line: 2, rule: 'secret-cookie-c-user' },
          { file: controlledFile, line: 3, rule: 'secret-cookie-xs' },
          { file: controlledFile, line: 4, rule: 'secret-pwd-browser-envelope' }
        ]
      );
      const formatted = formatStaticStage('全仓脱敏泄漏扫描', badRes);
      const allOutput = [formatted.header, ...formatted.findingLines].join('\n');
      assert.equal(allOutput.includes('999888'), false);
      assert.equal(allOutput.includes('unregistered'), false);
      assert.equal(allOutput.includes('1799999999'), false);

      // 将同一已批准合成探针复制到其他文件必须阻断
      await writeFixtureFile(dir, 'tests/other-uncontrolled.test.mjs', `const leaked = '${approvedXs}';\n`);
      const crossFileRes = await scanSecretLeaks(dir);
      assert.equal(crossFileRes.ok, false);
      assert.equal(
        crossFileRes.findings.some(f => f.file === 'tests/other-uncontrolled.test.mjs' && f.rule === 'secret-cookie-xs'),
        true
      );
    }
  );
});

test('OPT-001：非发布大文本跳过仅显式报告，但超限发布目录/必需产物必须阻断放行', async () => {
  const largeText = 'safe line content\n'.repeat(40); // > 256 bytes
  const largeBinary = Buffer.concat([Buffer.from('PNG\0header'), Buffer.alloc(400, 0x41)]);

  // 1. 仅非发布大文档与大二进制：非发布大文档显式跳过报告且不阻断，大二进制不误报
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'docs/large-notes.txt', largeText);
      await writeFixtureFile(dir, 'docs/large-blob.dat', largeBinary);
    },
    async dir => {
      const secretRes = await scanSecretLeaks(dir, { maxFileBytes: 256 });
      assert.equal(secretRes.ok, true);
      assert.equal(secretRes.findings.length, 0);
      assert.equal(secretRes.skipped.length, 1);
      assert.equal(secretRes.skipped[0].file, 'docs/large-notes.txt');

      const formatted = formatStaticStage('全仓脱敏泄漏扫描', secretRes);
      assert.match(formatted.header, /skipped: 1/);
      assert.equal(
        formatted.skippedLines.some(line => line.includes('[SKIP] docs/large-notes.txt') && line.includes('> 256 bytes')),
        true
      );
      assert.equal(formatted.skippedLines.some(line => line.includes('safe line content')), false);
    }
  );

  // 2. 必需发布产物或发布目录文件超预算未完成扫描：绝对不可给绿灯
  await withTempFixture(
    async dir => {
      await writeFixtureFile(
        dir,
        'extension/manifest.json',
        JSON.stringify({
          manifest_version: 3,
          icons: { '16': 'icons/16.png' },
          background: { service_worker: 'background.mjs', type: 'module' }
        })
      );
      await writeFixtureFile(dir, 'extension/background.mjs', 'export {};\n');
      await writeFixtureFile(dir, 'extension/icons/16.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      await writeFixtureFile(
        dir,
        'extension/workbench.html',
        [
          '<link rel="stylesheet" href="ui-dist/workbench.css">',
          '<script type="module" src="ui-dist/huge-bundle.js"></script>'
        ].join('\n') + '\n'
      );
      await writeFixtureFile(dir, 'extension/ui-dist/workbench.css', 'body { color: #fff; }\n');
      await writeFixtureFile(dir, 'extension/ui-dist/huge-bundle.js', largeText);
      await writeFixtureFile(
        dir,
        'extension/features/registry.json',
        JSON.stringify([{ module: './bm.mjs' }])
      );
      await writeFixtureFile(dir, 'extension/features/bm.mjs', 'export default {};\n');
    },
    async dir => {
      const secretRes = await scanSecretLeaks(dir, { maxFileBytes: 256 });
      assert.equal(secretRes.ok, false);
      assert.equal(secretRes.skipped.some(item => item.file === 'extension/ui-dist/huge-bundle.js'), true);
      assert.equal(
        secretRes.findings.some(
          f => f.file === 'extension/ui-dist/huge-bundle.js' && f.rule === 'release-asset-scan-incomplete'
        ),
        true
      );

      const pkgRes = await scanForbiddenAndPackage(dir, { maxFileBytes: 256 });
      assert.equal(pkgRes.ok, false);
      assert.equal(
        pkgRes.skipped.some(item => item.file === 'extension/ui-dist/huge-bundle.js' && item.reason === 'release-asset-exceeds-limit'),
        true
      );
      assert.equal(
        pkgRes.findings.some(
          f => f.file === 'extension/ui-dist/huge-bundle.js' && f.rule === 'artifact-scan-incomplete'
        ),
        true
      );

      // 放宽至正常预算后同一干净发布夹具通过
      const passSecret = await scanSecretLeaks(dir, { maxFileBytes: 65536 });
      assert.equal(passSecret.ok, true);
      const passPkg = await scanForbiddenAndPackage(dir, { maxFileBytes: 65536 });
      assert.equal(passPkg.ok, true);
    }
  );
});

test('OPT-001：发布必需入口缺失、畸形注册表或声明资源为目录时默认阻断，仅显式选项允许非发布夹具跳过', async () => {
  assert.deepEqual([...REQUIRED_PACKAGE_ENTRIES], [
    'extension/manifest.json',
    'extension/workbench.html',
    'extension/features/registry.json'
  ]);

  // 1. 空目录默认必须失败，显式 requireReleaseEntries=false 才允许通过
  await withTempFixture(
    async () => {},
    async dir => {
      const defaultRes = await scanForbiddenAndPackage(dir);
      assert.equal(defaultRes.ok, false);
      const rules = new Set(defaultRes.findings.map(f => f.rule));
      assert.equal(rules.has('package-manifest-missing'), true);
      assert.equal(rules.has('package-html-missing'), true);
      assert.equal(rules.has('package-registry-missing'), true);

      const optOutRes = await scanForbiddenAndPackage(dir, { requireReleaseEntries: false });
      assert.equal(optOutRes.ok, true);
      assert.equal(optOutRes.findings.length, 0);
    }
  );

  // 2. 非数组/空数组/畸形条目 registry.json、非对象 manifest.json 与目录冒充普通文件均阻断
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'extension/manifest.json', JSON.stringify(['not-an-object']));
      await writeFixtureFile(dir, 'extension/workbench.html', '<!doctype html><div id="root"></div>\n');
      await writeFixtureFile(dir, 'extension/features/registry.json', JSON.stringify({ notArray: true }));
    },
    async dir => {
      const res = await scanForbiddenAndPackage(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('package-manifest-invalid'), true);
      assert.equal(rules.has('package-html-missing-script'), true);
      assert.equal(rules.has('package-html-missing-stylesheet'), true);
      assert.equal(rules.has('package-registry-invalid-shape'), true);
    }
  );

  await withTempFixture(
    async dir => {
      await writeFixtureFile(
        dir,
        'extension/manifest.json',
        JSON.stringify({
          manifest_version: 3,
          icons: { '16': 'icons/16.png' },
          background: { service_worker: 'background.mjs' }
        })
      );
      // 用目录冒充必需普通文件
      await mkdir(path.join(dir, 'extension/background.mjs'), { recursive: true });
      await writeFixtureFile(dir, 'extension/icons/16.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      await writeFixtureFile(dir, 'extension/workbench.html', '<script src="ui-dist/workbench.js"></script>\n');
      await mkdir(path.join(dir, 'extension/ui-dist/workbench.js'), { recursive: true });
      await writeFixtureFile(
        dir,
        'extension/features/registry.json',
        JSON.stringify([{ module: './bm.mjs' }, 'bad-entry', {}])
      );
      await mkdir(path.join(dir, 'extension/features/bm.mjs'), { recursive: true });
    },
    async dir => {
      const res = await scanForbiddenAndPackage(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('package-manifest-missing-asset'), true);
      assert.equal(rules.has('package-html-missing-asset'), true);
      assert.equal(rules.has('package-registry-missing-asset'), true);
      assert.equal(rules.has('package-registry-invalid-entry'), true);
    }
  );
});

test('OPT-001：独立禁入文件、打包清单与产物可提取文本/远程资源检查拦截违规并放行合法产物', async () => {
  const fakeToken = 'EAA' + 'G9999999999abcdefghijklmnopqrstuvwxyzWXYZ0001';

  // 1. 合法打包夹具（含 CSS 注释 URL、内联 SVG data URI、.env.example）应全部通过
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, '.env.example', 'SAMPLE_KEY=placeholder\n');
      await writeFixtureFile(
        dir,
        'extension/manifest.json',
        JSON.stringify({
          manifest_version: 3,
          name: 'Test',
          version: '1.0.0',
          icons: { '16': 'icons/16.png' },
          background: { service_worker: 'background.mjs', type: 'module' }
        })
      );
      await writeFixtureFile(dir, 'extension/background.mjs', 'export {};\n');
      await writeFixtureFile(dir, 'extension/icons/16.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      await writeFixtureFile(
        dir,
        'extension/workbench.html',
        [
          '<!doctype html>',
          '<link rel="stylesheet" href="ui-dist/workbench.css">',
          '<script type="module" src="ui-dist/workbench.js"></script>'
        ].join('\n')
      );
      await writeFixtureFile(
        dir,
        'extension/ui-dist/workbench.css',
        [
          '/*! tailwindcss v4 | https://tailwindcss.com */',
          '.icon { background: url("data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\'></svg>"); }'
        ].join('\n')
      );
      await writeFixtureFile(
        dir,
        'extension/ui-dist/workbench.js',
        'const ns = "http://www.w3.org/2000/svg"; const help = "https://business.facebook.com/settings";\n'
      );
      await writeFixtureFile(
        dir,
        'extension/features/registry.json',
        JSON.stringify([{ module: './bm.mjs', contracts: './bm.contracts.json' }])
      );
      await writeFixtureFile(dir, 'extension/features/bm.mjs', 'export default {};\n');
      await writeFixtureFile(dir, 'extension/features/bm.contracts.json', '{}\n');
    },
    async dir => {
      const okRes = await scanForbiddenAndPackage(dir);
      assert.equal(okRes.ok, true, `合法打包夹具应通过，实际 findings=${JSON.stringify(okRes.findings)}`);
      assert.equal(okRes.findings.length, 0);
    }
  );

  // 2. 禁入文件、清单缺件、内联脚本、产物敏感可提取文本（文本+二进制）与远程资源全部拦阻
  await withTempFixture(
    async dir => {
      await writeFixtureFile(dir, 'capture.har', '{}');
      await writeFixtureFile(dir, 'System.Collections.Specialized.OrderedDictionary', '{}');
      await writeFixtureFile(dir, '.env', 'SECRET=1\n');
      await writeFixtureFile(dir, 'ui-src/.env.local', 'SECRET=2\n');
      await writeFixtureFile(dir, 'scripts/private.pem', '-----BEGIN KEY-----\n');
      await writeFixtureFile(dir, 'extension/ui-dist/workbench.js.map', '{}');
      await writeFixtureFile(
        dir,
        'extension/manifest.json',
        JSON.stringify({
          manifest_version: 3,
          icons: { '16': 'icons/missing.png' },
          background: { service_worker: 'missing-bg.mjs' }
        })
      );
      await writeFixtureFile(
        dir,
        'extension/workbench.html',
        [
          '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">',
          '<script src="ui-dist/missing.js"></script>',
          '<script>console.log("inline")</script>'
        ].join('\n')
      );
      await writeFixtureFile(
        dir,
        'extension/ui-dist/workbench.css',
        '@import url("https://cdn.example.com/font.css");\n.a { background: url(https://cdn.example.com/bg.png); }\n'
      );
      await writeFixtureFile(
        dir,
        'extension/ui-dist/workbench.js',
        [
          `const leaked = "${fakeToken}";`,
          'const cdn = "https://cdn.jsdelivr.net/npm/lib/index.js";',
          'fetch("https://telemetry.example.com/ping");'
        ].join('\n')
      );
      await writeFixtureFile(
        dir,
        'extension/ui-dist/icon.png',
        Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]),
          Buffer.from(`embedded ${fakeToken} and https://unpkg.com/evil/index.js`)
        ])
      );
      await writeFixtureFile(
        dir,
        'extension/features/registry.json',
        JSON.stringify([{ module: './missing.mjs', contracts: './missing.json' }])
      );
    },
    async dir => {
      const badRes = await scanForbiddenAndPackage(dir);
      assert.equal(badRes.ok, false);
      const rules = new Set(badRes.findings.map(f => f.rule));

      for (const expectedRule of [
        'forbidden-file-har',
        'forbidden-file-capture-dump',
        'forbidden-file-env',
        'forbidden-file-private-key',
        'package-forbidden-extension-file',
        'package-manifest-missing-asset',
        'package-html-missing-asset',
        'package-registry-missing-asset',
        'artifact-inline-script',
        'artifact-remote-resource',
        'artifact-secret-meta-access-token'
      ]) {
        assert.equal(rules.has(expectedRule), true, `预期命中规则 ${expectedRule}，实际规则：${[...rules].join(', ')}`);
      }

      // 确认二进制产物可提取文本也同时命中敏感凭证与远程资源
      const binFindings = badRes.findings.filter(f => f.file === 'extension/ui-dist/icon.png');
      assert.equal(binFindings.some(f => f.rule === 'artifact-secret-meta-access-token'), true);
      assert.equal(binFindings.some(f => f.rule === 'artifact-remote-resource'), true);

      // 确认所有诊断 detail 不回显匹配值或 URL 片段
      const allDetails = badRes.findings.map(f => f.detail).join('\n');
      assert.equal(allDetails.includes(fakeToken.slice(0, 6)), false);
      assert.equal(allDetails.includes('cdn.jsdelivr.net'), false);
      assert.equal(allDetails.includes('fonts.googleapis.com'), false);
    }
  );
});

test('OPT-001：普通扩展子目录内的二进制发布文件全量受检（合法放行，含敏感/外链/超限/未经批准二进制均阻断）', async () => {
  assert.equal(APPROVED_RELEASE_BINARY_EXTENSIONS.has('.png'), true);
  assert.equal(APPROVED_RELEASE_BINARY_EXTENSIONS.has('.bin'), false);
  const fakeToken = 'EAA' + 'H1122334455abcdefghijklmnopqrstuvwxyzQWER9012';
  const cleanPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]);

  const scaffoldValidRelease = async dir => {
    await writeFixtureFile(
      dir,
      'extension/manifest.json',
      JSON.stringify({
        manifest_version: 3,
        icons: { '16': 'icons/16.png' },
        background: { service_worker: 'background.mjs' }
      })
    );
    await writeFixtureFile(dir, 'extension/background.mjs', 'export {};\n');
    await writeFixtureFile(dir, 'extension/icons/16.png', cleanPng);
    await writeFixtureFile(
      dir,
      'extension/workbench.html',
      '<link rel="stylesheet" href="ui-dist/workbench.css">\n<script type="module" src="ui-dist/workbench.js"></script>\n'
    );
    await writeFixtureFile(dir, 'extension/ui-dist/workbench.css', 'body { color: #fff; }\n');
    await writeFixtureFile(dir, 'extension/ui-dist/workbench.js', 'export const ok = true;\n');
    await writeFixtureFile(dir, 'extension/features/registry.json', JSON.stringify([{ module: './bm.mjs' }]));
    await writeFixtureFile(dir, 'extension/features/bm.mjs', 'export default {};\n');
  };

  // 1. 普通扩展子目录中的干净、经批准二进制通过两条扫描
  await withTempFixture(
    async dir => {
      await scaffoldValidRelease(dir);
      await writeFixtureFile(dir, 'extension/assets/badge.png', cleanPng);
    },
    async dir => {
      const secretRes = await scanSecretLeaks(dir);
      assert.equal(secretRes.ok, true, `干净子目录 PNG 应通过脱敏扫描：${JSON.stringify(secretRes.findings)}`);
      const pkgRes = await scanForbiddenAndPackage(dir);
      assert.equal(pkgRes.ok, true, `干净子目录 PNG 应通过打包扫描：${JSON.stringify(pkgRes.findings)}`);
    }
  );

  // 2. 普通扩展子目录二进制：含敏感/外链、超限、未经批准类型均阻断，且不回显敏感片段
  await withTempFixture(
    async dir => {
      await scaffoldValidRelease(dir);
      await writeFixtureFile(
        dir,
        'extension/assets/tainted.png',
        Buffer.concat([cleanPng, Buffer.from(`payload ${fakeToken} https://cdn.jsdelivr.net/pkg/a.js`)])
      );
      await writeFixtureFile(
        dir,
        'extension/assets/oversized.png',
        Buffer.concat([cleanPng, Buffer.alloc(400, 0x42)])
      );
      await writeFixtureFile(
        dir,
        'extension/features/opaque.bin',
        Buffer.from([0x00, 0x01, 0x02, 0x03])
      );
    },
    async dir => {
      const secretRes = await scanSecretLeaks(dir, { maxFileBytes: 256 });
      assert.equal(secretRes.ok, false);
      assert.equal(
        secretRes.findings.some(f => f.file === 'extension/assets/tainted.png' && f.rule === 'secret-meta-access-token'),
        true
      );
      assert.equal(
        secretRes.findings.some(f => f.file === 'extension/assets/oversized.png' && f.rule === 'release-asset-scan-incomplete'),
        true
      );
      assert.equal(
        secretRes.skipped.some(s => s.file === 'extension/assets/oversized.png' && s.reason === 'release-binary-exceeds-limit'),
        true
      );
      assert.equal(secretRes.findings.map(f => f.detail).join('\n').includes(fakeToken.slice(0, 6)), false);

      const pkgRes = await scanForbiddenAndPackage(dir, { maxFileBytes: 256 });
      assert.equal(pkgRes.ok, false);
      assert.equal(
        pkgRes.findings.some(f => f.file === 'extension/assets/tainted.png' && f.rule === 'artifact-secret-meta-access-token'),
        true
      );
      assert.equal(
        pkgRes.findings.some(f => f.file === 'extension/assets/tainted.png' && f.rule === 'artifact-remote-resource'),
        true
      );
      assert.equal(
        pkgRes.findings.some(f => f.file === 'extension/assets/oversized.png' && f.rule === 'artifact-scan-incomplete'),
        true
      );
      assert.equal(
        pkgRes.findings.some(f => f.file === 'extension/features/opaque.bin' && f.rule === 'package-unapproved-binary-asset'),
        true
      );
      assert.equal(pkgRes.findings.map(f => f.detail).join('\n').includes(fakeToken.slice(0, 6)), false);
    }
  );
});

test('OPT-001：工作台入口 workbench.html 按职责分别验证必需 JS 脚本与 CSS 样式表，缺任一类均失败', async () => {
  const scaffoldBase = async (dir, htmlContent) => {
    await writeFixtureFile(
      dir,
      'extension/manifest.json',
      JSON.stringify({
        manifest_version: 3,
        icons: { '16': 'icons/16.png' },
        background: { service_worker: 'background.mjs' }
      })
    );
    await writeFixtureFile(dir, 'extension/background.mjs', 'export {};\n');
    await writeFixtureFile(dir, 'extension/icons/16.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await writeFixtureFile(dir, 'extension/ui-dist/workbench.js', 'export const ok = true;\n');
    await writeFixtureFile(dir, 'extension/ui-dist/workbench.css', 'body { color: #fff; }\n');
    await writeFixtureFile(dir, 'extension/features/registry.json', JSON.stringify([{ module: './bm.mjs' }]));
    await writeFixtureFile(dir, 'extension/features/bm.mjs', 'export default {};\n');
    await writeFixtureFile(dir, 'extension/workbench.html', htmlContent);
  };

  // 1. 仅有 JS 脚本、缺少 CSS 样式表 -> 失败
  await withTempFixture(
    dir => scaffoldBase(dir, '<script type="module" src="ui-dist/workbench.js"></script>\n'),
    async dir => {
      const res = await scanForbiddenAndPackage(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('package-html-missing-stylesheet'), true);
      assert.equal(rules.has('package-html-missing-script'), false);
    }
  );

  // 2. 仅有 CSS 样式表、缺少 JS 脚本 -> 失败
  await withTempFixture(
    dir => scaffoldBase(dir, '<link href="ui-dist/workbench.css" rel="stylesheet">\n'),
    async dir => {
      const res = await scanForbiddenAndPackage(dir);
      assert.equal(res.ok, false);
      const rules = new Set(res.findings.map(f => f.rule));
      assert.equal(rules.has('package-html-missing-script'), true);
      assert.equal(rules.has('package-html-missing-stylesheet'), false);
    }
  );

  // 3. JS 与 CSS 均存在 -> 通过
  await withTempFixture(
    dir =>
      scaffoldBase(
        dir,
        '<link href="ui-dist/workbench.css" rel="stylesheet">\n<script type="module" src="ui-dist/workbench.js"></script>\n'
      ),
    async dir => {
      const res = await scanForbiddenAndPackage(dir);
      assert.equal(res.ok, true, `同时具备 JS 与 CSS 应通过：${JSON.stringify(res.findings)}`);
    }
  );
});
