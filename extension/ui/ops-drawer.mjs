const VALID_MODES = new Set(['live', 'fixture']);
const ACCOUNT_ID_RE = /^\d+$/;
const BM_ID_RE = /^(?:\d+|ACCOUNT|PERSONAL)$/;

const PAUSED_STATUSES = new Set(['paused', 'target-missing', 'source-restricted']);
const ARCHIVE_TTL_MS = 24 * 60 * 60 * 1000;

function isSecurityChallengePausedBatch(batch) {
  if (!batch || batch.status !== 'paused') return false;
  if (batch.pauseCode === 'SECURITY_CHALLENGE') return true;
  if (Array.isArray(batch.items) && batch.items.some(row => row?.retryableChallenge === true)) return true;
  const reason = typeof batch.reason === 'string' ? batch.reason : '';
  return (
    reason.includes('安全验证') ||
    reason.includes('2FA') ||
    reason.includes('2136001') ||
    reason.includes('验证码')
  );
}

export const OPS_MODULES = Object.freeze([
  Object.freeze({ id: 'bm', label: 'BM 管理' }),
  Object.freeze({ id: 'page', label: '主页管理' }),
  Object.freeze({ id: 'pixel', label: '像素管理' })
]);

export function resolveModuleForKind(kind) {
  if (typeof kind !== 'string') return 'pixel';
  if (kind.startsWith('bm_')) return 'bm';
  if (kind.startsWith('page_')) return 'page';
  return 'pixel';
}

function normalizeScope(scope) {
  if (!scope || !VALID_MODES.has(scope.mode) || typeof scope.accountId !== 'string' || !ACCOUNT_ID_RE.test(scope.accountId)) {
    return null;
  }
  return { mode: scope.mode, accountId: scope.accountId };
}

function sameScope(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.mode === b.mode && a.accountId === b.accountId;
}

function resolveDisplayStatus(batch) {
  const items = Array.isArray(batch?.items) ? batch.items : [];
  if (batch?.status === 'abandoned') return 'abandoned';
  if (batch?.status === 'finished' && items.some(row => row?.status === 'abandoned')) {
    return 'abandoned';
  }
  return batch?.status || 'paused';
}

function emptyCounts() {
  return {
    total: 0,
    running: 0,
    paused: 0,
    completed: 0,
    abandoned: 0,
    active: 0,
    pendingItems: 0,
    unverifiedItems: 0,
    failedItems: 0
  };
}

/**
 * Aggregate per-bmId batch queues under a single (mode + accountId) session scope.
 * Underlying openBatchQueue persistence and Web Locks stay strictly isolated by (mode + accountId + bmId).
 */
export function createOpsQueueAggregator({ onChange, now = null, archiveTtlMs = ARCHIVE_TTL_MS } = {}) {
  let activeScope = null;
  const registry = new Map();
  const activeChallenges = new Map();
  const challengeFallbacks = new Map();
  const preexistingTerminalIds = new Set();
  const listeners = new Set();
  if (typeof onChange === 'function') listeners.add(onChange);

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Keep queue aggregation resilient if a UI listener throws.
      }
    }
  };

  function clearRegistry(silent = false) {
    for (const entry of registry.values()) {
      try {
        entry.unsubscribe?.();
      } catch {
        // Ignore unsubscribe errors from closed queues.
      }
    }
    registry.clear();
    activeChallenges.clear();
    challengeFallbacks.clear();
    preexistingTerminalIds.clear();
    if (!silent) notify();
  }

  function setActiveChallenge(batchId, info) {
    if (typeof batchId !== 'string' || !batchId || !info?.challengeId) return false;
    challengeFallbacks.delete(batchId);
    activeChallenges.set(batchId, { ...info, batchId });
    notify();
    return true;
  }

  function getActiveChallenge(batchId) {
    if (typeof batchId !== 'string' || !batchId) return null;
    const info = activeChallenges.get(batchId);
    if (!info) return null;
    if (Number.isFinite(info.expiresAt) && (now ? now() : Date.now()) >= info.expiresAt) {
      activeChallenges.delete(batchId);
      return null;
    }
    return info;
  }

  function clearActiveChallenge(batchId) {
    if (typeof batchId !== 'string' || !batchId) return false;
    const removed = activeChallenges.delete(batchId);
    if (removed) notify();
    return removed;
  }

  function markChallengeFallback(batchId, { reason = '', nativeUrl = '' } = {}) {
    if (typeof batchId !== 'string' || !batchId) return false;
    activeChallenges.delete(batchId);
    challengeFallbacks.set(batchId, {
      batchId,
      reason: typeof reason === 'string' && reason ? reason : '请前往 Meta 原生页完成安全验证后恢复',
      nativeUrl: typeof nativeUrl === 'string' ? nativeUrl : ''
    });
    notify();
    return true;
  }

  function getChallengeFallback(batchId) {
    if (typeof batchId !== 'string' || !batchId) return null;
    return challengeFallbacks.get(batchId) ?? null;
  }

  async function retriggerChallenge(batchId) {
    if (typeof batchId !== 'string' || !batchId) {
      return { ok: false, code: 'INVALID_INPUT', message: '缺少目标批次 ID' };
    }
    const existing = getActiveChallenge(batchId);
    if (existing) {
      return { ok: true, challenge: existing, message: '当前验证码挑战仍有效，请继续输入验证码' };
    }
    const fallback = getChallengeFallback(batchId);
    if (fallback) {
      return {
        ok: false,
        code: 'CHALLENGE_FALLBACK_REQUIRED',
        message: fallback.reason,
        fallbackNativeUrl: fallback.nativeUrl
      };
    }
    for (const entry of registry.values()) {
      let queueSnap;
      try {
        queueSnap = entry.queue.snapshot();
      } catch {
        continue;
      }
      const batch = (queueSnap?.batches ?? []).find(b => b?.id === batchId);
      if (!batch) continue;
      if (batch.status !== 'paused') {
        return { ok: false, code: 'INVALID_STATE', message: '当前批次未处于暂停状态，无需重新触发验证' };
      }
      if (typeof entry.onRetriggerChallenge !== 'function') {
        return {
          ok: false,
          code: 'CHALLENGE_FALLBACK_REQUIRED',
          message: '当前队列暂不支持插件内重新获取验证码，请前往 Meta 原生页完成验证后恢复'
        };
      }
      return entry.onRetriggerChallenge(batchId);
    }
    return { ok: false, code: 'BATCH_NOT_FOUND', message: '未找到对应暂停批次' };
  }

  function setScope(scope) {
    const next = normalizeScope(scope);
    if (sameScope(activeScope, next)) return false;
    clearRegistry(true);
    activeScope = next;
    notify();
    return true;
  }

  function getScope() {
    return activeScope ? { ...activeScope } : null;
  }

  function registerQueue({
    context,
    kind,
    queue,
    bmLabel,
    onCorrectTarget,
    onRecheckSource,
    onRetriggerChallenge,
    sourceCheckAvailability
  } = {}) {
    if (
      !activeScope ||
      !context ||
      context.mode !== activeScope.mode ||
      context.accountId !== activeScope.accountId ||
      typeof context.bmId !== 'string' ||
      !BM_ID_RE.test(context.bmId) ||
      typeof kind !== 'string' ||
      !kind ||
      !queue ||
      typeof queue.snapshot !== 'function' ||
      typeof queue.subscribe !== 'function'
    ) {
      return () => {};
    }

    const scopeKey = [context.mode, context.accountId, context.bmId, kind].join(':');
    const existing = registry.get(scopeKey);
    if (existing) {
      try {
        existing.unsubscribe?.();
      } catch {
        // Ignore cleanup errors.
      }
      registry.delete(scopeKey);
    }

    const resolvedBmName = typeof context.bmName === 'string' ? context.bmName : '';
    const resolvedBmLabel =
      typeof bmLabel === 'string' && bmLabel
        ? bmLabel
        : context.bmId === 'ACCOUNT'
          ? '账号级作用域'
          : context.bmId === 'PERSONAL'
            ? '个人主页作用域'
            : resolvedBmName
              ? `${resolvedBmName}（${context.bmId}）`
              : context.bmId;

    const entry = {
      scopeKey,
      scope: { mode: context.mode, accountId: context.accountId, bmId: context.bmId },
      bmId: context.bmId,
      bmName: resolvedBmName,
      bmLabel: resolvedBmLabel,
      kind,
      queue,
      onCorrectTarget,
      onRecheckSource,
      onRetriggerChallenge,
      sourceCheckAvailability,
      unsubscribe: null
    };
    entry.unsubscribe = queue.subscribe(() => {
      try {
        const snap = queue.snapshot();
        for (const batch of snap?.batches ?? []) {
          if (batch?.status === 'finished' || batch?.status === 'abandoned') {
            activeChallenges.delete(batch.id);
            challengeFallbacks.delete(batch.id);
          }
        }
      } catch {
        // Keep queue subscription resilient against snapshot errors.
      }
      notify();
    });
    try {
      const initialSnap = queue.snapshot();
      for (const batch of initialSnap?.batches ?? []) {
        const displayStatus = resolveDisplayStatus(batch);
        if (displayStatus === 'finished' || displayStatus === 'abandoned') {
          preexistingTerminalIds.add(batch.id);
        }
      }
    } catch {
      // Ignore initial snapshot errors.
    }
    registry.set(scopeKey, entry);
    notify();

    return () => {
      const current = registry.get(scopeKey);
      if (current !== entry) return;
      try {
        entry.unsubscribe?.();
      } catch {
        // Ignore cleanup errors.
      }
      registry.delete(scopeKey);
      notify();
    };
  }

  function snapshot() {
    const counts = emptyCounts();
    const entries = [];
    const sourceRestrictions = [];
    const restoreErrors = [];
    let hasBusy = false;
    let hasOtherPaused = false;
    let maxRetryAt = null;

    for (const entry of registry.values()) {
      let queueSnap;
      try {
        queueSnap = entry.queue.snapshot();
      } catch {
        continue;
      }
      if (!queueSnap) continue;
      const busy = Boolean(queueSnap.busy);
      if (busy) hasBusy = true;
      if (queueSnap.hasOtherPaused) hasOtherPaused = true;
      if (queueSnap.restoreError) {
        restoreErrors.push({
          scopeKey: entry.scopeKey,
          bmId: entry.bmId,
          bmLabel: entry.bmLabel,
          kind: entry.kind,
          message: queueSnap.restoreError
        });
      }
      if (queueSnap.sourceRestriction) {
        sourceRestrictions.push({
          scopeKey: entry.scopeKey,
          bmId: entry.bmId,
          bmLabel: entry.bmLabel,
          kind: entry.kind,
          reason: queueSnap.sourceRestriction,
          busy,
          queue: entry.queue,
          onRecheckSource: entry.onRecheckSource,
          sourceCheckAvailability: entry.sourceCheckAvailability
        });
      }

      const waitRetryAt = Number.isFinite(queueSnap.platformWait?.retryAt) ? queueSnap.platformWait.retryAt : null;
      if (waitRetryAt && (maxRetryAt === null || waitRetryAt > maxRetryAt)) {
        maxRetryAt = waitRetryAt;
      }

      const batches = Array.isArray(queueSnap.batches) ? [...queueSnap.batches].reverse() : [];
      for (const batch of batches) {
        if (batch?.status === 'finished' || batch?.status === 'abandoned') {
          activeChallenges.delete(batch.id);
          challengeFallbacks.delete(batch.id);
        }
        const displayStatus = resolveDisplayStatus(batch);
        const isTerminal = displayStatus === 'finished' || displayStatus === 'abandoned';
        const archived = isTerminal && preexistingTerminalIds.has(batch.id);
        if (archived && typeof now === 'function' && Number.isFinite(archiveTtlMs)) {
          const stamp = batch.finishedAt ?? batch.createdAt;
          if (Number.isFinite(stamp) && now() - stamp >= archiveTtlMs) {
            continue;
          }
        }
        const batchRetryAt = Number.isFinite(batch.retryAt) && batch.retryAt > 0
          ? batch.retryAt
          : waitRetryAt;
        if (batchRetryAt && (maxRetryAt === null || batchRetryAt > maxRetryAt)) {
          maxRetryAt = batchRetryAt;
        }

        counts.total += 1;
        if (displayStatus === 'running') counts.running += 1;
        else if (PAUSED_STATUSES.has(displayStatus)) counts.paused += 1;
        else if (displayStatus === 'finished') counts.completed += 1;
        else if (displayStatus === 'abandoned') counts.abandoned += 1;

        for (const row of batch.items ?? []) {
          if (row.status === 'queued' || row.status === 'in-flight') counts.pendingItems += 1;
          else if (row.status === 'unknown') counts.unverifiedItems += 1;
          else if (row.status === 'failed') counts.failedItems += 1;
        }

        const activeChallenge = batch.status === 'paused' ? getActiveChallenge(batch.id) : null;
        const challengeFallback = batch.status === 'paused' ? getChallengeFallback(batch.id) : null;
        const canRetriggerChallenge = Boolean(
          batch.status === 'paused' &&
          !activeChallenge &&
          !challengeFallback &&
          typeof entry.onRetriggerChallenge === 'function' &&
          isSecurityChallengePausedBatch(batch)
        );
        entries.push({
          scopeKey: entry.scopeKey,
          scope: { ...entry.scope },
          bmId: entry.bmId,
          bmName: entry.bmName,
          bmLabel: entry.bmLabel,
          kind: entry.kind,
          moduleId: resolveModuleForKind(entry.kind),
          archived,
          displayStatus,
          busy,
          sourceRestriction: queueSnap.sourceRestriction || null,
          platformWait: queueSnap.platformWait ? { ...queueSnap.platformWait } : null,
          retryAt: batchRetryAt ?? null,
          activeChallenge,
          challengeFallback,
          canRetriggerChallenge,
          queue: entry.queue,
          onCorrectTarget: entry.onCorrectTarget,
          onRecheckSource: entry.onRecheckSource,
          onRetriggerChallenge: entry.onRetriggerChallenge ?? null,
          sourceCheckAvailability: entry.sourceCheckAvailability,
          batch
        });
      }
    }

    counts.active = counts.running + counts.paused;

    return {
      scope: getScope(),
      entries,
      counts,
      sourceRestrictions,
      restoreErrors,
      hasBusy,
      hasOtherPaused,
      maxRetryAt
    };
  }

  function getDiagnosticsBatchCounts() {
    const { total, running, paused, completed, abandoned, pendingItems, unverifiedItems, failedItems } = snapshot().counts;
    return {
      total,
      running,
      paused,
      completed,
      abandoned,
      pendingItems,
      unverifiedItems,
      failedItems
    };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    setScope,
    getScope,
    registerQueue,
    setActiveChallenge,
    getActiveChallenge,
    clearActiveChallenge,
    markChallengeFallback,
    getChallengeFallback,
    retriggerChallenge,
    clear: () => clearRegistry(false),
    snapshot,
    getDiagnosticsBatchCounts,
    subscribe
  };
}
