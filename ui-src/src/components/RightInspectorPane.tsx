import { useEffect } from 'react';
import { PanelRight } from 'lucide-react';
import { BmInspectorFlows, type BmFlowMode } from '@/components/inspector/BmInspectorFlows';
import { PageInspectorFlows } from '@/components/inspector/PageInspectorFlows';
import {
  PixelInspectorFlows,
  type PixelFlowMode,
} from '@/components/inspector/PixelInspectorFlows';
import { TaskQueuePanel } from '@/components/inspector/TaskQueuePanel';
import type { NavId } from '@/runtime/useWorkbenchRuntime';
import type { BmWorkbenchModel } from '@ext/features/bm-workbench.mjs';
import type { PageRow, PageWorkbenchModel } from '@ext/features/page-workbench.mjs';
import type {
  PixelRow,
  PixelTargetCorrectionHandle,
  PixelWorkbenchModel,
} from '@ext/features/pixel-workbench.mjs';
import type { OpsAggregator, TwoStepChallengeInfo } from '@ext/ui/ops-drawer.mjs';

export type InspectorMode =
  | 'queue'
  | 'bm-connect'
  | 'bm-invite'
  | 'bm-add-asset'
  | 'bm-remove-auth'
  | 'page-auth'
  | 'pixel-share'
  | 'pixel-accept'
  | 'pixel-assign'
  | 'pixel-query';

interface RightInspectorPaneProps {
  mode: InspectorMode;
  activeNavId: NavId;
  requestedQueueModule?: 'bm' | 'page' | 'pixel' | null;
  opsQueue: OpsAggregator | null;
  bmModel: BmWorkbenchModel | null;
  pageModel: PageWorkbenchModel | null;
  pixelModel: PixelWorkbenchModel | null;
  pixelCorrection?: PixelTargetCorrectionHandle | null;
  onClearPixelCorrection?: () => void;
  selectedBusinesses: Array<{ id: string; name?: string }>;
  selectedPages: PageRow[];
  selectedPixels: PixelRow[];
  onClose: () => void;
  onSwitchMode: (mode: InspectorMode) => void;
  onOpenQueueModule?: (moduleId: 'bm' | 'page' | 'pixel') => void;
  onOpenVerification?: (info: TwoStepChallengeInfo) => void;
  fallbackLockedBatchIds?: ReadonlySet<string>;
}

const MODE_TITLES: Record<InspectorMode, string> = {
  queue: '任务队列',
  'bm-connect': '接入 BM',
  'bm-invite': '增加授权',
  'bm-add-asset': '增加资产',
  'bm-remove-auth': '删除授权',
  'page-auth': '主页授权',
  'pixel-share': 'BM 间分享',
  'pixel-accept': '待接受核验',
  'pixel-assign': '分配像素',
  'pixel-query': '分享查询',
};

const BM_MODES = new Set<InspectorMode>([
  'bm-connect',
  'bm-invite',
  'bm-add-asset',
  'bm-remove-auth',
]);

const PIXEL_MODES = new Set<InspectorMode>([
  'pixel-share',
  'pixel-accept',
  'pixel-assign',
  'pixel-query',
]);

export function RightInspectorPane({
  mode,
  activeNavId,
  requestedQueueModule,
  opsQueue,
  bmModel,
  pageModel,
  pixelModel,
  pixelCorrection,
  onClearPixelCorrection,
  selectedBusinesses,
  selectedPages,
  selectedPixels,
  onClose,
  onSwitchMode,
  onOpenQueueModule,
  onOpenVerification,
  fallbackLockedBatchIds,
}: RightInspectorPaneProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Do not close inspector when a centered Dialog or AlertDialog is open.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isBmFlow = BM_MODES.has(mode);
  const isPixelFlow = PIXEL_MODES.has(mode);

  const openModuleQueue = (modId: 'bm' | 'page' | 'pixel') => {
    if (onOpenQueueModule) {
      onOpenQueueModule(modId);
    } else {
      onSwitchMode('queue');
    }
  };

  return (
    <aside
      id="right-inspector-pane"
      data-slot="inspector-pane"
      data-inspector-mode={mode}
      aria-label={MODE_TITLES[mode]}
      className="flex h-screen min-h-0 flex-col overflow-hidden bg-[var(--apple-bg-base)]"
    >
      {/* Top 52px flush inspector title bar with anchored PanelRight toggle */}
      <header className="apple-material-toolbar flex h-[52px] shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
        <h2 className="truncate text-[14px] font-semibold tracking-tight text-[var(--apple-label-primary)]">
          {mode === 'pixel-share' && pixelCorrection ? '修正目标 BM' : MODE_TITLES[mode]}
        </h2>
        <button
          id="inspector-close"
          type="button"
          data-inspector-toggle="true"
          aria-label="收起右侧分栏"
          title="收起右侧分栏（Esc）"
          onClick={onClose}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] border-0 bg-white/[0.12] p-0 text-[var(--apple-label-primary)] transition-colors hover:bg-white/[0.18]"
        >
          <PanelRight className="size-4 shrink-0" />
        </button>
      </header>

      {/* Scrollable Apple Grouped Inset content */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto bg-[var(--apple-bg-base)] p-4">
        {mode === 'queue' ? (
          <TaskQueuePanel
            opsQueue={opsQueue}
            activeNavId={activeNavId}
            requestedModule={requestedQueueModule}
            onOpenVerification={onOpenVerification}
            fallbackLockedBatchIds={fallbackLockedBatchIds}
          />
        ) : null}

        {isBmFlow ? (
          <BmInspectorFlows
            key={mode}
            mode={mode as BmFlowMode}
            bmModel={bmModel}
            opsQueue={opsQueue}
            selectedBusinesses={selectedBusinesses}
            onClose={onClose}
            onOpenQueue={() => openModuleQueue('bm')}
            onOpenVerification={onOpenVerification}
            fallbackLockedBatchIds={fallbackLockedBatchIds}
          />
        ) : null}

        {mode === 'page-auth' ? (
          <PageInspectorFlows
            pageModel={pageModel}
            opsQueue={opsQueue}
            selectedPages={selectedPages}
            onClose={onClose}
            onOpenQueue={() => openModuleQueue('page')}
            onOpenVerification={onOpenVerification}
            fallbackLockedBatchIds={fallbackLockedBatchIds}
          />
        ) : null}

        {isPixelFlow ? (
          <PixelInspectorFlows
            key={`${mode}:${pixelCorrection?.batchId ?? ''}`}
            mode={mode as PixelFlowMode}
            pixelModel={pixelModel}
            opsQueue={opsQueue}
            selectedPixels={selectedPixels}
            initialCorrection={mode === 'pixel-share' ? pixelCorrection : null}
            onClearCorrection={onClearPixelCorrection}
            onClose={onClose}
            onOpenQueue={() => openModuleQueue('pixel')}
            onOpenVerification={onOpenVerification}
            fallbackLockedBatchIds={fallbackLockedBatchIds}
          />
        ) : null}
      </div>
    </aside>
  );
}
