import {
  Building2,
  ClipboardCopy,
  Flag,
  Layers,
  LayoutDashboard,
  ListTodo,
  Radar,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import type { NavId, VerificationState } from '@/runtime/useWorkbenchRuntime';

interface WorkbenchSidebarProps {
  activeNavId: NavId;
  verified: boolean;
  verificationState: VerificationState;
  verificationReason: string;
  accountName: string;
  activeOpsCount: number;
  pausedOpsCount: number;
  queueOpen: boolean;
  copyDiagnosticsStatus: { text: string; tone: '' | 'ok' | 'error' };
  onNavigate: (navId: NavId) => void;
  onOpenTaskQueue: () => void;
  onCopyDiagnostics: () => void;
}

const MODE_LABELS: Record<VerificationState, string> = {
  verified: '会话已核实',
  error: '身份未核实',
  pending: '正在核验',
};

const DOT_TONES: Record<VerificationState, string> = {
  verified: 'bg-emerald-500',
  pending: 'bg-amber-400',
  error: 'bg-red-500',
};

export function WorkbenchSidebar({
  activeNavId,
  verified,
  verificationState,
  verificationReason,
  accountName,
  activeOpsCount,
  pausedOpsCount,
  queueOpen,
  copyDiagnosticsStatus,
  onNavigate,
  onOpenTaskQueue,
  onCopyDiagnostics,
}: WorkbenchSidebarProps) {
  const hasActiveOps = activeOpsCount > 0 || pausedOpsCount > 0;
  const badgeCount = activeOpsCount > 0 ? activeOpsCount : pausedOpsCount;

  const navItemClass = (active: boolean) =>
    `h-[30px] w-full gap-2.5 rounded-[7px] border-0 px-2.5 py-0 text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
      active
        ? 'bg-white/[0.12] font-medium text-white hover:bg-white/[0.12] hover:text-white data-[active=true]:bg-white/[0.12] data-[active=true]:text-white'
        : 'bg-transparent font-normal text-[rgba(235,235,245,0.78)] hover:bg-white/[0.06] hover:text-[var(--apple-label-primary)]'
    }`;

  return (
    <Sidebar
      collapsible="none"
      aria-label="侧边导航"
      className="apple-material-sidebar h-screen shrink-0 border-r border-white/[0.08] select-none"
    >
      {/* Top 52px header flush with right window toolbar */}
      <SidebarHeader className="flex h-[52px] shrink-0 flex-row items-center gap-2.5 px-3.5 py-0">
        <span
          className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-white/[0.09] text-[var(--apple-label-primary)]"
          aria-hidden="true"
        >
          <Layers className="size-3.5" />
        </span>
        <span className="truncate text-[13px] font-semibold tracking-tight text-[var(--apple-label-primary)]">
          Meta 资产工作台
        </span>
      </SidebarHeader>

      {/* Navigation: strictly 4 buttons inside .wb-nav */}
      <SidebarContent className="px-2.5 py-2">
        <nav className="wb-nav flex flex-1 flex-col gap-4" aria-label="工作区">
          <SidebarGroup className="p-0">
            <SidebarMenu className="gap-0.5">
              <SidebarMenuItem>
                <SidebarMenuButton
                  id="nav-dashboard"
                  type="button"
                  data-nav="dashboard"
                  isActive={activeNavId === 'dashboard'}
                  aria-current={activeNavId === 'dashboard' ? 'page' : undefined}
                  onClick={() => onNavigate('dashboard')}
                  className={navItemClass(activeNavId === 'dashboard')}
                >
                  <LayoutDashboard className="size-4 shrink-0 opacity-80" />
                  <span className="truncate">仪表盘</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>

          <SidebarGroup className="p-0">
            <SidebarGroupLabel className="h-auto px-2.5 pt-0 pb-1 text-[11px] font-medium tracking-wide text-[var(--apple-label-secondary)]">
              核心资产
            </SidebarGroupLabel>
            <SidebarMenu id="asset-nav" className="gap-0.5">
              <SidebarMenuItem>
                <SidebarMenuButton
                  id="nav-bm"
                  type="button"
                  data-nav="bm"
                  disabled={!verified}
                  title={verified ? '' : verificationReason}
                  isActive={activeNavId === 'bm'}
                  aria-current={activeNavId === 'bm' ? 'page' : undefined}
                  onClick={() => onNavigate('bm')}
                  className={navItemClass(activeNavId === 'bm')}
                >
                  <Building2 className="size-4 shrink-0 opacity-80" />
                  <span className="truncate">BM 管理</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  id="nav-page"
                  type="button"
                  data-nav="page"
                  disabled={!verified}
                  title={verified ? '' : verificationReason}
                  isActive={activeNavId === 'page'}
                  aria-current={activeNavId === 'page' ? 'page' : undefined}
                  onClick={() => onNavigate('page')}
                  className={navItemClass(activeNavId === 'page')}
                >
                  <Flag className="size-4 shrink-0 opacity-80" />
                  <span className="truncate">主页管理</span>
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  id="nav-pixel"
                  type="button"
                  data-nav="pixel"
                  disabled={!verified}
                  title={verified ? '' : verificationReason}
                  isActive={activeNavId === 'pixel'}
                  aria-current={activeNavId === 'pixel' ? 'page' : undefined}
                  onClick={() => onNavigate('pixel')}
                  className={navItemClass(activeNavId === 'pixel')}
                >
                  <Radar className="size-4 shrink-0 opacity-80" />
                  <span className="truncate">像素管理</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        </nav>
      </SidebarContent>

      {/* Bottom sink area (outside .wb-nav; borderless, no nested box dividers) */}
      <SidebarFooter className="mt-auto gap-1 px-2.5 pt-2 pb-3">
        <SidebarMenu className="gap-1">
          <SidebarMenuItem>
            <SidebarMenuButton
              id="nav-task-queue"
              type="button"
              data-active-count={String(badgeCount)}
              isActive={queueOpen}
              aria-pressed={queueOpen}
              aria-expanded={queueOpen}
              onClick={onOpenTaskQueue}
              className={`h-[30px] w-full justify-between rounded-[7px] border-0 px-2.5 py-0 text-[13px] transition-colors ${
                queueOpen
                  ? 'bg-white/[0.12] font-medium text-white hover:bg-white/[0.12] hover:text-white data-[active=true]:bg-white/[0.12] data-[active=true]:text-white'
                  : 'bg-transparent font-normal text-[rgba(235,235,245,0.78)] hover:bg-white/[0.06] hover:text-[var(--apple-label-primary)]'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <ListTodo className="size-4 shrink-0 opacity-80" />
                <span>任务队列</span>
              </span>
              {hasActiveOps ? (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] tabular-nums text-[var(--apple-label-primary)]">
                  <span className="size-1.5 rounded-full bg-amber-400" aria-hidden="true" />
                  <span>{badgeCount}</span>
                </span>
              ) : null}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        <Button
          id="sidebar-identity-card"
          type="button"
          variant="ghost"
          title="点击返回仪表盘"
          onClick={() => onNavigate('dashboard')}
          className="flex h-auto w-full items-center justify-start gap-2.5 rounded-[7px] border-0 bg-transparent px-2.5 py-2 text-left font-normal transition-colors hover:bg-white/[0.06]"
        >
          <span
            className={`size-1.5 shrink-0 rounded-full ${DOT_TONES[verificationState]}`}
            aria-hidden="true"
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              id="sidebar-account-name"
              className="truncate text-[12.5px] font-medium leading-tight text-[var(--apple-label-primary)]"
            >
              {accountName}
            </span>
            <span
              id="sidebar-mode-label"
              className="mt-0.5 truncate text-[11px] leading-tight text-[var(--apple-label-secondary)]"
            >
              {MODE_LABELS[verificationState]}
            </span>
          </span>
        </Button>

        <div className="flex items-center justify-between gap-2 px-2.5 pt-0.5">
          <Button
            id="copy-diagnostics"
            type="button"
            variant="ghost"
            onClick={onCopyDiagnostics}
            className="inline-flex h-auto min-h-[28px] items-center gap-1.5 rounded-[6px] border-0 bg-transparent px-1 py-0 text-[11.5px] font-normal text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.06] hover:text-[var(--apple-label-primary)]"
          >
            <ClipboardCopy className="size-3 shrink-0" />
            <span>复制排障日志</span>
          </Button>
          <span
            id="copy-diagnostics-status"
            data-tone={copyDiagnosticsStatus.tone}
            role="status"
            aria-live="polite"
            className="truncate text-[11px] text-[var(--apple-label-secondary)]"
          >
            {copyDiagnosticsStatus.text}
          </span>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
