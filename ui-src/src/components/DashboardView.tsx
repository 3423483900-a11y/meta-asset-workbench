import {
  AlertTriangle,
  Building2,
  ChevronRight,
  Copy,
  Flag,
  Loader2,
  PanelRight,
  Radar,
  RefreshCw,
  UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/ext-bridge';
import type {
  LoadedAssetCounts,
  NavId,
  VerificationState,
} from '@/runtime/useWorkbenchRuntime';
import type { SessionContext } from '@ext/session.mjs';
import type { OpsCounts } from '@ext/ui/ops-drawer.mjs';

interface DashboardViewProps {
  visible: boolean;
  verificationState: VerificationState;
  verificationMessage: string;
  verifying: boolean;
  isBlockedAlert: boolean;
  accountInfo: Partial<SessionContext>;
  lastVerifiedAt: number | null;
  loadedCounts: LoadedAssetCounts;
  opsCounts: OpsCounts;
  verified: boolean;
  inspectorOpen: boolean;
  onVerify: () => void;
  onCopyUid: () => void;
  onNavigate: (navId: NavId) => void;
  onOpenTaskQueue: () => void;
  onToggleInspector: () => void;
}

const STATUS_LABEL: Record<VerificationState, string> = {
  pending: '核验中',
  verified: '会话正常',
  error: '身份未核实',
};

const DOT_CLASS: Record<VerificationState, string> = {
  verified: 'bg-emerald-500',
  pending: 'bg-amber-400',
  error: 'bg-red-500',
};

export function DashboardView({
  visible,
  verificationState,
  verificationMessage,
  verifying,
  isBlockedAlert,
  accountInfo,
  lastVerifiedAt,
  loadedCounts,
  opsCounts,
  verified,
  inspectorOpen,
  onVerify,
  onCopyUid,
  onNavigate,
  onOpenTaskQueue,
  onToggleInspector,
}: DashboardViewProps) {
  const accountName =
    accountInfo?.accountName || (accountInfo?.accountId ? 'FB 账号' : '待核验');
  const accountId = accountInfo?.accountId || '—';
  const businesses = Array.isArray(accountInfo?.businesses) ? accountInfo.businesses : [];
  const rawBmCount = businesses.length || (accountInfo?.bmId ? 1 : 0);
  const bmCountDisplay = !verified && !loadedCounts.businessesLoaded ? '—' : rawBmCount;
  const bmSummary = accountInfo?.bmName
    ? ` · ${accountInfo.bmName}`
    : accountInfo?.bmId
      ? ` · ${accountInfo.bmId}`
      : '';

  const showAlert = isBlockedAlert && Boolean(verificationMessage);
  const showPendingBanner = opsCounts.active > 0 || opsCounts.paused > 0;
  const pendingTitle =
    opsCounts.paused > 0
      ? `活跃任务 ${opsCounts.active} · 已暂停 ${opsCounts.paused}`
      : `活跃任务 ${opsCounts.active}`;

  return (
    <section
      id="dashboard"
      aria-label="仪表盘"
      hidden={!visible}
      className={
        visible
          ? 'flex h-full min-h-0 flex-col overflow-hidden bg-[var(--apple-bg-base)]'
          : 'hidden'
      }
    >
      {/* Unified 52px macOS Window Toolbar */}
      <header className="apple-material-toolbar flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] px-4">
        <h1 className="text-[15px] font-semibold tracking-tight text-[var(--apple-label-primary)]">
          仪表盘
        </h1>

        <div className="flex items-center gap-2">
          <Button
            id="verify"
            type="button"
            variant="secondary"
            disabled={verifying}
            aria-busy={verifying ? 'true' : undefined}
            onClick={onVerify}
            className="inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3 text-[12.5px] font-medium text-[var(--apple-label-primary)] transition-colors hover:bg-[rgba(120,120,128,0.34)] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45"
          >
            {verifying ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            <span>刷新身份</span>
          </Button>

          {!inspectorOpen ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              data-inspector-toggle="true"
              aria-label="展开右侧分栏"
              aria-pressed="false"
              title="任务队列"
              onClick={onToggleInspector}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]"
            >
              <PanelRight className="size-4 shrink-0" />
            </Button>
          ) : null}
        </div>
      </header>

      {/* macOS System Settings Grouped Inset Content */}
      <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--apple-bg-base)]">
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6 px-6 py-8">
          {/* 1. Identity Grouped Inset Card */}
          <div
            id="identity-status-bar"
            aria-labelledby="account-name"
            className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
          >
            <div className="flex items-center justify-between gap-3 px-4 py-3.5">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className="flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-white/[0.07] text-[var(--apple-label-primary)]"
                  aria-hidden="true"
                >
                  <UserRound className="size-4" />
                </span>
                <span
                  id="account-name"
                  className="truncate text-[15px] font-semibold text-[var(--apple-label-primary)]"
                >
                  {accountName}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={`size-1.5 shrink-0 rounded-full ${DOT_CLASS[verificationState]}`}
                  aria-hidden="true"
                />
                <span
                  id="verification-status"
                  data-state={verificationState}
                  role="status"
                  className="text-[12.5px] font-medium text-[var(--apple-label-secondary)]"
                >
                  {STATUS_LABEL[verificationState]}
                </span>
              </div>
            </div>

            <div className="ml-4 border-t border-white/[0.07]" />
            <div className="flex h-[40px] items-center justify-between px-4 text-[13px]">
              <span className="text-[var(--apple-label-primary)]">账号 UID</span>
              <Button
                id="copy-account-uid"
                type="button"
                variant="ghost"
                title="点击复制 UID"
                disabled={!accountInfo?.accountId}
                onClick={onCopyUid}
                className="inline-flex h-auto items-center gap-1.5 border-0 bg-transparent p-0 font-mono text-[12.5px] font-normal tabular-nums text-[var(--apple-label-secondary)] transition-colors hover:bg-transparent hover:text-[var(--apple-label-primary)] disabled:cursor-default disabled:opacity-100 disabled:hover:text-[var(--apple-label-secondary)]"
              >
                <span id="account-id">{accountId}</span>
                {accountInfo?.accountId ? <Copy className="size-3 shrink-0" /> : null}
              </Button>
            </div>

            <div className="ml-4 border-t border-white/[0.07]" />
            <div className="flex h-[40px] items-center justify-between px-4 text-[13px]">
              <span className="text-[var(--apple-label-primary)]">关联组织</span>
              <span className="truncate text-[12.5px] text-[var(--apple-label-secondary)]">
                <span id="bm-count" className="font-mono tabular-nums text-[var(--apple-label-primary)]">
                  {bmCountDisplay}
                </span>
                <span id="bm-summary">{bmSummary}</span>
              </span>
            </div>

            <div className="ml-4 border-t border-white/[0.07]" />
            <div className="flex h-[40px] items-center justify-between px-4 text-[13px]">
              <span className="text-[var(--apple-label-primary)]">最近核验</span>
              <span
                id="last-verified-at"
                className="font-mono text-[12.5px] tabular-nums text-[var(--apple-label-secondary)]"
              >
                {formatDateTime(lastVerifiedAt)}
              </span>
            </div>

            <div
              id="verification-message"
              role="alert"
              data-tone={verificationState}
              aria-live="polite"
              hidden={!showAlert}
              className={
                showAlert
                  ? 'flex items-start gap-2.5 border-t border-white/[0.07] bg-[#ff453a]/10 px-4 py-3 text-[12.5px] text-[var(--apple-label-primary)]'
                  : 'hidden'
              }
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[#ff453a]" />
              <span>{verificationMessage}</span>
            </div>
          </div>

          {/* 2. Asset Entry Grouped Inset List (.list + .list-row) */}
          <section
            id="asset-entry-cards"
            aria-label="核心资产入口"
            className="overflow-hidden rounded-[12px] bg-[var(--apple-bg-elevated)] ring-1 ring-white/[0.06]"
          >
            <button
              id="entry-card-bm"
              type="button"
              data-nav="bm"
              disabled={!verified}
              onClick={() => onNavigate('bm')}
              className="flex h-[50px] w-full items-center justify-between border-0 bg-transparent px-4 text-left transition-colors hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="flex items-center gap-3">
                <span
                  className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-white/[0.07] text-[var(--apple-label-primary)]"
                  aria-hidden="true"
                >
                  <Building2 className="size-4" />
                </span>
                <span className="text-[13.5px] font-medium text-[var(--apple-label-primary)]">
                  BM 管理
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span
                  id="entry-count-bm"
                  className="font-mono text-[13.5px] tabular-nums text-[var(--apple-label-secondary)]"
                >
                  {verified && loadedCounts.businessesLoaded ? loadedCounts.businesses : '—'}
                </span>
                <ChevronRight
                  className="size-4 text-[var(--apple-label-secondary)] opacity-60"
                  aria-hidden="true"
                />
              </span>
            </button>

            <div className="ml-[52px] border-t border-white/[0.07]" />

            <button
              id="entry-card-page"
              type="button"
              data-nav="page"
              disabled={!verified}
              onClick={() => onNavigate('page')}
              className="flex h-[50px] w-full items-center justify-between border-0 bg-transparent px-4 text-left transition-colors hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="flex items-center gap-3">
                <span
                  className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-white/[0.07] text-[var(--apple-label-primary)]"
                  aria-hidden="true"
                >
                  <Flag className="size-4" />
                </span>
                <span className="text-[13.5px] font-medium text-[var(--apple-label-primary)]">
                  主页管理
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span
                  id="entry-count-page"
                  className="font-mono text-[13.5px] tabular-nums text-[var(--apple-label-secondary)]"
                >
                  {verified && loadedCounts.pagesLoaded ? loadedCounts.pages : '—'}
                </span>
                <ChevronRight
                  className="size-4 text-[var(--apple-label-secondary)] opacity-60"
                  aria-hidden="true"
                />
              </span>
            </button>

            <div className="ml-[52px] border-t border-white/[0.07]" />

            <button
              id="entry-card-pixel"
              type="button"
              data-nav="pixel"
              disabled={!verified}
              onClick={() => onNavigate('pixel')}
              className="flex h-[50px] w-full items-center justify-between border-0 bg-transparent px-4 text-left transition-colors hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="flex items-center gap-3">
                <span
                  className="flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-white/[0.07] text-[var(--apple-label-primary)]"
                  aria-hidden="true"
                >
                  <Radar className="size-4" />
                </span>
                <span className="text-[13.5px] font-medium text-[var(--apple-label-primary)]">
                  像素管理
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span
                  id="entry-count-pixel"
                  className="font-mono text-[13.5px] tabular-nums text-[var(--apple-label-secondary)]"
                >
                  {verified && loadedCounts.pixelsLoaded ? loadedCounts.pixels : '—'}
                </span>
                <ChevronRight
                  className="size-4 text-[var(--apple-label-secondary)] opacity-60"
                  aria-hidden="true"
                />
              </span>
            </button>
          </section>

          {/* 3. Pending Batches Inset Row (hidden when 0 active/paused) */}
          <div
            id="pending-batches-banner"
            hidden={!showPendingBanner}
            className={
              showPendingBanner
                ? 'flex h-[46px] items-center justify-between rounded-[12px] bg-[var(--apple-bg-elevated)] px-4 ring-1 ring-white/[0.06]'
                : 'hidden'
            }
          >
            <div className="flex items-center gap-2.5">
              <span className="size-1.5 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
              <span
                id="pending-batches-title"
                className="font-mono text-[12.5px] font-medium tabular-nums text-[var(--apple-label-primary)]"
              >
                {pendingTitle}
              </span>
            </div>
            <Button
              id="open-ops-from-dashboard"
              type="button"
              variant="secondary"
              onClick={onOpenTaskQueue}
              className="h-[26px] rounded-[6px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] font-medium text-[var(--apple-label-primary)] transition-colors hover:bg-[rgba(120,120,128,0.34)]"
            >
              查看队列
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
