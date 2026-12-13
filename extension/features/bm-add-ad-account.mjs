// Deep feature module for BM ad account acquisition (access request & ownership claim).
import { openBatchQueue } from '../batch-queue.mjs';
import { requiredContracts } from '../contract-adapter.mjs';
import { createChallengeRetriggerHandler, handleQueueSecurityChallenge } from './two-step-queue-helper.mjs';

const numericId = value => typeof value === 'string' && /^\d+$/.test(value);

export const BM_ADD_AD_ACCOUNT_MAX_ITEMS = 15;
export const BM_ADD_AD_ACCOUNT_MODES = Object.freeze(['request', 'claim']);
export const BM_ADD_AD_ACCOUNT_MODE_LABELS = Object.freeze({
  request: '申请访问权限',
  claim: '获取归属权'
});
export const BM_ADD_AD_ACCOUNT_ACCESS_LEVELS = Object.freeze([
  Object.freeze({ id: 'full', label: '完全管理', desc: '具备管理、投放、财务与查看完整权限' }),
  Object.freeze({ id: 'advertise', label: '广告管理', desc: '具备创建编辑广告、查看成效与素材权限' }),
  Object.freeze({ id: 'view', label: '仅查看', desc: '仅具备广告数据与成效只读查看权限' })
]);

const ACCESS_LEVEL_IDS = new Set(BM_ADD_AD_ACCOUNT_ACCESS_LEVELS.map(item => item.id));
const GLOBAL_STOP_CODES = new Set([
  'AUTH_MISSING',
  'AUTH_EXPIRED',
  'IDENTITY_UNVERIFIED',
  'LOGIN_REQUIRED',
  'RATE_LIMITED',
  'SECURITY_CHALLENGE'
]);

function classifyWriteFailure(res) {
  if (res.code === 'INVALID_INPUT' || res.code === 'ITEM_FAILED') {
    return { kind: 'item-error', reason: res.message };
  }
  if (GLOBAL_STOP_CODES.has(res.code)) {
    return { kind: 'global-error', reason: res.message, retryAt: res.retryAt };
  }
  return { kind: 'unknown', reason: res.message || '提交结果待核验' };
}

export function normalizeAdAccountInput(rawToken) {
  const trimmed = String(rawToken ?? '').trim();
  if (!trimmed) return { ok: false, rawInput: trimmed, reason: '输入为空' };
  const stripped = trimmed.replace(/^act_/i, '');
  if (!numericId(stripped)) {
    return {
      ok: false,
      rawInput: trimmed,
      reason: '广告账户编号格式无效，请输入纯数字或 act_ 前缀数字编号'
    };
  }
  return {
    ok: true,
    rawInput: trimmed,
    adAccountId: stripped
  };
}

export function parseAdAccountTargets(rawInput) {
  const tokens = String(rawInput ?? '')
    .split(/[\r\n,;\s]+/)
    .map(item => item.trim())
    .filter(Boolean);

  const items = [];
  const invalid = [];
  const seen = new Set();
  let duplicateCount = 0;

  for (const token of tokens) {
    const parsed = normalizeAdAccountInput(token);
    if (!parsed.ok) {
      invalid.push({ rawInput: token, reason: parsed.reason });
      continue;
    }
    if (seen.has(parsed.adAccountId)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(parsed.adAccountId);
    items.push(parsed);
  }

  if (items.length > BM_ADD_AD_ACCOUNT_MAX_ITEMS) {
    return {
      ok: false,
      code: 'MAX_ITEMS_EXCEEDED',
      items,
      invalid,
      duplicateCount,
      maxItems: BM_ADD_AD_ACCOUNT_MAX_ITEMS,
      message: `单批最多仅支持处理 ${BM_ADD_AD_ACCOUNT_MAX_ITEMS} 个广告账户（当前去重后 ${items.length} 个），请分批提交。`
    };
  }

  return {
    ok: true,
    items,
    invalid,
    duplicateCount,
    maxItems: BM_ADD_AD_ACCOUNT_MAX_ITEMS,
    message: items.length
      ? `已解析 ${items.length} 个广告账户${duplicateCount ? `（去重 ${duplicateCount} 个）` : ''}${invalid.length ? `，另有 ${invalid.length} 项格式无效` : ''}`
      : '请输入至少 1 个广告账户 ID（支持纯数字或 act_ 前缀）'
  };
}

export function createBmAddAdAccountController({
  resolveSingleAddAssetBm,
  resolveBmScope,
  checkActiveIdentityAndPlatform,
  session,
  storage,
  locks,
  clock,
  random,
  sessionSignal,
  opsQueue,
  openVerificationDrawer = null
}) {
  const queues = new Map();

  async function verifyAdAccountInBm(scope, bmId, adAccountId, mode, signal, challengeCtx = null) {
    const readRes = await scope.adapter.execute(
      'listBmAdAccounts',
      { bmId },
      scope.context,
      { signal }
    );
    if (!readRes.ok) {
      if (challengeCtx) {
        const challengeRes = handleQueueSecurityChallenge({
          res: readRes,
          batchId: challengeCtx.batchId,
          itemKey: challengeCtx.itemKey,
          stage: 'check',
          checked: true,
          nativeUrl: `https://business.facebook.com/latest/settings/ad_accounts?business_id=${bmId}`,
          adapter: scope.adapter,
          context: challengeCtx.execCtx,
          queue: challengeCtx.queue,
          opsQueue,
          openVerificationDrawer,
          sessionSignal
        });
        if (challengeRes) return challengeRes;
      }
      if (GLOBAL_STOP_CODES.has(readRes.code)) {
        return { kind: 'global-error', reason: readRes.message, retryAt: readRes.retryAt, checked: true };
      }
      return { kind: 'unknown', reason: readRes.message || '回查 BM 广告账户列表失败，结果待核验', checked: true };
    }
    if (readRes.data?.complete === false) {
      return { kind: 'unknown', reason: 'BM 广告账户列表回查不完整，结果待核验', checked: true };
    }

    const items = Array.isArray(readRes.data?.items) ? readRes.data.items : [];
    const matched = items.find(acc => acc.adAccountId === adAccountId);
    if (!matched) {
      return {
        kind: 'unknown',
        reason: mode === 'request'
          ? '已发出访问权限申请，尚未在 BM 列表生效（可能待原所有者审批）'
          : '已发出归属认领，尚未在 BM 自有账户列表核实到该账户',
        checked: true
      };
    }

    if (mode === 'claim' && matched.ownership !== 'owned') {
      return {
        kind: 'unknown',
        reason: '该广告账户在 BM 中仍非自有归属状态，请刷新确认',
        checked: true
      };
    }

    return {
      kind: 'success',
      reason: mode === 'claim' ? '已核实纳入本 BM 自有广告账户' : '已核实具备该广告账户访问权限',
      checked: true
    };
  }

  function ensureQueue(bmId) {
    const existing = queues.get(bmId);
    if (existing) return existing;

    const scope = resolveBmScope(bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'bm_add_ad_account',
      storage,
      locks,
      clock,
      random,
      sessionSignal,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: (item, execCtx) => {
        const activeCheck = checkActiveIdentityAndPlatform(scope, execCtx);
        if (!activeCheck.ok) return activeCheck;
        if (execCtx.bmId !== item.bmId || (session && !session.contextForBm(execCtx.bmId))) {
          return {
            ok: false,
            code: 'IDENTITY_UNVERIFIED',
            message: `目标 BM ${item.bmId} 不在当前已核实身份作用域内，已暂停`
          };
        }
        const writeOp = item.mode === 'claim' ? 'claimBmAdAccount' : 'requestBmAdAccountAccess';
        return requiredContracts(scope.adapter, [writeOp, 'listBmAdAccounts']);
      },
      submit: async (item, execCtx, _submitContext, meta) => {
        const isClaim = item.mode === 'claim';
        const res = await scope.adapter.execute(
          isClaim ? 'claimBmAdAccount' : 'requestBmAdAccountAccess',
          isClaim
            ? { bmId: execCtx.bmId, adAccountId: item.adAccountId }
            : { bmId: execCtx.bmId, adAccountId: item.adAccountId, accessLevel: item.accessLevel || 'full' },
          execCtx,
          { signal: sessionSignal }
        );
        if (!res.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: `https://business.facebook.com/latest/settings/ad_accounts?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return classifyWriteFailure(res);
        }
        if (res.data?.acknowledged !== true) {
          return { kind: 'unknown', reason: '增加广告账户回执不明确，结果待核验' };
        }
        return verifyAdAccountInBm(scope, execCtx.bmId, item.adAccountId, item.mode, sessionSignal, {
          batchId: meta?.batchId,
          itemKey: item.itemKey,
          execCtx,
          queue
        });
      },
      check: async (item, execCtx, _submitContext, meta) => {
        return verifyAdAccountInBm(scope, execCtx.bmId, item.adAccountId, item.mode, sessionSignal, {
          batchId: meta?.batchId,
          itemKey: item.itemKey,
          execCtx,
          queue
        });
      }
    });

    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${bmId}）` : bmId;
    opsQueue?.registerQueue?.({
      context: scope.context,
      kind: 'bm_add_ad_account',
      queue,
      bmLabel,
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: `https://business.facebook.com/latest/settings/ad_accounts?business_id=${bmId}`,
        runCheck: async (item, execCtx) => {
          const readRes = await scope.adapter.execute('listBmAdAccounts', { bmId: execCtx.bmId }, execCtx, { signal: sessionSignal });
          if (!readRes.ok) return readRes;
          if (readRes.data?.complete === false) return { kind: 'unknown', confirmedNotApplied: false };
          const items = Array.isArray(readRes.data?.items) ? readRes.data.items : [];
          const matched = items.find(acc => acc.adAccountId === item.adAccountId);
          const applied = Boolean(matched) && (item.mode !== 'claim' || matched.ownership === 'owned');
          if (applied) return { kind: 'success' };
          // Access requests may be pending owner approval even when absent from listBmAdAccounts; fail-closed.
          return { kind: 'unknown', confirmedNotApplied: item.mode === 'claim' };
        },
        runRetriggerSubmit: (item, execCtx, { allowSecurityChallengeRetrigger }) => {
          const isClaim = item.mode === 'claim';
          return scope.adapter.execute(
            isClaim ? 'claimBmAdAccount' : 'requestBmAdAccountAccess',
            isClaim
              ? { bmId: execCtx.bmId, adAccountId: item.adAccountId }
              : { bmId: execCtx.bmId, adAccountId: item.adAccountId, accessLevel: item.accessLevel || 'full' },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          );
        }
      })
    });

    const entry = { queue, context: scope.context, adapter: scope.adapter };
    queues.set(bmId, entry);
    return entry;
  }

  async function review({ bmId, mode = 'request', accessLevel = 'full', rawInput, signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!BM_ADD_AD_ACCOUNT_MODES.includes(mode)) {
      return { ok: false, code: 'INVALID_INPUT', message: '不支持的增加广告账户操作分支' };
    }
    if (mode === 'request' && !ACCESS_LEVEL_IDS.has(accessLevel)) {
      return { ok: false, code: 'INVALID_INPUT', message: '不支持的广告账户访问权限级别' };
    }

    const sel = resolveSingleAddAssetBm(bmId);
    if (!sel.ok) return sel;
    const targetBmId = sel.business.id;
    const scope = resolveBmScope(targetBmId);
    if (!scope.ok) return scope;

    const writeOp = mode === 'claim' ? 'claimBmAdAccount' : 'requestBmAdAccountAccess';
    const gate = requiredContracts(scope.adapter, [writeOp, 'listBmAdAccounts']);
    if (!gate.ok) return gate;

    const { queue } = ensureQueue(targetBmId);
    await queue.ready;

    const parsed = parseAdAccountTargets(rawInput);
    if (!parsed.ok) return parsed;
    if (!parsed.items.length) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        invalid: parsed.invalid,
        message: parsed.invalid.length
          ? `未识别到有效广告账户 ID（${parsed.invalid.length} 项格式无效）`
          : '请输入至少 1 个广告账户 ID'
      };
    }

    const existingIds = new Map();
    const listRes = await scope.adapter.execute('listBmAdAccounts', { bmId: targetBmId }, scope.context, { signal });
    if (listRes.ok && Array.isArray(listRes.data?.items)) {
      for (const acc of listRes.data.items) {
        if (acc.adAccountId) existingIds.set(acc.adAccountId, acc);
      }
    }

    const rows = parsed.items.map(target => {
      const existing = existingIds.get(target.adAccountId);
      const alreadyOwned = existing?.ownership === 'owned';
      const alreadyPresent = Boolean(existing) && (mode === 'request' || alreadyOwned);
      const itemKey = `bm_add_ad_account:${targetBmId}:${mode}:${target.adAccountId}`;
      return Object.freeze({
        itemKey,
        bmId: targetBmId,
        rawInput: target.rawInput,
        adAccountId: target.adAccountId,
        mode,
        accessLevel: mode === 'request' ? accessLevel : null,
        name: existing?.name || '',
        status: alreadyPresent ? 'skipped' : 'ready',
        reason: alreadyPresent
          ? (alreadyOwned ? '已属于本 BM 自有广告账户，无需重复操作' : '已在当前 BM 广告账户列表中，跳过重复申请')
          : (mode === 'claim' ? '待认领归属权（不可逆操作）' : '待申请访问权限')
      });
    });

    const sendCount = rows.filter(r => r.status === 'ready').length;
    const skippedCount = rows.filter(r => r.status === 'skipped').length;
    const levelLabel = BM_ADD_AD_ACCOUNT_ACCESS_LEVELS.find(l => l.id === accessLevel)?.label ?? '';

    return {
      ok: true,
      kind: 'bm_add_ad_account',
      bmId: targetBmId,
      bmName: sel.business.name || scope.context.bmName || '',
      mode,
      modeLabel: BM_ADD_AD_ACCOUNT_MODE_LABELS[mode],
      accessLevel: mode === 'request' ? accessLevel : null,
      accessLevelLabel: mode === 'request' ? levelLabel : '',
      irreversibleWarning: mode === 'claim'
        ? '注意：获取归属权将把广告账户永久纳入当前 BM 名下且不可逆转，请确认目标账户当前无其他归属 BM。'
        : '',
      rows: Object.freeze(rows),
      invalid: parsed.invalid,
      duplicateCount: parsed.duplicateCount,
      sendCount,
      skippedCount,
      canConfirm: sendCount > 0,
      message: sendCount > 0
        ? `已核对 ${rows.length} 个广告账户：将提交 ${sendCount} 项${skippedCount ? `，跳过 ${skippedCount} 项` : ''}。`
        : '所有已输入广告账户均已在当前 BM 列表中，无需提交。'
    };
  }

  function confirm(plan) {
    if (!plan?.ok || plan.kind !== 'bm_add_ad_account' || !plan.canConfirm || !Array.isArray(plan.rows)) {
      throw new Error('当前没有可提交的 BM 增加广告账户批次，请重新核对');
    }
    const readyRows = plan.rows.filter(r => r.status === 'ready');
    if (readyRows.length > BM_ADD_AD_ACCOUNT_MAX_ITEMS) {
      const err = new Error(`单批最多仅支持处理 ${BM_ADD_AD_ACCOUNT_MAX_ITEMS} 个广告账户，请分批提交`);
      err.code = 'MAX_ITEMS_EXCEEDED';
      throw err;
    }

    const { queue } = ensureQueue(plan.bmId);
    const batchId = queue.start(
      readyRows.map(row => ({
        id: row.itemKey,
        itemKey: row.itemKey,
        bmId: row.bmId,
        adAccountId: row.adAccountId,
        mode: row.mode,
        accessLevel: row.accessLevel,
        label: `act_${row.adAccountId}${row.name ? ` · ${row.name}` : ''}`
      })),
      {
        kind: 'bm_add_ad_account',
        bmId: plan.bmId,
        bmName: plan.bmName,
        mode: plan.mode,
        accessLevel: plan.accessLevel
      }
    );

    return {
      ok: true,
      batchId,
      bmId: plan.bmId,
      sendCount: readyRows.length
    };
  }

  async function resume(bmId) {
    const { queue } = ensureQueue(bmId);
    await queue.ready;
    return queue.resume();
  }

  function getQueue(bmId) {
    return queues.get(bmId)?.queue ?? null;
  }

  return {
    ensureQueue,
    review,
    confirm,
    resume,
    getQueue
  };
}
