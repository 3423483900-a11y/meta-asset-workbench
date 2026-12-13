import { useEffect, useMemo, useState } from 'react';
import {
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/ext-bridge';
import { sanitizeMetaNativeUrl, splitWhitelistedMetaLinks } from '@/lib/safe-meta-url';
import {
  isSecurityChallengePausedBatch,
  resolveRetriggerHandler,
} from '@/lib/two-step-retrigger';
import type {
  OpsAggregator,
  OpsBatchItem,
  OpsEntry,
  TwoStepChallengeInfo,
} from '@ext/ui/ops-drawer.mjs';

const ITEM_STATUS_LABELS: Record<string, string> = {
  queued: '未提交',
  'in-flight': '进行中',
  unknown: '待核验',
  success: '已处理',
  failed: '失败',
  skipped: '已跳过',
  abandoned: '已放弃',
};

const BATCH_STATUS_LABELS: Record<string, string> = {
  running: '执行中',
  paused: '已暂停',
  'target-missing': '已停止',
  'source-restricted': '分享受限',
  finished: '执行结束',
  abandoned: '已放弃',
};

const FILTER_TABS = [
  { id: 'all', label: '全部' },
  { id: 'success', label: '成功' },
  { id: 'failed', label: '失败' },
  { id: 'unknown', label: '待核验' },
] as const;

type FilterTabId = (typeof FILTER_TABS)[number]['id'];

const STOPPED_STATUSES = new Set(['paused', 'target-missing', 'source-restricted']);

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

function matchesFilter(row: OpsBatchItem, filter: FilterTabId): boolean {
  if (filter === 'all') return true;
  if (filter === 'success') return row.status === 'success' || row.status === 'skipped';
  if (filter === 'failed') return row.status === 'failed';
  if (filter === 'unknown') return row.status === 'unknown';
  return true;
}

function itemStatusToneClass(status: string): string {
  if (status === 'success') return 'text-emerald-400';
  if (status === 'failed') return 'text-[#ff453a]';
  if (status === 'unknown' || status === 'in-flight') return 'text-amber-400';
  return 'text-[var(--apple-label-secondary)]';
}

function SafeLinkedReason({ text }: { text: string }) {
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
            className="inline-flex items-center gap-0.5 text-[#f5f5f7] underline underline-offset-2 hover:text-white"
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

interface InlineExecutionPanelProps {
  opsQueue: OpsAggregator | null;
  batchIds: ReadonlyArray<string>;
  onOpenQueue: () => void;
  onDone: () => void;
  onOpenVerification?: (info: TwoStepChallengeInfo) => void;
  fallbackLockedBatchIds?: ReadonlySet<string>;
}

export function InlineExecutionPanel({
  opsQueue,
  batchIds,
  onOpenQueue,
  onDone,
  onOpenVerification,
  fallbackLockedBatchIds,
}: InlineExecutionPanelProps) {
  const [entries, setEntries] = useState<OpsEntry[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterTabId>('all');
  const [statusNotice, setStatusNotice] = useState('');
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());
  const [retriggeringBatchIds, setRetriggeringBatchIds] = useState<Set<string>>(() => new Set());
  const [localFallbackBatchIds, setLocalFallbackBatchIds] = useState<Set<string>>(() => new Set());

  const targetIdsKey = batchIds.join(',');

  useEffect(() => {
    if (!opsQueue || !batchIds.length) {
      setEntries([]);
      return;
    }
    const idSet = new Set(batchIds.filter(Boolean));
    const sync = () => {
      const snap = opsQueue.snapshot();
      const matched = (snap?.entries ?? []).filter((e) => idSet.has(e.batch?.id));
      setEntries(matched);
    };
    sync();
    return opsQueue.subscribe(sync);
  }, [opsQueue, targetIdsKey, batchIds]);

  const allRows = useMemo(() => {
    const out: Array<{ entry: OpsEntry; row: OpsBatchItem }> = [];
    for (const entry of entries) {
      for (const row of entry.batch?.items ?? []) {
        out.push({ entry, row });
      }
    }
    return out;
  }, [entries]);

  const totalCount = allRows.length;
  const doneCount = allRows.filter(
    ({ row }) => !['queued', 'in-flight', 'unknown'].includes(row.status)
  ).length;
  const successCount = allRows.filter(({ row }) => matchesFilter(row, 'success')).length;
  const failedCount = allRows.filter(({ row }) => matchesFilter(row, 'failed')).length;
  const unknownCount = allRows.filter(({ row }) => matchesFilter(row, 'unknown')).length;
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 100;

  const countsByTab: Record<FilterTabId, number> = {
    all: totalCount,
    success: successCount,
    failed: failedCount,
    unknown: unknownCount,
  };

  const effectiveFallbackLockedIds = useMemo(() => {
    if (localFallbackBatchIds.size === 0) return fallbackLockedBatchIds;
    const merged = new Set(fallbackLockedBatchIds);
    for (const id of localFallbackBatchIds) merged.add(id);
    return merged;
  }, [fallbackLockedBatchIds, localFallbackBatchIds]);

  const hasRunning = entries.some((e) => e.batch?.status === 'running');
  const stoppedEntry = entries.find((e) => STOPPED_STATUSES.has(e.batch?.status)) ?? null;
  const pausedEntry = entries.find((e) => e.batch?.status === 'paused') ?? null;
  const challengePausedEntry =
    entries.find(
      (e) =>
        e.batch?.status === 'paused' &&
        (Boolean(e.activeChallenge) ||
          isSecurityChallengePausedBatch(e, Date.now(), effectiveFallbackLockedIds))
    ) ?? null;
  const retriggerHandler = challengePausedEntry
    ? resolveRetriggerHandler(challengePausedEntry, opsQueue)
    : null;
  const canRetriggerTwoStep = Boolean(
    challengePausedEntry &&
      !challengePausedEntry.activeChallenge &&
      isSecurityChallengePausedBatch(challengePausedEntry, Date.now(), effectiveFallbackLockedIds)
  );
  const isRetriggering = challengePausedEntry
    ? retriggeringBatchIds.has(challengePausedEntry.batch.id)
    : false;
  const summaryStatus = hasRunning
    ? BATCH_STATUS_LABELS.running
    : stoppedEntry
      ? BATCH_STATUS_LABELS[stoppedEntry.displayStatus] || '已暂停'
      : totalCount > 0
        ? '执行结束'
        : '已提交';

  const filteredRows = useMemo(
    () => allRows.filter(({ row }) => matchesFilter(row, activeFilter)),
    [allRows, activeFilter]
  );

  const handleRecheckItem = async (entry: OpsEntry, row: OpsBatchItem) => {
    const itemKey = getItemKey(row);
    if (!itemKey || typeof entry.queue?.recheckItem !== 'function') return;
    const busyId = `${entry.batch.id}:${itemKey}`;
    if (busyKeys.has(busyId)) return;
    setBusyKeys((prev) => new Set(prev).add(busyId));
    setStatusNotice('正在回查最新状态…');
    try {
      const res = await entry.queue.recheckItem(entry.batch.id, itemKey);
      setStatusNotice(
        res?.ok === false ? res.reason || '暂无法回查该项' : '已完成单条状态回查'
      );
    } catch (error) {
      setStatusNotice(error instanceof Error ? error.message : '单条回查失败');
    } finally {
      setBusyKeys((prev) => {
        const next = new Set(prev);
        next.delete(busyId);
        return next;
      });
    }
  };

  const handleRetryItem = (entry: OpsEntry, row: OpsBatchItem) => {
    const itemKey = getItemKey(row);
    if (!itemKey || typeof entry.queue?.retryFailedItem !== 'function') return;
    try {
      const res = entry.queue.retryFailedItem(entry.batch.id, itemKey);
      setStatusNotice(
        res?.ok === false ? res.reason || '暂无法重试该项' : '已重新加入队列'
      );
    } catch (error) {
      setStatusNotice(error instanceof Error ? error.message : '重试失败');
    }
  };

  const handleRetriggerTwoStep = async (entry: OpsEntry) => {
    const batchId = entry.batch.id;
    const liveChallenge = opsQueue?.getActiveChallenge(batchId);
    if (liveChallenge?.challengeId) {
      onOpenVerification?.(liveChallenge);
      setStatusNotice('');
      return;
    }
    const handler = resolveRetriggerHandler(entry, opsQueue);
    if (!handler) {
      setStatusNotice('当前批次暂不支持插件内重触发');
      return;
    }
    if (retriggeringBatchIds.has(batchId)) return;
    setRetriggeringBatchIds((prev) => new Set(prev).add(batchId));
    setStatusNotice('正在重新获取验证码…');
    try {
      const res = await handler();
      if (res && typeof res === 'object' && res.challenge?.challengeId) {
        if (!res.opened) {
          onOpenVerification?.(res.challenge);
        }
        setStatusNotice('');
        return;
      }
      const freshChallenge = opsQueue?.getActiveChallenge(batchId);
      if (freshChallenge?.challengeId) {
        if (!res?.opened) {
          onOpenVerification?.(freshChallenge);
        }
        setStatusNotice('');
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
          setStatusNotice(`${prefix}${safeUrl}`);
        } else {
          setStatusNotice(res.message || '暂无法重新获取验证码');
        }
      } else if (res && res.message) {
        setStatusNotice(res.message);
      } else {
        setStatusNotice('');
      }
    } catch (error) {
      setStatusNotice(error instanceof Error ? error.message : '重新获取验证码失败');
    } finally {
      setRetriggeringBatchIds((prev) => {
        const next = new Set(prev);
        next.delete(batchId);
        return next;
      });
    }
  };

  return (
    <div data-inline-execution="true" className="flex min-h-0 flex-1 flex-col gap-3">
      {/* Progress card */}
      <div className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--apple-label-primary)]">
            <span
              className={`size-2 rounded-full ${
                hasRunning
                  ? 'bg-emerald-500'
                  : stoppedEntry
                    ? 'bg-amber-400'
                    : 'bg-white/40'
              }`}
              aria-hidden="true"
            />
            <span>{summaryStatus}</span>
          </span>
          <span className="font-mono text-[12px] tabular-nums text-[var(--apple-label-secondary)]">
            已判定 {doneCount} / {totalCount} 项
          </span>
        </div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
          <div
            className="h-full rounded-full bg-[#e5e5ea] transition-all duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>

        {stoppedEntry?.batch?.reason ? (
          <div className="rounded-[8px] bg-amber-500/10 px-3 py-2 text-[12px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25">
            <SafeLinkedReason text={stoppedEntry.batch.reason} />
          </div>
        ) : null}

        {statusNotice ? (
          <p
            role="status"
            className="m-0 rounded-[8px] bg-[var(--apple-bg-base)] px-3 py-1.5 text-[12px] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]"
          >
            <SafeLinkedReason text={statusNotice} />
          </p>
        ) : null}
      </div>

      {/* Segmented filter tabs */}
      <div
        role="tablist"
        aria-label="执行结果筛选"
        className="grid grid-cols-4 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5"
      >
        {FILTER_TABS.map((tab) => {
          const selected = activeFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              data-filter={tab.id}
              aria-selected={selected}
              aria-pressed={selected}
              onClick={() => setActiveFilter(tab.id)}
              className={`h-[26px] rounded-[6px] border-0 px-1.5 text-[11.5px] font-medium transition-colors ${
                selected
                  ? 'bg-[#636366] text-white shadow-xs'
                  : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
              }`}
            >
              {tab.label}（{countsByTab[tab.id]}）
            </button>
          );
        })}
      </div>

      {/* Result rows */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
        {filteredRows.length === 0 ? (
          <div className="flex items-center justify-center px-4 py-8 text-[12.5px] text-[var(--apple-label-secondary)]">
            当前筛选条件下暂无记录
          </div>
        ) : (
          filteredRows.map(({ entry, row }, idx) => {
            const itemKey = getItemKey(row);
            const busyId = `${entry.batch.id}:${itemKey}`;
            const isBusy = busyKeys.has(busyId);
            const statusLabel = ITEM_STATUS_LABELS[row.status] ?? row.status;
            const canRecheck =
              typeof entry.queue?.recheckItem === 'function' &&
              Boolean(itemKey) &&
              !['queued', 'in-flight', 'abandoned'].includes(row.status);
            const canRetry =
              typeof entry.queue?.retryFailedItem === 'function' &&
              Boolean(itemKey) &&
              row.status === 'failed';

            return (
              <div
                key={`${entry.batch.id}:${itemKey || idx}`}
                className="ops-item-row"
                data-item-key={itemKey || undefined}
                data-item-status={row.status}
              >
                {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                <div className="flex items-start justify-between gap-2.5 px-3.5 py-2.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="truncate font-mono text-[12px] font-medium text-[var(--apple-label-primary)]">
                      {formatItemTitle(row, entry.kind)}
                    </div>
                    {row.reason ? (
                      <div className="text-[11.5px] text-[var(--apple-label-secondary)]">
                        <SafeLinkedReason text={row.reason} />
                      </div>
                    ) : null}
                    {Number.isFinite(row.checkedAt) ? (
                      <div className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                        最近核验 {formatDateTime(row.checkedAt)}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`text-[11.5px] font-medium ${itemStatusToneClass(row.status)}`}
                    >
                      {statusLabel}
                    </span>
                    {canRecheck ? (
                      <button
                        type="button"
                        data-action="recheck-item"
                        data-item-key={itemKey}
                        disabled={isBusy}
                        onClick={() => void handleRecheckItem(entry, row)}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2 text-[11.5px] font-medium text-[var(--apple-label-primary)] transition-colors hover:bg-[rgba(120,120,128,0.34)] disabled:opacity-45"
                      >
                        <RefreshCw className={`size-3 ${isBusy ? 'animate-spin' : ''}`} />
                        <span>{isBusy ? '回查中…' : '↻ 刷新'}</span>
                      </button>
                    ) : null}
                    {canRetry ? (
                      <button
                        type="button"
                        data-action="retry-item"
                        data-item-key={itemKey}
                        onClick={() => handleRetryItem(entry, row)}
                        className="inline-flex h-[24px] items-center gap-1 rounded-[6px] border-0 bg-[#e5e5ea] px-2 text-[11.5px] font-medium text-[#111113] transition-colors hover:bg-white"
                      >
                        <RotateCcw className="size-3" />
                        <span>重试</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom batch actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {challengePausedEntry?.activeChallenge && onOpenVerification ? (
          <Button
            type="button"
            data-action="verify-two-step"
            onClick={() => onOpenVerification(challengePausedEntry.activeChallenge!)}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white"
          >
            <ShieldAlert className="size-3.5" />
            <span>输入验证码验证</span>
          </Button>
        ) : null}

        {canRetriggerTwoStep && challengePausedEntry ? (
          <Button
            type="button"
            data-action="retrigger-two-step"
            data-retrigger-ready={String(Boolean(retriggerHandler))}
            disabled={challengePausedEntry.busy || isRetriggering}
            onClick={() => void handleRetriggerTwoStep(challengePausedEntry)}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-50"
          >
            {isRetriggering ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <ShieldAlert className="size-3.5" />
            )}
            <span>{isRetriggering ? '获取中…' : '重新获取验证码'}</span>
          </Button>
        ) : null}

        {hasRunning ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              for (const entry of entries) {
                if (entry.batch?.status === 'running') entry.queue?.pause?.(entry.batch.id);
              }
            }}
            className="inline-flex h-[30px] items-center gap-1 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
          >
            <Pause className="size-3.5" />
            <span>暂停</span>
          </Button>
        ) : pausedEntry ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              for (const entry of entries) {
                if (entry.batch?.status === 'paused') entry.queue?.resume?.(entry.batch.id);
              }
            }}
            className="inline-flex h-[30px] items-center gap-1 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
          >
            <Play className="size-3.5" />
            <span>继续</span>
          </Button>
        ) : null}

        <Button
          type="button"
          variant="secondary"
          onClick={onOpenQueue}
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
        >
          查看队列
        </Button>

        <Button
          type="button"
          onClick={onDone}
          className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white"
        >
          完成
        </Button>
      </div>
    </div>
  );
}
