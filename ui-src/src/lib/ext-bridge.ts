export { createEnvironment } from '@ext/environment.mjs';
export { WorkbenchSession } from '@ext/session.mjs';
export { CONNECTION_KEY, ENVIRONMENT_KEY, loadPreferences } from '@ext/runtime-config.mjs';
export { buildSanitizedDiagnosticsSummary, recordDiagnostic } from '@ext/session-diagnostics.mjs';
export {
  formatBmVerificationStatus,
  resolveHighestAccountRole,
} from '@ext/features/role-hierarchy.mjs';
export {
  BM_ADD_AD_ACCOUNT_ACCESS_LEVELS,
  BM_ADD_AD_ACCOUNT_MAX_ITEMS,
  BM_ADD_AD_ACCOUNT_MODE_LABELS,
  BM_ADD_AD_ACCOUNT_MODES,
  createBmAddAdAccountController,
} from '@ext/features/bm-add-ad-account.mjs';
export {
  BM_ADD_PAGE_MAX_ITEMS,
  BM_ADD_PAGE_MODE_LABELS,
  BM_ADD_PAGE_MODES,
  BM_CONNECT_MAX_ITEMS,
  BM_INVITE_MAX_ITEMS,
  BM_INVITE_ROLE_LABELS,
  BM_INVITE_ROLES,
  BM_REMOVE_AD_ACCOUNT_MAX_ITEMS,
  BM_REMOVE_MEMBER_MAX_ITEMS,
  createBmWorkbench,
  filterBmAdAccounts,
  filterBmPeopleAndInvites,
  parseNumericIdList,
  validateAddAssetSelection,
  validateRemoveAuthSelection,
} from '@ext/features/bm-workbench.mjs';
export {
  PAGE_AUTH_DEFAULT_PERMISSION_LABEL,
  PAGE_AUTH_MAX_ITEMS,
  PAGE_AUTH_MAX_TARGETS,
  createPageWorkbench,
  parsePageAuthTargets,
} from '@ext/features/page-workbench.mjs';
export {
  SHARE_PRECHECK_LABELS,
  createPixelWorkbench,
  splitPixelSelectionBySourceBm,
  validateAssignSelection,
} from '@ext/features/pixel-workbench.mjs';
export { permissionNames } from '@ext/features/receiver-permissions.mjs';
export {
  createOpsQueueAggregator,
  resolveModuleForKind,
} from '@ext/ui/ops-drawer.mjs';

import { buildSanitizedDiagnosticsSummary } from '@ext/session-diagnostics.mjs';

export const NAV_ITEMS = Object.freeze([
  Object.freeze({ id: 'dashboard', label: '仪表盘', group: 'primary' }),
  Object.freeze({ id: 'bm', label: 'BM 管理', group: 'assets' }),
  Object.freeze({ id: 'page', label: '主页管理', group: 'assets' }),
  Object.freeze({ id: 'pixel', label: '像素管理', group: 'assets' }),
]);

const VALID_DIAGNOSTICS_MODES = new Set(['live', 'fixture']);
const LOADED_COUNT_KEYS = ['businesses', 'pages', 'pixels', 'adAccounts', 'pendingAgreements'] as const;

export function resolveDiagnosticsChannel({
  mode,
  hasStoredGraph = false,
  identityVerified = false,
  lastErrorCode = null,
}: {
  mode?: string;
  hasStoredGraph?: boolean;
  identityVerified?: boolean;
  lastErrorCode?: string | null;
} = {}): string | null {
  if (lastErrorCode === 'CONFIG_UNAVAILABLE') return null;
  if (mode === 'fixture') return 'fixture';
  if (mode === 'live') {
    if (hasStoredGraph) return 'official-graph';
    if (identityVerified) return 'browser-session';
    return null;
  }
  return null;
}

export function buildDashboardDiagnosticsSnapshot({
  mode,
  channel = null,
  sessionContext = null,
  lastVerification = null,
  platformStop = null,
  opsAggregator = null,
  loadedCounts = null,
  generatedAt,
  now = Date.now,
}: {
  mode?: string;
  channel?: string | null;
  sessionContext?: { businesses?: unknown[] } | null;
  lastVerification?: { ok?: boolean } | null;
  platformStop?: { code?: string; retryAt?: number } | null;
  opsAggregator?: {
    snapshot?: () => { maxRetryAt?: number | null };
    getDiagnosticsBatchCounts?: () => unknown;
  } | null;
  loadedCounts?: Record<string, unknown> | null;
  generatedAt?: number;
  now?: () => number;
} = {}): unknown {
  const currentTime = now();
  const opsSnap = opsAggregator?.snapshot?.();
  const batchCounts = opsAggregator?.getDiagnosticsBatchCounts?.() ?? {
    total: 0,
    running: 0,
    paused: 0,
    completed: 0,
    abandoned: 0,
    pendingItems: 0,
    unverifiedItems: 0,
    failedItems: 0,
  };

  const identityVerified = sessionContext
    ? true
    : lastVerification && lastVerification.ok === false
      ? false
      : null;

  const stopRetryAt = Number.isFinite(platformStop?.retryAt) ? (platformStop?.retryAt as number) : null;
  const opsRetryAt = Number.isFinite(opsSnap?.maxRetryAt) ? (opsSnap?.maxRetryAt as number) : null;
  const retryAt = stopRetryAt ?? opsRetryAt;
  const throttled = Boolean(
    platformStop?.code === 'RATE_LIMITED' ||
      (stopRetryAt !== null && stopRetryAt > currentTime) ||
      (opsRetryAt !== null && opsRetryAt > currentTime)
  );

  const normalizedLoadedCounts: Record<string, number> = {};
  for (const key of LOADED_COUNT_KEYS) {
    const val = loadedCounts?.[key];
    normalizedLoadedCounts[key] = Number.isSafeInteger(val) && (val as number) >= 0 ? (val as number) : 0;
  }
  if (
    sessionContext &&
    Array.isArray(sessionContext.businesses) &&
    normalizedLoadedCounts.businesses === 0
  ) {
    normalizedLoadedCounts.businesses = sessionContext.businesses.length;
  }

  return buildSanitizedDiagnosticsSummary({
    generatedAt: Number.isSafeInteger(generatedAt) ? generatedAt : currentTime,
    mode: mode && VALID_DIAGNOSTICS_MODES.has(mode) ? mode : null,
    channel,
    identityVerified,
    throttled,
    retryAt,
    loadedCounts: normalizedLoadedCounts,
    batchCounts,
  });
}

export interface LoadedFeatureModule {
  id: string;
  label: string;
  mount?: (props: Record<string, unknown>) => unknown;
  hydrateOpsQueues?: (props: Record<string, unknown>) => unknown;
  fixtureHandlers?: unknown;
  contracts?: unknown;
}

export function getExtensionBaseUrl(): URL {
  // workbench.js sits inside extension/ui-dist/workbench.js, so extension root is ../
  return new URL(/* @vite-ignore */ '../', import.meta.url);
}

export async function readExtensionJSON<T = unknown>(relativePath: string): Promise<T> {
  const url = new URL(relativePath, getExtensionBaseUrl());
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('无法读取本地配置');
  }
  return response.json() as Promise<T>;
}

export async function loadWorkbenchFeatures(): Promise<LoadedFeatureModule[]> {
  const entries = await readExtensionJSON<Array<{ id?: string; module: string; contracts?: string }>>(
    'features/registry.json'
  );
  const localFile = (path: string, ext: string): URL => {
    if (typeof path !== 'string' || !/^\.\/(?:[\w-]+\/)*[\w.-]+$/.test(path) || !path.endsWith(ext)) {
      throw new Error('功能入口路径无效');
    }
    return new URL('features/' + path.replace(/^\.\//, ''), getExtensionBaseUrl());
  };

  return Promise.all(
    entries.map(async (entry) => {
      const modUrl = localFile(entry.module, '.mjs').href;
      const [ns, contracts] = await Promise.all([
        import(/* @vite-ignore */ modUrl) as Promise<{
          default: LoadedFeatureModule;
          fixtureHandlers?: unknown;
        }>,
        entry.contracts ? readExtensionJSON(localFile(entry.contracts, '.json').href) : null,
      ]);
      return { ...ns.default, fixtureHandlers: ns.fixtureHandlers, contracts };
    })
  );
}

interface ChromeStorageAreaShim {
  setAccessLevel(opts: { accessLevel: string }): Promise<void>;
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function createMemoryStorageArea(): ChromeStorageAreaShim {
  const store = new Map<string, unknown>();
  return {
    async setAccessLevel() {
      // No-op in local HTTP preview shim.
    },
    async get(keys) {
      if (keys == null) {
        return Object.fromEntries(store.entries());
      }
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: store.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (store.has(k)) out[k] = store.get(k);
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) {
        out[k] = store.has(k) ? store.get(k) : def;
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
      }
    },
  };
}

export interface StorageEnvironmentInfo {
  isPreviewShim: boolean;
  storageArea: ChromeStorageAreaShim;
  addChangeListener: (fn: (changes: Record<string, unknown>, area: string) => void) => () => void;
}

export function ensureRuntimeStorage(): StorageEnvironmentInfo {
  const g = globalThis as unknown as {
    chrome?: {
      storage?: {
        local?: ChromeStorageAreaShim;
        session?: ChromeStorageAreaShim;
        onChanged?: {
          addListener: (fn: (changes: Record<string, unknown>, area: string) => void) => void;
          removeListener?: (fn: (changes: Record<string, unknown>, area: string) => void) => void;
        };
      };
    };
  };

  if (g.chrome?.storage?.local) {
    const onChanged = g.chrome.storage.onChanged;
    return {
      isPreviewShim: false,
      storageArea: g.chrome.storage.local,
      addChangeListener: (fn) => {
        onChanged?.addListener(fn);
        return () => onChanged?.removeListener?.(fn);
      },
    };
  }

  // Only inject in-memory shim when opened via plain local HTTP preview (non-extension)
  const isHttpPreview =
    typeof location !== 'undefined' && location.protocol.startsWith('http');
  if (!isHttpPreview) {
    throw new Error('当前环境缺少 chrome.storage.local，请在 Chrome 扩展中打开。');
  }

  const localArea = createMemoryStorageArea();
  const sessionArea = createMemoryStorageArea();
  const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>();

  g.chrome = {
    storage: {
      local: localArea,
      session: sessionArea,
      onChanged: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
    },
  };

  return {
    isPreviewShim: true,
    storageArea: localArea,
    addChangeListener: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (globalThis.navigator?.clipboard?.writeText) {
    try {
      await globalThis.navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback to execCommand when unfocused or headless.
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand?.('copy');
  textarea.remove();
  if (!ok) {
    throw new Error('剪贴板不可用');
  }
}

export function formatDateTime(stamp: number | null | undefined): string {
  if (!Number.isFinite(stamp)) return '—';
  return new Date(stamp as number).toLocaleString('zh-CN', { hour12: false });
}

export function formatClockTime(stamp: number | null | undefined): string {
  if (!Number.isFinite(stamp)) return '';
  const d = new Date(stamp as number);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
