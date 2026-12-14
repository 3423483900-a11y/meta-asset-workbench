import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { BmManagementView } from '@/components/BmManagementView';
import { DashboardView } from '@/components/DashboardView';
import { PageManagementView } from '@/components/PageManagementView';
import { PixelManagementView } from '@/components/PixelManagementView';
import { RightInspectorPane, type InspectorMode } from '@/components/RightInspectorPane';
import { WorkbenchSidebar } from '@/components/WorkbenchSidebar';
import { TwoStepVerificationDialog } from '@/components/modals/TwoStepVerificationDialog';
import { useWorkbenchRuntime } from '@/runtime/useWorkbenchRuntime';
import type { BmWorkbenchModel } from '@ext/features/bm-workbench.mjs';
import type { PageRow, PageWorkbenchModel } from '@ext/features/page-workbench.mjs';
import type {
  PixelRow,
  PixelTargetCorrectionHandle,
  PixelWorkbenchModel,
} from '@ext/features/pixel-workbench.mjs';

export function App() {
  const [inspectorMode, setInspectorMode] = useState<InspectorMode | null>(null);
  const [requestedQueueModule, setRequestedQueueModule] = useState<'bm' | 'page' | 'pixel' | null>(
    null
  );
  const [bmModel, setBmModel] = useState<BmWorkbenchModel | null>(null);
  const [pageModel, setPageModel] = useState<PageWorkbenchModel | null>(null);
  const [pixelModel, setPixelModel] = useState<PixelWorkbenchModel | null>(null);
  const [pixelCorrection, setPixelCorrection] = useState<PixelTargetCorrectionHandle | null>(null);
  const [selectedBms, setSelectedBms] = useState<Array<{ id: string; name?: string }>>([]);
  const [selectedPages, setSelectedPages] = useState<PageRow[]>([]);
  const [selectedPixels, setSelectedPixels] = useState<PixelRow[]>([]);

  const inspectorModeRef = useRef<InspectorMode | null>(null);
  inspectorModeRef.current = inspectorMode;
  const pixelCorrectionRef = useRef<PixelTargetCorrectionHandle | null>(null);
  pixelCorrectionRef.current = pixelCorrection;
  const inspectorTriggerRef = useRef<HTMLElement | null>(null);

  const clearPixelCorrection = useCallback(() => {
    const active = pixelCorrectionRef.current;
    if (active) {
      pixelCorrectionRef.current = null;
      active.endCorrection?.();
      setPixelCorrection(null);
    }
  }, []);

  const captureInspectorTrigger = useCallback(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (inspectorModeRef.current === null || active.closest('#workspace')) {
      inspectorTriggerRef.current = active;
    }
  }, []);

  const handleCloseInspector = useCallback(() => {
    clearPixelCorrection();
    setInspectorMode(null);
    setRequestedQueueModule(null);
    requestAnimationFrame(() => {
      const target = inspectorTriggerRef.current;
      const isFocusable =
        target &&
        target.isConnected &&
        !(target as HTMLButtonElement).disabled &&
        (target.offsetParent !== null || target.getClientRects().length > 0);
      if (isFocusable) {
        target.focus();
      } else {
        const fallback = document.querySelector<HTMLElement>(
          '[data-inspector-toggle="true"], #nav-task-queue'
        );
        fallback?.focus();
      }
      inspectorTriggerRef.current = null;
    });
  }, []);

  const handleOpenQueueModule = useCallback(
    (modId?: 'bm' | 'page' | 'pixel') => {
      captureInspectorTrigger();
      clearPixelCorrection();
      if (modId) setRequestedQueueModule(modId);
      setInspectorMode('queue');
    },
    [captureInspectorTrigger, clearPixelCorrection]
  );

  const runtime = useWorkbenchRuntime({ onOpenTaskQueue: handleOpenQueueModule });
  const verified = Boolean(runtime.sessionContext);
  const accountName =
    runtime.accountInfo?.accountName || (runtime.accountInfo?.accountId ? 'FB 账号' : '待核验');

  const inspectorOpen = inspectorMode !== null;

  // Sync inspector & queue module on ANY navigation change (Sidebar, Dashboard card, __WB_QA__)
  const prevNavRef = useRef(runtime.activeNavId);
  useEffect(() => {
    if (prevNavRef.current === runtime.activeNavId) return;
    prevNavRef.current = runtime.activeNavId;
    setRequestedQueueModule(null);
    if (runtime.activeNavId !== 'pixel') {
      clearPixelCorrection();
    }
    if (inspectorModeRef.current && inspectorModeRef.current !== 'queue') {
      setInspectorMode(null);
    }
  }, [runtime.activeNavId, clearPixelCorrection]);

  const handleOpenInspector = useCallback(
    (mode: InspectorMode) => {
      captureInspectorTrigger();
      if (mode !== 'pixel-share') clearPixelCorrection();
      setInspectorMode(mode);
    },
    [captureInspectorTrigger, clearPixelCorrection]
  );

  const handleSwitchInspectorMode = useCallback(
    (mode: InspectorMode) => {
      if (mode !== 'pixel-share') clearPixelCorrection();
      setInspectorMode(mode);
    },
    [clearPixelCorrection]
  );

  const handleStartTargetCorrection = useCallback(
    (correction: PixelTargetCorrectionHandle) => {
      captureInspectorTrigger();
      setPixelCorrection(correction);
      setInspectorMode('pixel-share');
    },
    [captureInspectorTrigger]
  );

  const handleClearPixelCorrection = useCallback(() => {
    clearPixelCorrection();
  }, [clearPixelCorrection]);

  const handleToggleInspector = useCallback(() => {
    if (inspectorModeRef.current) {
      handleCloseInspector();
    } else {
      captureInspectorTrigger();
      setInspectorMode('queue');
    }
  }, [captureInspectorTrigger, handleCloseInspector]);

  const handleOpenTaskQueue = useCallback(
    (modId?: string) => {
      if (modId === 'bm' || modId === 'page' || modId === 'pixel') {
        captureInspectorTrigger();
        clearPixelCorrection();
        setRequestedQueueModule(modId);
        setInspectorMode('queue');
        return;
      }
      if (inspectorModeRef.current === 'queue') {
        handleCloseInspector();
      } else {
        captureInspectorTrigger();
        clearPixelCorrection();
        setRequestedQueueModule(null);
        setInspectorMode('queue');
      }
    },
    [captureInspectorTrigger, clearPixelCorrection, handleCloseInspector]
  );

  return (
    <TooltipProvider delayDuration={300}>
      {/* Edge-to-edge 100vh macOS 3-column Split View window */}
      <SidebarProvider
        defaultOpen
        style={{ '--sidebar-width': '216px' } as CSSProperties}
        className="flex h-screen min-h-0 w-screen overflow-hidden bg-[var(--apple-bg-base)] text-[var(--apple-label-primary)]"
      >
        <WorkbenchSidebar
          activeNavId={runtime.activeNavId}
          verified={verified}
          verificationState={runtime.verificationState}
          verificationReason={runtime.verificationMessage}
          accountName={accountName}
          activeOpsCount={runtime.opsCounts.active}
          pausedOpsCount={runtime.opsCounts.paused}
          queueOpen={inspectorMode === 'queue'}
          copyDiagnosticsStatus={runtime.copyDiagnosticsStatus}
          onNavigate={(id) => {
            runtime.navigate(id);
          }}
          onOpenTaskQueue={handleOpenTaskQueue}
          onCopyDiagnostics={() => void runtime.copyDiagnostics()}
        />

        <SidebarInset className="flex h-screen min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--apple-bg-base)]">
          <ResizablePanelGroup orientation="horizontal" className="h-screen min-w-0 flex-1">
            <ResizablePanel
              id="center-workspace"
              defaultSize={inspectorOpen ? '62%' : '100%'}
              minSize="48%"
              className="flex h-screen min-w-0 flex-col overflow-hidden"
            >
              <div
                id="workspace"
                tabIndex={-1}
                className="flex h-full min-h-0 w-full flex-col overflow-hidden outline-none"
              >
              <DashboardView
                visible={runtime.activeNavId === 'dashboard'}
                verificationState={runtime.verificationState}
                verificationMessage={runtime.verificationMessage}
                verifying={runtime.verifying}
                isBlockedAlert={runtime.isBlockedAlert}
                accountInfo={runtime.accountInfo}
                lastVerifiedAt={runtime.lastVerifiedAt}
                loadedCounts={runtime.loadedCounts}
                opsCounts={runtime.opsCounts}
                verified={verified}
                inspectorOpen={inspectorOpen}
                onVerify={() => void runtime.verify(false)}
                onCopyUid={() => void runtime.copyAccountUid()}
                onNavigate={(id) => runtime.navigate(id)}
                onOpenTaskQueue={handleOpenTaskQueue}
                onToggleInspector={handleToggleInspector}
              />

              <section
                id="feature-view"
                hidden={runtime.activeNavId === 'dashboard'}
                className={
                  runtime.activeNavId === 'dashboard'
                    ? 'hidden'
                    : 'flex h-full min-h-0 w-full flex-col overflow-hidden'
                }
              >
                <div
                  id="feature-root"
                  className="flex h-full min-h-0 w-full flex-col overflow-hidden"
                >
                  {runtime.activeNavId === 'bm' &&
                  runtime.session &&
                  runtime.sessionContext &&
                  runtime.sessionSignal &&
                  runtime.opsQueue ? (
                    <BmManagementView
                      key={`${runtime.mode}:${runtime.sessionContext.accountId}`}
                      session={runtime.session}
                      context={runtime.sessionContext}
                      mode={runtime.mode}
                      sessionSignal={runtime.sessionSignal}
                      opsQueue={runtime.opsQueue}
                      inspectorOpen={inspectorOpen}
                      inspectorMode={inspectorMode}
                      openOpsDrawer={handleOpenTaskQueue}
                      openVerificationDrawer={runtime.openVerificationDrawer}
                      reportLoadedCounts={runtime.reportLoadedCounts}
                      onModelChange={setBmModel}
                      onSelectionChange={setSelectedBms}
                      onOpenInspector={handleOpenInspector}
                      onToggleInspector={handleToggleInspector}
                    />
                  ) : null}

                  {runtime.activeNavId === 'page' &&
                  runtime.session &&
                  runtime.sessionContext &&
                  runtime.sessionSignal &&
                  runtime.opsQueue ? (
                    <PageManagementView
                      key={`page:${runtime.mode}:${runtime.sessionContext.accountId}`}
                      session={runtime.session}
                      context={runtime.sessionContext}
                      mode={runtime.mode}
                      sessionSignal={runtime.sessionSignal}
                      opsQueue={runtime.opsQueue}
                      inspectorOpen={inspectorOpen}
                      inspectorMode={inspectorMode}
                      openOpsDrawer={handleOpenTaskQueue}
                      openVerificationDrawer={runtime.openVerificationDrawer}
                      reportLoadedCounts={runtime.reportLoadedCounts}
                      onModelChange={setPageModel}
                      onSelectionChange={setSelectedPages}
                      onOpenInspector={handleOpenInspector}
                      onToggleInspector={handleToggleInspector}
                    />
                  ) : null}

                  {runtime.activeNavId === 'pixel' &&
                  runtime.session &&
                  runtime.sessionContext &&
                  runtime.sessionSignal &&
                  runtime.opsQueue ? (
                    <PixelManagementView
                      key={`pixel:${runtime.mode}:${runtime.sessionContext.accountId}`}
                      session={runtime.session}
                      context={runtime.sessionContext}
                      mode={runtime.mode}
                      sessionSignal={runtime.sessionSignal}
                      opsQueue={runtime.opsQueue}
                      inspectorOpen={inspectorOpen}
                      inspectorMode={inspectorMode}
                      openOpsDrawer={handleOpenTaskQueue}
                      openVerificationDrawer={runtime.openVerificationDrawer}
                      reportLoadedCounts={runtime.reportLoadedCounts}
                      onModelChange={setPixelModel}
                      onStartTargetCorrection={handleStartTargetCorrection}
                      onSelectionChange={setSelectedPixels}
                      onOpenInspector={handleOpenInspector}
                      onToggleInspector={handleToggleInspector}
                    />
                  ) : null}
                </div>
              </section>
              </div>
            </ResizablePanel>

            {inspectorOpen ? (
              <>
                <ResizableHandle
                  aria-label="调整工作区与右侧分栏宽度"
                  className="w-px bg-white/[0.08] transition-colors hover:bg-white/25 data-[separator=active]:bg-white/35"
                />
                <ResizablePanel
                  id="right-inspector"
                  defaultSize="38%"
                  minSize="26%"
                  maxSize="46%"
                  className="flex h-screen min-w-0 flex-col overflow-hidden"
                >
                  <RightInspectorPane
                    mode={inspectorMode}
                    activeNavId={runtime.activeNavId}
                    requestedQueueModule={requestedQueueModule}
                    opsQueue={runtime.opsQueue}
                    bmModel={bmModel}
                    pageModel={pageModel}
                    pixelModel={pixelModel}
                    pixelCorrection={pixelCorrection}
                    onClearPixelCorrection={handleClearPixelCorrection}
                    selectedBusinesses={selectedBms}
                    selectedPages={selectedPages}
                    selectedPixels={selectedPixels}
                    onClose={handleCloseInspector}
                    onSwitchMode={handleSwitchInspectorMode}
                    onOpenQueueModule={handleOpenQueueModule}
                    onOpenVerification={runtime.openVerificationDrawer}
                    fallbackLockedBatchIds={runtime.fallbackLockedBatchIds}
                  />
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
        </SidebarInset>
      </SidebarProvider>

      <TwoStepVerificationDialog
        challenge={runtime.verificationChallenge}
        onClose={runtime.closeVerificationDrawer}
      />

      <Toaster position="bottom-right" />
    </TooltipProvider>
  );
}

export default App;
