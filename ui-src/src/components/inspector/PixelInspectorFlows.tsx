import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Radar,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { InlineExecutionPanel } from '@/components/inspector/InlineExecutionPanel';
import {
  SHARE_PRECHECK_LABELS,
  formatDateTime,
  permissionNames,
  splitPixelSelectionBySourceBm,
  validateAssignSelection,
} from '@/lib/ext-bridge';
import type {
  PixelAcceptRecord,
  PixelAgreementInspectResult,
  PixelAssetLookupResult,
  PixelAssignAccount,
  PixelAssignPrepareResult,
  PixelAssignReviewResult,
  PixelPendingAgreementItem,
  PixelRow,
  PixelShareEvidenceResult,
  PixelSharePrecheckRow,
  PixelShareReviewPlan,
  PixelTargetCorrectionHandle,
  PixelWorkbenchModel,
} from '@ext/features/pixel-workbench.mjs';
import type { OpsAggregator, TwoStepChallengeInfo } from '@ext/ui/ops-drawer.mjs';

export type PixelFlowMode = 'pixel-share' | 'pixel-accept' | 'pixel-assign' | 'pixel-query';

interface PixelInspectorFlowsProps {
  mode: PixelFlowMode;
  pixelModel: PixelWorkbenchModel | null;
  opsQueue: OpsAggregator | null;
  selectedPixels: PixelRow[];
  initialCorrection?: PixelTargetCorrectionHandle | null;
  onClearCorrection?: () => void;
  onClose: () => void;
  onOpenQueue: () => void;
  onOpenVerification?: (info: TwoStepChallengeInfo) => void;
  fallbackLockedBatchIds?: ReadonlySet<string>;
}

const ASSET_TYPE_LABELS: Record<string, string> = {
  pixel: '像素',
  page: '主页',
  adAccount: '广告账户',
};

function usePixelBusinesses(pixelModel: PixelWorkbenchModel | null) {
  const [businesses, setBusinesses] = useState(() => pixelModel?.snapshot().businesses ?? []);
  useEffect(() => {
    if (!pixelModel) {
      setBusinesses([]);
      return;
    }
    const sync = () => setBusinesses(pixelModel.snapshot().businesses ?? []);
    sync();
    return pixelModel.subscribe(sync);
  }, [pixelModel]);
  return businesses;
}

function makePixelsSelectionKey(pixels: ReadonlyArray<PixelRow>): string {
  return pixels
    .map((p) => p.key)
    .sort()
    .join(',');
}

function formatBm(name?: string, id?: string): string {
  if (!id) return '—';
  return name ? `${name}（${id}）` : id;
}

function precheckToneClass(state: string): string {
  if (state === 'missing') return 'text-emerald-400';
  if (state === 'granted') return 'text-[var(--apple-label-secondary)]';
  return 'text-amber-400';
}

function StatusMessage({
  id,
  message,
  tone = 'neutral',
}: {
  id: string;
  message: string;
  tone?: 'neutral' | 'error';
}) {
  if (!message) {
    return <p id={id} role="status" className="sr-only" />;
  }
  return (
    <div
      id={id}
      role={tone === 'error' ? 'alert' : 'status'}
      data-tone={tone === 'error' ? 'error' : undefined}
      className={`flex items-start gap-2 rounded-[10px] px-3 py-2 text-[12px] ${
        tone === 'error'
          ? 'bg-[#ff453a]/12 text-[var(--apple-label-primary)] ring-1 ring-[#ff453a]/30'
          : 'bg-[var(--apple-bg-elevated)] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]'
      }`}
    >
      {tone === 'error' ? (
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-[#ff453a]" />
      ) : null}
      <span>{message}</span>
    </div>
  );
}

function RecheckSelectionBanner({ onRecheck }: { onRecheck: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-[10px] bg-amber-500/10 px-3 py-2 ring-1 ring-amber-400/25">
      <span className="text-[12px] text-[var(--apple-label-primary)]">左侧勾选已变更</span>
      <Button
        id="inspector-recheck-selection"
        type="button"
        variant="secondary"
        onClick={onRecheck}
        className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border-0 bg-[#e5e5ea] px-2.5 text-[11.5px] font-medium text-[#111113] hover:bg-white"
      >
        <RotateCcw className="size-3" />
        <span>按新勾选重新核对</span>
      </Button>
    </div>
  );
}

/* =========================================================================
 * 1. Cross-BM Share Flow (supports regular selection & paused target correction)
 * ========================================================================= */
function PixelShareFlow({
  pixelModel,
  opsQueue,
  selectedPixels,
  initialCorrection,
  onClearCorrection,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: Omit<PixelInspectorFlowsProps, 'mode'>) {
  const [step, setStep] = useState<'input' | 'review' | 'executing'>('input');
  const [targetBmId, setTargetBmId] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');

  const [lockedSelectionKey, setLockedSelectionKey] = useState('');
  const [lockedPlan, setLockedPlan] = useState<PixelShareReviewPlan | null>(null);
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const correctionEndedRef = useRef(false);

  const liveSelectionKey = useMemo(() => makePixelsSelectionKey(selectedPixels), [selectedPixels]);
  const selectionDrifted =
    !initialCorrection && step === 'review' && liveSelectionKey !== lockedSelectionKey;

  const finishCorrectionIfNeeded = useCallback(() => {
    if (initialCorrection && !correctionEndedRef.current) {
      correctionEndedRef.current = true;
      initialCorrection.endCorrection?.();
      onClearCorrection?.();
    }
  }, [initialCorrection, onClearCorrection]);

  useEffect(() => {
    correctionEndedRef.current = false;
    return () => {
      abortRef.current?.abort();
      if (initialCorrection && !correctionEndedRef.current) {
        correctionEndedRef.current = true;
        initialCorrection.endCorrection?.();
        onClearCorrection?.();
      }
    };
  }, [initialCorrection, onClearCorrection]);

  const groups = useMemo(() => {
    if (initialCorrection) {
      return [
        {
          sourceBmId: initialCorrection.sourceBmId,
          sourceBmName: initialCorrection.sourceBmName,
          pixels: initialCorrection.pixels.map((p) => ({
            pixelId: p.pixelId,
            name: p.name || '',
            linkedBmId: initialCorrection.sourceBmId,
            linkedBmName: initialCorrection.sourceBmName,
          })),
        },
      ];
    }
    return splitPixelSelectionBySourceBm(selectedPixels);
  }, [initialCorrection, selectedPixels]);

  const runReview = async (pixelsSnapshot: PixelRow[], snapKey: string) => {
    const trimmed = targetBmId.trim();
    if (!/^\d+$/.test(trimmed)) {
      setStatusTone('error');
      setStatusMsg('请输入纯数字接收方 BM ID');
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setReviewing(true);
    setStatusTone('neutral');
    setStatusMsg('正在执行写前预检…');
    try {
      if (initialCorrection) {
        const rev = await initialCorrection.review(trimmed, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (!rev.ok) {
          setStatusTone('error');
          setStatusMsg(rev.message || '预检失败');
          return;
        }
        const rows: PixelSharePrecheckRow[] = (rev.rows ?? []).map((row) => {
          let precheckState: PixelSharePrecheckRow['precheckState'] = 'missing';
          if (row.status !== 'queued') {
            if (row.reason === '已具备权限') precheckState = 'granted';
            else if (String(row.reason || '').startsWith('待 B 接受')) precheckState = 'pending';
            else precheckState = 'unverified';
          }
          return {
            ...row,
            precheckState,
            precheckLabel: SHARE_PRECHECK_LABELS[precheckState] ?? '权限待核验·暂缓',
          };
        });
        const plan: PixelShareReviewPlan = {
          ok: true,
          targetBmId: rev.targetBmId || trimmed,
          splitCount: 1,
          totalPixels: rows.length,
          totalSendCount: rev.sendCount,
          totalSkipCount: rows.length - rev.sendCount,
          canConfirm: Boolean(rev.canConfirm && rev.sendCount > 0),
          correctionReview: rev,
          groups: [
            {
              sourceBmId: initialCorrection.sourceBmId,
              sourceBmName: initialCorrection.sourceBmName,
              rows,
              sendCount: rev.sendCount,
              skipCount: rows.length - rev.sendCount,
              canConfirm: Boolean(rev.canConfirm && rev.sendCount > 0),
              message: rev.message,
            },
          ],
        };
        setLockedPlan(plan);
        setStatusTone('neutral');
        setStatusMsg(plan.canConfirm ? '' : '当前没有可提交的像素');
        setStep('review');
        return;
      }

      if (!pixelModel) {
        setStatusTone('error');
        setStatusMsg('像素工作区尚未就绪');
        return;
      }

      const plan = await pixelModel.reviewCrossBmShare(trimmed, {
        pixels: pixelsSnapshot,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (!plan.ok) {
        setStatusTone('error');
        setStatusMsg(plan.message || '预检失败');
        return;
      }
      setLockedSelectionKey(snapKey);
      setLockedPlan(plan);
      setStatusTone('neutral');
      setStatusMsg(plan.canConfirm ? '' : '当前没有可提交的像素');
      setStep('review');
    } catch (error) {
      if (!ctrl.signal.aborted) {
        setStatusTone('error');
        setStatusMsg(error instanceof Error ? error.message : '预检失败');
      }
    } finally {
      setReviewing(false);
    }
  };

  const handleConfirm = () => {
    if (!lockedPlan?.canConfirm || submitting) return;
    setSubmitting(true);
    try {
      let batchIds: string[] = [];
      if (initialCorrection) {
        const correctedId = initialCorrection.confirm(lockedPlan.correctionReview);
        if (correctedId) batchIds = [correctedId];
        correctionEndedRef.current = true;
        onClearCorrection?.();
      } else if (pixelModel) {
        const submitted = pixelModel.confirmCrossBmShare(lockedPlan);
        batchIds = (submitted?.batches ?? []).map((b) => b.batchId).filter(Boolean);
      }
      if (batchIds.length > 0) {
        setLockedBatchIds(batchIds);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '启动分享批次失败');
      setSubmitting(false);
    }
  };

  if (step === 'executing') {
    return (
      <InlineExecutionPanel
        opsQueue={opsQueue}
        batchIds={lockedBatchIds}
        onOpenQueue={onOpenQueue}
        onDone={onClose}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }

  if (step === 'review' && lockedPlan) {
    const planGroups = lockedPlan.groups ?? [];
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selectionDrifted ? (
          <RecheckSelectionBanner
            onRecheck={() => void runReview(selectedPixels, liveSelectionKey)}
          />
        ) : null}

        <div className="flex items-center justify-between gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
            目标 BM {lockedPlan.targetBmId}
          </span>
          <span className="font-mono tabular-nums text-[var(--apple-label-secondary)]">
            待提交 {lockedPlan.totalSendCount ?? 0} · 跳过 {lockedPlan.totalSkipCount ?? 0}
          </span>
        </div>

        <div className="flex max-h-[340px] flex-col gap-2.5 overflow-y-auto">
          {planGroups.map((group) => (
            <div
              key={group.sourceBmId}
              className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
            >
              <div className="flex h-[32px] items-center justify-between gap-2 px-3.5 text-[12px]">
                <span className="truncate font-medium text-[var(--apple-label-primary)]">
                  {formatBm(group.sourceBmName, group.sourceBmId)}
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                  {group.sendCount}/{group.rows.length}
                </span>
              </div>
              <div className="border-t border-white/[0.07]">
                <Table aria-label={`来源 BM ${group.sourceBmId} 预检明细`} className="w-full text-[12px]">
                  <TableHeader className="[&_tr]:border-b [&_tr]:border-white/[0.08]">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                        像素
                      </TableHead>
                      <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                        预检状态
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {group.rows.map((row) => (
                      <TableRow
                        key={row.pixelId}
                        className="border-b border-white/[0.05] hover:bg-white/[0.03]"
                      >
                        <TableCell className="px-3 py-2">
                          <div className="flex flex-col">
                            <span className="truncate text-[12px] text-[var(--apple-label-primary)]">
                              {row.name || '未命名像素'}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                              {row.pixelId}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="px-3 py-2">
                          <div className="flex flex-col">
                            <span
                              className={`text-[11.5px] font-medium ${precheckToneClass(row.precheckState)}`}
                            >
                              {row.precheckLabel}
                            </span>
                            {row.reason ? (
                              <span className="text-[11px] text-[var(--apple-label-secondary)]">
                                {row.reason}
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ))}
        </div>

        <StatusMessage id="pixel-share-status" message={statusMsg} tone={statusTone} />

        <div className="mt-auto flex items-center justify-end gap-2 pt-2">
          <Button
            id="pixel-share-back"
            type="button"
            variant="secondary"
            onClick={() => {
              setStep('input');
              setStatusMsg('');
            }}
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
          >
            返回修改
          </Button>
          <Button
            id="pixel-share-confirm"
            type="button"
            disabled={!lockedPlan.canConfirm || submitting}
            onClick={handleConfirm}
            className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {(lockedPlan.splitCount ?? 1) > 1
              ? `确认拆分 ${lockedPlan.splitCount} 批`
              : '确认分享'}
          </Button>
        </div>
      </div>
    );
  }

  const totalSelectedCount = groups.reduce((acc, g) => acc + g.pixels.length, 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {initialCorrection ? (
        <div className="flex items-center justify-between rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25">
          <span>修正目标 BM</span>
          <span className="font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
            来源 {initialCorrection.sourceBmId}
          </span>
        </div>
      ) : null}

      <div className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
        <div className="flex h-[34px] items-center justify-between px-3.5">
          <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
            目标像素（
            <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
              {totalSelectedCount}
            </span>
            ）
          </span>
          {groups.length > 1 ? (
            <span
              id="pixel-share-split-banner"
              className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-medium text-amber-300"
            >
              拆分为 {groups.length} 批
            </span>
          ) : null}
        </div>
        <div className="max-h-[148px] overflow-y-auto border-t border-white/[0.07]">
          {groups.length === 0 ? (
            <div className="flex items-center gap-2 px-3.5 py-2.5 text-[12px] text-[var(--apple-label-secondary)]">
              <Radar className="size-3.5 text-white/30" />
              <span>未勾选像素</span>
            </div>
          ) : (
            groups.map((group, gIdx) => (
              <div key={group.sourceBmId}>
                {gIdx > 0 ? <div className="border-t border-white/[0.08]" /> : null}
                <div className="bg-white/[0.02] px-3.5 py-1.5 text-[11px] font-medium text-[var(--apple-label-secondary)]">
                  {formatBm(group.sourceBmName, group.sourceBmId)} · {group.pixels.length} 项
                </div>
                {group.pixels.map((px, idx) => (
                  <div key={`${group.sourceBmId}:${px.pixelId}`}>
                    {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.05]" /> : null}
                    <div className="flex items-center justify-between gap-2 px-3.5 py-1.5">
                      <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                        {px.name || '未命名像素'}
                      </span>
                      <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
                        {px.pixelId}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        <label
          htmlFor="pixel-share-target"
          className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
        >
          接收方 BM ID
        </label>
        <Input
          id="pixel-share-target"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={targetBmId}
          onChange={(e) => {
            setTargetBmId(e.target.value);
            if (statusTone === 'error') setStatusMsg('');
          }}
          placeholder="输入接收方 BM 数字 ID"
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 font-mono text-[12.5px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        />
      </div>

      <StatusMessage id="pixel-share-status" message={statusMsg} tone={statusTone} />

      <div className="mt-auto flex items-center justify-end gap-2 pt-2">
        <Button
          id="pixel-share-cancel"
          type="button"
          variant="secondary"
          onClick={() => {
            finishCorrectionIfNeeded();
            onClose();
          }}
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
        >
          取消
        </Button>
        <Button
          id="pixel-share-review"
          type="button"
          disabled={reviewing || !/^\d+$/.test(targetBmId.trim()) || groups.length === 0}
          onClick={() => void runReview(selectedPixels, liveSelectionKey)}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
        >
          {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
          <span>核对分享</span>
        </Button>
      </div>
    </div>
  );
}

/* =========================================================================
 * 2. Pending Agreements Accept & Verification Flow
 * ========================================================================= */
function PixelAcceptFlow({
  pixelModel,
}: {
  pixelModel: PixelWorkbenchModel | null;
}) {
  const businesses = usePixelBusinesses(pixelModel);
  const [currentBmId, setCurrentBmId] = useState<string>(() => businesses[0]?.id ?? '');
  const [sourceBmFilter, setSourceBmFilter] = useState('');
  const [pixelIdFilter, setPixelIdFilter] = useState('');

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busyAgreementId, setBusyAgreementId] = useState<string | null>(null);
  const [confirmingInspect, setConfirmingInspect] = useState(false);

  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');
  const [items, setItems] = useState<PixelPendingAgreementItem[]>([]);
  const [inspected, setInspected] = useState<{
    bmId: string;
    review: PixelAgreementInspectResult;
    canSubmit: boolean;
  } | null>(null);
  const [records, setRecords] = useState<PixelAcceptRecord[]>([]);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!currentBmId && businesses.length > 0) {
      setCurrentBmId(businesses[0].id);
    }
  }, [businesses, currentBmId]);

  const loadPending = useCallback(
    async (bmIdOverride?: string) => {
      if (!pixelModel) return;
      const targetBm = bmIdOverride ?? currentBmId;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setLoading(true);
      setStatusTone('neutral');
      setStatusMsg('正在读取待接收协议…');
      try {
        setRecords(pixelModel.getAcceptRecords(targetBm || undefined));
        const res = await pixelModel.listPendingAgreements({
          bmId: targetBm || undefined,
          sourceBmId: sourceBmFilter,
          pixelId: pixelIdFilter,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        setItems(res.items ?? []);
        setStatusTone(res.ok ? 'neutral' : 'error');
        setStatusMsg(res.message || '');
      } catch (error) {
        if (!ctrl.signal.aborted) {
          setStatusTone('error');
          setStatusMsg(error instanceof Error ? error.message : '读取待接收协议失败');
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [pixelModel, currentBmId, sourceBmFilter, pixelIdFilter]
  );

  useEffect(() => {
    void loadPending();
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pixelModel, currentBmId]);

  const handleDirectAccept = async (item: PixelPendingAgreementItem) => {
    if (!pixelModel || busyAgreementId) return;
    const bmId = item.targetBmId || currentBmId;
    setBusyAgreementId(item.agreementId);
    setStatusTone('neutral');
    setStatusMsg(`正在接收协议 ${item.agreementId}…`);
    try {
      const res = await pixelModel.acceptAgreementDirect({ bmId, item });
      const rec = res?.record;
      const allGranted = Boolean(rec?.pixels?.length && rec.pixels.every((p) => p.granted));
      if (res?.kind === 'sent') {
        setStatusTone('neutral');
        setStatusMsg(allGranted ? '已完成接收并核实具备所需权限' : rec?.message || '已提交协议接收');
      } else {
        setStatusTone('error');
        setStatusMsg(res?.message || '协议接收未完成');
      }
      setInspected(null);
      await loadPending(currentBmId);
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '协议接收失败');
    } finally {
      setBusyAgreementId(null);
    }
  };

  const handleInspect = async (item: PixelPendingAgreementItem) => {
    if (!pixelModel || busyAgreementId) return;
    const bmId = item.targetBmId || currentBmId;
    setBusyAgreementId(item.agreementId);
    setStatusTone('neutral');
    setStatusMsg(`正在核对协议 ${item.agreementId}…`);
    try {
      const review = await pixelModel.inspectAgreement({ bmId, item });
      const avail = pixelModel.getAcceptAvailability(bmId);
      setInspected({
        bmId,
        review,
        canSubmit: Boolean(review.eligible && avail.ok),
      });
      setStatusTone(review.eligible ? 'neutral' : 'error');
      setStatusMsg(review.message || avail.message || '');
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '核对协议失败');
    } finally {
      setBusyAgreementId(null);
    }
  };

  const handleConfirmInspected = async () => {
    if (!pixelModel || !inspected || !inspected.canSubmit || confirmingInspect) return;
    setConfirmingInspect(true);
    try {
      if (!pixelModel.armAgreement({ bmId: inspected.bmId, review: inspected.review })) {
        setStatusTone('error');
        setStatusMsg('协议状态已过期，请重新核对');
        return;
      }
      const res = await pixelModel.confirmAgreement({
        bmId: inspected.bmId,
        review: inspected.review,
      });
      setStatusTone(res.kind === 'sent' ? 'neutral' : 'error');
      setStatusMsg(res.kind === 'sent' ? '已提交协议接受并完成权限回查' : res.message || '提交未完成');
      setInspected(null);
      await loadPending(currentBmId);
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '接受协议失败');
    } finally {
      setConfirmingInspect(false);
    }
  };

  const handleRefresh = async () => {
    if (!pixelModel || !currentBmId || refreshing) return;
    setRefreshing(true);
    setStatusTone('neutral');
    setStatusMsg('正在刷新核验…');
    try {
      await pixelModel.refreshPendingVerification({ bmId: currentBmId });
      await loadPending(currentBmId);
      setStatusTone('neutral');
      setStatusMsg('已完成刷新核验');
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '刷新核验失败');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {/* Filter form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadPending(currentBmId);
        }}
        className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]"
      >
        {businesses.length > 1 ? (
          <div className="flex flex-col gap-1">
            <label
              htmlFor="pixel-accept-bm"
              className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
            >
              接收方 BM
            </label>
            <select
              id="pixel-accept-bm"
              value={currentBmId}
              onChange={(e) => setCurrentBmId(e.target.value)}
              className="h-[30px] w-full rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] text-[var(--apple-label-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              {businesses.map((bm) => (
                <option key={bm.id} value={bm.id} className="bg-[#1c1c1e] text-[#f5f5f7]">
                  {formatBm(bm.name, bm.id)}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-2">
          <Input
            id="pixel-accept-source"
            type="search"
            inputMode="numeric"
            value={sourceBmFilter}
            onChange={(e) => setSourceBmFilter(e.target.value)}
            placeholder="分享方 BM ID"
            aria-label="分享方 BM ID"
            className="h-[28px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
          <Input
            id="pixel-accept-pixel"
            type="search"
            inputMode="numeric"
            value={pixelIdFilter}
            onChange={(e) => setPixelIdFilter(e.target.value)}
            placeholder="像素 ID"
            aria-label="像素 ID"
            className="h-[28px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
        </div>

        <div className="flex items-center justify-end gap-2">
          <Button
            id="pixel-accept-search"
            type="submit"
            variant="secondary"
            disabled={loading}
            className="h-[28px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
          >
            查找
          </Button>
          <Button
            id="pixel-accept-refresh"
            type="button"
            disabled={refreshing || !currentBmId}
            onClick={() => void handleRefresh()}
            className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>刷新核验</span>
          </Button>
        </div>
      </form>

      <StatusMessage id="pixel-accept-status" message={statusMsg} tone={statusTone} />

      {/* Inspected agreement detail card */}
      {inspected ? (
        <div
          id="pixel-accept-inspect-card"
          className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.10]"
        >
          <div className="flex items-center justify-between gap-2 text-[12.5px] font-medium text-[var(--apple-label-primary)]">
            <span>协议 {inspected.review.agreementId}</span>
            <button
              type="button"
              onClick={() => setInspected(null)}
              className="border-0 bg-transparent text-[11.5px] text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]"
            >
              收起
            </button>
          </div>
          <div className="max-h-[180px] overflow-auto rounded-[8px] bg-[var(--apple-bg-base)] ring-1 ring-white/[0.06]">
            <Table aria-label="整份协议资产清单" className="w-full text-[12px]">
              <TableHeader className="[&_tr]:border-b [&_tr]:border-white/[0.08]">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-[28px] px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                    类型
                  </TableHead>
                  <TableHead className="h-[28px] px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                    名称
                  </TableHead>
                  <TableHead className="h-[28px] px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                    编号
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(inspected.review.assets ?? []).map((asset, idx) => (
                  <TableRow
                    key={`${asset.businessId || idx}`}
                    className="border-b border-white/[0.05]"
                  >
                    <TableCell className="px-2.5 py-1.5 text-[var(--apple-label-secondary)]">
                      {ASSET_TYPE_LABELS[asset.assetType || ''] || asset.assetType || '—'}
                    </TableCell>
                    <TableCell className="max-w-[110px] truncate px-2.5 py-1.5 text-[var(--apple-label-primary)]">
                      {asset.name || '—'}
                    </TableCell>
                    <TableCell className="px-2.5 py-1.5 font-mono text-[11px] text-[var(--apple-label-secondary)]">
                      {asset.businessId || '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {inspected.canSubmit ? (
            <div className="flex justify-end">
              <Button
                id="pixel-accept-confirm"
                type="button"
                disabled={confirmingInspect}
                onClick={() => void handleConfirmInspected()}
                className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
              >
                {confirmingInspect ? <Loader2 className="size-3.5 animate-spin" /> : null}
                <span>
                  确认接受（
                  {(inspected.review.assets ?? []).filter((a) => a.assetType === 'pixel').length}
                  ）
                </span>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Pending agreements list */}
      <div
        id="pixel-accept-list"
        className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
      >
        <div className="flex h-[34px] items-center justify-between px-3.5">
          <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
            待接收协议（
            <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
              {items.length}
            </span>
            ）
          </span>
        </div>
        <div className="border-t border-white/[0.07]">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-[var(--apple-label-secondary)]">
              <Loader2 className="size-3.5 animate-spin" />
              <span>加载中…</span>
            </div>
          ) : items.length === 0 ? (
            <div className="px-3.5 py-5 text-center text-[12px] text-[var(--apple-label-secondary)]">
              暂无待接收协议
            </div>
          ) : (
            items.map((item, idx) => {
              const isBusy = busyAgreementId === item.agreementId;
              return (
                <div key={item.agreementId || idx}>
                  {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate font-mono text-[12px] font-medium text-[var(--apple-label-primary)]">
                        {item.agreementId || '待核实'}
                      </span>
                      <span className="truncate text-[11.5px] text-[var(--apple-label-secondary)]">
                        {formatBm(item.sourceBmName, item.sourceBmId)} ·{' '}
                        {(item.pixelIds ?? []).join('、') || '—'}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        data-action="direct-accept"
                        data-agreement-id={item.agreementId}
                        disabled={Boolean(busyAgreementId)}
                        onClick={() => void handleDirectAccept(item)}
                        className="h-[24px] rounded-[6px] border-0 bg-[#e5e5ea] px-2 text-[11.5px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
                      >
                        {isBusy ? '处理中…' : '一键接收'}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        data-agreement-id={item.agreementId}
                        disabled={Boolean(busyAgreementId)}
                        onClick={() => void handleInspect(item)}
                        className="h-[24px] rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2 text-[11.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)] disabled:opacity-45"
                      >
                        核对
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Recent acceptance records */}
      <div id="pixel-accept-records" className="flex flex-col gap-2">
        {records.length > 0 ? (
          <div className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
            <div className="flex h-[34px] items-center px-3.5 text-[12px] font-medium text-[var(--apple-label-secondary)]">
              最近接受记录（{records.length}）
            </div>
            <div className="border-t border-white/[0.07]">
              {records.map((rec, idx) => (
                <div key={`${rec.agreementId}-${idx}`}>
                  {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                  <div className="flex flex-col gap-1 px-3.5 py-2.5 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-[var(--apple-label-primary)]">
                        协议 {rec.agreementId}
                      </span>
                      <span className="font-mono text-[11px] text-[var(--apple-label-secondary)]">
                        {rec.sourceBmId} → {rec.targetBmId}
                      </span>
                    </div>
                    {(rec.pixels ?? []).map((px) => (
                      <div
                        key={px.pixelId}
                        className="flex items-center justify-between gap-2 text-[11.5px]"
                      >
                        <span className="font-mono text-[var(--apple-label-secondary)]">
                          {px.pixelId}
                        </span>
                        <span
                          className={px.granted ? 'text-emerald-400' : 'text-amber-400'}
                          title={Object.entries(permissionNames)
                            .map(
                              ([k, lbl]) =>
                                `${lbl}：${px.permissions?.[k] === true ? '已具备' : px.permissions?.[k] === false ? '缺少' : '待核验'}`
                            )
                            .join(' · ')}
                        >
                          {px.granted
                            ? '已完成'
                            : rec.state === 'accepted'
                              ? '已接受·待验证'
                              : '结果待核验'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/* =========================================================================
 * 3. Assign Pixels to Ad Accounts Flow
 * ========================================================================= */
function PixelAssignFlow({
  pixelModel,
  opsQueue,
  selectedPixels,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: Omit<PixelInspectorFlowsProps, 'mode' | 'initialCorrection' | 'onClearCorrection'>) {
  const [step, setStep] = useState<'input' | 'review' | 'executing'>('input');
  const [loadingPrep, setLoadingPrep] = useState(false);
  const [reverifying, setReverifying] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [prep, setPrep] = useState<PixelAssignPrepareResult | null>(null);
  const [accountQuery, setAccountQuery] = useState('');
  const [chosenAccountIds, setChosenAccountIds] = useState<Set<string>>(() => new Set());
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');

  const [lockedSelectionKey, setLockedSelectionKey] = useState('');
  const [lockedTargetBmId, setLockedTargetBmId] = useState('');
  const [lockedReview, setLockedReview] = useState<PixelAssignReviewResult | null>(null);
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);

  const liveSelectionKey = useMemo(() => makePixelsSelectionKey(selectedPixels), [selectedPixels]);
  const preCheck = useMemo(() => validateAssignSelection(selectedPixels), [selectedPixels]);
  const selectionDrifted = step === 'review' && liveSelectionKey !== lockedSelectionKey;

  const loadPreparation = useCallback(async () => {
    if (!pixelModel || !preCheck.ok) {
      setPrep(null);
      setChosenAccountIds(new Set());
      return;
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setLoadingPrep(true);
    setStatusTone('neutral');
    setStatusMsg(`正在加载 BM ${preCheck.targetBmId} 广告账户…`);
    setChosenAccountIds(new Set());
    try {
      const res = await pixelModel.prepareAssignment({
        pixels: selectedPixels,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (!res.ok) {
        setPrep(null);
        setStatusTone('error');
        setStatusMsg(res.message || '加载广告账户失败');
        return;
      }
      setPrep(res);
      setStatusTone('neutral');
      setStatusMsg(res.accountMessage || '');
    } catch (error) {
      if (!ctrl.signal.aborted) {
        setPrep(null);
        setStatusTone('error');
        setStatusMsg(error instanceof Error ? error.message : '加载广告账户失败');
      }
    } finally {
      if (!ctrl.signal.aborted) setLoadingPrep(false);
    }
  }, [pixelModel, preCheck.ok, preCheck.targetBmId, selectedPixels]);

  useEffect(() => {
    if (step !== 'input') return;
    if (!preCheck.ok) {
      setPrep(null);
      setStatusTone('error');
      setStatusMsg(preCheck.message || '');
      return;
    }
    void loadPreparation();
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSelectionKey, preCheck.ok, step]);

  const filteredAccounts = useMemo<PixelAssignAccount[]>(() => {
    const list = prep?.accounts ?? [];
    const q = accountQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (acc) =>
        (acc.name || '').toLowerCase().includes(q) ||
        (acc.businessId || '').toLowerCase().includes(q)
    );
  }, [prep, accountQuery]);

  const handleReverify = async () => {
    if (!pixelModel || reverifying) return;
    setReverifying(true);
    setStatusTone('neutral');
    setStatusMsg('正在重新核验所选像素…');
    try {
      const res = await pixelModel.reverifySelectedPixels();
      if (!res?.ok) {
        setStatusTone('error');
        setStatusMsg(res?.message || '重新核验失败');
      }
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '重新核验失败');
    } finally {
      setReverifying(false);
    }
  };

  const handleReview = async () => {
    if (!pixelModel || !prep?.targetBmId || chosenAccountIds.size === 0 || reviewing) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setReviewing(true);
    setStatusTone('neutral');
    setStatusMsg('正在核对分配项…');
    try {
      const rev = await pixelModel.reviewAssignment({
        targetBmId: prep.targetBmId,
        accountIds: [...chosenAccountIds],
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (!rev.ok) {
        setStatusTone('error');
        setStatusMsg(rev.message || '核对分配项失败');
        return;
      }
      setLockedSelectionKey(liveSelectionKey);
      setLockedTargetBmId(prep.targetBmId);
      setLockedReview(rev);
      setStatusTone('neutral');
      setStatusMsg(rev.message || '');
      setStep('review');
    } catch (error) {
      if (!ctrl.signal.aborted) {
        setStatusTone('error');
        setStatusMsg(error instanceof Error ? error.message : '核对分配项失败');
      }
    } finally {
      if (!ctrl.signal.aborted) setReviewing(false);
    }
  };

  const handleConfirm = () => {
    if (!pixelModel || !lockedTargetBmId || !lockedReview?.canConfirm || submitting) return;
    setSubmitting(true);
    try {
      const batchId = pixelModel.confirmAssignment({
        targetBmId: lockedTargetBmId,
        review: lockedReview,
      });
      if (batchId) {
        setLockedBatchIds([batchId]);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '提交分配队列失败');
      setSubmitting(false);
    }
  };

  if (step === 'executing') {
    return (
      <InlineExecutionPanel
        opsQueue={opsQueue}
        batchIds={lockedBatchIds}
        onOpenQueue={onOpenQueue}
        onDone={onClose}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }

  if (step === 'review' && lockedReview) {
    const rows = lockedReview.rows ?? [];
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selectionDrifted ? (
          <RecheckSelectionBanner
            onRecheck={() => {
              setStep('input');
              setLockedReview(null);
            }}
          />
        ) : null}

        <div className="flex items-center justify-between rounded-[12px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <span className="text-[var(--apple-label-secondary)]">
            {lockedReview.pixelCount ?? 0} 像素 × {lockedReview.accountCount ?? 0} 广告账户
          </span>
          <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
            待提交 {lockedReview.sendCount ?? 0} · 跳过 {lockedReview.linkedCount ?? 0}
          </span>
        </div>

        <div className="max-h-[300px] overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
          <Table aria-label="分配项写前核对" className="w-full text-[12px]">
            <TableHeader className="sticky top-0 bg-[var(--apple-bg-elevated)] [&_tr]:border-b [&_tr]:border-white/[0.08]">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  像素
                </TableHead>
                <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  广告账户
                </TableHead>
                <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  状态
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={`${row.pixelId}:${row.targetId}`}
                  className="border-b border-white/[0.05] hover:bg-white/[0.03]"
                >
                  <TableCell className="max-w-[110px] truncate px-3 py-2 text-[var(--apple-label-primary)]">
                    {row.name || row.pixelId}
                  </TableCell>
                  <TableCell className="max-w-[110px] truncate px-3 py-2 font-mono text-[11px] text-[var(--apple-label-secondary)]">
                    {row.accountName || row.targetId}
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span
                      className={
                        row.status === 'queued'
                          ? 'font-medium text-emerald-400'
                          : 'text-[var(--apple-label-secondary)]'
                      }
                    >
                      {row.status === 'queued' ? '待提交' : '已关联'}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <StatusMessage id="pixel-assign-status" message={statusMsg} tone={statusTone} />

        <div className="mt-auto flex items-center justify-end gap-2 pt-2">
          <Button
            id="pixel-assign-back"
            type="button"
            variant="secondary"
            onClick={() => {
              setStep('input');
              setStatusMsg('');
            }}
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
          >
            返回修改
          </Button>
          <Button
            id="pixel-assign-confirm"
            type="button"
            disabled={!lockedReview.canConfirm || submitting}
            onClick={handleConfirm}
            className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            确认分配
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <StatusMessage id="pixel-assign-status" message={statusMsg} tone={statusTone} />

      {!preCheck.ok ? (
        <>
          {preCheck.code === 'MULTI_BM_SELECTION' && preCheck.groups ? (
            <div className="flex flex-wrap gap-2">
              {preCheck.groups.map((group) => (
                <Button
                  key={group.sourceBmId}
                  type="button"
                  variant="secondary"
                  onClick={() => pixelModel?.selectOnlyBm(group.sourceBmId)}
                  className="h-[28px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
                >
                  仅保留 {formatBm(group.sourceBmName, group.sourceBmId)}（{group.pixels.length}）
                </Button>
              ))}
            </div>
          ) : null}

          {preCheck.code === 'INELIGIBLE_PIXELS' && preCheck.ineligible ? (
            <div className="flex flex-col gap-2.5">
              <div className="max-h-[220px] overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
                <Table aria-label="未就绪像素" className="w-full text-[12px]">
                  <TableHeader className="[&_tr]:border-b [&_tr]:border-white/[0.08]">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                        像素
                      </TableHead>
                      <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                        状态
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preCheck.ineligible.map((row) => (
                      <TableRow key={row.key} className="border-b border-white/[0.05]">
                        <TableCell className="px-3 py-2 text-[var(--apple-label-primary)]">
                          {row.name || row.pixelId}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-amber-400">
                          {row.verificationLabel || '权限待核验'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="flex justify-end">
                <Button
                  id="pixel-assign-reverify"
                  type="button"
                  disabled={reverifying}
                  onClick={() => void handleReverify()}
                  className="inline-flex h-[28px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
                >
                  {reverifying ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  <span>重新核验所选像素</span>
                </Button>
              </div>
            </div>
          ) : null}

          <div className="mt-auto flex items-center justify-end pt-2">
            <Button
              id="pixel-assign-close"
              type="button"
              variant="secondary"
              onClick={onClose}
              className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              关闭
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
            <span className="truncate font-medium text-[var(--apple-label-primary)]">
              {formatBm(prep?.targetBmName || preCheck.targetBmName, preCheck.targetBmId)}
            </span>
            <span className="shrink-0 font-mono tabular-nums text-[var(--apple-label-secondary)]">
              {selectedPixels.length} 像素 · 已选 {chosenAccountIds.size} 账户
            </span>
          </div>

          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--apple-label-secondary)]"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={accountQuery}
              onChange={(e) => setAccountQuery(e.target.value)}
              placeholder="搜索广告账户名称或 ID"
              aria-label="搜索广告账户"
              className="h-[28px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] pl-7 text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
            {loadingPrep ? (
              <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--apple-label-secondary)]">
                <Loader2 className="size-3.5 animate-spin" />
                <span>加载广告账户…</span>
              </div>
            ) : filteredAccounts.length === 0 ? (
              <div className="py-8 text-center text-[12px] text-[var(--apple-label-secondary)]">
                暂无广告账户
              </div>
            ) : (
              <Table aria-label="目标广告账户" className="w-full text-[12px]">
                <TableHeader className="sticky top-0 bg-[var(--apple-bg-elevated)] [&_tr]:border-b [&_tr]:border-white/[0.08]">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-[28px] w-9 px-3 text-center text-[11px] text-[var(--apple-label-secondary)]">
                      选
                    </TableHead>
                    <TableHead className="h-[28px] px-2 text-[11px] text-[var(--apple-label-secondary)]">
                      广告账户
                    </TableHead>
                    <TableHead className="h-[28px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                      状态
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredAccounts.map((acc) => {
                    const checked = chosenAccountIds.has(acc.businessId);
                    return (
                      <TableRow
                        key={acc.businessId}
                        className="border-b border-white/[0.05] hover:bg-white/[0.03]"
                      >
                        <TableCell className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            data-ad-account-id={acc.businessId}
                            aria-label={`选择广告账户 ${acc.name || acc.businessId}`}
                            disabled={!acc.eligible}
                            checked={checked}
                            onChange={(e) => {
                              setChosenAccountIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(acc.businessId);
                                else next.delete(acc.businessId);
                                return next;
                              });
                            }}
                            className="apple-checkbox"
                          />
                        </TableCell>
                        <TableCell className="px-2 py-2">
                          <div className="flex flex-col">
                            <span className="truncate text-[12px] font-medium text-[var(--apple-label-primary)]">
                              {acc.name || '未命名账户'}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                              {acc.businessId}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell className="px-3 py-2 text-[11.5px] text-[var(--apple-label-secondary)]">
                          {acc.reason || '—'}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>

          <div className="mt-auto flex items-center justify-end gap-2 pt-2">
            <Button
              id="pixel-assign-cancel"
              type="button"
              variant="secondary"
              onClick={onClose}
              className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              取消
            </Button>
            <Button
              id="pixel-assign-review"
              type="button"
              disabled={reviewing || chosenAccountIds.size === 0}
              onClick={() => void handleReview()}
              className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
            >
              {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
              <span>核对分配项</span>
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/* =========================================================================
 * 4. Read-only Share Query & Asset Lookup Flow
 * ========================================================================= */
function PixelQueryFlow({
  pixelModel,
}: {
  pixelModel: PixelWorkbenchModel | null;
}) {
  const businesses = usePixelBusinesses(pixelModel);

  // Section A: Cross-BM Share Evidence Query
  const [querySourceBm, setQuerySourceBm] = useState<string>(() => businesses[0]?.id ?? '');
  const [queryTargetBm, setQueryTargetBm] = useState('');
  const [queryPixelId, setQueryPixelId] = useState('');
  const [queryLoading, setQueryLoading] = useState(false);
  const [queryResult, setQueryResult] = useState<PixelShareEvidenceResult | null>(null);

  // Section B: Read-only Asset Lookup
  const [lookupBm, setLookupBm] = useState<string>(() => businesses[0]?.id ?? '');
  const [lookupKind, setLookupKind] = useState<'pixels' | 'accounts'>('pixels');
  const [lookupId, setLookupId] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupResult, setLookupResult] = useState<PixelAssetLookupResult | null>(null);

  useEffect(() => {
    if (businesses.length > 0) {
      if (!querySourceBm) setQuerySourceBm(businesses[0].id);
      if (!lookupBm) setLookupBm(businesses[0].id);
    }
  }, [businesses, querySourceBm, lookupBm]);

  const handleQuerySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pixelModel || queryLoading) return;
    setQueryLoading(true);
    try {
      const res = await pixelModel.queryShareEvidence({
        sourceBmId: querySourceBm,
        targetBmId: queryTargetBm,
        pixelId: queryPixelId,
      });
      setQueryResult(res);
    } catch (error) {
      setQueryResult({
        ok: false,
        label: '权限待核验',
        message: error instanceof Error ? error.message : '核验失败',
      });
    } finally {
      setQueryLoading(false);
    }
  };

  const handleLookupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pixelModel || lookupLoading) return;
    setLookupLoading(true);
    try {
      const res = await pixelModel.lookupAssets({
        bmId: lookupBm,
        kind: lookupKind,
        businessId: lookupId,
      });
      setLookupResult(res);
    } catch (error) {
      setLookupResult({
        items: [],
        complete: false,
        message: error instanceof Error ? error.message : '查找失败',
      });
    } finally {
      setLookupLoading(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {/* Section A: Cross-BM Share Evidence */}
      <form
        onSubmit={(e) => void handleQuerySubmit(e)}
        className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]"
      >
        <div className="text-[12.5px] font-medium text-[var(--apple-label-primary)]">
          跨 BM 分享核验
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="pixel-query-source-bm"
            className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
          >
            来源 BM
          </label>
          <select
            id="pixel-query-source-bm"
            value={querySourceBm}
            onChange={(e) => setQuerySourceBm(e.target.value)}
            className="h-[30px] w-full rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] text-[var(--apple-label-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            {businesses.map((bm) => (
              <option key={bm.id} value={bm.id} className="bg-[#1c1c1e] text-[#f5f5f7]">
                {formatBm(bm.name, bm.id)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="pixel-query-target-bm"
            className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
          >
            目标 BM ID
          </label>
          <Input
            id="pixel-query-target-bm"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={queryTargetBm}
            onChange={(e) => setQueryTargetBm(e.target.value)}
            placeholder="目标 BM 数字 ID"
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="pixel-query-pixel-id"
            className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
          >
            像素 ID
          </label>
          <Input
            id="pixel-query-pixel-id"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={queryPixelId}
            onChange={(e) => setQueryPixelId(e.target.value)}
            placeholder="像素数字 ID"
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
        </div>

        <div className="flex justify-end pt-0.5">
          <Button
            id="pixel-query-submit"
            type="submit"
            disabled={queryLoading}
            className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {queryLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
            <span>核验</span>
          </Button>
        </div>

        <div id="pixel-query-result">
          {queryResult ? (
            <div className="flex flex-col gap-1 rounded-[8px] bg-[var(--apple-bg-base)] px-3 py-2 text-[12px] ring-1 ring-white/[0.06]">
              <span className="font-medium text-[var(--apple-label-primary)]">
                {queryResult.label || '权限待核验'}
              </span>
              <span className="text-[var(--apple-label-secondary)]">
                {queryResult.reason || queryResult.message}
              </span>
              {queryResult.checkedAt ? (
                <span className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                  {formatDateTime(queryResult.checkedAt)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </form>

      {/* Section B: Read-only Asset Lookup */}
      <form
        onSubmit={(e) => void handleLookupSubmit(e)}
        className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]"
      >
        <div className="text-[12.5px] font-medium text-[var(--apple-label-primary)]">
          资产反查
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="pixel-lookup-bm"
              className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
            >
              所属 BM
            </label>
            <select
              id="pixel-lookup-bm"
              value={lookupBm}
              onChange={(e) => setLookupBm(e.target.value)}
              className="h-[30px] w-full rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2 text-[12px] text-[var(--apple-label-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              {businesses.map((bm) => (
                <option key={bm.id} value={bm.id} className="bg-[#1c1c1e] text-[#f5f5f7]">
                  {formatBm(bm.name, bm.id)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="pixel-lookup-kind"
              className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
            >
              资产类型
            </label>
            <select
              id="pixel-lookup-kind"
              value={lookupKind}
              onChange={(e) =>
                setLookupKind(e.target.value === 'accounts' ? 'accounts' : 'pixels')
              }
              className="h-[30px] w-full rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2 text-[12px] text-[var(--apple-label-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <option value="pixels" className="bg-[#1c1c1e] text-[#f5f5f7]">
                像素
              </option>
              <option value="accounts" className="bg-[#1c1c1e] text-[#f5f5f7]">
                广告账户
              </option>
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="pixel-lookup-id"
            className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]"
          >
            业务编号
          </label>
          <Input
            id="pixel-lookup-id"
            type="search"
            inputMode="numeric"
            autoComplete="off"
            value={lookupId}
            onChange={(e) => setLookupId(e.target.value)}
            placeholder="留空查看全部"
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
        </div>

        <div className="flex justify-end pt-0.5">
          <Button
            id="pixel-lookup-submit"
            type="submit"
            disabled={lookupLoading}
            className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border-0 bg-[#e5e5ea] px-3 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {lookupLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
            <span>查找</span>
          </Button>
        </div>

        <div id="pixel-lookup-result" className="flex flex-col gap-2">
          {lookupResult ? (
            <>
              {lookupResult.message ? (
                <div className="rounded-[8px] bg-[var(--apple-bg-base)] px-3 py-1.5 text-[11.5px] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]">
                  {lookupResult.message}
                </div>
              ) : null}
              {(lookupResult.items ?? []).length > 0 ? (
                <div className="max-h-[200px] overflow-auto rounded-[8px] bg-[var(--apple-bg-base)] ring-1 ring-white/[0.06]">
                  <Table aria-label="只读资产查找结果" className="w-full text-[12px]">
                    <TableHeader className="[&_tr]:border-b [&_tr]:border-white/[0.08]">
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-[28px] px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                          名称
                        </TableHead>
                        <TableHead className="h-[28px] px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                          业务编号
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {lookupResult.items.map((item, idx) => (
                        <TableRow
                          key={`${item.businessId || idx}`}
                          className="border-b border-white/[0.05]"
                        >
                          <TableCell className="max-w-[140px] truncate px-2.5 py-1.5 text-[var(--apple-label-primary)]">
                            {item.name || '未命名'}
                          </TableCell>
                          <TableCell className="px-2.5 py-1.5 font-mono text-[11px] text-[var(--apple-label-secondary)]">
                            {item.businessId || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
              {(lookupResult.pages ?? []).length > 0 ? (
                <Collapsible
                  data-slot="pagination-evidence"
                  className="rounded-[8px] bg-[var(--apple-bg-base)] px-3 py-1.5 text-[11.5px] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]"
                >
                  <CollapsibleTrigger className="w-full cursor-pointer select-none text-left font-medium text-[var(--apple-label-primary)]">
                    分页证据（共 {lookupResult.pages!.length} 页）
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 font-mono text-[11px]">
                      {lookupResult.pages!.map((p, idx) => (
                        <li key={idx}>
                          第 {idx + 1} 页 ·{' '}
                          {p.hasNextPage === true
                            ? '有下一页'
                            : p.hasNextPage === false
                              ? '明确末页'
                              : '分页未知'}
                        </li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              ) : null}
            </>
          ) : null}
        </div>
      </form>
    </div>
  );
}

/* =========================================================================
 * Main Pixel Inspector Router
 * ========================================================================= */
export function PixelInspectorFlows({
  mode,
  pixelModel,
  opsQueue,
  selectedPixels,
  initialCorrection,
  onClearCorrection,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: PixelInspectorFlowsProps) {
  if (mode === 'pixel-share') {
    return (
      <PixelShareFlow
        pixelModel={pixelModel}
        opsQueue={opsQueue}
        selectedPixels={selectedPixels}
        initialCorrection={initialCorrection}
        onClearCorrection={onClearCorrection}
        onClose={onClose}
        onOpenQueue={onOpenQueue}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }
  if (mode === 'pixel-accept') {
    return <PixelAcceptFlow pixelModel={pixelModel} />;
  }
  if (mode === 'pixel-assign') {
    return (
      <PixelAssignFlow
        pixelModel={pixelModel}
        opsQueue={opsQueue}
        selectedPixels={selectedPixels}
        onClose={onClose}
        onOpenQueue={onOpenQueue}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }
  return <PixelQueryFlow pixelModel={pixelModel} />;
}
