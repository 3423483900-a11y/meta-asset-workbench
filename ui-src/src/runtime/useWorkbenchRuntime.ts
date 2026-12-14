import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  CONNECTION_KEY,
  ENVIRONMENT_KEY,
  NAV_ITEMS,
  WorkbenchSession,
  buildDashboardDiagnosticsSnapshot,
  copyTextToClipboard,
  createEnvironment,
  createOpsQueueAggregator,
  ensureRuntimeStorage,
  loadPreferences,
  loadWorkbenchFeatures,
  readExtensionJSON,
  recordDiagnostic,
  resolveDiagnosticsChannel,
  type LoadedFeatureModule,
} from '@/lib/ext-bridge';
import type { SessionContext } from '@ext/session.mjs';
import type { OpsAggregator, OpsCounts, TwoStepChallengeInfo } from '@ext/ui/ops-drawer.mjs';

export type NavId = 'dashboard' | 'bm' | 'page' | 'pixel';
export type VerificationState = 'pending' | 'verified' | 'error';

export interface LoadedAssetCounts {
  businesses: number;
  businessesLoaded: boolean;
  pages: number;
  pagesLoaded: boolean;
  pixels: number;
  pixelsLoaded: boolean;
  adAccounts: number;
  pendingAgreements: number;
}

export interface WorkbenchRuntimeState {
  ready: boolean;
  initError: string;
  mode: 'live' | 'fixture';
  qaIdentity: 'A' | 'B';
  qaScenario: string;
  activeNavId: NavId;
  verificationState: VerificationState;
  verificationMessage: string;
  verifying: boolean;
  isBlockedAlert: boolean;
  sessionContext: SessionContext | null;
  lastVerifiedAt: number | null;
  accountInfo: Partial<SessionContext>;
  loadedCounts: LoadedAssetCounts;
  opsCounts: OpsCounts;
  copyDiagnosticsStatus: { text: string; tone: '' | 'ok' | 'error' };
  session: WorkbenchSession | null;
  sessionSignal: AbortSignal | null;
  opsQueue: OpsAggregator | null;
  verificationChallenge: TwoStepChallengeInfo | null;
  fallbackLockedBatchIds: ReadonlySet<string>;
  features: LoadedFeatureModule[];
  verify: (restore?: boolean) => Promise<void>;
  navigate: (navId: NavId, remember?: boolean) => void;
  openOpsDrawer: (moduleId?: string) => void;
  openVerificationDrawer: (info?: unknown) => void;
  closeVerificationDrawer: () => void;
  copyAccountUid: () => Promise<void>;
  copyDiagnostics: () => Promise<void>;
  reportLoadedCounts: (partial: Partial<Record<'businesses' | 'pages' | 'pixels' | 'adAccounts' | 'pendingAgreements', number>>) => void;
}

const VALID_MODES = new Set(['live', 'fixture']);
const INITIAL_OPS_COUNTS: OpsCounts = {
  total: 0,
  running: 0,
  paused: 0,
  completed: 0,
  abandoned: 0,
  active: 0,
  pendingItems: 0,
  unverifiedItems: 0,
  failedItems: 0,
};

const INITIAL_LOADED_COUNTS: LoadedAssetCounts = {
  businesses: 0,
  businessesLoaded: false,
  pages: 0,
  pagesLoaded: false,
  pixels: 0,
  pixelsLoaded: false,
  adAccounts: 0,
  pendingAgreements: 0,
};

export function useWorkbenchRuntime(opts?: {
  onOpenTaskQueue?: (moduleId?: 'bm' | 'page' | 'pixel') => void;
}): WorkbenchRuntimeState {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState('');
  const [mode, setMode] = useState<'live' | 'fixture'>('live');
  const [qaIdentity, setQaIdentity] = useState<'A' | 'B'>('A');
  const [qaScenario, setQaScenario] = useState('verified');
  const [activeNavId, setActiveNavId] = useState<NavId>('dashboard');
  const [verificationState, setVerificationState] = useState<VerificationState>('pending');
  const [verificationMessage, setVerificationMessage] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [isBlockedAlert, setIsBlockedAlert] = useState(false);
  const [sessionContext, setSessionContext] = useState<SessionContext | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<number | null>(null);
  const [accountInfo, setAccountInfo] = useState<Partial<SessionContext>>({});
  const [loadedCounts, setLoadedCounts] = useState<LoadedAssetCounts>(INITIAL_LOADED_COUNTS);
  const [opsCounts, setOpsCounts] = useState<OpsCounts>(INITIAL_OPS_COUNTS);
  const [copyDiagnosticsStatus, setCopyDiagnosticsStatus] = useState<{
    text: string;
    tone: '' | 'ok' | 'error';
  }>({ text: '', tone: '' });
  const [featuresState, setFeaturesState] = useState<LoadedFeatureModule[]>([]);
  const [sessionSignal, setSessionSignal] = useState<AbortSignal | null>(null);
  const [verificationChallenge, setVerificationChallenge] =
    useState<TwoStepChallengeInfo | null>(null);
  const [fallbackLockedBatchIds, setFallbackLockedBatchIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  // Mutable refs for synchronous access by callbacks & __WB_QA__
  const modeRef = useRef<'live' | 'fixture'>('live');
  const identityRef = useRef<'A' | 'B'>('A');
  const scenarioRef = useRef<string>('verified');
  const activeNavRef = useRef<NavId>('dashboard');
  const sessionRef = useRef<WorkbenchSession | null>(null);
  const opsAggregatorRef = useRef<OpsAggregator | null>(null);
  const onOpenTaskQueueRef = useRef(opts?.onOpenTaskQueue);
  onOpenTaskQueueRef.current = opts?.onOpenTaskQueue;
  const storageAreaRef = useRef<ReturnType<typeof ensureRuntimeStorage>['storageArea'] | null>(null);
  const featuresRef = useRef<LoadedFeatureModule[]>([]);
  const sessionLifeRef = useRef<AbortController | null>(null);
  const lastVerificationRef = useRef<Record<string, unknown> | null>(null);
  const activeChannelRef = useRef<string | null>(null);
  const loadedCountsRef = useRef<LoadedAssetCounts>(INITIAL_LOADED_COUNTS);

  const viewKey = useCallback(() => {
    const accountId = sessionRef.current?.context?.accountId;
    return accountId ? ['meta.workbench.v2.view', modeRef.current, accountId].join('.') : '';
  }, []);

  const reportLoadedCounts = useCallback(
    (
      partial: Partial<
        Record<'businesses' | 'pages' | 'pixels' | 'adAccounts' | 'pendingAgreements', number>
      > = {}
    ) => {
      setLoadedCounts((prev) => {
        const next: LoadedAssetCounts = { ...prev };
        if (Number.isSafeInteger(partial.businesses) && (partial.businesses as number) >= 0) {
          next.businesses = partial.businesses as number;
          next.businessesLoaded = true;
        }
        if (Number.isSafeInteger(partial.pages) && (partial.pages as number) >= 0) {
          next.pages = partial.pages as number;
          next.pagesLoaded = true;
        }
        if (Number.isSafeInteger(partial.pixels) && (partial.pixels as number) >= 0) {
          next.pixels = partial.pixels as number;
          next.pixelsLoaded = true;
        }
        if (Number.isSafeInteger(partial.adAccounts) && (partial.adAccounts as number) >= 0) {
          next.adAccounts = partial.adAccounts as number;
        }
        if (
          Number.isSafeInteger(partial.pendingAgreements) &&
          (partial.pendingAgreements as number) >= 0
        ) {
          next.pendingAgreements = partial.pendingAgreements as number;
        }
        loadedCountsRef.current = next;
        return next;
      });
    },
    []
  );

  const navigate = useCallback(
    (navId: NavId, remember = true) => {
      const valid = NAV_ITEMS.some((item) => item.id === navId) ? navId : 'dashboard';
      const hasSession = Boolean(sessionRef.current?.context);
      const nextNav: NavId = valid !== 'dashboard' && !hasSession ? 'dashboard' : valid;

      activeNavRef.current = nextNav;
      setActiveNavId(nextNav);

      const key = viewKey();
      if (key && remember) {
        try {
          localStorage.setItem(key, nextNav === 'dashboard' ? '' : nextNav);
        } catch {
          // Ignore storage quota errors in restricted preview.
        }
      }
    },
    [viewKey]
  );

  const openOpsDrawer = useCallback((moduleId?: string) => {
    const target =
      moduleId === 'bm' || moduleId === 'page' || moduleId === 'pixel'
        ? moduleId
        : activeNavRef.current !== 'dashboard'
          ? activeNavRef.current
          : 'bm';
    onOpenTaskQueueRef.current?.(target);
  }, []);

  const openVerificationDrawer = useCallback((info?: unknown) => {
    if (info && typeof info === 'object') {
      const raw = info as TwoStepChallengeInfo;
      const batchId = typeof raw.batchId === 'string' ? raw.batchId.trim() : '';
      if (batchId) {
        setFallbackLockedBatchIds((prev) => {
          if (!prev.has(batchId)) return prev;
          const next = new Set(prev);
          next.delete(batchId);
          return next;
        });
      }
      const originalOnLockedOrFallback = raw.onLockedOrFallback;
      setVerificationChallenge({
        ...raw,
        onLockedOrFallback: (cbInfo) => {
          const lockedId =
            (typeof cbInfo?.batchId === 'string' && cbInfo.batchId.trim()) || batchId;
          if (lockedId) {
            setFallbackLockedBatchIds((prev) => {
              if (prev.has(lockedId)) return prev;
              const next = new Set(prev);
              next.add(lockedId);
              return next;
            });
          }
          originalOnLockedOrFallback?.(cbInfo);
        },
      });
    } else {
      setVerificationChallenge(null);
    }
  }, []);

  const closeVerificationDrawer = useCallback(() => {
    setVerificationChallenge(null);
  }, []);

  const verify = useCallback(
    async (restore = false) => {
      const session = sessionRef.current;
      const opsAggregator = opsAggregatorRef.current;
      const storageArea = storageAreaRef.current;
      if (!session || !opsAggregator || !storageArea) return;

      setVerificationChallenge(null);
      setFallbackLockedBatchIds(new Set());
      sessionLifeRef.current?.abort();
      const lifecycle = new AbortController();
      sessionLifeRef.current = lifecycle;
      setSessionSignal(lifecycle.signal);
      lifecycle.signal.addEventListener('abort', () => setVerificationChallenge(null), {
        once: true,
      });

      session.invalidate();
      setSessionContext(null);
      opsAggregator.setScope(null);

      const resetCounts: LoadedAssetCounts = { ...INITIAL_LOADED_COUNTS };
      loadedCountsRef.current = resetCounts;
      setLoadedCounts(resetCounts);

      const currentMode = modeRef.current;
      const currentIdentity = identityRef.current;
      const currentScenario = scenarioRef.current;

      const selection =
        currentMode === 'fixture'
          ? { mode: currentMode, role: currentIdentity, scenario: currentScenario }
          : { mode: currentMode };

      navigate('dashboard', false);
      setAccountInfo({});
      setVerificationState('pending');
      setVerificationMessage('');
      setIsBlockedAlert(false);
      setVerifying(true);

      activeChannelRef.current = resolveDiagnosticsChannel({
        mode: currentMode,
        hasStoredGraph: false,
        identityVerified: false,
      });

      let hasStoredGraph = false;
      let configReadFailed = false;
      if (currentMode === 'live') {
        try {
          const stored = (await storageArea.get(CONNECTION_KEY))?.[CONNECTION_KEY];
          hasStoredGraph = Boolean(stored);
        } catch {
          configReadFailed = true;
        }
      }

      const saved = storageArea
        .set({
          [ENVIRONMENT_KEY]: {
            mode: currentMode,
            identity: currentIdentity,
            scenario: currentScenario,
          },
        })
        .catch(() => null);

      const result = configReadFailed
        ? { ok: false, code: 'CONFIG_UNAVAILABLE', message: '无法读取本地 Graph 授权配置' }
        : await session.verify(selection, lifecycle.signal);
      await saved;
      if (lifecycle.signal.aborted) return;

      lastVerificationRef.current = result as unknown as Record<string, unknown>;
      setVerifying(false);

      const nextState: VerificationState = result.ok ? 'verified' : 'error';
      setVerificationState(nextState);
      setSessionContext(session.context);
      setLastVerifiedAt(session.lastVerifiedAt);

      const info = result.context ?? result.account ?? {};
      setAccountInfo(info);

      activeChannelRef.current = resolveDiagnosticsChannel({
        mode: currentMode,
        hasStoredGraph,
        identityVerified: Boolean(session.context),
        lastErrorCode: result.ok ? null : (result.code ?? null),
      });

      if (result.ok && result.context) {
        const bmCount = result.context.businesses?.length ?? 0;
        const nextCounts: LoadedAssetCounts = {
          ...INITIAL_LOADED_COUNTS,
          businesses: bmCount,
          businessesLoaded: true,
        };
        loadedCountsRef.current = nextCounts;
        setLoadedCounts(nextCounts);

        opsAggregator.setScope({
          mode: currentMode,
          accountId: result.context.accountId,
        });

        for (const feature of featuresRef.current) {
          feature.hydrateOpsQueues?.({
            session,
            adapter: session.adapter,
            context: session.context,
            mode: currentMode,
            sessionSignal: lifecycle.signal,
            opsQueue: opsAggregator,
            openOpsDrawer: (modId?: string) => openOpsDrawer(modId),
            openVerificationDrawer: (vInfo: unknown) => openVerificationDrawer(vInfo),
          });
        }

        // Normal verified state: zero explanatory alert banner
        setVerificationMessage('');
        setIsBlockedAlert(false);
      } else {
        const errMessage =
          result.code === 'CONFIG_UNAVAILABLE'
            ? `${result.message}（CONFIG_UNAVAILABLE）`
            : result.message || '身份核验失败';
        setVerificationMessage(errMessage);
        setIsBlockedAlert(true);
      }

      recordDiagnostic({
        operation: 'verifyIdentity',
        stage: result.ok ? 'verified' : 'failed',
        channel: activeChannelRef.current ?? undefined,
        mode: currentMode,
        errorCode: result.ok ? undefined : result.code,
        identityVerified: Boolean(result.ok),
        throttled: result.code === 'RATE_LIMITED',
        retryAt: Number.isFinite(result.retryAt) ? result.retryAt : undefined,
        itemCount: loadedCountsRef.current.businesses,
        ok: Boolean(result.ok),
      });

      setOpsCounts({ ...opsAggregator.snapshot().counts });

      if (result.ok && restore) {
        try {
          const remembered = localStorage.getItem(viewKey());
          if (
            remembered &&
            NAV_ITEMS.some((item) => item.id === remembered && item.id !== 'dashboard')
          ) {
            navigate(remembered as NavId, false);
          }
        } catch {
          // Ignore storage read errors.
        }
      }
    },
    [navigate, openOpsDrawer, openVerificationDrawer, viewKey]
  );

  const copyAccountUid = useCallback(async () => {
    const accountId = sessionRef.current?.context?.accountId;
    if (!accountId) return;
    try {
      await copyTextToClipboard(accountId);
      toast.success(`已复制 UID ${accountId}`);
    } catch {
      toast.error('复制 UID 失败');
    }
  }, []);

  const copyDiagnostics = useCallback(async () => {
    const session = sessionRef.current;
    const opsAggregator = opsAggregatorRef.current;
    try {
      const summary = buildDashboardDiagnosticsSnapshot({
        mode: modeRef.current,
        channel: activeChannelRef.current,
        sessionContext: session?.context ?? null,
        lastVerification: lastVerificationRef.current,
        platformStop: session?.adapter?.platformStops?.current?.() ?? null,
        opsAggregator: opsAggregator ?? null,
        loadedCounts: {
          businesses: loadedCountsRef.current.businesses,
          pages: loadedCountsRef.current.pages,
          pixels: loadedCountsRef.current.pixels,
          adAccounts: loadedCountsRef.current.adAccounts,
          pendingAgreements: loadedCountsRef.current.pendingAgreements,
        },
      });
      await copyTextToClipboard(JSON.stringify(summary, null, 2));
      setCopyDiagnosticsStatus({ text: '已复制', tone: 'ok' });
      toast.success('排障日志已复制');
    } catch (error) {
      const msg = error instanceof Error ? error.message : '剪贴板不可用';
      setCopyDiagnosticsStatus({ text: `复制失败：${msg}`, tone: 'error' });
      toast.error(`复制失败：${msg}`);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let removeStorageListener: (() => void) | null = null;
    let unsubOps: (() => void) | null = null;

    const handlePageHide = () => {
      sessionLifeRef.current?.abort();
    };
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void verify(true);
      }
    };

    async function bootstrap() {
      try {
        const storageEnv = ensureRuntimeStorage();
        storageAreaRef.current = storageEnv.storageArea;
        await storageEnv.storageArea.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

        const features = await loadWorkbenchFeatures();
        if (disposed) return;
        featuresRef.current = features;
        setFeaturesState(features);

        const environment = await createEnvironment({
          readJSON: readExtensionJSON,
          features,
          storageArea: storageEnv.storageArea,
        });
        if (disposed) return;

        const session = new WorkbenchSession(environment.adapterFor);
        sessionRef.current = session;

        const opsAggregator = createOpsQueueAggregator();
        opsAggregatorRef.current = opsAggregator;

        unsubOps = opsAggregator.subscribe(() => {
          const nextSnap = opsAggregator.snapshot();
          setOpsCounts({ ...nextSnap.counts });
          setFallbackLockedBatchIds((prev) => {
            if (prev.size === 0) return prev;
            let changed = false;
            const next = new Set(prev);
            for (const entry of nextSnap.entries ?? []) {
              if (entry.activeChallenge && entry.batch?.id && next.has(entry.batch.id)) {
                next.delete(entry.batch.id);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        });

        let initialMode: 'live' | 'fixture' = 'live';
        let initialIdentity: 'A' | 'B' = 'A';
        let initialScenario = 'verified';

        if (storageEnv.isPreviewShim) {
          initialMode = 'fixture';
          initialIdentity = 'A';
          initialScenario = 'verified';
        } else {
          const prefs = await loadPreferences(storageEnv.storageArea, localStorage);
          if (prefs?.mode && VALID_MODES.has(prefs.mode)) {
            initialMode = prefs.mode as 'live' | 'fixture';
          }
          if (prefs?.identity === 'B') initialIdentity = 'B';
          if (typeof prefs?.scenario === 'string' && prefs.scenario) {
            initialScenario = prefs.scenario;
          }
        }

        modeRef.current = initialMode;
        identityRef.current = initialIdentity;
        scenarioRef.current = initialScenario;
        setMode(initialMode);
        setQaIdentity(initialIdentity);
        setQaScenario(initialScenario);

        // Expose __WB_QA__ automation hook
        const qaApi = {
          getState: () => ({
            mode: modeRef.current,
            identity: identityRef.current,
            scenario: scenarioRef.current,
            activeNavId: activeNavRef.current,
            verified: Boolean(sessionRef.current?.context),
          }),
          setEnvironment: async ({
            mode: nextMode,
            identity: nextIdentity,
            scenario: nextScenario,
          }: { mode?: string; identity?: string; scenario?: string } = {}) => {
            if (nextMode && VALID_MODES.has(nextMode)) {
              modeRef.current = nextMode as 'live' | 'fixture';
              setMode(nextMode as 'live' | 'fixture');
            }
            if (nextIdentity === 'A' || nextIdentity === 'B') {
              identityRef.current = nextIdentity;
              setQaIdentity(nextIdentity);
            }
            if (typeof nextScenario === 'string' && nextScenario) {
              scenarioRef.current = nextScenario;
              setQaScenario(nextScenario);
            }
            await verify(false);
            return qaApi.getState();
          },
          verify: (restore = false) => verify(restore),
          navigate: (navId: NavId, remember = true) => navigate(navId, remember),
        };
        (globalThis as unknown as Record<string, unknown>).__WB_QA__ = qaApi;

        removeStorageListener = storageEnv.addChangeListener((changes, area) => {
          if (area === 'local' && Object.hasOwn(changes, CONNECTION_KEY) && modeRef.current === 'live') {
            void verify(false);
          }
        });

        window.addEventListener('pagehide', handlePageHide);
        window.addEventListener('pageshow', handlePageShow);

        setReady(true);
        await verify(true);
      } catch (error) {
        if (disposed) return;
        const msg = error instanceof Error ? error.message : String(error);
        setInitError(msg);
        setVerificationState('error');
        setVerificationMessage(`无法加载工作台配置：${msg}`);
        setIsBlockedAlert(true);
        setReady(true);
      }
    }

    void bootstrap();

    return () => {
      disposed = true;
      sessionLifeRef.current?.abort();
      unsubOps?.();
      removeStorageListener?.();
      opsAggregatorRef.current?.clear();
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [navigate, verify]);

  return {
    ready,
    initError,
    mode,
    qaIdentity,
    qaScenario,
    activeNavId,
    verificationState,
    verificationMessage,
    verifying,
    isBlockedAlert,
    sessionContext,
    lastVerifiedAt,
    accountInfo,
    loadedCounts,
    opsCounts,
    copyDiagnosticsStatus,
    session: sessionRef.current,
    sessionSignal,
    opsQueue: opsAggregatorRef.current,
    verificationChallenge,
    fallbackLockedBatchIds,
    features: featuresState,
    verify,
    navigate,
    openOpsDrawer,
    openVerificationDrawer,
    closeVerificationDrawer,
    copyAccountUid,
    copyDiagnostics,
    reportLoadedCounts,
  };
}
