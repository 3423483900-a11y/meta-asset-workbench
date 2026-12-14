import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Flag,
  Loader2,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { InlineExecutionPanel } from '@/components/inspector/InlineExecutionPanel';
import {
  DestructiveConfirmDialog,
  type DestructiveTargetItem,
} from '@/components/modals/DestructiveConfirmDialog';
import {
  PAGE_AUTH_MAX_ITEMS,
  PAGE_AUTH_MAX_TARGETS,
  copyTextToClipboard,
  parsePageAuthTargets,
} from '@/lib/ext-bridge';
import type {
  PageAdminRoster,
  PageBulkAuthReviewResult,
  PageRosterAdmin,
  PageRosterBusiness,
  PageRosterPendingInvite,
  PageRow,
  PageWorkbenchModel,
} from '@ext/features/page-workbench.mjs';
import type { OpsAggregator, TwoStepChallengeInfo } from '@ext/ui/ops-drawer.mjs';

interface PageInspectorFlowsProps {
  pageModel: PageWorkbenchModel | null;
  opsQueue: OpsAggregator | null;
  selectedPages: PageRow[];
  onClose: () => void;
  onOpenQueue: () => void;
  onOpenVerification?: (info: TwoStepChallengeInfo) => void;
  fallbackLockedBatchIds?: ReadonlySet<string>;
}

function makePagesSelectionKey(pages: ReadonlyArray<PageRow>): string {
  return pages
    .map((p) => p.pageInternalId)
    .sort()
    .join(',');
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

function TargetPagesCard({ pages }: { pages: ReadonlyArray<PageRow> }) {
  return (
    <div className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
      <div className="flex h-[34px] items-center justify-between px-3.5">
        <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
          目标主页（
          <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
            {pages.length}
          </span>
          ）
        </span>
      </div>
      <div className="max-h-[132px] overflow-y-auto border-t border-white/[0.07]">
        {pages.length === 0 ? (
          <div className="flex items-center gap-2 px-3.5 py-2.5 text-[12px] text-[var(--apple-label-secondary)]">
            <Flag className="size-3.5 text-white/30" />
            <span>未勾选主页</span>
          </div>
        ) : (
          pages.map((pg, idx) => (
            <div key={pg.pageInternalId}>
              {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
              <div className="flex items-center justify-between gap-2 px-3.5 py-2">
                <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                  {pg.name || '未命名主页'}
                </span>
                <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
                  {pg.profileId || pg.pageInternalId}
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* =========================================================================
 * Tab 1: Page Bulk Auth Flow
 * ========================================================================= */
function PageBulkAuthTab({
  pageModel,
  opsQueue,
  selectedPages,
  onClose,
  onOpenQueue,
  onOpenVerification,
  fallbackLockedBatchIds,
}: PageInspectorFlowsProps) {
  const [step, setStep] = useState<'input' | 'review' | 'executing'>('input');
  const [targetsText, setTargetsText] = useState('');
  const [password, setPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(false);
  const [hasRememberedPassword, setHasRememberedPassword] = useState(false);
  const [clearingRemembered, setClearingRemembered] = useState(false);

  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');

  const [lockedPages, setLockedPages] = useState<PageRow[]>([]);
  const [lockedSelectionKey, setLockedSelectionKey] = useState('');
  const [lockedPlan, setLockedPlan] = useState<PageBulkAuthReviewResult | null>(null);
  const [lockedBatchIds, setLockedBatchIds] = useState<string[]>([]);

  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const liveSelectionKey = useMemo(() => makePagesSelectionKey(selectedPages), [selectedPages]);
  const selectionDrifted = step === 'review' && liveSelectionKey !== lockedSelectionKey;

  const clearPasswordValue = useCallback(() => {
    setPassword('');
    if (passwordInputRef.current) {
      passwordInputRef.current.value = '';
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (!pageModel?.loadRememberedPassword) return;
    void pageModel
      .loadRememberedPassword()
      .then((res) => {
        if (!active) return;
        const resData = (res as { data?: { hasPassword?: boolean; password?: string }; password?: string } | null);
        const rememberedPwd =
          typeof resData?.data?.password === 'string' && resData.data.password.length > 0
            ? resData.data.password
            : typeof resData?.password === 'string' && resData.password.length > 0
              ? resData.password
              : '';
        if (res?.ok && rememberedPwd.length > 0) {
          setHasRememberedPassword(true);
          setRememberPassword(true);
          setPassword(rememberedPwd);
        } else {
          setHasRememberedPassword(false);
        }
      })
      .catch(() => {
        if (active) setHasRememberedPassword(false);
      });

    return () => {
      active = false;
      abortRef.current?.abort();
      if (passwordInputRef.current) {
        passwordInputRef.current.value = '';
      }
    };
  }, [pageModel]);

  const parsedTargets = useMemo(() => parsePageAuthTargets(targetsText), [targetsText]);
  const targetCount = parsedTargets.ok ? parsedTargets.targets.length : 0;
  const totalTasks = selectedPages.length * targetCount;

  const handleClearRemembered = async () => {
    if (!pageModel?.clearRememberedPassword) return;
    setClearingRemembered(true);
    try {
      const res = await pageModel.clearRememberedPassword();
      setHasRememberedPassword(false);
      setRememberPassword(false);
      clearPasswordValue();
      if (res?.ok) {
        setStatusTone('neutral');
        setStatusMsg('已清除已记住密码');
      } else {
        setStatusTone('error');
        setStatusMsg(res?.message || '清除失败');
      }
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '清除失败');
    } finally {
      setClearingRemembered(false);
    }
  };

  const runReview = async (pagesSnapshot: PageRow[], snapKey: string) => {
    if (!pageModel) {
      setStatusTone('error');
      setStatusMsg('主页工作区尚未就绪');
      return;
    }
    if (!pagesSnapshot.length) {
      setStatusTone('error');
      setStatusMsg('请先勾选至少 1 颗主页');
      return;
    }
    if (!parsedTargets.ok) {
      setStatusTone('error');
      setStatusMsg(parsedTargets.message);
      return;
    }
    if (pagesSnapshot.length * parsedTargets.targets.length > PAGE_AUTH_MAX_ITEMS) {
      setStatusTone('error');
      setStatusMsg(
        `任务总数超过上限 ${PAGE_AUTH_MAX_ITEMS} 项（当前 ${pagesSnapshot.length * parsedTargets.targets.length} 项）`
      );
      return;
    }
    if (!password) {
      setStatusTone('error');
      setStatusMsg('请输入当前 FB 登录密码');
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setReviewing(true);
    setStatusTone('neutral');
    setStatusMsg('正在核对授权清单…');
    try {
      const plan = await pageModel.reviewPageBulkAuth({
        pageIds: pagesSnapshot.map((p) => p.pageInternalId),
        targetsText,
        password,
        rememberPassword,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (!plan.ok) {
        setStatusTone('error');
        setStatusMsg(plan.message || '核对失败');
        return;
      }
      setLockedPages(pagesSnapshot);
      setLockedSelectionKey(snapKey);
      setLockedPlan(plan);
      setStatusTone('neutral');
      setStatusMsg(plan.message || '');
      setStep('review');
    } catch (error) {
      if (!ctrl.signal.aborted) {
        setStatusTone('error');
        setStatusMsg(error instanceof Error ? error.message : '核对失败');
      }
    } finally {
      setReviewing(false);
    }
  };

  const handleConfirm = async () => {
    if (!pageModel || !lockedPlan?.canConfirm || submitting) return;
    setSubmitting(true);
    const currentPwd = password;
    const shouldRemember = rememberPassword;
    // Clear password state and DOM immediately before dispatching.
    clearPasswordValue();
    try {
      const submitted = await pageModel.confirmPageBulkAuth(lockedPlan, {
        password: currentPwd,
        rememberPassword: shouldRemember,
      });
      if (submitted?.remembered) {
        setHasRememberedPassword(true);
      }
      const batchId = submitted?.batchId;
      if (batchId) {
        setLockedBatchIds([batchId]);
        setStep('executing');
      } else {
        onOpenQueue();
      }
    } catch (error) {
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '提交授权任务失败');
    } finally {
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
    const rows = lockedPlan.rows ?? [];
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selectionDrifted ? (
          <RecheckSelectionBanner
            onRecheck={() => {
              if (!password) {
                setStep('input');
                setStatusTone('neutral');
                setStatusMsg('');
                return;
              }
              void runReview(selectedPages, liveSelectionKey);
            }}
          />
        ) : null}

        <div className="flex items-center justify-between rounded-[12px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
          <span className="text-[var(--apple-label-secondary)]">
            已选 {lockedPages.length} 主页 · 全部管理权限
          </span>
          <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
            待提交 {lockedPlan.sendCount ?? 0} · 跳过 {lockedPlan.skipCount ?? 0}
          </span>
        </div>

        <div className="max-h-[300px] overflow-auto rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]">
          <Table aria-label="主页批量授权核对清单" className="w-full text-[12px]">
            <TableHeader className="sticky top-0 bg-[var(--apple-bg-elevated)] [&_tr]:border-b [&_tr]:border-white/[0.08]">
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-[30px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  目标主页
                </TableHead>
                <TableHead className="h-[30px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  受权人
                </TableHead>
                <TableHead className="h-[30px] px-3 text-[11px] text-[var(--apple-label-secondary)]">
                  状态
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.itemKey}
                  className="border-b border-white/[0.05] hover:bg-white/[0.03]"
                >
                  <TableCell className="max-w-[130px] truncate px-3 py-2 text-[var(--apple-label-primary)]">
                    {row.pageName || row.pageInternalId}
                  </TableCell>
                  <TableCell className="max-w-[130px] truncate px-3 py-2 font-mono text-[11.5px] text-[var(--apple-label-primary)]">
                    {row.targetSummary}
                  </TableCell>
                  <TableCell className="px-3 py-2">
                    <span
                      className={
                        row.status === 'queued'
                          ? 'font-medium text-emerald-400'
                          : 'text-amber-400'
                      }
                    >
                      {row.status === 'queued' ? '待提交' : '已跳过'}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        <StatusMessage id="page-auth-status" message={statusMsg} tone={statusTone} />

        <div className="mt-auto flex items-center justify-end gap-2 pt-2">
          <Button
            id="page-bulk-back"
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
            id="page-bulk-confirm"
            type="button"
            disabled={!lockedPlan.canConfirm || submitting}
            onClick={() => void handleConfirm()}
            className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
          >
            {submitting ? <Loader2 className="size-3.5 animate-spin" /> : null}
            <span>确认提交（{lockedPlan.sendCount ?? 0}）</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div id="page-bulk-form" className="flex min-h-0 flex-1 flex-col gap-3">
      <TargetPagesCard pages={selectedPages} />

      <div className="flex items-center justify-between rounded-[12px] bg-[var(--apple-bg-elevated)] px-3.5 py-2 text-[12px] ring-1 ring-white/[0.06]">
        <span className="text-[var(--apple-label-secondary)]">授权权限</span>
        <span className="font-medium text-[var(--apple-label-primary)]">全部管理权限</span>
      </div>

      <div className="flex flex-col gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="page-bulk-targets"
            className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
          >
            受权人 UID / 个人主页链接（≤ {PAGE_AUTH_MAX_TARGETS}）
          </label>
          <span
            id="page-bulk-count-hint"
            className={`font-mono text-[11.5px] tabular-nums ${
              totalTasks > PAGE_AUTH_MAX_ITEMS
                ? 'text-[#ff453a]'
                : 'text-[var(--apple-label-secondary)]'
            }`}
          >
            {totalTasks}/{PAGE_AUTH_MAX_ITEMS}
          </span>
        </div>
        <Textarea
          id="page-bulk-targets"
          rows={4}
          value={targetsText}
          onChange={(e) => {
            setTargetsText(e.target.value);
            if (statusTone === 'error') setStatusMsg('');
          }}
          placeholder="每行一个数字 UID 或 https://www.facebook.com/..."
          className="min-h-[88px] resize-y rounded-[8px] border-0 bg-[rgba(120,120,128,0.24)] px-3 py-2 font-mono text-[12px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        />
      </div>

      <div className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-white/[0.06]">
        <label
          htmlFor="page-bulk-password"
          className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
        >
          当前 FB 登录密码
        </label>
        <Input
          ref={passwordInputRef}
          id="page-bulk-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (statusTone === 'error') setStatusMsg('');
          }}
          placeholder="输入当前 FB 密码"
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12.5px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        />
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <label
            htmlFor="page-bulk-remember"
            className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--apple-label-secondary)]"
          >
            <Switch
              id="page-bulk-remember"
              size="sm"
              checked={rememberPassword}
              onCheckedChange={(checked) => setRememberPassword(Boolean(checked))}
            />
            <span>记住密码</span>
          </label>
          <Button
            id="page-bulk-clear-remembered"
            type="button"
            variant="ghost"
            disabled={!hasRememberedPassword || clearingRemembered}
            onClick={() => void handleClearRemembered()}
            className="h-[24px] rounded-[6px] border-0 bg-transparent px-2 text-[11.5px] font-medium text-[var(--apple-label-secondary)] hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)] disabled:pointer-events-none disabled:opacity-40"
          >
            清除已记住密码
          </Button>
        </div>
      </div>

      <StatusMessage id="page-auth-status" message={statusMsg} tone={statusTone} />

      <div className="mt-auto flex items-center justify-end gap-2 pt-2">
        <Button
          id="page-auth-cancel"
          type="button"
          variant="secondary"
          onClick={onClose}
          className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
        >
          取消
        </Button>
        <Button
          id="page-bulk-review"
          type="button"
          disabled={
            reviewing ||
            selectedPages.length === 0 ||
            !targetsText.trim() ||
            !password ||
            totalTasks > PAGE_AUTH_MAX_ITEMS
          }
          onClick={() => void runReview(selectedPages, liveSelectionKey)}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
        >
          {reviewing ? <Loader2 className="size-3.5 animate-spin" /> : null}
          <span>核对</span>
        </Button>
      </div>
    </div>
  );
}

/* =========================================================================
 * Tab 2: Page Admin Roster Tab
 * ========================================================================= */
type PendingRemoval =
  | {
      kind: 'personal_admin';
      pageInternalId: string;
      profileId: string | null;
      pageName: string;
      admin: PageRosterAdmin;
    }
  | {
      kind: 'partner_bm';
      pageInternalId: string;
      profileId: string | null;
      pageName: string;
      partnerBm: PageRosterBusiness;
      owningBusiness: PageRosterBusiness | null;
    };

interface PendingCancelInvite {
  pageInternalId: string;
  profileId: string | null;
  pageName: string;
  invite: PageRosterPendingInvite;
}

function PageRosterTab({
  pageModel,
  selectedPages,
}: {
  pageModel: PageWorkbenchModel | null;
  selectedPages: PageRow[];
}) {
  const [selectedPageId, setSelectedPageId] = useState<string>(
    () => selectedPages[0]?.pageInternalId ?? ''
  );
  const [rosterCache, setRosterCache] = useState<Record<string, PageAdminRoster>>({});
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusTone, setStatusTone] = useState<'neutral' | 'error'>('neutral');

  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [removalPassword, setRemovalPassword] = useState('');
  const [removalDialogOpen, setRemovalDialogOpen] = useState(false);
  const [removing, setRemoving] = useState(false);

  const [pendingCancel, setPendingCancel] = useState<PendingCancelInvite | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const removalPwdRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const clearRemovalPassword = useCallback(() => {
    setRemovalPassword('');
    if (removalPwdRef.current) {
      removalPwdRef.current.value = '';
    }
  }, []);

  useEffect(() => {
    if (!selectedPages.length) {
      setSelectedPageId('');
      return;
    }
    if (!selectedPages.some((p) => p.pageInternalId === selectedPageId)) {
      setSelectedPageId(selectedPages[0].pageInternalId);
      setPendingRemoval(null);
      setPendingCancel(null);
    }
  }, [selectedPages, selectedPageId]);

  const loadRoster = useCallback(
    async (pageId: string, { force = false }: { force?: boolean } = {}) => {
      if (!pageModel || !pageId) return;
      if (!force && rosterCache[pageId]) return;

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setLoading(true);
      setStatusTone('neutral');
      setStatusMsg('正在读取管理员列表…');
      try {
        const target = selectedPages.find((p) => p.pageInternalId === pageId) || pageId;
        const res = await pageModel.loadPageAdminRoster(target, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (!res.ok || !res.roster) {
          setStatusTone('error');
          setStatusMsg(res.message || '读取管理员列表失败');
          return;
        }
        setRosterCache((prev) => ({ ...prev, [pageId]: res.roster! }));
        setStatusTone('neutral');
        setStatusMsg('');
      } catch (error) {
        if (!ctrl.signal.aborted) {
          setStatusTone('error');
          setStatusMsg(error instanceof Error ? error.message : '读取管理员列表失败');
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    },
    [pageModel, rosterCache, selectedPages]
  );

  useEffect(() => {
    if (selectedPageId && !rosterCache[selectedPageId]) {
      void loadRoster(selectedPageId, { force: false });
    }
  }, [selectedPageId, rosterCache, loadRoster]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (removalPwdRef.current) {
        removalPwdRef.current.value = '';
      }
      void pageModel?.restorePersonalProfileAfterRoster?.();
    };
  }, [pageModel]);

  const handleCopy = async (val: string) => {
    try {
      await copyTextToClipboard(val);
      toast.success(`已复制 ${val}`);
    } catch {
      toast.error('复制失败');
    }
  };

  const beginRemoval = async (target: PendingRemoval) => {
    setPendingCancel(null);
    setPendingRemoval(target);
    if (pageModel?.loadRememberedPassword) {
      try {
        const remembered = await pageModel.loadRememberedPassword();
        if (remembered?.ok && typeof remembered.password === 'string' && remembered.password) {
          setRemovalPassword(remembered.password);
          return;
        }
      } catch {
        // Ignore remembered password lookup error.
      }
    }
    clearRemovalPassword();
  };

  const executeRemoval = async () => {
    if (!pageModel || !pendingRemoval || removing) return;
    const pwd = removalPassword;
    clearRemovalPassword();
    if (!pwd) {
      setRemovalDialogOpen(false);
      setStatusTone('error');
      setStatusMsg('请输入当前 FB 登录密码');
      return;
    }

    setRemoving(true);
    try {
      const res =
        pendingRemoval.kind === 'partner_bm'
          ? await pageModel.removePagePartnerBm({
              pageInternalId: pendingRemoval.pageInternalId,
              profileId: pendingRemoval.profileId,
              pageName: pendingRemoval.pageName,
              partnerBm: pendingRemoval.partnerBm,
              owningBusiness: pendingRemoval.owningBusiness,
              password: pwd,
            })
          : await pageModel.removePagePersonalAdmin({
              pageInternalId: pendingRemoval.pageInternalId,
              profileId: pendingRemoval.profileId,
              pageName: pendingRemoval.pageName,
              admin: pendingRemoval.admin,
              password: pwd,
            });
      setRemovalDialogOpen(false);
      if (!res.ok) {
        setStatusTone('error');
        setStatusMsg(res.message || '移除失败');
        return;
      }
      setPendingRemoval(null);
      setStatusTone('neutral');
      setStatusMsg(res.message || '已移除');
      await loadRoster(selectedPageId, { force: true });
    } catch (error) {
      setRemovalDialogOpen(false);
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '移除失败');
    } finally {
      setRemoving(false);
    }
  };

  const executeCancelInvite = async () => {
    if (!pageModel || !pendingCancel || cancelling) return;
    setCancelling(true);
    try {
      const res = await pageModel.cancelPendingPageInvite({
        pageInternalId: pendingCancel.pageInternalId,
        profileId: pendingCancel.profileId,
        pageName: pendingCancel.pageName,
        invite: pendingCancel.invite,
      });
      setPendingCancel(null);
      if (res.ok) {
        if (res.roster) {
          setRosterCache((prev) => ({ ...prev, [pendingCancel.pageInternalId]: res.roster! }));
        } else {
          await loadRoster(pendingCancel.pageInternalId, { force: true });
        }
        setStatusTone('neutral');
        setStatusMsg(res.refreshWarning ? `${res.message}（${res.refreshWarning}）` : '已撤销邀请');
      } else {
        setStatusTone('error');
        setStatusMsg(res.message || '撤销失败');
      }
    } catch (error) {
      setPendingCancel(null);
      setStatusTone('error');
      setStatusMsg(error instanceof Error ? error.message : '撤销失败');
    } finally {
      setCancelling(false);
    }
  };

  if (!selectedPages.length) {
    return (
      <div
        id="page-roster-mount"
        className="flex flex-col items-center justify-center gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] px-4 py-8 ring-1 ring-white/[0.06]"
      >
        <Flag className="size-6 text-white/25" />
        <span className="text-[12.5px] text-[var(--apple-label-secondary)]">未勾选主页</span>
      </div>
    );
  }

  const activePage =
    selectedPages.find((p) => p.pageInternalId === selectedPageId) || selectedPages[0];
  const roster = rosterCache[selectedPageId] ?? null;

  const removalTargets: DestructiveTargetItem[] = pendingRemoval
    ? pendingRemoval.kind === 'partner_bm'
      ? [
          {
            key: pendingRemoval.partnerBm.id,
            name: pendingRemoval.partnerBm.name || '未命名 BM',
            id: pendingRemoval.partnerBm.id,
          },
        ]
      : [
          {
            key: pendingRemoval.admin.id,
            name: pendingRemoval.admin.name || '未命名管理员',
            id:
              pendingRemoval.admin.userId ||
              pendingRemoval.admin.adminOrInviteeId ||
              pendingRemoval.admin.id,
          },
        ]
    : [];

  const cancelTargets: DestructiveTargetItem[] = pendingCancel
    ? [
        {
          key: pendingCancel.invite.inviteId || pendingCancel.invite.inviteeId || 'invite',
          name: pendingCancel.invite.inviteeName || '待处理受邀人',
          id: pendingCancel.invite.inviteeId || pendingCancel.invite.inviteId || undefined,
        },
      ]
    : [];

  return (
    <div id="page-roster-mount" className="flex min-h-0 flex-1 flex-col gap-3">
      {/* Page selector + refresh */}
      <div className="flex items-center gap-2">
        <select
          id="page-roster-page-select"
          aria-label="切换查看主页"
          value={selectedPageId}
          onChange={(e) => {
            const nextId = e.target.value;
            setSelectedPageId(nextId);
            setPendingRemoval(null);
            setPendingCancel(null);
            setStatusMsg('');
          }}
          className="h-[30px] min-w-0 flex-1 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] text-[var(--apple-label-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {selectedPages.map((pg) => (
            <option
              key={pg.pageInternalId}
              value={pg.pageInternalId}
              className="bg-[#1c1c1e] text-[#f5f5f7]"
            >
              {pg.name || '未命名主页'}（{pg.profileId || pg.pageInternalId}）
            </option>
          ))}
        </select>

        <Button
          id="page-roster-refresh"
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadRoster(selectedPageId, { force: true })}
          className="inline-flex h-[30px] shrink-0 items-center gap-1 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)] disabled:opacity-45"
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>刷新</span>
        </Button>
      </div>

      {/* Dual ID read-only display */}
      <div className="flex flex-col gap-1.5 rounded-[12px] bg-[var(--apple-bg-elevated)] px-3.5 py-2.5 text-[12px] ring-1 ring-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--apple-label-secondary)]">内部 ID</span>
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[var(--apple-label-primary)]">
            <span id="page-roster-internal-id">
              {roster?.pageInternalId || activePage.pageInternalId || '—'}
            </span>
            {(roster?.pageInternalId || activePage.pageInternalId) ? (
              <button
                type="button"
                aria-label="复制内部 ID"
                onClick={() =>
                  void handleCopy(roster?.pageInternalId || activePage.pageInternalId)
                }
                className="inline-flex size-5 items-center justify-center rounded-[4px] border-0 bg-transparent text-[var(--apple-label-secondary)] hover:bg-white/[0.10] hover:text-[var(--apple-label-primary)]"
              >
                <Copy className="size-3" />
              </button>
            ) : null}
          </span>
        </div>
        <div className="border-t border-white/[0.06]" />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--apple-label-secondary)]">公开 Profile ID</span>
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[var(--apple-label-primary)]">
            <span id="page-roster-profile-id">
              {roster?.profileId || activePage.profileId || '—'}
            </span>
            {(roster?.profileId || activePage.profileId) ? (
              <button
                type="button"
                aria-label="复制公开 Profile ID"
                onClick={() =>
                  void handleCopy((roster?.profileId || activePage.profileId) as string)
                }
                className="inline-flex size-5 items-center justify-center rounded-[4px] border-0 bg-transparent text-[var(--apple-label-secondary)] hover:bg-white/[0.10] hover:text-[var(--apple-label-primary)]"
              >
                <Copy className="size-3" />
              </button>
            ) : null}
          </span>
        </div>
      </div>

      <StatusMessage id="page-roster-status" message={statusMsg} tone={statusTone} />

      {/* Compact password reauth card when removing personal admin or partner BM */}
      {pendingRemoval ? (
        <div className="flex flex-col gap-2.5 rounded-[12px] bg-[var(--apple-bg-elevated)] p-3.5 ring-1 ring-amber-400/30">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="font-medium text-[var(--apple-label-primary)]">
              {pendingRemoval.kind === 'partner_bm'
                ? `移除合作 BM · ${pendingRemoval.partnerBm.name || pendingRemoval.partnerBm.id}`
                : `移除管理员 · ${pendingRemoval.admin.name || pendingRemoval.admin.userId || pendingRemoval.admin.id}`}
            </span>
          </div>
          <label
            htmlFor="page-roster-remove-password"
            className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
          >
            当前 FB 登录密码
          </label>
          <Input
            ref={removalPwdRef}
            id="page-roster-remove-password"
            type="password"
            autoComplete="current-password"
            value={removalPassword}
            onChange={(e) => setRemovalPassword(e.target.value)}
            placeholder="输入当前 FB 密码"
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12.5px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              id="page-roster-remove-abort-btn"
              type="button"
              variant="secondary"
              onClick={() => {
                clearRemovalPassword();
                setPendingRemoval(null);
              }}
              className="h-[26px] rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              取消
            </Button>
            <Button
              id="page-roster-remove-next-btn"
              type="button"
              disabled={!removalPassword}
              onClick={() => setRemovalDialogOpen(true)}
              className="h-[26px] rounded-[6px] border-0 bg-[#c62828] px-3 text-[12px] font-medium text-white hover:bg-[#b71c1c] disabled:opacity-45"
            >
              移除
            </Button>
          </div>
        </div>
      ) : null}

      {roster ? (
        <>
          {!roster.complete && roster.warning ? (
            <div
              id="page-roster-incomplete-warning"
              role="alert"
              className="flex items-start gap-2 rounded-[10px] bg-amber-500/10 px-3 py-2 text-[12px] text-[var(--apple-label-primary)] ring-1 ring-amber-400/25"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" />
              <span>{roster.warning}</span>
            </div>
          ) : null}

          {/* 1. 个人管理员 */}
          <section
            id="page-roster-section-admins"
            className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
          >
            <div className="flex h-[34px] items-center justify-between px-3.5">
              <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                个人管理员（
                <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
                  {roster.admins.length}
                </span>
                ）
              </span>
            </div>
            <div className="border-t border-white/[0.07]">
              {roster.admins.length === 0 ? (
                <div className="px-3.5 py-3 text-[12px] text-[var(--apple-label-secondary)]">
                  暂无记录
                </div>
              ) : (
                roster.admins.map((admin, idx) => {
                  const adminId = admin.userId || admin.adminOrInviteeId || admin.id;
                  const isSelf = Boolean(admin.isCurrentViewer || admin.isSelf);
                  const canRemove =
                    !isSelf &&
                    admin.canViewerRemoveAdmin !== false &&
                    admin.canRemove !== false;
                  return (
                    <div key={admin.id}>
                      {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                      <div className="flex items-center justify-between gap-2 px-3.5 py-2">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                            {admin.name || '未命名管理员'}
                          </span>
                          <span className="truncate font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                            {adminId}
                            {admin.adminType ? ` · ${admin.adminType}` : ''}
                          </span>
                        </div>
                        {canRemove ? (
                          <Button
                            type="button"
                            data-action="remove-personal-admin"
                            data-admin-id={adminId}
                            onClick={() =>
                              void beginRemoval({
                                kind: 'personal_admin',
                                pageInternalId: roster.pageInternalId || activePage.pageInternalId,
                                profileId: roster.profileId || activePage.profileId || null,
                                pageName: roster.pageName || activePage.name || '',
                                admin,
                              })
                            }
                            className="h-[24px] shrink-0 rounded-[6px] border-0 bg-[#c62828] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#b71c1c]"
                          >
                            移除
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled
                            data-action="remove-personal-admin-disabled"
                            className="h-[24px] shrink-0 rounded-[6px] border-0 bg-white/[0.06] px-2 text-[11.5px] font-medium text-[var(--apple-label-secondary)] opacity-60"
                          >
                            {isSelf ? '当前账号' : '不可移除'}
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* 2. 待处理邀请 */}
          <section
            id="page-roster-section-invites"
            className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
          >
            <div className="flex h-[34px] items-center justify-between px-3.5">
              <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                待处理邀请（
                <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
                  {roster.pendingInvites.length}
                </span>
                ）
              </span>
            </div>
            <div className="border-t border-white/[0.07]">
              {roster.pendingInvites.length === 0 ? (
                <div className="px-3.5 py-3 text-[12px] text-[var(--apple-label-secondary)]">
                  暂无记录
                </div>
              ) : (
                roster.pendingInvites.map((inv, idx) => (
                  <div key={inv.inviteId || `${inv.inviteeId || 'inv'}-${idx}`}>
                    {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                    <div className="flex items-center justify-between gap-2 px-3.5 py-2">
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                          {inv.inviteeName || '未知受权人'}
                        </span>
                        <span className="truncate font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                          {inv.inviteeId || inv.inviteId || '—'}
                        </span>
                      </div>
                      {inv.cancellable && inv.inviteId ? (
                        <Button
                          type="button"
                          data-action="cancel-invite"
                          data-invite-id={inv.inviteId}
                          onClick={() => {
                            setPendingRemoval(null);
                            setPendingCancel({
                              pageInternalId: roster.pageInternalId || activePage.pageInternalId,
                              profileId: roster.profileId || activePage.profileId || null,
                              pageName: roster.pageName || activePage.name || '',
                              invite: inv,
                            });
                          }}
                          className="h-[24px] shrink-0 rounded-[6px] border-0 bg-[#c62828] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#b71c1c]"
                        >
                          撤销
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="secondary"
                          disabled
                          data-action="cancel-invite-disabled"
                          data-invitee-id={inv.inviteeId || ''}
                          className="h-[24px] shrink-0 rounded-[6px] border-0 bg-white/[0.06] px-2 text-[11.5px] font-medium text-[var(--apple-label-secondary)] opacity-60"
                        >
                          不可撤销
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* 3. 合作 BM */}
          <section
            id="page-roster-section-partners"
            className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
          >
            <div className="flex h-[34px] items-center justify-between px-3.5">
              <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                合作 BM（
                <span className="font-mono tabular-nums text-[var(--apple-label-primary)]">
                  {roster.partnerBms.length}
                </span>
                ）
              </span>
            </div>
            <div className="border-t border-white/[0.07]">
              {roster.partnerBms.length === 0 ? (
                <div className="px-3.5 py-3 text-[12px] text-[var(--apple-label-secondary)]">
                  暂无记录
                </div>
              ) : (
                roster.partnerBms.map((bm, idx) => {
                  const isOwnerBm = Boolean(
                    roster.owningBusiness?.id && bm.id === roster.owningBusiness.id
                  );
                  return (
                    <div key={bm.id}>
                      {idx > 0 ? <div className="ml-3.5 border-t border-white/[0.06]" /> : null}
                      <div className="flex items-center justify-between gap-2 px-3.5 py-2">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate text-[12.5px] font-medium text-[var(--apple-label-primary)]">
                            {bm.name || '未命名 BM'}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]">
                            {bm.id}
                          </span>
                        </div>
                        {isOwnerBm ? (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled
                            data-action="remove-partner-bm-disabled"
                            className="h-[24px] shrink-0 rounded-[6px] border-0 bg-white/[0.06] px-2 text-[11.5px] font-medium text-[var(--apple-label-secondary)] opacity-60"
                          >
                            归属 BM
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            data-action="remove-partner-bm"
                            data-partner-bm-id={bm.id}
                            onClick={() =>
                              void beginRemoval({
                                kind: 'partner_bm',
                                pageInternalId: roster.pageInternalId || activePage.pageInternalId,
                                profileId: roster.profileId || activePage.profileId || null,
                                pageName: roster.pageName || activePage.name || '',
                                partnerBm: bm,
                                owningBusiness: roster.owningBusiness || null,
                              })
                            }
                            className="h-[24px] shrink-0 rounded-[6px] border-0 bg-[#c62828] px-2.5 text-[11.5px] font-medium text-white hover:bg-[#b71c1c]"
                          >
                            移除
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* 4. 归属 BM */}
          <section
            id="page-roster-section-owner"
            className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
          >
            <div className="flex h-[34px] items-center justify-between px-3.5">
              <span className="text-[12px] font-medium text-[var(--apple-label-secondary)]">
                归属 BM
              </span>
            </div>
            <div className="border-t border-white/[0.07] px-3.5 py-2.5">
              {roster.owningBusiness ? (
                <div className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className="truncate font-medium text-[var(--apple-label-primary)]">
                    {roster.owningBusiness.name || '未命名 BM'}
                  </span>
                  <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
                    {roster.owningBusiness.id}
                  </span>
                </div>
              ) : (
                <span className="text-[12px] text-[var(--apple-label-secondary)]">无归属 BM</span>
              )}
            </div>
          </section>
        </>
      ) : loading ? (
        <div className="flex items-center justify-center gap-2 rounded-[12px] bg-[var(--apple-bg-elevated)] py-8 text-[12.5px] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]">
          <Loader2 className="size-4 animate-spin" />
          <span>加载中…</span>
        </div>
      ) : null}

      <DestructiveConfirmDialog
        open={removalDialogOpen && Boolean(pendingRemoval)}
        onOpenChange={setRemovalDialogOpen}
        title={pendingRemoval?.kind === 'partner_bm' ? '移除合作 BM' : '移除管理员'}
        confirmLabel="移除"
        targets={removalTargets}
        summaryId="page-roster-remove-confirm"
        cancelId="page-roster-remove-cancel-btn"
        confirmId="page-roster-remove-confirm-btn"
        confirmDisabled={removing}
        onConfirm={() => void executeRemoval()}
      />

      <DestructiveConfirmDialog
        open={Boolean(pendingCancel)}
        onOpenChange={(open) => {
          if (!open) setPendingCancel(null);
        }}
        title="撤销待处理邀请"
        confirmLabel="撤销"
        targets={cancelTargets}
        summaryId="page-roster-cancel-confirm"
        cancelId="page-roster-cancel-abort"
        confirmId="page-roster-cancel-confirm-btn"
        confirmDisabled={cancelling}
        onConfirm={() => void executeCancelInvite()}
      />
    </div>
  );
}

/* =========================================================================
 * Main Page Inspector Container
 * ========================================================================= */
export function PageInspectorFlows(props: PageInspectorFlowsProps) {
  const [activeTab, setActiveTab] = useState<'bulk' | 'roster'>('bulk');

  return (
    <Tabs
      value={activeTab}
      onValueChange={(v) => {
        if (v === 'bulk' || v === 'roster') setActiveTab(v);
      }}
      className="flex min-h-0 flex-1 flex-col gap-3"
    >
      <TabsList className="grid h-[30px] w-full grid-cols-2 rounded-[8px] bg-[rgba(118,118,128,0.24)] p-0.5">
        <TabsTrigger
          id="page-auth-tab-bulk"
          value="bulk"
          className="h-[26px] rounded-[6px] border-0 text-[12px] font-medium text-[var(--apple-label-secondary)] data-active:bg-[#636366] data-active:text-white dark:data-active:bg-[#636366] dark:data-active:text-white"
        >
          批量授权
        </TabsTrigger>
        <TabsTrigger
          id="page-auth-tab-roster"
          value="roster"
          className="h-[26px] rounded-[6px] border-0 text-[12px] font-medium text-[var(--apple-label-secondary)] data-active:bg-[#636366] data-active:text-white dark:data-active:bg-[#636366] dark:data-active:text-white"
        >
          管理员列表
        </TabsTrigger>
      </TabsList>

      <TabsContent value="bulk" className="flex min-h-0 flex-1 flex-col">
        <PageBulkAuthTab {...props} />
      </TabsContent>

      <TabsContent value="roster" className="flex min-h-0 flex-1 flex-col">
        <PageRosterTab pageModel={props.pageModel} selectedPages={props.selectedPages} />
      </TabsContent>
    </Tabs>
  );
}
