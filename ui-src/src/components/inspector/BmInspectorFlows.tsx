import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { InlineExecutionPanel } from '@/components/inspector/InlineExecutionPanel';
import {
  DestructiveConfirmDialog,
  type DestructiveTargetItem,
} from '@/components/modals/DestructiveConfirmDialog';
import {
  BM_ADD_AD_ACCOUNT_ACCESS_LEVELS,
  BM_ADD_AD_ACCOUNT_MAX_ITEMS,
  BM_ADD_AD_ACCOUNT_MODE_LABELS,
  BM_ADD_AD_ACCOUNT_MODES,
  BM_ADD_PAGE_MAX_ITEMS,
  BM_ADD_PAGE_MODE_LABELS,
  BM_ADD_PAGE_MODES,
  BM_CONNECT_MAX_ITEMS,
  BM_INVITE_MAX_ITEMS,
  BM_REMOVE_AD_ACCOUNT_MAX_ITEMS,
  BM_REMOVE_MEMBER_MAX_ITEMS,
  filterBmAdAccounts,
  filterBmPeopleAndInvites,
} from '@/lib/ext-bridge';
import type { BmAddAdAccountReviewResult } from '@ext/features/bm-add-ad-account.mjs';
import type {
  BmAddPageReviewResult,
  BmConnectReviewResult,
  BmInviteReviewResult,
  BmRemovableAdAccount,
  BmRemovablePerson,
  BmRemoveAdAccountsReviewResult,
  BmRemoveMembersReviewResult,
  BmWorkbenchModel,
} from '@ext/features/bm-workbench.mjs';
import type { OpsAggregator, TwoStepChallengeInfo } from '@ext/ui/ops-drawer.mjs';

export type BmFlowMode = 'bm-connect' | 'bm-invite' | 'bm-add-asset' | 'bm-remove-auth';

interface SelectedBusiness {
  id: string;
  name?: string;
}

interface BmInspectorFlowsProps {
  mode: BmFlowMode;
  bmModel: BmWorkbenchModel | null;
  opsQueue: OpsAggregator | null;
  selectedBusinesses: SelectedBusiness[];
  onClose: () => void;
  onOpenQueue: () => void;
  onOpenVerification?: (info: TwoStepChallengeInfo) => void;
  fallbackLockedBatchIds?: ReadonlySet<string>;
}

function makeSelectionKey(list: SelectedBusiness[]): string {
  return list
    .map((b) => b.id)
    .sort()
    .join(',');
}

function TargetBmListCard({
  businesses,
  singleOnly = false,
}: {
  businesses: SelectedBusiness[];
  singleOnly?: boolean;
}) {
  const invalidMulti = singleOnly && businesses.length > 1;
  return (
    <div className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
      <div className="flex h-[34px] items-center justify-between px-3.5">
        <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
          目标 BM（
          <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
            {businesses.length}
          </span>
          ）
        </span>
        {invalidMulti ? (
          <span className="text-[11.5px] font-medium text-amber-400">仅支持单选</span>
        ) : null}
      </div>
      <div className="max-h-[132px] overflow-y-auto border-t border-white/[0.07]">
        {businesses.length === 0 ? (
          <div className="flex items-center gap-2 px-3.5 py-2.5 text-[12px] text-[var(--apple-label-secondary)]">
            <Building2 className="size-3.5 text-white/30" />
            <span>未勾选 BM</span>
          </div>
        ) : (
          businesses.map((bm, idx) => (
            <div key={bm.id}>
              {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
              <div className="flex items-center justify-between gap-2 px-3.5 py-2">
                <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                  {bm.name || '未命名 BM'}
                </span>
                <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
                  {bm.id}
                </span>
              </div>
            </div>
          ))
        )}
      </div>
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

/* =========================================================================
 * 1. BM Connect Flow
 * ========================================================================= */
function BmConnectFlow({
  bmModel,
  opsQueue,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: Omit<BmInspectorFlowsProps, 'mode' | 'selectedBusinesses'>) {
  const [step, setStep] = useState<'input' | 'review' | 'executing'>('input');
  const [linksText, setLinksText] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');
  const [lockedPlan, setLockedPlan] = useState<BmConnectReviewResult | null>(null);
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);

  const handleReview = async () => {
    if (!bmModel) {
      setStatusTone('error');
      setStatusMsg('BM 工作区尚未就绪');
      return;
    }
    setReviewing(true);
    setStatusTone('neutral');
    setStatusMsg('正在核对邀请链接…');
    try {
      const plan = await bmModel.reviewBmConnect(linksText);
      if (!plan.ok) {
        setStatusTone('error');
        setStatusMsg(plan.message || '邀请链接核对失败');
        return;
      }
      setLockedPlan(plan);
      setStatusTone('neutral');
      setStatusMsg(plan.message || '');
      setStep('review');
    } catch (err) {
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '核对失败');
    } finally {
      setReviewing(false);
    }
  };

  const handleConfirm = () => {
    if (!bmModel || !lockedPlan?.canConfirm) return;
    try {
      const submitted = bmModel.confirmBmConnect(lockedPlan);
      const batchId = submitted?.batchId;
      toast.success(`已提交 ${lockedPlan.sendCount ?? 0} 条接入任务`);
      if (batchId) {
        setLockedBatchIds([batchId]);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (err) {
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '提交失败');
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
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1 rounded-[10px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <div className="flex items-center justify-between">
            <span className="font-medium text-[var(--apple-label-primary)]">核对清单</span>
            <span className="font-mono tabular-nums text-[var(--apple-label-secondary)]">
              待提交 {lockedPlan.sendCount ?? 0} · 跳过 {lockedPlan.skipCount ?? 0}
              {(lockedPlan.duplicateCount ?? 0) > 0
                ? ` · 已按 token 去重 ${lockedPlan.duplicateCount} 条`
                : ''}
            </span>
          </div>
          {lockedPlan.message ? (
            <span className="text-[11.5px] text-[var(--apple-label-secondary)]">
              {lockedPlan.message}
            </span>
          ) : null}
        </div>

        <div className="max-h-[280px] overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
          <Table aria-label="接入 BM 核对清单" className="w-full text-[12px]">
            <TableHeader className="bg-white/[0.03]">
              <TableRow className="border-white/[0.08] hover:bg-transparent">
                <TableHead className="h-8 px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  脱敏标识
                </TableHead>
                <TableHead className="h-8 px-2 text-[11px] text-[var(--apple-label-secondary)]">
                  状态
                </TableHead>
                <TableHead className="h-8 px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  说明
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(lockedPlan.rows ?? []).map((row) => (
                <TableRow
                  key={row.itemKey}
                  className="border-white/[0.06] hover:bg-white/[0.03]"
                >
                  <TableCell className="px-3 py-2 font-mono text-[11.5px] text-[var(--apple-label-primary)]">
                    {row.title}
                  </TableCell>
                  <TableCell className="px-2 py-2 whitespace-nowrap">
                    <span
                      className={`text-[11px] font-medium ${
                        row.status === 'queued'
                          ? 'text-emerald-400'
                          : 'text-[var(--apple-label-secondary)]'
                      }`}
                    >
                      {row.status === 'queued' ? '待提交' : '已跳过'}
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2 text-[11.5px] text-[var(--apple-label-secondary)]">
                    <div>{row.reason}</div>
                    {row.passthroughKeys?.length ? (
                      <div className="font-mono text-[10.5px] text-white/45">
                        透传：{row.passthroughKeys.join(', ')}
                      </div>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {(lockedPlan.invalid?.length ?? 0) > 0 ? (
          <div
            id="bm-connect-invalid-list"
            className="rounded-[10px] bg-amber-500/10 px-3 py-2 text-[11.5px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25"
          >
            <div className="font-medium">已拦截 {lockedPlan.invalid!.length} 行无效链接</div>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[var(--apple-label-secondary)]">
              {lockedPlan.invalid!.map((inv, idx) => (
                <li key={idx}>{inv.reason}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <StatusMessage id="bm-connect-status" message={statusMsg} tone={statusTone} />

        <div className="mt-auto flex items-center justify-end gap-2 pt-2">
          <Button
            id="bm-connect-back"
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
            id="bm-connect-confirm"
            type="button"
            disabled={!lockedPlan.canConfirm}
            onClick={handleConfirm}
            className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            确认接入（{lockedPlan.sendCount ?? 0}）
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-col gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        <label
          htmlFor="bm-connect-links"
          className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
        >
          邀请链接（≤ {BM_CONNECT_MAX_ITEMS}）
        </label>
        <Textarea
          id="bm-connect-links"
          rows={7}
          value={linksText}
          onChange={(e) => {
            setLinksText(e.target.value);
            if (statusMsg) setStatusMsg('');
          }}
          placeholder="每行一条 https://business.facebook.com/invitation/?token=..."
          className="min-h-[140px] w-full resize-y rounded-[8px] border-0 bg-[rgba(120,120,128,0.24)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:ring-1 focus-visible:ring-white/25"
        />
      </div>

      <StatusMessage id="bm-connect-status" message={statusMsg} tone={statusTone} />

      <div className="mt-auto flex items-center justify-end gap-2 pt-2">
        <Button
          id="bm-connect-cancel"
          type="button"
          variant="ghost"
          onClick={onClose}
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
        >
          取消
        </Button>
        <Button
          id="bm-connect-review"
          type="button"
          disabled={reviewing || !linksText.trim()}
          onClick={() => void handleReview()}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
        >
          {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
          <span>核对链接</span>
        </Button>
      </div>
    </div>
  );
}

/* =========================================================================
 * 2. BM Invite Flow
 * ========================================================================= */
function BmInviteFlow({
  bmModel,
  opsQueue,
  selectedBusinesses,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: Omit<BmInspectorFlowsProps, 'mode'>) {
  const [step, setStep] = useState<'input' | 'review' | 'executing'>('input');
  const [role, setRole] = useState<'EMPLOYEE' | 'ADMIN'>('EMPLOYEE');
  const [emailsText, setEmailsText] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');
  const [lockedPlan, setLockedPlan] = useState<BmInviteReviewResult | null>(null);
  const [lockedSelectionKey, setLockedSelectionKey] = useState('');
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const currentSelectionKey = useMemo(
    () => makeSelectionKey(selectedBusinesses),
    [selectedBusinesses]
  );

  const runReview = useCallback(
    async (businessesToUse: SelectedBusiness[]) => {
      if (!bmModel) {
        setStatusTone('error');
        setStatusMsg('BM 工作区尚未就绪');
        return;
      }
      if (!businessesToUse.length) {
        setStep('input');
        setStatusTone('error');
        setStatusMsg('请先勾选至少 1 个目标 BM');
        return;
      }
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setReviewing(true);
      setStatusTone('neutral');
      setStatusMsg('正在执行防重预检…');
      try {
        const plan = await bmModel.reviewBmInvite({
          bmIds: businessesToUse.map((b) => b.id),
          emailsText,
          role,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        if (!plan.ok) {
          setStatusTone('error');
          setStatusMsg(plan.message || '防重预检失败');
          setStep('input');
          return;
        }
        setLockedPlan(plan);
        setLockedSelectionKey(makeSelectionKey(businessesToUse));
        setStatusTone('neutral');
        setStatusMsg(plan.message || '');
        setStep('review');
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setStatusTone('error');
          setStatusMsg(err instanceof Error ? err.message : '防重预检失败');
        }
      } finally {
        setReviewing(false);
      }
    },
    [bmModel, emailsText, role]
  );

  const handleConfirm = () => {
    if (!bmModel || !lockedPlan?.canConfirm) return;
    try {
      const submitted = bmModel.confirmBmInvite(lockedPlan);
      const batchIds = (submitted?.batches ?? []).map((b) => b.batchId).filter(Boolean);
      toast.success(`已提交 ${lockedPlan.totalSendCount ?? 0} 项授权邀请`);
      if (batchIds.length) {
        setLockedBatchIds(batchIds);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (err) {
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '提交失败');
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
    const selectionChanged = currentSelectionKey !== lockedSelectionKey;
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selectionChanged ? (
          <RecheckSelectionBanner onRecheck={() => void runReview(selectedBusinesses)} />
        ) : null}

        <div className="flex items-center justify-between rounded-[10px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <span className="font-medium text-[var(--apple-label-primary)]">
            {lockedPlan.roleLabel} · {lockedPlan.splitCount ?? 0} 个 BM
          </span>
          <span className="font-mono tabular-nums text-[var(--apple-label-secondary)]">
            待发 {lockedPlan.totalSendCount ?? 0} · 跳过 {lockedPlan.totalSkipCount ?? 0}
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto">
          {(lockedPlan.groups ?? []).map((group) => (
            <div
              key={group.bmId}
              className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                <span className="truncate font-medium text-[var(--apple-label-primary)]">
                  {group.bmName ? `${group.bmName}（${group.bmId}）` : group.bmId}
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                  {group.sendCount} / 跳过 {group.skipCount}
                </span>
              </div>
              {!group.gateOk && group.gateMessage ? (
                <div className="border-t border-white/[0.06] bg-[#ff453a]/10 px-3 py-1.5 text-[11.5px] text-[#ff453a]">
                  {group.gateMessage}
                </div>
              ) : null}
              <div className="border-t border-white/[0.06]">
                <Table aria-label={`BM ${group.bmId} 邀请核对`} className="w-full text-[12px]">
                  <TableHeader className="bg-white/[0.02]">
                    <TableRow className="border-white/[0.06] hover:bg-transparent">
                      <TableHead className="h-7 px-3 text-[11px] text-[var(--apple-label-secondary)]">
                        邮箱
                      </TableHead>
                      <TableHead className="h-7 px-2 text-[11px] text-[var(--apple-label-secondary)]">
                        状态
                      </TableHead>
                      <TableHead className="h-7 px-3 text-[11px] text-[var(--apple-label-secondary)]">
                        说明
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {group.rows.map((row) => (
                      <TableRow
                        key={row.itemKey}
                        className="border-white/[0.06] hover:bg-white/[0.03]"
                      >
                        <TableCell className="px-3 py-1.5 font-mono text-[11.5px] text-[var(--apple-label-primary)]">
                          {row.email}
                        </TableCell>
                        <TableCell className="px-2 py-1.5 whitespace-nowrap">
                          <span
                            className={`text-[11px] font-medium ${
                              row.status === 'queued'
                                ? 'text-emerald-400'
                                : 'text-[var(--apple-label-secondary)]'
                            }`}
                          >
                            {row.status === 'queued' ? '待发送' : '已跳过'}
                          </span>
                        </TableCell>
                        <TableCell className="px-3 py-1.5 text-[11.5px] text-[var(--apple-label-secondary)]">
                          {row.reason}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ))}
        </div>

        {(lockedPlan.invalidEmails?.length ?? 0) > 0 ? (
          <div
            id="bm-invite-invalid-list"
            className="rounded-[10px] bg-amber-500/10 px-3 py-2 text-[11.5px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25"
          >
            <div className="font-medium">无效邮箱（{lockedPlan.invalidEmails!.length}）</div>
            <div className="mt-1 flex flex-wrap gap-1.5 font-mono text-[11px] text-[var(--apple-label-secondary)]">
              {lockedPlan.invalidEmails!.map((email) => (
                <span key={email} className="rounded bg-white/[0.06] px-1.5 py-0.5">
                  {email}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <StatusMessage id="bm-invite-status" message={statusMsg} tone={statusTone} />

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button
            id="bm-invite-back"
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
            id="bm-invite-confirm"
            type="button"
            disabled={!lockedPlan.canConfirm}
            onClick={handleConfirm}
            className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {(lockedPlan.splitCount ?? 1) > 1
              ? `确认拆分 ${lockedPlan.splitCount} 批发送`
              : '确认发送邀请'}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <TargetBmListCard businesses={selectedBusinesses} />

      <div className="flex flex-col gap-3 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
            授予角色
          </span>
          <div
            role="group"
            aria-label="成员权限角色"
            className="grid grid-cols-2 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5"
          >
            {(
              [
                { id: 'EMPLOYEE', label: '基本权限' },
                { id: 'ADMIN', label: '完全控制' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-role={opt.id}
                aria-pressed={role === opt.id}
                onClick={() => setRole(opt.id)}
                className={`h-[26px] rounded-[6px] border-0 text-[12px] font-medium transition-colors ${
                  role === opt.id
                    ? 'bg-[#636366] text-white'
                    : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="bm-invite-emails"
            className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
          >
            成员邮箱（≤ {BM_INVITE_MAX_ITEMS}）
          </label>
          <Textarea
            id="bm-invite-emails"
            rows={5}
            value={emailsText}
            onChange={(e) => {
              setEmailsText(e.target.value);
              if (statusMsg) setStatusMsg('');
            }}
            placeholder="每行或逗号分隔一个邮箱地址"
            className="min-h-[108px] w-full resize-y rounded-[8px] border-0 bg-[rgba(120,120,128,0.24)] px-3 py-2 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:ring-1 focus-visible:ring-white/25"
          />
        </div>
      </div>

      <StatusMessage id="bm-invite-status" message={statusMsg} tone={statusTone} />

      <div className="mt-auto flex items-center justify-end gap-2 pt-2">
        <Button
          id="bm-invite-cancel"
          type="button"
          variant="ghost"
          onClick={onClose}
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
        >
          取消
        </Button>
        <Button
          id="bm-invite-review"
          type="button"
          disabled={reviewing || selectedBusinesses.length < 1 || !emailsText.trim()}
          onClick={() => void runReview(selectedBusinesses)}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
        >
          {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
          <span>防重预检</span>
        </Button>
      </div>
    </div>
  );
}

/* =========================================================================
 * 3. BM Add Asset Flow (Page + Ad Account)
 * ========================================================================= */
function BmAddAssetFlow({
  bmModel,
  opsQueue,
  selectedBusinesses,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: Omit<BmInspectorFlowsProps, 'mode'>) {
  const [step, setStep] = useState<'input' | 'review' | 'executing'>('input');
  const [assetType, setAssetType] = useState<'page' | 'ad_account'>('page');
  const [pageMode, setPageMode] = useState<'claim' | 'request'>('claim');
  const [pageTargets, setPageTargets] = useState('');
  const [adMode, setAdMode] = useState<'request' | 'claim'>('request');
  const [adLevel, setAdLevel] = useState<'full' | 'advertise' | 'view'>('full');
  const [adTargets, setAdTargets] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');

  const [lockedPagePlan, setLockedPagePlan] = useState<BmAddPageReviewResult | null>(null);
  const [lockedAdPlan, setLockedAdPlan] = useState<BmAddAdAccountReviewResult | null>(null);
  const [lockedSelectionKey, setLockedSelectionKey] = useState('');
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const currentSelectionKey = useMemo(
    () => makeSelectionKey(selectedBusinesses),
    [selectedBusinesses]
  );

  const runPageReview = useCallback(
    async (businessesToUse: SelectedBusiness[]) => {
      if (!bmModel) {
        setStatusTone('error');
        setStatusMsg('BM 工作区尚未就绪');
        return;
      }
      if (businessesToUse.length !== 1) {
        setStep('input');
        setStatusTone('error');
        setStatusMsg('请勾选单个目标 BM');
        return;
      }
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setReviewing(true);
      setStatusTone('neutral');
      setStatusMsg('正在核对双 ID…');
      try {
        const plan = await bmModel.reviewBmAddPages({
          bmId: businessesToUse[0].id,
          mode: pageMode,
          rawInput: pageTargets,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        if (!plan.ok) {
          setStatusTone('error');
          setStatusMsg(plan.message || '双 ID 核对失败');
          setStep('input');
          return;
        }
        setLockedPagePlan(plan);
        setLockedAdPlan(null);
        setLockedSelectionKey(makeSelectionKey(businessesToUse));
        setStatusTone('neutral');
        setStatusMsg(plan.message || '');
        setStep('review');
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setStatusTone('error');
          setStatusMsg(err instanceof Error ? err.message : '双 ID 核对失败');
        }
      } finally {
        setReviewing(false);
      }
    },
    [bmModel, pageMode, pageTargets]
  );

  const runAdReview = useCallback(
    async (businessesToUse: SelectedBusiness[]) => {
      if (!bmModel) {
        setStatusTone('error');
        setStatusMsg('BM 工作区尚未就绪');
        return;
      }
      if (businessesToUse.length !== 1) {
        setStep('input');
        setStatusTone('error');
        setStatusMsg('请勾选单个目标 BM');
        return;
      }
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setReviewing(true);
      setStatusTone('neutral');
      setStatusMsg('正在核对广告账户…');
      try {
        const plan = await bmModel.reviewBmAddAdAccounts({
          bmId: businessesToUse[0].id,
          mode: adMode,
          accessLevel: adLevel,
          rawInput: adTargets,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return;
        if (!plan.ok) {
          setStatusTone('error');
          setStatusMsg(plan.message || '广告账户核对失败');
          setStep('input');
          return;
        }
        setLockedAdPlan(plan);
        setLockedPagePlan(null);
        setLockedSelectionKey(makeSelectionKey(businessesToUse));
        setStatusTone('neutral');
        setStatusMsg(plan.message || '');
        setStep('review');
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setStatusTone('error');
          setStatusMsg(err instanceof Error ? err.message : '广告账户核对失败');
        }
      } finally {
        setReviewing(false);
      }
    },
    [bmModel, adMode, adLevel, adTargets]
  );

  const handleConfirmPage = () => {
    if (!bmModel || !lockedPagePlan?.canConfirm) return;
    try {
      const submitted = bmModel.confirmBmAddPages(lockedPagePlan);
      const batchId = submitted?.batchId;
      toast.success(`已提交 ${lockedPagePlan.sendCount ?? 0} 项增加主页任务`);
      if (batchId) {
        setLockedBatchIds([batchId]);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (err) {
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '提交失败');
    }
  };

  const handleConfirmAd = () => {
    if (!bmModel || !lockedAdPlan?.canConfirm) return;
    try {
      const submitted = bmModel.confirmBmAddAdAccounts(lockedAdPlan);
      const batchId = submitted?.batchId;
      toast.success(`已提交 ${lockedAdPlan.sendCount ?? 0} 项增加广告账户任务`);
      if (batchId) {
        setLockedBatchIds([batchId]);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (err) {
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '提交失败');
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

  if (step === 'review' && lockedPagePlan) {
    const selectionChanged = currentSelectionKey !== lockedSelectionKey;
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selectionChanged ? (
          <RecheckSelectionBanner onRecheck={() => void runPageReview(selectedBusinesses)} />
        ) : null}

        <div className="flex items-center justify-between rounded-[10px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <span className="truncate font-medium text-[var(--apple-label-primary)]">
            {lockedPagePlan.modeLabel} · {lockedPagePlan.bmName || lockedPagePlan.bmId}
          </span>
          <span className="shrink-0 font-mono tabular-nums text-[var(--apple-label-secondary)]">
            待发 {lockedPagePlan.sendCount ?? 0} · 跳过 {lockedPagePlan.skipCount ?? 0} · 阻断{' '}
            {lockedPagePlan.blockCount ?? 0}
          </span>
        </div>

        <div className="max-h-[300px] overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
          <Table aria-label="增加主页双 ID 核对清单" className="w-full text-[12px]">
            <TableHeader className="bg-white/[0.03]">
              <TableRow className="border-white/[0.08] hover:bg-transparent">
                <TableHead className="h-8 px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                  主页 / 双 ID
                </TableHead>
                <TableHead className="h-8 px-2 text-[11px] text-[var(--apple-label-secondary)]">
                  状态
                </TableHead>
                <TableHead className="h-8 px-2.5 text-[11px] text-[var(--apple-label-secondary)]">
                  说明
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(lockedPagePlan.rows ?? []).map((row) => (
                <TableRow
                  key={row.itemKey}
                  className="border-white/[0.06] hover:bg-white/[0.03]"
                >
                  <TableCell className="px-2.5 py-2">
                    <div className="font-medium text-[var(--apple-label-primary)]">
                      {row.pageName || '未解析名称'}
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                      P:{row.profileId || '—'} / I:{row.pageInternalId || '—'}
                    </div>
                  </TableCell>
                  <TableCell className="px-2 py-2 whitespace-nowrap">
                    <span
                      className={`text-[11px] font-medium ${
                        row.status === 'queued'
                          ? 'text-emerald-400'
                          : row.status === 'blocked'
                            ? 'text-[#ff453a]'
                            : 'text-[var(--apple-label-secondary)]'
                      }`}
                    >
                      {row.status === 'queued'
                        ? '待提交'
                        : row.status === 'blocked'
                          ? '已阻断'
                          : '已跳过'}
                    </span>
                  </TableCell>
                  <TableCell className="px-2.5 py-2 text-[11.5px] text-[var(--apple-label-secondary)]">
                    {row.reason}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <StatusMessage id="bm-add-page-status" message={statusMsg} tone={statusTone} />

        <div className="mt-auto flex items-center justify-end gap-2 pt-2">
          <Button
            id="bm-add-page-back"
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
            id="bm-add-page-confirm"
            type="button"
            disabled={!lockedPagePlan.canConfirm}
            onClick={handleConfirmPage}
            className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            确认提交（{lockedPagePlan.sendCount ?? 0}）
          </Button>
        </div>
      </div>
    );
  }

  if (step === 'review' && lockedAdPlan) {
    const selectionChanged = currentSelectionKey !== lockedSelectionKey;
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selectionChanged ? (
          <RecheckSelectionBanner onRecheck={() => void runAdReview(selectedBusinesses)} />
        ) : null}

        <div className="flex items-center justify-between rounded-[10px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <span className="truncate font-medium text-[var(--apple-label-primary)]">
            {lockedAdPlan.modeLabel}
            {lockedAdPlan.accessLevelLabel ? `（${lockedAdPlan.accessLevelLabel}）` : ''}
          </span>
          <span className="shrink-0 font-mono tabular-nums text-[var(--apple-label-secondary)]">
            待发 {lockedAdPlan.sendCount ?? 0} · 跳过 {lockedAdPlan.skippedCount ?? 0}
          </span>
        </div>

        <div className="max-h-[300px] overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
          <Table aria-label="增加广告账户核对清单" className="w-full text-[12px]">
            <TableHeader className="bg-white/[0.03]">
              <TableRow className="border-white/[0.08] hover:bg-transparent">
                <TableHead className="h-8 px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  账户 ID
                </TableHead>
                <TableHead className="h-8 px-2 text-[11px] text-[var(--apple-label-secondary)]">
                  状态
                </TableHead>
                <TableHead className="h-8 px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  说明
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(lockedAdPlan.rows ?? []).map((row) => (
                <TableRow
                  key={row.itemKey}
                  className="border-white/[0.06] hover:bg-white/[0.03]"
                >
                  <TableCell className="px-3 py-2 font-mono text-[11.5px] text-[var(--apple-label-primary)]">
                    act_{row.adAccountId}
                  </TableCell>
                  <TableCell className="px-2 py-2 whitespace-nowrap">
                    <span
                      className={`text-[11px] font-medium ${
                        row.status === 'ready'
                          ? 'text-emerald-400'
                          : 'text-[var(--apple-label-secondary)]'
                      }`}
                    >
                      {row.status === 'ready' ? '待提交' : '已跳过'}
                    </span>
                  </TableCell>
                  <TableCell className="px-3 py-2 text-[11.5px] text-[var(--apple-label-secondary)]">
                    {row.reason}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <StatusMessage id="bm-add-ad-account-status" message={statusMsg} tone={statusTone} />

        <div className="mt-auto flex items-center justify-end gap-2 pt-2">
          <Button
            id="bm-add-ad-account-back"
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
            id="bm-add-ad-account-confirm"
            type="button"
            disabled={!lockedAdPlan.canConfirm}
            onClick={handleConfirmAd}
            className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            确认提交（{lockedAdPlan.sendCount ?? 0}）
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <TargetBmListCard businesses={selectedBusinesses} singleOnly />

      <div className="flex flex-col gap-3 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        {/* Asset type switcher */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
            资产类型
          </span>
          <div
            role="group"
            aria-label="资产类型"
            className="grid grid-cols-2 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5"
          >
            <button
              id="bm-add-asset-type-page"
              type="button"
              aria-pressed={assetType === 'page'}
              onClick={() => {
                setAssetType('page');
                setStatusMsg('');
              }}
              className={`h-[26px] rounded-[6px] border-0 text-[12px] font-medium transition-colors ${
                assetType === 'page'
                  ? 'bg-[#636366] text-white'
                  : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
              }`}
            >
              主页
            </button>
            <button
              id="bm-add-asset-type-ad-account"
              type="button"
              aria-pressed={assetType === 'ad_account'}
              onClick={() => {
                setAssetType('ad_account');
                setStatusMsg('');
              }}
              className={`h-[26px] rounded-[6px] border-0 text-[12px] font-medium transition-colors ${
                assetType === 'ad_account'
                  ? 'bg-[#636366] text-white'
                  : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
              }`}
            >
              广告账户
            </button>
          </div>
        </div>

        {assetType === 'page' ? (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                操作方式
              </span>
              <div
                role="group"
                aria-label="增加主页方式"
                className="grid grid-cols-2 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5"
              >
                {BM_ADD_PAGE_MODES.map((m) => (
                  <button
                    key={m}
                    id={m === 'claim' ? 'bm-add-page-mode-claim' : 'bm-add-page-mode-request'}
                    type="button"
                    data-mode={m}
                    aria-pressed={pageMode === m}
                    onClick={() => setPageMode(m)}
                    className={`h-[26px] rounded-[6px] border-0 text-[12px] font-medium transition-colors ${
                      pageMode === m
                        ? 'bg-[#636366] text-white'
                        : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
                    }`}
                  >
                    {BM_ADD_PAGE_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="bm-add-page-targets"
                className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
              >
                主页 ID 或链接（≤ {BM_ADD_PAGE_MAX_ITEMS}）
              </label>
              <Textarea
                id="bm-add-page-targets"
                rows={5}
                value={pageTargets}
                onChange={(e) => {
                  setPageTargets(e.target.value);
                  if (statusMsg) setStatusMsg('');
                }}
                placeholder="纯数字主页 ID 或 https://www.facebook.com/profile.php?id=..."
                className="min-h-[108px] w-full resize-y rounded-[8px] border-0 bg-[rgba(120,120,128,0.24)] px-3 py-2 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:ring-1 focus-visible:ring-white/25"
              />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                操作方式
              </span>
              <div
                role="group"
                aria-label="增加广告账户方式"
                className="grid grid-cols-2 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5"
              >
                {BM_ADD_AD_ACCOUNT_MODES.map((m) => (
                  <button
                    key={m}
                    id={`bm-add-ad-account-mode-${m}`}
                    type="button"
                    aria-pressed={adMode === m}
                    onClick={() => setAdMode(m)}
                    className={`h-[26px] rounded-[6px] border-0 text-[12px] font-medium transition-colors ${
                      adMode === m
                        ? 'bg-[#636366] text-white'
                        : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
                    }`}
                  >
                    {BM_ADD_AD_ACCOUNT_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            </div>

            {adMode === 'request' ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                  权限级别
                </span>
                <div
                  role="group"
                  aria-label="广告账户权限级别"
                  className="grid grid-cols-3 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5"
                >
                  {BM_ADD_AD_ACCOUNT_ACCESS_LEVELS.map((lvl) => (
                    <button
                      key={lvl.id}
                      id={`bm-add-ad-account-level-${lvl.id}`}
                      type="button"
                      aria-pressed={adLevel === lvl.id}
                      onClick={() => setAdLevel(lvl.id)}
                      className={`h-[26px] rounded-[6px] border-0 text-[12px] font-medium transition-colors ${
                        adLevel === lvl.id
                          ? 'bg-[#636366] text-white'
                          : 'bg-transparent text-[var(--apple-label-secondary)] hover:text-[var(--apple-label-primary)]'
                      }`}
                    >
                      {lvl.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="bm-add-ad-account-targets"
                className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
              >
                广告账户 ID（≤ {BM_ADD_AD_ACCOUNT_MAX_ITEMS}）
              </label>
              <Textarea
                id="bm-add-ad-account-targets"
                rows={5}
                value={adTargets}
                onChange={(e) => {
                  setAdTargets(e.target.value);
                  if (statusMsg) setStatusMsg('');
                }}
                placeholder="纯数字或 act_ 前缀，每行或逗号分隔"
                className="min-h-[108px] w-full resize-y rounded-[8px] border-0 bg-[rgba(120,120,128,0.24)] px-3 py-2 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:ring-1 focus-visible:ring-white/25"
              />
            </div>
          </>
        )}
      </div>

      <StatusMessage
        id={assetType === 'page' ? 'bm-add-page-status' : 'bm-add-ad-account-status'}
        message={statusMsg}
        tone={statusTone}
      />

      <div className="mt-auto flex items-center justify-end gap-2 pt-2">
        <Button
          id={assetType === 'page' ? 'bm-add-page-cancel' : 'bm-add-ad-account-cancel'}
          type="button"
          variant="ghost"
          onClick={onClose}
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
        >
          取消
        </Button>
        {assetType === 'page' ? (
          <Button
            id="bm-add-page-review"
            type="button"
            disabled={reviewing || selectedBusinesses.length !== 1 || !pageTargets.trim()}
            onClick={() => void runPageReview(selectedBusinesses)}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
            <span>核对双 ID</span>
          </Button>
        ) : (
          <Button
            id="bm-add-ad-account-review"
            type="button"
            disabled={reviewing || selectedBusinesses.length !== 1 || !adTargets.trim()}
            onClick={() => void runAdReview(selectedBusinesses)}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
            <span>核对广告账户</span>
          </Button>
        )}
      </div>
    </div>
  );
}

/* =========================================================================
 * 4. BM Remove Auth Flow
 * ========================================================================= */
function isPersonSelectable(row: BmRemovablePerson): boolean {
  return Boolean(row.removable) && row.hasAdminRemovalUnderIntegrityReview !== true;
}

function BmRemoveAuthFlow({
  bmModel,
  opsQueue,
  selectedBusinesses,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: Omit<BmInspectorFlowsProps, 'mode'>) {
  const [step, setStep] = useState<'select' | 'executing'>('select');
  const [activeTab, setActiveTab] = useState<'member' | 'adAccount'>('member');
  const [searchText, setSearchText] = useState('');

  const [memberItems, setMemberItems] = useState<ReadonlyArray<BmRemovablePerson>>([]);
  const [memberLoadedBmId, setMemberLoadedBmId] = useState('');
  const [memberLoading, setMemberLoading] = useState(false);
  const [memberWarning, setMemberWarning] = useState('');
  const [memberSelected, setMemberSelected] = useState<Set<string>>(() => new Set());

  const [adItems, setAdItems] = useState<ReadonlyArray<BmRemovableAdAccount>>([]);
  const [adLoadedBmId, setAdLoadedBmId] = useState('');
  const [adLoading, setAdLoading] = useState(false);
  const [adWarning, setAdWarning] = useState('');
  const [adSelected, setAdSelected] = useState<Set<string>>(() => new Set());

  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');
  const [reviewing, setReviewing] = useState(false);

  const [pendingPlan, setPendingPlan] = useState<
    BmRemoveMembersReviewResult | BmRemoveAdAccountsReviewResult | null
  >(null);
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const targetBm = selectedBusinesses.length === 1 ? selectedBusinesses[0] : null;
  const targetBmId = targetBm?.id ?? '';

  const loadTab = useCallback(
    async (tab: 'member' | 'adAccount', bmId: string, force = false) => {
      if (!bmModel || !bmId) return;
      if (tab === 'member' && !force && memberLoadedBmId === bmId) return;
      if (tab === 'adAccount' && !force && adLoadedBmId === bmId) return;

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setStatusMsg('');
      setStatusTone('neutral');

      if (tab === 'member') {
        setMemberLoading(true);
      } else {
        setAdLoading(true);
      }

      try {
        if (tab === 'member') {
          const res = await bmModel.loadBmPeopleAndInvites(bmId, { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          if (!res.ok) {
            setStatusTone('error');
            setStatusMsg(res.message || '读取成员列表失败');
            return;
          }
          const items = res.items ?? [];
          setMemberItems(items);
          setMemberLoadedBmId(bmId);
          setMemberWarning(res.complete ? '' : res.warning || '分页未完整');
          const valid = new Set(items.filter(isPersonSelectable).map((it) => it.selectionKey));
          setMemberSelected((prev) => new Set([...prev].filter((k) => valid.has(k))));
        } else {
          const res = await bmModel.loadBmAdAccounts(bmId, { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          if (!res.ok) {
            setStatusTone('error');
            setStatusMsg(res.message || '读取广告账户列表失败');
            return;
          }
          const items = res.items ?? [];
          setAdItems(items);
          setAdLoadedBmId(bmId);
          setAdWarning(res.complete ? '' : res.warning || '分页未完整');
          const valid = new Set(items.filter((it) => it.removable).map((it) => it.selectionKey));
          setAdSelected((prev) => new Set([...prev].filter((k) => valid.has(k))));
        }
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setStatusTone('error');
          setStatusMsg(err instanceof Error ? err.message : '读取列表失败');
        }
      } finally {
        if (tab === 'member') setMemberLoading(false);
        else setAdLoading(false);
      }
    },
    [adLoadedBmId, bmModel, memberLoadedBmId]
  );

  useEffect(() => {
    if (step !== 'select' || !targetBmId) return;
    void loadTab(activeTab, targetBmId, false);
  }, [activeTab, loadTab, step, targetBmId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const filteredMembers = useMemo(
    () => filterBmPeopleAndInvites(memberItems, searchText),
    [memberItems, searchText]
  );
  const filteredAds = useMemo(
    () => filterBmAdAccounts(adItems, searchText),
    [adItems, searchText]
  );

  const selectedMemberRows = useMemo(
    () => memberItems.filter((it) => isPersonSelectable(it) && memberSelected.has(it.selectionKey)),
    [memberItems, memberSelected]
  );
  const selectedAdRows = useMemo(
    () => adItems.filter((it) => it.removable && adSelected.has(it.selectionKey)),
    [adItems, adSelected]
  );

  const activeLoading = activeTab === 'member' ? memberLoading : adLoading;
  const activeWarning = activeTab === 'member' ? memberWarning : adWarning;
  const maxLimit =
    activeTab === 'member' ? BM_REMOVE_MEMBER_MAX_ITEMS : BM_REMOVE_AD_ACCOUNT_MAX_ITEMS;
  const selectedCount =
    activeTab === 'member' ? selectedMemberRows.length : selectedAdRows.length;

  const handleNext = async () => {
    if (!bmModel || !targetBmId || selectedCount === 0 || selectedCount > maxLimit) return;
    setReviewing(true);
    setStatusTone('neutral');
    setStatusMsg('正在核对移除清单…');
    try {
      const plan =
        activeTab === 'member'
          ? await bmModel.reviewBmRemoveMembers({
              bmId: targetBmId,
              items: selectedMemberRows,
            })
          : await bmModel.reviewBmRemoveAdAccounts({
              bmId: targetBmId,
              items: selectedAdRows,
            });
      if (!plan.ok) {
        setStatusTone('error');
        setStatusMsg(plan.message || '核对移除清单失败');
        return;
      }
      if (!plan.canConfirm) {
        setStatusTone('error');
        setStatusMsg(plan.message || '当前没有可移除项');
        return;
      }
      setStatusMsg('');
      setPendingPlan(plan);
    } catch (err) {
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '核对移除清单失败');
    } finally {
      setReviewing(false);
    }
  };

  const handleConfirmRemove = () => {
    if (!bmModel || !pendingPlan?.canConfirm) return;
    try {
      const submitted =
        pendingPlan.kind === 'bm_remove_member'
          ? bmModel.confirmBmRemoveMembers(pendingPlan)
          : pendingPlan.kind === 'bm_remove_ad_account'
            ? bmModel.confirmBmRemoveAdAccounts(pendingPlan)
            : null;
      const batchId = submitted?.batchId;
      setPendingPlan(null);
      toast.success(`已提交 ${pendingPlan.sendCount ?? 0} 项移除任务`);
      if (batchId) {
        setLockedBatchIds([batchId]);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (err) {
      setPendingPlan(null);
      setStatusTone('error');
      setStatusMsg(err instanceof Error ? err.message : '提交移除失败');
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

  const confirmTargets: DestructiveTargetItem[] = (pendingPlan?.rows ?? [])
    .filter((r) => r.status === 'queued')
    .map((row) =>
      pendingPlan?.kind === 'bm_remove_member'
        ? {
            key: row.itemKey,
            name:
              ('name' in row && row.name) ||
              ('email' in row && row.email) ||
              ('targetId' in row ? row.targetId : row.itemKey),
            id: 'targetId' in row ? row.targetId : undefined,
          }
        : {
            key: row.itemKey,
            name: ('name' in row && row.name) || '未命名广告账户',
            id: 'adAccountId' in row ? `act_${row.adAccountId}` : undefined,
          }
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <TargetBmListCard businesses={selectedBusinesses} singleOnly />

      <Tabs
        value={activeTab}
        onValueChange={(val) => {
          setActiveTab(val as 'member' | 'adAccount');
          setSearchText('');
        }}
      >
        <TabsList className="grid h-[30px] w-full grid-cols-2 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5">
          <TabsTrigger
            id="bm-remove-tab-member"
            value="member"
            data-tab="member"
            className="h-[26px] rounded-[6px] border-0 text-[12px] font-medium text-[var(--apple-label-secondary)] data-[state=active]:bg-[#636366] data-[state=active]:text-white"
          >
            成员 / 邀请
          </TabsTrigger>
          <TabsTrigger
            id="bm-remove-tab-ad-account"
            value="adAccount"
            data-tab="adAccount"
            className="h-[26px] rounded-[6px] border-0 text-[12px] font-medium text-[var(--apple-label-secondary)] data-[state=active]:bg-[#636366] data-[state=active]:text-white"
          >
            共享广告账户
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--apple-label-secondary)]"
            aria-hidden="true"
          />
          <input
            id="bm-remove-search"
            type="search"
            autoComplete="off"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={
              activeTab === 'member' ? '搜索名称、邮箱或 ID' : '搜索广告账户名称或 ID'
            }
            className="h-[28px] w-full rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] pr-2.5 pl-7 text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus:outline-none focus:ring-1 focus:ring-white/25"
          />
        </div>
        <Button
          id="bm-remove-refresh"
          type="button"
          variant="secondary"
          disabled={activeLoading || !targetBmId}
          onClick={() => void loadTab(activeTab, targetBmId, true)}
          className="inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)] disabled:opacity-45"
        >
          <RefreshCw className={`size-3 ${activeLoading ? 'animate-spin' : ''}`} />
          <span>刷新</span>
        </Button>
      </div>

      {activeWarning ? (
        <div
          id="bm-remove-incomplete-warning"
          role="alert"
          className="rounded-[9px] bg-amber-500/10 px-3 py-1.5 text-[11.5px] text-amber-300 ring-1 ring-amber-400/25"
        >
          {activeWarning}
        </div>
      ) : null}

      {/* List container */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
        {!targetBmId ? (
          <div className="flex items-center justify-center px-4 py-8 text-[12px] text-[var(--apple-label-secondary)]">
            请勾选单个 BM
          </div>
        ) : activeLoading ? (
          <div className="flex items-center justify-center gap-2 px-4 py-8 text-[12px] text-[var(--apple-label-secondary)]">
            <Loader2 className="size-3.5 animate-spin" />
            <span>加载中…</span>
          </div>
        ) : activeTab === 'member' ? (
          filteredMembers.length === 0 ? (
            <div className="flex items-center justify-center px-4 py-8 text-[12px] text-[var(--apple-label-secondary)]">
              暂无匹配记录
            </div>
          ) : (
            filteredMembers.map((row, idx) => {
              const selectable = isPersonSelectable(row);
              const checked = selectable && memberSelected.has(row.selectionKey);
              const badge = row.isCurrentAccount
                ? '当前账号'
                : row.hasAdminRemovalUnderIntegrityReview
                  ? '审批移除中'
                  : row.isLastMv4bKeyAdmin
                    ? '最后关键管理员'
                    : row.kind === 'invite'
                      ? '待处理邀请'
                      : !row.removable
                        ? '不可移除'
                        : row.role === 'ADMIN'
                          ? '管理员'
                          : '成员';

              return (
                <div key={row.selectionKey}>
                  {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                  <label
                    className={`flex items-start gap-2.5 px-3.5 py-2.5 ${
                      selectable ? 'cursor-pointer hover:bg-white/[0.03]' : 'opacity-65'
                    }`}
                  >
                    <input
                      type="checkbox"
                      data-remove-key={row.selectionKey}
                      aria-label={`选择 ${row.name || row.email || row.targetId}`}
                      disabled={!selectable}
                      checked={checked}
                      onChange={(e) => {
                        if (!selectable) return;
                        setMemberSelected((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(row.selectionKey);
                          else next.delete(row.selectionKey);
                          return next;
                        });
                      }}
                      className="apple-checkbox mt-0.5"
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                          {row.name || row.email || '未命名成员'}
                        </span>
                        <span
                          className={`shrink-0 text-[11px] font-medium ${
                            row.isCurrentAccount || row.isLastMv4bKeyAdmin || !selectable
                              ? 'text-amber-400'
                              : 'text-[var(--apple-label-secondary)]'
                          }`}
                        >
                          {badge}
                        </span>
                      </div>
                      <div className="truncate font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                        {row.name && row.email ? `${row.email} · ` : ''}
                        {row.targetId || row.id}
                      </div>
                    </div>
                  </label>
                </div>
              );
            })
          )
        ) : filteredAds.length === 0 ? (
          <div className="flex items-center justify-center px-4 py-8 text-[12px] text-[var(--apple-label-secondary)]">
            暂无匹配广告账户
          </div>
        ) : (
          filteredAds.map((row, idx) => {
            const selectable = row.removable;
            const checked = selectable && adSelected.has(row.selectionKey);
            return (
              <div key={row.selectionKey}>
                {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                <label
                  className={`flex items-start gap-2.5 px-3.5 py-2.5 ${
                    selectable ? 'cursor-pointer hover:bg-white/[0.03]' : 'opacity-65'
                  }`}
                >
                  <input
                    type="checkbox"
                    data-remove-key={row.selectionKey}
                    aria-label={`选择广告账户 ${row.adAccountId}`}
                    disabled={!selectable}
                    checked={checked}
                    onChange={(e) => {
                      if (!selectable) return;
                      setAdSelected((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(row.selectionKey);
                        else next.delete(row.selectionKey);
                        return next;
                      });
                    }}
                    className="apple-checkbox mt-0.5"
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                        {row.name || '未命名广告账户'}
                      </span>
                      <span
                        className={`shrink-0 text-[11px] font-medium ${
                          row.ownership === 'owned'
                            ? 'text-amber-400'
                            : row.ownership === 'client'
                              ? 'text-emerald-400'
                              : 'text-[#ff453a]'
                        }`}
                      >
                        {row.ownership === 'owned'
                          ? '自有 · 不可移出'
                          : row.ownership === 'client'
                            ? '共享'
                            : '归属未知'}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                      act_{row.adAccountId}
                    </div>
                  </div>
                </label>
              </div>
            );
          })
        )}
      </div>

      <StatusMessage
        id="bm-remove-status"
        message={
          statusMsg ||
          (selectedCount > maxLimit
            ? `超出单批上限（${selectedCount} / ${maxLimit}）`
            : '')
        }
        tone={selectedCount > maxLimit ? 'error' : statusTone}
      />

      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
          已选 {selectedCount} / {maxLimit}
        </span>
        <Button
          id="bm-remove-next"
          type="button"
          disabled={
            activeLoading ||
            reviewing ||
            !targetBmId ||
            selectedCount === 0 ||
            selectedCount > maxLimit
          }
          onClick={() => void handleNext()}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#c62828] px-3.5 text-[12px] font-medium text-white hover:bg-[#b71c1c] disabled:opacity-45"
        >
          {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
          <span>移除所选（{selectedCount}）</span>
        </Button>
      </div>

      <DestructiveConfirmDialog
        open={pendingPlan !== null}
        onOpenChange={(open) => {
          if (!open) setPendingPlan(null);
        }}
        title={
          pendingPlan?.kind === 'bm_remove_member'
            ? `确认移除 ${confirmTargets.length} 项成员 / 邀请`
            : `确认移出 ${confirmTargets.length} 个共享广告账户`
        }
        confirmLabel="移除"
        targets={confirmTargets}
        summaryId="bm-remove-confirm-summary"
        cancelId="bm-remove-cancel"
        confirmId="bm-remove-confirm-submit"
        confirmDisabled={!pendingPlan?.canConfirm}
        onConfirm={handleConfirmRemove}
      />
    </div>
  );
}

/* =========================================================================
 * Root dispatcher
 * ========================================================================= */
export function BmInspectorFlows({
  mode,
  bmModel,
  opsQueue,
  selectedBusinesses,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: BmInspectorFlowsProps) {
  if (mode === 'bm-connect') {
    return (
      <BmConnectFlow
        bmModel={bmModel}
        opsQueue={opsQueue}
        onClose={onClose}
        onOpenQueue={onOpenQueue}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }
  if (mode === 'bm-invite') {
    return (
      <BmInviteFlow
        bmModel={bmModel}
        opsQueue={opsQueue}
        selectedBusinesses={selectedBusinesses}
        onClose={onClose}
        onOpenQueue={onOpenQueue}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }
  if (mode === 'bm-add-asset') {
    return (
      <BmAddAssetFlow
        bmModel={bmModel}
        opsQueue={opsQueue}
        selectedBusinesses={selectedBusinesses}
        onClose={onClose}
        onOpenQueue={onOpenQueue}
        onOpenVerification={onOpenVerification}
        fallbackLockedBatchIds={fallbackLockedBatchIds}
      />
    );
  }
  return (
    <BmRemoveAuthFlow
      bmModel={bmModel}
      opsQueue={opsQueue}
      selectedBusinesses={selectedBusinesses}
      onClose={onClose}
      onOpenQueue={onOpenQueue}
      onOpenVerification={onOpenVerification}
      fallbackLockedBatchIds={fallbackLockedBatchIds}
    />
  );
}
