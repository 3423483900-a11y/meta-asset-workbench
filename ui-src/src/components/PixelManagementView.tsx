import { useEffect, useMemo, useRef, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from '@tanstack/react-table';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  GitFork,
  Loader2,
  PanelRight,
  Radar,
  RefreshCw,
  Search,
  SearchCode,
  Share2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { IdListScopeTextarea } from '@/components/IdListScopeTextarea';
import type { InspectorMode } from '@/components/RightInspectorPane';
import {
  copyTextToClipboard,
  createPixelWorkbench,
  formatClockTime,
  resolveHighestAccountRole,
} from '@/lib/ext-bridge';
import type {
  PixelRow,
  PixelTargetCorrectionHandle,
  PixelWorkbenchModel,
  PixelWorkbenchSnapshot,
} from '@ext/features/pixel-workbench.mjs';
import type { SessionContext, WorkbenchSession } from '@ext/session.mjs';
import type { OpsAggregator } from '@ext/ui/ops-drawer.mjs';

type SortKey = 'nameId' | 'linkedBm' | 'role' | 'verification';
type SortDir = 'asc' | 'desc';

interface PixelManagementViewProps {
  session: WorkbenchSession;
  context: SessionContext;
  mode: 'live' | 'fixture';
  sessionSignal: AbortSignal;
  opsQueue: OpsAggregator;
  inspectorOpen: boolean;
  inspectorMode: InspectorMode | null;
  openOpsDrawer: (moduleId?: string) => void;
  openVerificationDrawer: (info?: unknown) => void;
  reportLoadedCounts: (partial: { pixels?: number }) => void;
  onModelChange?: (model: PixelWorkbenchModel | null) => void;
  onStartTargetCorrection?: (correction: PixelTargetCorrectionHandle) => void;
  onSelectionChange: (selected: PixelRow[]) => void;
  onOpenInspector: (mode: InspectorMode) => void;
  onToggleInspector: () => void;
}

const PAGE_SIZE_OPTIONS = [20, 30, 50] as const;

function verificationDotClass(status?: string): string {
  if (status === 'granted') return 'bg-emerald-500';
  if (status === 'pending-accept' || status === 'accepted-pending') return 'bg-amber-400';
  return 'bg-white/30';
}

export function PixelManagementView({
  session,
  context,
  mode,
  sessionSignal,
  opsQueue,
  inspectorOpen,
  inspectorMode,
  openOpsDrawer,
  openVerificationDrawer,
  reportLoadedCounts,
  onModelChange,
  onStartTargetCorrection,
  onSelectionChange,
  onOpenInspector,
  onToggleInspector,
}: PixelManagementViewProps) {
  const modelRef = useRef<PixelWorkbenchModel | null>(null);
  const updateAbortRef = useRef<AbortController | null>(null);

  const [snap, setSnap] = useState<PixelWorkbenchSnapshot>({
    loaded: false,
    loading: false,
    statusMessage: '',
    pixels: [],
    filteredPixels: [],
    selectedPixels: [],
    selectedKeys: new Set<string>(),
  });
  const [searchText, setSearchText] = useState('');
  const [statusError, setStatusError] = useState('');
  const [updating, setUpdating] = useState(false);
  const [updatedSeq, setUpdatedSeq] = useState(0);
  const [lastUpdatedLabel, setLastUpdatedLabel] = useState('');

  // Scope popover state
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [updateScope, setUpdateScope] = useState<'all' | 'pixelIds' | 'bmIds'>('all');
  const [scopePixelIds, setScopePixelIds] = useState('');
  const [scopeBmIds, setScopeBmIds] = useState('');
  const [scopeError, setScopeError] = useState('');

  // Sortable columns
  const [sortKey, setSortKey] = useState<SortKey | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  // Pagination
  const [pageSize, setPageSize] = useState<number>(20);
  const [page, setPage] = useState<number>(1);

  useEffect(() => {
    const viewAbort = new AbortController();
    const model = createPixelWorkbench({
      session,
      adapter: session.adapter,
      context,
      mode,
      signal: viewAbort.signal,
      sessionSignal,
      opsQueue,
      openOpsDrawer: () => openOpsDrawer('pixel'),
      openVerificationDrawer,
      reportLoadedCounts,
      onCorrectTarget: ({ sourceBmId, batch }: { sourceBmId: string; batch: { id: string } }) => {
        const correction = model.beginTargetCorrection(sourceBmId, batch.id);
        onStartTargetCorrection?.(correction);
      },
    });
    modelRef.current = model;
    onModelChange?.(model);

    const sync = () => {
      const next = model.snapshot();
      setSnap({
        ...next,
        selectedKeys: new Set(next.selectedKeys),
      });
      onSelectionChange(next.selectedPixels);
    };

    const unsubscribe = model.subscribe(sync);
    sync();

    return () => {
      updateAbortRef.current?.abort();
      viewAbort.abort();
      unsubscribe();
      modelRef.current = null;
      onModelChange?.(null);
      onSelectionChange([]);
    };
  }, [
    context,
    mode,
    onModelChange,
    onSelectionChange,
    onStartTargetCorrection,
    openOpsDrawer,
    openVerificationDrawer,
    opsQueue,
    reportLoadedCounts,
    session,
    sessionSignal,
  ]);

  const sortedRows = useMemo(() => {
    const base = snap.filteredPixels;
    if (!sortKey) return base;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...base].sort((a, b) => {
      if (sortKey === 'nameId') {
        const av = `${a.name || ''}\0${a.pixelId}`;
        const bv = `${b.name || ''}\0${b.pixelId}`;
        return av.localeCompare(bv, 'zh-CN') * dir;
      }
      if (sortKey === 'linkedBm') {
        const av = a.linkedBmName || a.linkedBmId || '';
        const bv = b.linkedBmName || b.linkedBmId || '';
        return av.localeCompare(bv, 'zh-CN') * dir;
      }
      if (sortKey === 'role') {
        return resolveHighestAccountRole(a).localeCompare(resolveHighestAccountRole(b), 'zh-CN') * dir;
      }
      const av = a.verificationLabel || '权限待核验';
      const bv = b.verificationLabel || '权限待核验';
      return av.localeCompare(bv, 'zh-CN') * dir;
    });
  }, [snap.filteredPixels, sortKey, sortDir]);

  const totalItems = sortedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  const pageItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return sortedRows.slice(start, start + pageSize);
  }, [sortedRows, safePage, pageSize]);

  const selectedCount = snap.selectedPixels.length;
  const allPageSelected =
    pageItems.length > 0 && pageItems.every((row) => snap.selectedKeys.has(row.key));
  const allFilteredSelected =
    sortedRows.length > 0 && sortedRows.every((row) => snap.selectedKeys.has(row.key));

  const toggleSort = (key: SortKey) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortKey(null);
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="size-3 text-white/25" aria-hidden="true" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="size-3 text-[#f5f5f7]" aria-hidden="true" />
    ) : (
      <ArrowDown className="size-3 text-[#f5f5f7]" aria-hidden="true" />
    );
  };

  const runUpdate = async (
    scope: 'all' | 'pixelIds' | 'bmIds',
    opts?: { pixelIds?: string; bmIds?: string }
  ) => {
    const model = modelRef.current;
    if (!model) return;
    updateAbortRef.current?.abort();
    const ctrl = new AbortController();
    updateAbortRef.current = ctrl;

    setStatusError('');
    setScopeError('');
    setUpdating(true);
    try {
      const res = await model.updatePixels({
        scope,
        pixelIds: scope === 'pixelIds' ? opts?.pixelIds : undefined,
        bmIds: scope === 'bmIds' ? opts?.bmIds : undefined,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (!res.ok) {
        const msg = res.message || '拉取像素列表失败';
        if (popoverOpen) setScopeError(msg);
        else setStatusError(msg);
        return;
      }
      const hhmm = formatClockTime(Date.now());
      setLastUpdatedLabel(hhmm ? `更新于 ${hhmm}` : '已更新');
      setPopoverOpen(false);
      setPage(1);
    } catch (error) {
      if (!ctrl.signal.aborted) {
        const msg = error instanceof Error ? error.message : '拉取像素列表失败';
        if (popoverOpen) setScopeError(msg);
        else setStatusError(msg);
      }
    } finally {
      setUpdatedSeq((n) => n + 1);
      setUpdating(false);
    }
  };

  const handleCopyId = async (id: string) => {
    try {
      await copyTextToClipboard(id);
      toast.success(`已复制 ${id}`);
    } catch {
      toast.error('复制失败');
    }
  };

  const handleClearSelection = () => {
    const model = modelRef.current;
    if (!model) return;
    for (const key of [...model.snapshot().selectedKeys]) {
      model.selectPixelKey(key, false);
    }
  };

  const columns = useMemo<ColumnDef<PixelRow>[]>(
    () => [
      {
        id: 'select',
        header: () => (
          <input
            id="pixel-select-all"
            type="checkbox"
            aria-label="全选本页像素"
            checked={allPageSelected}
            onChange={(e) => {
              const model = modelRef.current;
              if (!model) return;
              for (const row of pageItems) {
                model.selectPixelKey(row.key, e.target.checked);
              }
            }}
            className="apple-checkbox"
          />
        ),
        cell: ({ row }) => {
          const item = row.original;
          return (
            <input
              type="checkbox"
              data-pixel-key={item.key}
              data-pixel-id={item.pixelId}
              data-bm-id={item.linkedBmId || ''}
              aria-label={`选择像素 ${item.pixelId}`}
              checked={snap.selectedKeys.has(item.key)}
              onChange={(e) => modelRef.current?.selectPixelKey(item.key, e.target.checked)}
              className="apple-checkbox"
            />
          );
        },
        size: 48,
      },
      {
        id: 'nameId',
        header: () => (
          <button
            type="button"
            onClick={() => toggleSort('nameId')}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:text-[var(--apple-label-primary)]"
          >
            <span>像素名称 / ID</span>
            {renderSortIcon('nameId')}
          </button>
        ),
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="group/cell flex flex-col gap-0.5 py-0.5">
              <span className="truncate text-[13px] font-medium leading-snug text-[var(--apple-label-primary)]">
                {item.name || '未命名像素'}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] leading-tight tabular-nums text-[var(--apple-label-secondary)]">
                <span>{item.pixelId}</span>
                <button
                  type="button"
                  title="复制像素 ID"
                  aria-label={`复制像素 ID ${item.pixelId}`}
                  onClick={() => void handleCopyId(item.pixelId)}
                  className="inline-flex size-5 items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--apple-label-secondary)] opacity-0 transition-opacity hover:bg-white/[0.10] hover:text-[var(--apple-label-primary)] focus-visible:opacity-100 group-hover/cell:opacity-100"
                >
                  <Copy className="size-3" />
                </button>
              </span>
            </div>
          );
        },
      },
      {
        id: 'linkedBm',
        header: () => (
          <button
            type="button"
            onClick={() => toggleSort('linkedBm')}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:text-[var(--apple-label-primary)]"
          >
            <span>关联 BM</span>
            {renderSortIcon('linkedBm')}
          </button>
        ),
        cell: ({ row }) => (
          <span className="text-[12.5px] text-[var(--apple-label-primary)]">
            {row.original.linkedBmName || row.original.linkedBmId || '—'}
          </span>
        ),
        size: 164,
      },
      {
        id: 'role',
        header: () => (
          <button
            type="button"
            onClick={() => toggleSort('role')}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:text-[var(--apple-label-primary)]"
          >
            <span>账户权限</span>
            {renderSortIcon('role')}
          </button>
        ),
        cell: ({ row }) => (
          <span className="text-[12.5px] text-[var(--apple-label-primary)]">
            {resolveHighestAccountRole(row.original)}
          </span>
        ),
        size: 124,
      },
      {
        id: 'verification',
        header: () => (
          <button
            type="button"
            onClick={() => toggleSort('verification')}
            className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:text-[var(--apple-label-primary)]"
          >
            <span>核验状态</span>
            {renderSortIcon('verification')}
          </button>
        ),
        cell: ({ row }) => {
          const item = row.original;
          return (
            <span
              title={item.verificationReason || undefined}
              className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--apple-label-primary)]"
            >
              <span
                className={`size-1.5 shrink-0 rounded-full ${verificationDotClass(item.verificationStatus)}`}
                aria-hidden="true"
              />
              <span>{item.verificationLabel || '权限待核验'}</span>
            </span>
          );
        },
        size: 140,
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allPageSelected, pageItems, snap.selectedKeys, sortKey, sortDir]
  );

  const table = useReactTable({
    data: pageItems,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const hasErrorAlert = Boolean(statusError);

  const toolbarBtnClass = (active: boolean) =>
    `inline-flex h-[28px] shrink-0 items-center gap-1 rounded-[6px] border-0 px-2 text-[12.5px] font-medium transition-all active:scale-[0.98] disabled:pointer-events-none disabled:opacity-30 ${
      active
        ? 'bg-white/[0.12] text-white hover:bg-white/[0.12] hover:text-white'
        : 'bg-transparent text-[var(--apple-label-primary)] hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]'
    }`;

  return (
    <section
      aria-label="像素管理"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--apple-bg-base)]"
    >
      {/* Single-line unified 52px macOS Window Toolbar */}
      <header
        role="toolbar"
        aria-label="像素操作工具栏"
        className="apple-material-toolbar flex h-[52px] shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] px-4"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="shrink-0 text-[15px] font-semibold tracking-tight text-[var(--apple-label-primary)]">
            像素管理
          </h1>

          <span className="h-4 w-px shrink-0 bg-white/[0.10]" aria-hidden="true" />

          <div
            data-has-selection={String(selectedCount > 0)}
            className="flex h-[26px] w-[90px] shrink-0 items-center justify-between rounded-[6px] bg-white/[0.06] px-2 text-[12px]"
          >
            <span
              id="pixel-selected-count"
              className="font-mono tabular-nums text-[rgba(235,235,245,0.85)]"
            >
              已选 {selectedCount}
            </span>
            <button
              id="pixel-selected-clear"
              type="button"
              aria-label="清空已选像素"
              title="清空已选"
              tabIndex={selectedCount > 0 ? 0 : -1}
              onClick={handleClearSelection}
              className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.12] hover:text-[var(--apple-label-primary)] ${
                selectedCount > 0 ? 'visible' : 'invisible pointer-events-none'
              }`}
            >
              <X className="size-3" />
            </button>
          </div>

          <div className="flex items-center gap-0.5">
            <Button
              id="pixel-action-share"
              type="button"
              variant="ghost"
              disabled={selectedCount < 1}
              onClick={() => onOpenInspector('pixel-share')}
              className={toolbarBtnClass(inspectorMode === 'pixel-share')}
            >
              <Share2 className="size-3.5 opacity-80" />
              <span>BM 间分享</span>
            </Button>

            <Button
              id="pixel-action-accept"
              type="button"
              variant="ghost"
              onClick={() => onOpenInspector('pixel-accept')}
              className={toolbarBtnClass(inspectorMode === 'pixel-accept')}
            >
              <CheckCircle className="size-3.5 opacity-80" />
              <span>待接受核验</span>
            </Button>

            <Button
              id="pixel-action-assign"
              type="button"
              variant="ghost"
              disabled={selectedCount < 1}
              onClick={() => onOpenInspector('pixel-assign')}
              className={toolbarBtnClass(inspectorMode === 'pixel-assign')}
            >
              <GitFork className="size-3.5 opacity-80" />
              <span>分配像素</span>
            </Button>

            <Button
              id="pixel-action-query"
              type="button"
              variant="ghost"
              onClick={() => onOpenInspector('pixel-query')}
              className={toolbarBtnClass(inspectorMode === 'pixel-query')}
            >
              <SearchCode className="size-3.5 opacity-80" />
              <span>分享查询</span>
            </Button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div className="relative w-[156px] shrink-0">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-[var(--apple-label-secondary)]"
              aria-hidden="true"
            />
            <input
              id="pixel-table-search"
              type="search"
              aria-label="搜索像素"
              autoComplete="off"
              value={searchText}
              onChange={(e) => {
                const val = e.target.value;
                setSearchText(val);
                modelRef.current?.setSearchText(val);
                setPage(1);
              }}
              placeholder="搜索像素名称或 ID"
              className="h-[28px] w-full rounded-[7px] border-0 bg-[rgba(118,118,128,0.24)] pr-2.5 pl-7 text-[12.5px] text-[var(--apple-label-primary)] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            />
          </div>

          <div className="inline-flex shrink-0 items-center overflow-hidden rounded-[7px]">
            <Button
              id="pixel-update-trigger"
              type="button"
              disabled={updating}
              aria-busy={updating ? 'true' : undefined}
              data-loading={updating ? 'true' : undefined}
              data-updated-seq={String(updatedSeq)}
              onClick={() => void runUpdate('all')}
              className="inline-flex h-[28px] items-center gap-1.5 rounded-none border-0 border-r border-black/15 bg-[#e5e5ea] px-2.5 text-[12.5px] font-medium text-[#111113] transition-colors hover:bg-white active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
            >
              {updating ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              <span>更新</span>
            </Button>

            <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
              <PopoverTrigger asChild>
                <Button
                  id="pixel-update-scope-trigger"
                  type="button"
                  disabled={updating}
                  aria-label="按范围筛选更新"
                  title="按范围筛选更新"
                  className="inline-flex h-[28px] items-center justify-center rounded-none border-0 bg-[#e5e5ea] px-1.5 text-[#111113] transition-colors hover:bg-white disabled:pointer-events-none disabled:opacity-50"
                >
                  <ChevronDown className="size-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                id="pixel-update-popover"
                align="end"
                sideOffset={6}
                aria-label="选择像素更新范围"
                className="apple-material-popover w-[272px] rounded-[12px] border border-white/[0.10] p-1.5 text-[var(--apple-label-primary)] outline-none"
              >
                <div className="flex flex-col gap-1">
                  <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-medium text-[var(--apple-label-secondary)]">
                    拉取范围
                  </div>

                  {(
                    [
                      { id: 'all', label: '全部像素' },
                      { id: 'pixelIds', label: '按像素 ID 指定' },
                      { id: 'bmIds', label: '按 BM ID 指定' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-scope={opt.id}
                      onClick={() => {
                        setUpdateScope(opt.id);
                        setScopeError('');
                      }}
                      className={`flex h-[30px] w-full items-center gap-2 rounded-[7px] border-0 px-2 text-left text-[12.5px] outline-none transition-colors focus-visible:bg-white/[0.12] focus-visible:ring-2 focus-visible:ring-white/70 ${
                        updateScope === opt.id
                          ? 'bg-white/[0.10] font-medium text-white'
                          : 'bg-transparent text-[rgba(235,235,245,0.85)] hover:bg-white/[0.06]'
                      }`}
                    >
                      <Check
                        className={`size-3.5 shrink-0 ${
                          updateScope === opt.id ? 'opacity-100' : 'opacity-0'
                        }`}
                      />
                      <span>{opt.label}</span>
                    </button>
                  ))}

                  {updateScope === 'pixelIds' ? (
                    <IdListScopeTextarea
                      id="pixel-update-pixel-ids"
                      ariaLabel="指定像素 ID"
                      value={scopePixelIds}
                      disabled={updating}
                      onChange={(next) => {
                        setScopePixelIds(next);
                        if (scopeError) setScopeError('');
                      }}
                      onSubmit={() =>
                        void runUpdate('pixelIds', {
                          pixelIds: scopePixelIds,
                          bmIds: scopeBmIds,
                        })
                      }
                    />
                  ) : null}

                  {updateScope === 'bmIds' ? (
                    <IdListScopeTextarea
                      id="pixel-update-bm-ids"
                      ariaLabel="指定 BM ID"
                      value={scopeBmIds}
                      disabled={updating}
                      onChange={(next) => {
                        setScopeBmIds(next);
                        if (scopeError) setScopeError('');
                      }}
                      onSubmit={() =>
                        void runUpdate('bmIds', {
                          pixelIds: scopePixelIds,
                          bmIds: scopeBmIds,
                        })
                      }
                    />
                  ) : null}

                  {scopeError ? (
                    <div className="mx-1.5 mt-1 flex items-start gap-1.5 rounded-[7px] bg-[#ff453a]/15 px-2 py-1.5 text-[11.5px] text-[var(--apple-label-primary)]">
                      <AlertTriangle className="mt-0.5 size-3 shrink-0 text-[#ff453a]" />
                      <span>{scopeError}</span>
                    </div>
                  ) : null}

                  <div className="mt-1 flex items-center justify-end gap-1.5 border-t border-white/[0.08] px-1 pt-1.5">
                    <Button
                      id="pixel-update-cancel"
                      type="button"
                      variant="ghost"
                      onClick={() => setPopoverOpen(false)}
                      className="h-[26px] rounded-[6px] border-0 bg-transparent px-2.5 text-[12px] font-medium text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]"
                    >
                      取消
                    </Button>
                    <Button
                      id="pixel-update-confirm"
                      type="button"
                      disabled={updating}
                      onClick={() =>
                        void runUpdate(updateScope, {
                          pixelIds: scopePixelIds,
                          bmIds: scopeBmIds,
                        })
                      }
                      className="inline-flex h-[26px] items-center gap-1 rounded-[6px] border-0 bg-[#e5e5ea] px-2.5 text-[12px] font-medium text-[#111113] transition-colors hover:bg-white disabled:opacity-50"
                    >
                      {updating ? <Loader2 className="size-3 animate-spin" /> : null}
                      <span>确定更新</span>
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>
          </div>

          {!inspectorOpen ? (
            <Button
              id="pixel-inspector-toggle"
              type="button"
              variant="ghost"
              size="icon-sm"
              data-inspector-toggle="true"
              aria-label="展开右侧分栏"
              aria-pressed="false"
              title="展开右侧分栏"
              onClick={onToggleInspector}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]"
            >
              <PanelRight className="size-4 shrink-0" />
            </Button>
          ) : null}
        </div>
      </header>

      <div
        id="pixel-status-line"
        role="alert"
        data-tone={hasErrorAlert ? 'error' : ''}
        hidden={!hasErrorAlert}
        className={
          hasErrorAlert
            ? 'flex shrink-0 items-center gap-2 border-b border-[#ff453a]/25 bg-[#ff453a]/10 px-4 py-2 text-[12.5px] text-[var(--apple-label-primary)]'
            : 'hidden'
        }
      >
        <AlertTriangle className="size-4 shrink-0 text-[#ff453a]" />
        <span>{statusError}</span>
      </div>

      {/* Edge-to-edge Full-Height Table Workspace */}
      <div
        id="pixel-workspace-panel"
        className="flex min-h-0 flex-1 flex-col bg-[var(--apple-bg-base)]"
      >
        {!snap.loaded ? (
          <div
            id="pixel-blank-state"
            className="flex flex-1 flex-col items-center justify-center gap-3 px-6"
          >
            <Radar className="size-8 text-white/20" aria-hidden="true" />
            <span className="text-[13px] text-[var(--apple-label-secondary)]">未加载数据</span>
            <Button
              type="button"
              variant="secondary"
              disabled={updating}
              onClick={() => void runUpdate('all')}
              className="inline-flex h-[28px] items-center gap-1.5 rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3.5 text-[12.5px] font-medium text-[var(--apple-label-primary)] transition-colors hover:bg-[rgba(120,120,128,0.34)] active:scale-[0.98] disabled:opacity-45"
            >
              {updating ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              <span>更新</span>
            </Button>
          </div>
        ) : sortedRows.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6">
            <span className="text-[13px] text-[var(--apple-label-secondary)]">暂无匹配像素</span>
          </div>
        ) : (
          <>
            <div
              tabIndex={0}
              role="region"
              aria-label="像素资产列表"
              className="min-h-0 flex-1 overflow-auto [&_[data-slot=table-container]]:overflow-visible"
            >
              <Table aria-label="像素资产列表" className="w-full border-collapse text-left">
                <TableHeader className="sticky top-0 z-10 bg-[var(--apple-bg-elevated)] [&_tr]:border-b [&_tr]:border-white/[0.08]">
                  {table.getHeaderGroups().map((headerGroup) => (
                    <TableRow
                      key={headerGroup.id}
                      className="border-b border-white/[0.08] hover:bg-transparent"
                    >
                      {headerGroup.headers.map((header) => (
                        <TableHead
                          key={header.id}
                          aria-sort={
                            header.column.id === 'select'
                              ? undefined
                              : sortKey === header.column.id
                                ? sortDir === 'asc'
                                  ? 'ascending'
                                  : 'descending'
                                : 'none'
                          }
                          style={
                            header.column.columnDef.size
                              ? { width: `${header.column.columnDef.size}px` }
                              : undefined
                          }
                          className={
                            header.column.id === 'select'
                              ? 'h-[30px] px-3 text-center text-[11.5px] font-medium text-[var(--apple-label-secondary)]'
                              : 'h-[30px] px-4 text-[11.5px] font-medium text-[var(--apple-label-secondary)]'
                          }
                        >
                          {header.isPlaceholder
                            ? null
                            : flexRender(header.column.columnDef.header, header.getContext())}
                        </TableHead>
                      ))}
                    </TableRow>
                  ))}
                </TableHeader>
                <TableBody>
                  {table.getRowModel().rows.map((row) => {
                    const isSelected = snap.selectedKeys.has(row.original.key);
                    return (
                      <TableRow
                        key={row.original.key}
                        data-state={isSelected ? 'selected' : undefined}
                        className="border-b border-white/[0.045] transition-colors odd:bg-white/[0.018] hover:bg-white/[0.045] data-[state=selected]:bg-white/[0.09]"
                      >
                        {row.getVisibleCells().map((cell) => (
                          <TableCell
                            key={cell.id}
                            className={
                              cell.column.id === 'select'
                                ? 'px-3 py-2 text-center align-middle'
                                : 'px-4 py-2 align-middle'
                            }
                          >
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        ))}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <footer
              id="pixel-pagination-bar"
              className="flex h-[32px] shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] bg-[var(--apple-bg-elevated)] px-4 text-[12px] text-[var(--apple-label-secondary)]"
            >
              <div className="flex items-center gap-3">
                <span
                  id="pixel-pagination-total"
                  className="font-mono tabular-nums text-[var(--apple-label-primary)]"
                >
                  共 {totalItems} 条
                </span>

                <label className="inline-flex items-center gap-1.5">
                  <span>每页</span>
                  <span className="relative inline-flex items-center">
                    <select
                      id="pixel-page-size"
                      aria-label="每页条数"
                      value={String(pageSize)}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPage(1);
                      }}
                      className="wb-pagination-size font-mono tabular-nums"
                    >
                      {PAGE_SIZE_OPTIONS.map((opt) => (
                        <option key={opt} value={String(opt)}>
                          {opt}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      className="pointer-events-none absolute right-1.5 size-3 text-[var(--apple-label-secondary)]"
                      aria-hidden="true"
                    />
                  </span>
                  <span>条</span>
                </label>

                <Button
                  id="pixel-select-page"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    const model = modelRef.current;
                    if (!model) return;
                    const nextChecked = !allPageSelected;
                    for (const row of pageItems) {
                      model.selectPixelKey(row.key, nextChecked);
                    }
                  }}
                  className="h-[22px] rounded-[5px] border-0 bg-transparent px-2 text-[11.5px] font-normal text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]"
                >
                  {allPageSelected ? '取消本页' : '全选本页'}
                </Button>

                <Button
                  id="pixel-select-all-filtered"
                  type="button"
                  variant="ghost"
                  onClick={() => modelRef.current?.selectAllVisible(!allFilteredSelected)}
                  className="h-[22px] rounded-[5px] border-0 bg-transparent px-2 text-[11.5px] font-normal text-[var(--apple-label-secondary)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]"
                >
                  {allFilteredSelected ? '取消全部' : '全选全部'}
                </Button>

                {lastUpdatedLabel ? (
                  <span className="hidden font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)] lg:inline">
                    {lastUpdatedLabel}
                  </span>
                ) : null}
              </div>

              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex h-[24px] items-center gap-0.5 rounded-[5px] border-0 bg-transparent px-2 text-[11.5px] font-normal text-[rgba(235,235,245,0.85)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)] disabled:pointer-events-none disabled:opacity-30"
                >
                  <ChevronLeft className="size-3.5" />
                  <span>上一页</span>
                </Button>
                <span className="min-w-[46px] text-center font-mono text-[11.5px] tabular-nums text-[var(--apple-label-primary)]">
                  {safePage} / {totalPages}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex h-[24px] items-center gap-0.5 rounded-[5px] border-0 bg-transparent px-2 text-[11.5px] font-normal text-[rgba(235,235,245,0.85)] transition-colors hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)] disabled:pointer-events-none disabled:opacity-30"
                >
                  <span>下一页</span>
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </footer>
          </>
        )}
      </div>
    </section>
  );
}
