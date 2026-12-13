import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Inbox,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DestructiveConfirmDialog,
  type DestructiveTargetItem,
} from '@/components/modals/DestructiveConfirmDialog';
import { formatDateTime, resolveModuleForKind } from '@/lib/ext-bridge';
import { sanitizeMetaNativeUrl, splitWhitelistedMetaLinks } from '@/lib/safe-meta-url';
import {
  isSecurityChallengePausedBatch,
  resolveRetriggerHandler,
} from '@/lib/two-step-retrigger';
import type { NavId } from '@/runtime/useWorkbenchRuntime';
import type {
  OpsAggregator,
  OpsBatchItem,
  OpsEntry,
  OpsSnapshot,
  OpsSourceRestriction,
  TwoStepChallengeInfo,
} from '@ext/ui/ops-drawer.mjs';

const QUEUE_MODULES: ReadonlyArray<{ id: 'bm' | 'page' | 'pixel'; label: string }> = [
  { id: 'bm', label: 'BM 管理' },
  { id: 'page', label: '主页管理' },
  { id: 'pixel', label: '像素管理' },
];

const KIND_LABELS: Record<string, string> = {
  share: 'BM 间分享',
  assign: '广告账户分配',
  bm_connect: '接入 BM',
  bm_invite: 'BM 增加授权',
  bm_add_page: 'BM 增加主页',
  bm_add_ad_account: 'BM 增加广告账户',
  bm_remove_member: '移除 BM 管理员',
  bm_remove_ad_account: '移除共享广告账户',
  page_auth: '主页批量授权',
};

const BATCH_STATUS_LABELS: Record<string, string> = {
  running: '执行中',
  paused: '已暂停',
  'target-missing': '已停止',
  'source-restricted': '分享受限',
  finished: '已完成',
  abandoned: '已放弃',
};

const ITEM_STATUS_LABELS: Record<string, string> = {
  queued: '未提交',
  'in-flight': '进行中',
  unknown: '待核验',
  success: '已处理',
  failed: '失败',
  skipped: '已跳过',
  abandoned: '已放弃',
};

const SHARE_OUTCOME_LABELS: Record<string, string> = {
  direct: '直接共享',
  'merged-pending': '并入已有待接受协议',
  'new-pending': '新建待接受协议',
  'pending-unclassified': '待核验请求',
};

const PAUSED_STATUSES = new Set(['paused', 'target-missing', 'source-restricted']);

function getItemKey(row: OpsBatchItem): string {
  if (typeof row?.itemKey === 'string' && row.itemKey.trim()) return row.itemKey.trim();
  if (row?.pixelId !== undefined && row?.targetId !== undefined) {
    return `${row.pixelId}.${row.targetId}`;
  }
  return '';
}

function formatItemTitle(row: OpsBatchItem, kind: string): string {
  if (typeof row?.title === 'string' && row.title.trim()) return row.title.trim();
  if (typeof row?.itemLabel === 'string' && row.itemLabel.trim()) return row.itemLabel.trim();
  if (row?.pixelId !== undefined && row?.targetId !== undefined) {
    const prefix = kind === 'share' ? '目标 BM ' : kind === 'assign' ? '广告账户 ' : '';
    return `${row.pixelId} → ${prefix}${row.targetId}`;
  }
  return getItemKey(row) || '未命名项目';
}

function SafeLinkedText({ text }: { text: string }) {
  const segments = splitWhitelistedMetaLinks(text);
  return (
    <>
      {segments.map((seg, i) =>
        seg.type === 'link' && seg.href ? (
          <a
            key={i}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            className="ops-external-link inline-flex items-center gap-0.5 text-[#f5f5f7] underline underline-offset-2 hover:text-white"
          >
            <span>{seg.text}</span>
            <ExternalLink className="size-3 shrink-0" />
          </a>
        ) : (
          <span key={i}>{seg.text}</span>
        )
      )}
    </>
  );
}

interface TaskQueuePanelProps {
  opsQueue: OpsAggregator | null;
  activeNavId: NavId;
  requestedModule?: 'bm' | 'page' | 'pixel' | null;
  onOpenVerification?: (info: TwoStepChallengeInfo) => void;
  fallbackLockedBatchIds?: ReadonlySet<string>;
}

export function TaskQueuePanel({
  opsQueue,
  activeNavId,
  requestedModule,
  onOpenVerification,
  fallbackLockedBatchIds,
}: TaskQueuePanelProps) {
  const [queueModule, setQueueModule] = useState<'bm' | 'page' | 'pixel'>(
    requestedModule ?? (activeNavId === 'page' || activeNavId === 'pixel' ? activeNavId : 'bm')
  );
  const [snap, setSnap] = useState<OpsSnapshot | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [feedbackByScope, setFeedbackByScope] = useState<Record<string, string>>({});
  const [busyItems, setBusyItems] = useState<Set<string>>(() => new Set());
  const [retriggeringBatchIds, setRetriggeringBatchIds] = useState<Set<string>>(() => new Set());
  const [localFallbackBatchIds, setLocalFallbackBatchIds] = useState<Set<string>>(() => new Set());
  const [abandonTarget, setAbandonTarget] = useState<OpsEntry | null>(null);
  const [clearArchiveConfirmOpen, setClearArchiveConfirmOpen] = useState(false);

  useEffect(() => {
    if (requestedModule) {
      setQueueModule(requestedModule);
    } else if (activeNavId === 'bm' || activeNavId === 'page' || activeNavId === 'pixel') {
      setQueueModule(activeNavId);
    }
  }, [activeNavId, requestedModule]);

  useEffect(() => {
    if (!opsQueue) {
      setSnap(null);
      return;
    }
    const sync = () => {
      setSnap({ ...opsQueue.snapshot() });
    };
    sync();
    return opsQueue.subscribe(sync);
  }, [opsQueue]);

  const entries = snap?.entries ?? [];
  const sourceRestrictions = useMemo(
    () =>
      (snap?.sourceRestrictions ?? []).filter(
        (sr) => resolveModuleForKind(sr.kind) === queueModule
      ),
    [snap?.sourceRestrictions, queueModule]
  );
  const restoreErrors = useMemo(
    () =>
      (snap?.restoreErrors ?? []).filter(
        (err) => resolveModuleForKind(err.kind) === queueModule
      ),
    [snap?.restoreErrors, queueModule]
  );

  const activeEntries = useMemo(
    () => entries.filter((e) => e.moduleId === queueModule && !e.archived),
    [entries, queueModule]
  );
  const archivedEntries = useMemo(
    () => entries.filter((e) => e.moduleId === queueModule && e.archived),
    [entries, queueModule]
  );
  const clearableTerminalEntries = useMemo(() => {
    const affectedQueues = new Set(archivedEntries.map((e) => e.queue).filter(Boolean));
    if (affectedQueues.size === 0) return [];
    return entries.filter(
      (e) =>
        affectedQueues.has(e.queue) &&
        (e.batch.status === 'finished' || e.batch.status === 'abandoned')
    );
  }, [archivedEntries, entries]);

  const setScopeFeedback = (scopeKey: string, text: string) => {
    setFeedbackByScope((prev) => ({ ...prev, [scopeKey]: text }));
  };

  const clearScopeFeedback = (scopeKey: string) => {
    setFeedbackByScope((prev) => {
      if (!(scopeKey in prev)) return prev;
      const next = { ...prev };
      delete next[scopeKey];
      return next;
    });
  };

  const handleRecheckItem = async (entry: OpsEntry, row: OpsBatchItem) => {
    const itemKey = getItemKey(row);
    if (!itemKey || typeof entry.queue?.recheckItem !== 'function') return;
    const key = `${entry.batch.id}:${itemKey}`;
    if (busyItems.has(key)) return;
    setBusyItems((prev) => new Set(prev).add(key));
    setScopeFeedback(entry.scopeKey, '正在回查单条状态…');
    try {
      const res = await entry.queue.recheckItem(entry.batch.id, itemKey);
      setScopeFeedback(
        entry.scopeKey,
        res?.ok === false ? res.reason || '暂无法回查该项' : '已完成单条状态回查'
      );
    } catch (error) {
      setScopeFeedback(entry.scopeKey, error instanceof Error ? error.message : '回查失败');
    } finally {
      setBusyItems((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleRetryItem = (entry: OpsEntry, row: OpsBatchItem) => {
    const itemKey = getItemKey(row);
    if (!itemKey || typeof entry.queue?.retryFailedItem !== 'function') return;
    try {
      const res = entry.queue.retryFailedItem(entry.batch.id, itemKey);
      setScopeFeedback(
        entry.scopeKey,
        res?.ok === false ? res.reason || '暂无法重试该项' : '已重新加入队列'
      );
    } catch (error) {
      setScopeFeedback(entry.scopeKey, error instanceof Error ? error.message : '重试失败');
    }
  };

  const handleResumeBatch = (entry: OpsEntry) => {
    const { batch, queue } = entry;
    const work = queue.resume?.(batch.id);
    const latestSnap = queue.snapshot?.();
    const latestBatch = latestSnap?.batches?.find((b) => b.id === batch.id);
    if (
      !work &&
      latestBatch?.status === 'paused' &&
      (latestBatch.platformPaused ||
        latestBatch.reason === batch.reason ||
        latestSnap?.platformWait ||
        latestSnap?.sourceRestriction)
    ) {
      const waitUntil = Number.isFinite(latestSnap?.platformWait?.retryAt)
        ? (latestSnap!.platformWait!.retryAt as number)
        : Number.isFinite(latestBatch.retryAt) && (latestBatch.retryAt as number) > 0
          ? (latestBatch.retryAt as number)
          : null;
      if (waitUntil && waitUntil > Date.now()) {
        setScopeFeedback(entry.scopeKey, `限流等待至 ${formatDateTime(waitUntil)}`);
      } else if (latestSnap?.sourceRestriction) {
        setScopeFeedback(entry.scopeKey, '来源 BM 分享受限，请先核实限制解除');
      } else {
        setScopeFeedback(entry.scopeKey, '平台安全验证或登录暂停生效中');
      }
      return;
    }
    clearScopeFeedback(entry.scopeKey);
  };

  const effectiveFallbackLockedIds = useMemo(() => {
    if (localFallbackBatchIds.size === 0) return fallbackLockedBatchIds;
    const merged = new Set(fallbackLockedBatchIds);
    for (const id of localFallbackBatchIds) merged.add(id);
    return merged;
  }, [fallbackLockedBatchIds, localFallbackBatchIds]);

  const handleRetriggerTwoStep = async (entry: OpsEntry) => {
    const batchId = entry.batch.id;
    const liveChallenge = opsQueue?.getActiveChallenge(batchId);
    if (liveChallenge?.challengeId) {
      onOpenVerification?.(liveChallenge);
      clearScopeFeedback(entry.scopeKey);
      return;
    }
    const handler = resolveRetriggerHandler(entry, opsQueue);
    if (!handler) {
      setScopeFeedback(entry.scopeKey, '当前批次暂不支持插件内重触发');
      return;
    }
    if (retriggeringBatchIds.has(batchId)) return;
    setRetriggeringBatchIds((prev) => new Set(prev).add(batchId));
    setScopeFeedback(entry.scopeKey, '正在重新获取验证码…');
    try {
      const res = await handler();
      if (res && typeof res === 'object' && res.challenge?.challengeId) {
        if (!res.opened) {
          onOpenVerification?.(res.challenge);
        }
        clearScopeFeedback(entry.scopeKey);
        return;
      }
      const freshChallenge = opsQueue?.getActiveChallenge(batchId);
      if (freshChallenge?.challengeId) {
        if (!res?.opened) {
          onOpenVerification?.(freshChallenge);
        }
        clearScopeFeedback(entry.scopeKey);
        return;
      }
      if (res && res.ok === false) {
        const fallbackUrl = res.fallbackNativeUrl || res.nativeUrl;
        const isFallback =
          Boolean(res.fallback) ||
          res.code === 'CHALLENGE_FALLBACK_REQUIRED' ||
          Boolean(res.fallbackNativeUrl);
        if (res.code === 'CHALLENGE_FALLBACK_REQUIRED') {
          setLocalFallbackBatchIds((prev) => {
            if (prev.has(batchId)) return prev;
            const next = new Set(prev);
            next.add(batchId);
            return next;
          });
        }
        if (isFallback && fallbackUrl) {
          const safeUrl = sanitizeMetaNativeUrl(fallbackUrl);
          const prefix = res.message?.trim()
            ? `${res.message.trim()} `
            : '请前往 Meta 原生页完成验证：';
          setScopeFeedback(entry.scopeKey, `${prefix}${safeUrl}`);
        } else {
          setScopeFeedback(entry.scopeKey, res.message || '暂无法重新获取验证码');
        }
      } else if (res && res.message) {
        setScopeFeedback(entry.scopeKey, res.message);
      } else {
        clearScopeFeedback(entry.scopeKey);
      }
    } catch (error) {
      setScopeFeedback(
        entry.scopeKey,
        error instanceof Error ? error.message : '重新获取验证码失败'
      );
    } finally {
      setRetriggeringBatchIds((prev) => {
        const next = new Set(prev);
        next.delete(batchId);
        return next;
      });
    }
  };

  const handleRecheckSource = async (item: OpsSourceRestriction | OpsEntry) => {
    setScopeFeedback(item.scopeKey, '正在核实来源限制…');
    try {
      const res = item.onRecheckSource
        ? await item.onRecheckSource(item)
        : await item.queue.recheckSource?.();
      setScopeFeedback(item.scopeKey, res?.message || '已完成来源限制核实');
    } catch (error) {
      setScopeFeedback(item.scopeKey, error instanceof Error ? error.message : '核实失败');
    }
  };

  const handleConfirmAbandon = () => {
    if (!abandonTarget) return;
    abandonTarget.queue.abandon?.(abandonTarget.batch.id);
    setAbandonTarget(null);
  };

  const handleConfirmClearArchive = () => {
    const seen = new Set<unknown>();
    for (const entry of clearableTerminalEntries) {
      if (entry.queue && !seen.has(entry.queue)) {
        seen.add(entry.queue);
        entry.queue.clearArchived?.();
      }
    }
    setClearArchiveConfirmOpen(false);
  };

  const renderBatchCard = (entry: OpsEntry) => {
    const { batch, queue, bmLabel, kind, displayStatus, busy, retryAt } = entry;
    const items = Array.isArray(batch.items) ? batch.items : [];
    const doneCount = items.filter(
      (row) => !['queued', 'in-flight', 'unknown'].includes(row.status)
    ).length;
    const pct = items.length > 0 ? Math.round((doneCount / items.length) * 100) : 100;
    const unstarted = items.some((row) => row.status === 'queued');
    const unresolved = items.some((row) => row.status === 'unknown');
    const recheckPending =
      (kind === 'assign' && items.some((row) => row.status === 'skipped' && row.recheck)) ||
      (kind === 'share' && items.some((row) => row.recheck === true));
    const isRunning = displayStatus === 'running';
    const isPaused = PAUSED_STATUSES.has(displayStatus);
    const kindLabel = KIND_LABELS[kind] ?? kind;
    const statusLabel = BATCH_STATUS_LABELS[displayStatus] ?? displayStatus;
    const scopeFeedback = feedbackByScope[entry.scopeKey];
    const retriggerHandler = resolveRetriggerHandler(entry, opsQueue);
    const canRetriggerTwoStep =
      batch.status === 'paused' &&
      !entry.activeChallenge &&
      isSecurityChallengePausedBatch(entry, Date.now(), effectiveFallbackLockedIds);
    const isRetriggering = retriggeringBatchIds.has(batch.id);

    return (
      <article
        key={`${entry.scopeKey}:${batch.id}`}
        className="ops-batch-card flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]"
        data-batch-id={batch.id}
        data-bm-id={entry.bmId}
      >
        <div className="ops-batch-head flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="ops-batch-title truncate text-[13px] font-semibold text-[var(--apple-label-primary)]">
              {kindLabel}
            </div>
            <div className="mt-0.5 truncate text-[11.5px] text-[var(--apple-label-secondary)]">
              {bmLabel}
            </div>
          </div>
          <span
            className={`ops-badge inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              isRunning
                ? 'bg-emerald-500/15 text-emerald-400'
                : isPaused
                  ? 'bg-amber-500/15 text-amber-400'
                  : displayStatus === 'finished'
                    ? 'bg-white/[0.08] text-[var(--apple-label-primary)]'
                    : 'bg-white/[0.06] text-[var(--apple-label-secondary)]'
            }`}
          >
            <span
              className={`size-1.5 rounded-full ${
                isRunning
                  ? 'bg-emerald-400'
                  : isPaused
                    ? 'bg-amber-400'
                    : 'bg-white/40'
              }`}
              aria-hidden="true"
            />
            <span>{statusLabel}</span>
          </span>
        </div>

        <div className="flex flex-col gap-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className="h-full rounded-full bg-[#e5e5ea] transition-all duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
            <span>
              已判定 {doneCount} / {items.length} 项
            </span>
            <span>{batch.id.slice(0, 8)}</span>
          </div>
        </div>

        {PAUSED_STATUSES.has(displayStatus) || batch.reason ? (
          <div
            className={`rounded-[8px] px-3 py-2 text-[12px] ${
              isRunning
                ? 'bg-[var(--apple-bg-base)] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]'
                : 'bg-amber-500/10 text-[var(--apple-label-primary)] ring-1 ring-amber-400/25'
            }`}
          >
            <div>
              <SafeLinkedText text={batch.reason || statusLabel} />
            </div>
            {Number.isFinite(retryAt) && (retryAt as number) > 0 ? (
              <div className="mt-0.5 font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                等待至 {formatDateTime(retryAt)}
              </div>
            ) : null}
          </div>
        ) : null}

        {scopeFeedback ? (
          <div
            role="status"
            className="rounded-[8px] bg-[var(--apple-bg-base)] px-3 py-1.5 text-[11.5px] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]"
          >
            <SafeLinkedText text={scopeFeedback} />
          </div>
        ) : null}

        {items.length > 0 ? (
          <div className="overflow-hidden rounded-[9px] bg-[var(--apple-bg-base)] ring-1 ring-white/[0.06]">
            {items.map((row, idx) => {
              const itemKey = getItemKey(row);
              const busyKey = `${batch.id}:${itemKey}`;
              const isBusy = busyItems.has(busyKey);
              const canRecheck =
                typeof queue?.recheckItem === 'function' &&
                Boolean(itemKey) &&
                !['queued', 'in-flight', 'abandoned'].includes(row.status);
              const canRetry =
                typeof queue?.retryFailedItem === 'function' &&
                Boolean(itemKey) &&
                row.status === 'failed';
              const shareLabel = row.shareOutcome ? SHARE_OUTCOME_LABELS[row.shareOutcome] : '';

              return (
                <div
                  key={`${batch.id}:${itemKey || idx}`}
                  className="ops-item-row"
                  data-item-key={itemKey || undefined}
                  data-item-status={row.status}
                >
                  {idx > 0 ? <div className="ml-3 border-t border-white/[0.06]" /> : null}
                  <div className="flex items-start justify-between gap-2 px-3 py-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="truncate font-mono text-[11.5px] font-medium text-[var(--apple-label-primary)]">
                        {formatItemTitle(row, kind)}
                      </div>
                      {row.reason ? (
                        <div className="text-[11px] text-[var(--apple-label-secondary)]">
                          <SafeLinkedText text={row.reason} />
                        </div>
                      ) : null}
                      {shareLabel ? (
                        <div className="text-[11px] text-[var(--apple-label-secondary)]">
                          {shareLabel}
                          {row.pendingRequestId ? ` · ${row.pendingRequestId}` : ''}
                        </div>
                      ) : null}
                      {Number.isFinite(row.checkedAt) ? (
                        <div className="font-mono text-[10.5px] tabular-nums text-[var(--apple-label-secondary)]">
                          核验于 {formatDateTime(row.checkedAt)}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`text-[11px] font-medium ${
                          row.status === 'success'
                            ? 'text-emerald-400'
                            : row.status === 'failed'
                              ? 'text-[#ff453a]'
                              : row.status === 'unknown' || row.status === 'in-flight'
                                ? 'text-amber-400'
                                : 'text-[var(--apple-label-secondary)]'
                        }`}
                      >
                        {ITEM_STATUS_LABELS[row.status] ?? row.status}
                      </span>
                      {canRecheck ? (
                        <button
                          type="button"
                          data-action="recheck-item"
                          data-item-key={itemKey}
                          disabled={isBusy}
                          onClick={() => void handleRecheckItem(entry, row)}
                          className="inline-flex h-[22px] items-center gap-1 rounded-[5px] border-0 bg-[rgba(120,120,128,0.24)] px-1.5 text-[11px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)] disabled:opacity-45"
                        >
                          <RefreshCw className={`size-2.5 ${isBusy ? 'animate-spin' : ''}`} />
                          <span>↻ 刷新</span>
                        </button>
                      ) : null}
                      {canRetry ? (
                        <button
                          type="button"
                          data-action="retry-item"
                          data-item-key={itemKey}
                          onClick={() => handleRetryItem(entry, row)}
                          className="inline-flex h-[22px] items-center gap-1 rounded-[5px] border-0 bg-[#e5e5ea] px-1.5 text-[11px] font-medium text-[#111113] hover:bg-white"
                        >
                          <RotateCcw className="size-2.5" />
                          <span>重试</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Batch-level actions */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {batch.status === 'running' ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => queue.pause?.(batch.id)}
              className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[11.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              <Pause className="size-3" />
              <span>暂停</span>
            </Button>
          ) : null}

          {batch.status === 'paused' && entry.activeChallenge && onOpenVerification ? (
            <Button
              type="button"
              data-action="verify-two-step"
              disabled={busy}
              onClick={() => onOpenVerification(entry.activeChallenge!)}
              className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border-0 bg-[#e5e5ea] px-2.5 text-[11.5px] font-medium text-[#111113] hover:bg-white"
            >
              <ShieldAlert className="size-3" />
              <span>输入验证码验证</span>
            </Button>
          ) : null}

          {canRetriggerTwoStep ? (
            <Button
              type="button"
              data-action="retrigger-two-step"
              data-retrigger-ready={String(Boolean(retriggerHandler))}
              disabled={busy || isRetriggering}
              onClick={() => void handleRetriggerTwoStep(entry)}
              className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border-0 bg-[#e5e5ea] px-2.5 text-[11.5px] font-medium text-[#111113] hover:bg-white disabled:opacity-50"
            >
              {isRetriggering ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <ShieldAlert className="size-3" />
              )}
              <span>{isRetriggering ? '获取中…' : '重新获取验证码'}</span>
            </Button>
          ) : null}

          {batch.status === 'paused' ? (
            <Button
              type="button"
              disabled={busy}
              onClick={() => handleResumeBatch(entry)}
              className={`inline-flex h-[26px] items-center gap-1 rounded-[6px] border-0 px-2.5 text-[11.5px] font-medium ${
                entry.activeChallenge || canRetriggerTwoStep
                  ? 'bg-[rgba(120,120,128,0.24)] text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]'
                  : 'bg-[#e5e5ea] text-[#111113] hover:bg-white'
              }`}
            >
              <Play className="size-3" />
              <span>恢复批次</span>
            </Button>
          ) : null}

          {entry.onCorrectTarget && batch.status === 'target-missing' && unstarted ? (
            <Button
              type="button"
              data-action="correct-target"
              disabled={busy}
              onClick={() => entry.onCorrectTarget?.(batch, entry)}
              className="h-[26px] rounded-[6px] border-0 bg-[#e5e5ea] px-2.5 text-[11.5px] font-medium text-[#111113] hover:bg-white"
            >
              修正目标 BM
            </Button>
          ) : null}

          {recheckPending || unresolved ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={async () => {
                setScopeFeedback(entry.scopeKey, '正在回查结果…');
                try {
                  const work = recheckPending
                    ? queue.refresh?.(batch.id)
                    : queue.check?.(batch.id);
                  if (!work) {
                    setScopeFeedback(entry.scopeKey, '当前暂无法回查');
                  } else {
                    await work;
                    setScopeFeedback(entry.scopeKey, '回查完成');
                  }
                } catch (error) {
                  setScopeFeedback(
                    entry.scopeKey,
                    error instanceof Error ? error.message : '回查失败'
                  );
                }
              }}
              className="h-[26px] rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[11.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              回查结果
            </Button>
          ) : null}

          {(batch.status === 'source-restricted' || entry.sourceRestriction) ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy || entry.sourceCheckAvailability?.().ok === false}
              onClick={() => void handleRecheckSource(entry)}
              className="h-[26px] rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[11.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              重新核实来源限制
            </Button>
          ) : null}

          {['running', 'paused', 'target-missing', 'source-restricted'].includes(batch.status) &&
          unstarted ? (
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => setAbandonTarget(entry)}
              className="ml-auto h-[26px] rounded-[6px] border-0 bg-[#c62828] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#b71c1c] disabled:opacity-45"
            >
              放弃未执行项
            </Button>
          ) : null}
        </div>
      </article>
    );
  };

  const abandonTargets: DestructiveTargetItem[] = abandonTarget
    ? [
        {
          key: abandonTarget.batch.id,
          name: `${KIND_LABELS[abandonTarget.kind] ?? abandonTarget.kind} · ${abandonTarget.bmLabel}`,
          id: abandonTarget.batch.id.slice(0, 8),
        },
      ]
    : [];

  const clearArchiveTargets: DestructiveTargetItem[] = clearableTerminalEntries.map((entry) => ({
    key: `${entry.scopeKey}:${entry.batch.id}`,
    name: `${KIND_LABELS[entry.kind] ?? entry.kind} · ${entry.bmLabel}`,
    id: entry.batch.id.slice(0, 8),
  }));

  return (
    <div className="flex flex-col gap-3">
      <Tabs
        value={queueModule}
        onValueChange={(val) => setQueueModule(val as 'bm' | 'page' | 'pixel')}
      >
        <TabsList className="grid h-[30px] w-full grid-cols-3 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5">
          {QUEUE_MODULES.map((mod) => {
            const count = entries.filter((e) => e.moduleId === mod.id && !e.archived).length;
            return (
              <TabsTrigger
                key={mod.id}
                value={mod.id}
                data-ops-module={mod.id}
                className="h-[26px] rounded-[6px] border-0 text-[12px] font-medium text-[var(--apple-label-secondary)] data-[state=active]:bg-[#636366] data-[state=active]:text-white data-[state=active]:shadow-xs"
              >
                {count > 0 ? `${mod.label}（${count}）` : mod.label}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>

      {snap?.hasBusy ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25"
        >
          <AlertTriangle className="size-3.5 shrink-0 text-amber-400" />
          <span>同一批次正在另一工作台打开</span>
        </div>
      ) : null}

      {restoreErrors.map((err) => (
        <div
          key={`restore:${err.scopeKey}`}
          role="alert"
          className="flex items-start gap-2 rounded-[10px] bg-[#ff453a]/12 px-3 py-2 text-[12px] text-[var(--apple-label-primary)] ring-1 ring-[#ff453a]/30"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[#ff453a]" />
          <span>
            {err.bmLabel}：{err.message}
          </span>
        </div>
      ))}

      {sourceRestrictions.map((sr) => (
        <div
          key={`sr:${sr.scopeKey}`}
          role="alert"
          className="flex items-center justify-between gap-2 rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25"
        >
          <span className="min-w-0 truncate">
            {sr.bmLabel}：{sr.reason}
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={sr.busy || sr.sourceCheckAvailability?.().ok === false}
            onClick={() => void handleRecheckSource(sr)}
            className="h-[24px] shrink-0 rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2 text-[11px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
          >
            核实
          </Button>
        </div>
      ))}

      {activeEntries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] px-4 py-10 ring-1 ring-white/[0.06]">
          <Inbox className="size-6 text-white/25" aria-hidden="true" />
          <span className="text-[12.5px] text-[var(--apple-label-secondary)]">
            暂无进行中的任务
          </span>
        </div>
      ) : (
        <div className="flex flex-col gap-3">{activeEntries.map(renderBatchCard)}</div>
      )}

      {/* 24-hour Archive Collapsible (default collapsed) */}
      <Collapsible
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
      >
        <div className="flex h-[38px] items-center justify-between px-3.5">
          <CollapsibleTrigger
            id="ops-archive-toggle"
            className="flex flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left text-[12.5px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:text-[var(--apple-label-primary)]"
          >
            <Clock className="size-3.5 shrink-0" />
            <span>24 小时归档</span>
            <span className="font-mono text-[11.5px] tabular-nums">
              ({archivedEntries.length})
            </span>
            {archiveOpen ? (
              <ChevronDown className="ml-auto size-3.5 shrink-0" />
            ) : (
              <ChevronRight className="ml-auto size-3.5 shrink-0" />
            )}
          </CollapsibleTrigger>

          {archivedEntries.length > 0 ? (
            <button
              id="ops-clear-archive"
              type="button"
              onClick={() => setClearArchiveConfirmOpen(true)}
              className="ml-2 inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[6px] border-0 bg-transparent px-2 text-[11.5px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.08] hover:text-[#ff453a]"
            >
              <Trash2 className="size-3" />
              <span>清空</span>
            </button>
          ) : null}
        </div>

        <CollapsibleContent className="border-t border-white/[0.07]">
          {archivedEntries.length === 0 ? (
            <div className="px-3.5 py-3 text-[12px] text-[var(--apple-label-secondary)]">
              近 24 小时无归档记录
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 p-3">
              {archivedEntries.map(renderBatchCard)}
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>

      <DestructiveConfirmDialog
        open={abandonTarget !== null}
        onOpenChange={(open) => {
          if (!open) setAbandonTarget(null);
        }}
        title="确认放弃未执行项"
        confirmLabel="放弃"
        targets={abandonTargets}
        onConfirm={handleConfirmAbandon}
      />

      <DestructiveConfirmDialog
        open={clearArchiveConfirmOpen}
        onOpenChange={setClearArchiveConfirmOpen}
        title="确认清空归档记录"
        confirmLabel="清空"
        targets={clearArchiveTargets}
        onConfirm={handleConfirmClearArchive}
      />
    </div>
  );
}
