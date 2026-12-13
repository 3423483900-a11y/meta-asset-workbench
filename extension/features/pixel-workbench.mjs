import { deriveBmContext } from '../session.mjs';
import { openAcceptWorkbench } from './accept-workbench.mjs';
import { readAssetList } from './asset-list.mjs';
import { openAssignWorkbench } from './assign-workbench.mjs';
import { parseNumericIdList } from './id-list.mjs';
import { readReceiverPermissions } from './receiver-permissions.mjs';
import { openShareWorkbench } from './share-workbench.mjs';
import { createBudgetYielder, runWithConcurrency } from '../task-scheduler.mjs';

export { parseNumericIdList };

const numericId = value => typeof value === 'string' && /^\d+$/.test(value);
const globalStopCodes = new Set([
  'AUTH_MISSING',
  'AUTH_EXPIRED',
  'IDENTITY_UNVERIFIED',
  'LOGIN_REQUIRED',
  'RATE_LIMITED',
  'SECURITY_CHALLENGE'
]);
const rights = { advertise: '投放广告', analyzeEvents: '查看、分析事件数据' };

export const VERIFICATION_LABELS = Object.freeze({
  granted: '已具备权限',
  'pending-accept': '待 B 接受',
  'accepted-pending': '已接受，待验证',
  unverified: '权限待核验'
});

export const SHARE_PRECHECK_LABELS = Object.freeze({
  missing: '可提交',
  granted: '已具备权限·跳过',
  pending: '待 B 接受·跳过',
  unverified: '权限待核验·暂缓'
});

/** Group selected pixels by their linked source BM ID so each batch strictly targets a single source BM. */
export function splitPixelSelectionBySourceBm(selectedPixels) {
  const groups = new Map();
  const seenPerBm = new Map();
  for (const row of Array.isArray(selectedPixels) ? selectedPixels : []) {
    const sourceBmId = row?.linkedBmId;
    const pixelId = row?.pixelId ?? row?.businessId;
    if (!numericId(sourceBmId) || !numericId(pixelId)) continue;
    if (!groups.has(sourceBmId)) {
      groups.set(sourceBmId, {
        sourceBmId,
        sourceBmName: typeof row?.linkedBmName === 'string' ? row.linkedBmName : '',
        pixels: []
      });
      seenPerBm.set(sourceBmId, new Set());
    }
    const seen = seenPerBm.get(sourceBmId);
    if (seen.has(pixelId)) continue;
    seen.add(pixelId);
    groups.get(sourceBmId).pixels.push(
      Object.freeze({
        pixelId,
        name: typeof row?.name === 'string' ? row.name : '',
        linkedBmId: sourceBmId,
        linkedBmName: groups.get(sourceBmId).sourceBmName
      })
    );
  }
  return Object.freeze(
    [...groups.values()].map(group =>
      Object.freeze({
        sourceBmId: group.sourceBmId,
        sourceBmName: group.sourceBmName,
        pixels: Object.freeze(group.pixels)
      })
    )
  );
}

/** Classify share precheck evidence into the 4 explicit states with fail-closed handling for unknown fields. */
export function classifyShareEvidenceStatus(data, input) {
  if (!data || data.sourceBmId !== input?.sourceBmId || data.targetBmId !== input?.targetBmId || data.pixelId !== input?.pixelId) {
    return {
      state: 'unverified',
      label: SHARE_PRECHECK_LABELS.unverified,
      reason: '权限待核验 · 证据未对应来源、目标和像素业务编号'
    };
  }
  const permissions = data.permissions ?? {};
  if (Object.keys(rights).every(key => permissions[key] === true)) {
    return {
      state: 'granted',
      label: SHARE_PRECHECK_LABELS.granted,
      reason: '已具备权限'
    };
  }
  const agreement = data.pendingAgreement;
  const hasAgreementScope =
    numericId(agreement?.sourceBmId) &&
    numericId(agreement?.targetBmId) &&
    typeof agreement?.agreementId === 'string' &&
    Boolean(agreement.agreementId.trim()) &&
    agreement.status === 'pending' &&
    Array.isArray(agreement.pixelIds);
  if (
    hasAgreementScope &&
    agreement.sourceBmId === input.sourceBmId &&
    agreement.targetBmId === input.targetBmId &&
    agreement.pixelIds.includes(input.pixelId)
  ) {
    return {
      state: 'pending',
      label: SHARE_PRECHECK_LABELS.pending,
      reason: '待 B 接受 · 共享协议 ' + agreement.agreementId
    };
  }
  const missing = Object.keys(rights).filter(key => permissions[key] === false);
  if (agreement !== null) {
    return {
      state: 'unverified',
      label: SHARE_PRECHECK_LABELS.unverified,
      reason: '权限待核验 · 缺少该像素与目标 BM 的待接受协议核验依据'
    };
  }
  if (!missing.length) {
    return {
      state: 'unverified',
      label: SHARE_PRECHECK_LABELS.unverified,
      reason: '权限待核验 · 权限明细不足'
    };
  }
  return {
    state: 'missing',
    label: SHARE_PRECHECK_LABELS.missing,
    reason: '缺少' + missing.map(key => rights[key]).join('、')
  };
}

/** Enforce granted-only eligibility and single-BM scope before entering ad-account assignment. */
export function validateAssignSelection(selectedPixels) {
  const list = Array.isArray(selectedPixels) ? selectedPixels : [];
  if (!list.length) {
    return { ok: false, code: 'EMPTY_SELECTION', message: '请先在像素表格中勾选至少 1 个「已具备权限」的像素' };
  }
  const ineligible = list.filter(row => row?.verificationStatus !== 'granted');
  if (ineligible.length) {
    return {
      ok: false,
      code: 'INELIGIBLE_PIXELS',
      ineligible,
      message: `所选像素中有 ${ineligible.length} 项尚未确认「已具备权限」（含待 B 接受或权限待核验），请取消勾选后再分配。`
    };
  }
  const groups = splitPixelSelectionBySourceBm(list);
  if (!groups.length) {
    return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '所选像素缺少可核实的关联 BM 编号' };
  }
  if (groups.length > 1) {
    return {
      ok: false,
      code: 'MULTI_BM_SELECTION',
      groups,
      bmIds: groups.map(group => group.sourceBmId),
      message: `当前勾选跨越了 ${groups.length} 个关联 BM，单次分配仅支持同一关联 BM，请按 BM 选定后继续。`
    };
  }
  const [single] = groups;
  return {
    ok: true,
    targetBmId: single.sourceBmId,
    targetBmName: single.sourceBmName,
    pixels: single.pixels
  };
}

/** Build ADR-0005 native Meta settings guidance URL for /legal/technology_terms confirmation. */
export function buildNativeTermsGuidance(bmId) {
  const safeBmId = numericId(bmId) ? bmId : '';
  return {
    url: safeBmId
      ? `https://business.facebook.com/latest/settings/events_dataset_and_pixel?business_id=${safeBmId}`
      : 'https://business.facebook.com/latest/settings/events_dataset_and_pixel',
    termsPath: '/legal/technology_terms',
    message:
      '浏览器会话通道暂不支持直接提交接受，请前往 Meta 原生 BM 设置页确认 /legal/technology_terms 条款后返回工作台点击「刷新核验」。'
  };
}

function pixelKey(bmId, pixelId) {
  return `${bmId}:${pixelId}`;
}

function resolveBusinesses(context) {
  if (Array.isArray(context?.businesses) && context.businesses.length > 0) {
    return context.businesses.filter(entry => numericId(entry?.id));
  }
  if (numericId(context?.bmId)) {
    return [{ id: context.bmId, name: typeof context?.bmName === 'string' ? context.bmName : '' }];
  }
  return [];
}

/**
 * Create the V2 unified Pixel Management domain controller.
 * Keeps initial state blank with zero automatic network requests until updatePixels() is called.
 */
export function createPixelWorkbench({
  session = null,
  adapter = null,
  adapterForBm = null,
  context,
  sessionSignal,
  storage = globalThis.localStorage,
  locks = globalThis.window?.navigator?.locks,
  clock = undefined,
  random = Math.random,
  opsQueue = null,
  reportLoadedCounts = null,
  onCorrectTarget = null,
  onChange = null
} = {}) {
  const businesses = resolveBusinesses(context);
  const businessMap = new Map(businesses.map(entry => [entry.id, entry.name || '']));
  const shareModels = new Map();
  const acceptModels = new Map();
  const assignModels = new Map();
  const listeners = new Set();
  if (typeof onChange === 'function') listeners.add(onChange);

  const state = {
    loaded: false,
    loading: false,
    lastScope: null,
    pixels: [],
    bmReports: [],
    selectedKeys: new Set(),
    searchText: '',
    statusMessage: '默认保持留白与零自动请求，请点击右上角「更新」选择拉取范围。',
    progress: null
  };

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener(snapshot());
      } catch {
        // Keep workbench controller resilient against UI listener errors.
      }
    }
  }

  function resolveScope(bmId, { role } = {}) {
    if (!numericId(bmId) || !businessMap.has(bmId)) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: `BM ${bmId || '未知'} 不在当前已核实账号的关联 BM 列表中`
      };
    }
    const bmContext = session?.contextForBm
      ? session.contextForBm(bmId, { role })
      : deriveBmContext(context, bmId, { role });
    if (!bmContext) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '请先核实当前 FB 账号与关联 BM 上下文'
      };
    }
    const bmAdapter = session?.adapterForBm
      ? session.adapterForBm(bmId, { role })
      : typeof adapterForBm === 'function'
        ? adapterForBm(bmId, { role })
        : adapter;
    if (!bmAdapter) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '当前 BM 缺少可用的传输适配器'
      };
    }
    return { ok: true, context: bmContext, adapter: bmAdapter };
  }

  function ensureShareWorkbench(sourceBmId) {
    const existing = shareModels.get(sourceBmId);
    if (existing) return existing;
    const scope = resolveScope(sourceBmId, { role: 'A' });
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const model = openShareWorkbench({
      adapter: scope.adapter,
      context: scope.context,
      sessionSignal,
      storage,
      locks,
      clock,
      random
    });
    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${sourceBmId}）` : sourceBmId;
    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'share',
      queue: model.queue,
      bmLabel,
      onCorrectTarget: onCorrectTarget
        ? (batch, entry) => onCorrectTarget({ sourceBmId, batch, entry, model })
        : undefined,
      onRecheckSource: () => model.recheckSource(),
      sourceCheckAvailability: () => model.sourceCheckAvailability()
    });
    const entry = { model, context: scope.context, adapter: scope.adapter };
    shareModels.set(sourceBmId, entry);
    return entry;
  }

  function ensureAcceptWorkbench(targetBmId) {
    const existing = acceptModels.get(targetBmId);
    if (existing) return existing;
    const scope = resolveScope(targetBmId, { role: 'B' });
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const model = openAcceptWorkbench({
      adapter: scope.adapter,
      context: scope.context,
      sessionSignal,
      storage,
      locks,
      now: clock?.now ?? Date.now
    });
    const entry = { model, context: scope.context, adapter: scope.adapter };
    acceptModels.set(targetBmId, entry);
    return entry;
  }

  function ensureAssignWorkbench(targetBmId) {
    const existing = assignModels.get(targetBmId);
    if (existing) return existing;
    const scope = resolveScope(targetBmId, { role: 'B' });
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const model = openAssignWorkbench({
      adapter: scope.adapter,
      context: scope.context,
      sessionSignal,
      storage,
      locks,
      clock,
      random
    });
    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${targetBmId}）` : targetBmId;
    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'assign',
      queue: model.queue,
      bmLabel
    });
    const entry = { model, context: scope.context, adapter: scope.adapter };
    assignModels.set(targetBmId, entry);
    return entry;
  }

  function buildAcceptedPixelMap(targetBmId) {
    const acceptedMap = new Map();
    if (!storage) return acceptedMap;
    try {
      const { model } = ensureAcceptWorkbench(targetBmId);
      for (const record of model.records()) {
        if (record.state !== 'accepted') continue;
        for (const pixel of record.pixels ?? []) {
          if (!numericId(pixel?.pixelId)) continue;
          acceptedMap.set(pixel.pixelId, {
            agreementId: record.agreementId,
            sourceBmId: record.sourceBmId || '',
            granted: Boolean(pixel.granted),
            reason: pixel.reason || ''
          });
        }
      }
    } catch {
      // Ignore storage or unconfigured role read errors during passive status enrichment.
    }
    return acceptedMap;
  }

  async function updatePixels({ scope = 'all', pixelIds = '', bmIds = '', signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    let filterPixelIds = null;
    if (scope === 'pixelIds') {
      const parsed = parseNumericIdList(pixelIds);
      if (parsed.invalid.length) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `像素 ID 须为纯数字，发现无效输入：${parsed.invalid.join('、')}`
        };
      }
      if (!parsed.ids.length) {
        return { ok: false, code: 'INVALID_INPUT', message: '请输入至少 1 个像素 ID' };
      }
      filterPixelIds = parsed.ids;
    }

    let targetBmIds = businesses.map(entry => entry.id);
    if (scope === 'bmIds') {
      const parsed = parseNumericIdList(bmIds);
      if (parsed.invalid.length) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `BM ID 须为纯数字，发现无效输入：${parsed.invalid.join('、')}`
        };
      }
      if (!parsed.ids.length) {
        return { ok: false, code: 'INVALID_INPUT', message: '请输入至少 1 个 BM ID' };
      }
      const unauthorized = parsed.ids.filter(id => !businessMap.has(id));
      if (unauthorized.length) {
        return {
          ok: false,
          code: 'IDENTITY_UNVERIFIED',
          message: `BM ${unauthorized.join('、')} 未在当前已核实账号的关联 BM 列表中`
        };
      }
      targetBmIds = parsed.ids;
    }

    if (!targetBmIds.length) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前账号暂无可查询的关联 BM' };
    }

    const totalBms = targetBmIds.length;
    const maybeYield = createBudgetYielder();
    let completedBms = 0;
    let globalStop = null;
    let fatalScopeError = null;
    let aborted = false;

    state.loading = true;
    state.progress = {
      completed: 0,
      total: totalBms,
      stageLabel: `正在拉取跨 BM 像素（已完成 0 / ${totalBms} 个 BM）…`
    };
    state.statusMessage = state.progress.stageLabel;
    notify();

    const collectedPixels = [];
    const bmReports = [];
    let pendingAgreementsTotal = 0;

    try {
      const slotResults = await runWithConcurrency(
        targetBmIds,
        3,
        async bmId => {
          if (signal?.aborted || sessionSignal?.aborted) {
            aborted = true;
            return null;
          }
          const preferredRole = context?.mode === 'fixture' && bmId === context?.bmId ? context.role : 'B';
          const scoped = resolveScope(bmId, { role: preferredRole });
          if (!scoped.ok) {
            fatalScopeError ??= scoped;
            return null;
          }
          const { context: bmContext, adapter: bmAdapter } = scoped;
          const bmName = bmContext.bmName || businessMap.get(bmId) || '';
          const listFilters = filterPixelIds && filterPixelIds.length === 1 ? { businessId: filterPixelIds[0] } : {};
          const listResult = await readAssetList({
            adapter: bmAdapter,
            context: bmContext,
            kind: 'pixels',
            filters: listFilters,
            signal
          });
          if (signal?.aborted || sessionSignal?.aborted) {
            aborted = true;
            return null;
          }
          if (globalStopCodes.has(listResult.code)) {
            globalStop ??= { code: listResult.code, message: listResult.message, retryAt: listResult.retryAt };
          }

          const filterSet = filterPixelIds ? new Set(filterPixelIds) : null;
          const matchedItems = filterSet
            ? listResult.items.filter(item => filterSet.has(item.businessId))
            : listResult.items;

          const bmReport = {
            bmId,
            bmName,
            complete: listResult.complete,
            pages: listResult.pages,
            code: listResult.code,
            reason: listResult.reason,
            message: listResult.message
          };

          const pendingByPixel = new Map();
          const acceptedByPixel = bmContext.role === 'B' ? buildAcceptedPixelMap(bmId) : new Map();
          let receiverStop = globalStop;
          let bmPendingCount = 0;

          if (!receiverStop && bmContext.role === 'B' && matchedItems.length > 0) {
            const pendingRes = await readAssetList({
              adapter: bmAdapter,
              context: bmContext,
              kind: 'agreements',
              filters: {},
              signal
            });
            if (signal?.aborted || sessionSignal?.aborted) {
              aborted = true;
              return null;
            }
            if (pendingRes.complete) {
              bmPendingCount = pendingRes.items.length;
              for (const agreement of pendingRes.items) {
                for (const pid of agreement.pixelIds ?? []) {
                  if (!pendingByPixel.has(pid)) {
                    pendingByPixel.set(pid, {
                      agreementId: agreement.agreementId,
                      sourceBmId: agreement.sourceBmId || '',
                      sourceBmName: agreement.sourceBmName || ''
                    });
                  }
                }
              }
            } else if (globalStopCodes.has(pendingRes.code)) {
              receiverStop = { code: pendingRes.code, message: pendingRes.message, retryAt: pendingRes.retryAt };
              globalStop ??= receiverStop;
            }
          }

          const bmPixels = [];
          for (let itemIdx = 0; itemIdx < matchedItems.length; itemIdx += 1) {
            if (signal?.aborted || sessionSignal?.aborted) {
              aborted = true;
              return null;
            }
            if (itemIdx > 0 && itemIdx % 64 === 0) {
              await maybeYield(signal);
              if (signal?.aborted || sessionSignal?.aborted) {
                aborted = true;
                return null;
              }
            }
            const item = matchedItems[itemIdx];
            const pixelId = item.businessId;
            const pendingInfo = pendingByPixel.get(pixelId) ?? null;
            const acceptedInfo = acceptedByPixel.get(pixelId) ?? null;
            let verificationStatus = 'unverified';
            let verificationReason = '权限待核验';
            let permissions = {};
            let checkedAt = null;

            if (bmContext.role === 'B' && numericId(pixelId)) {
              if (receiverStop || globalStop) {
                verificationReason = (receiverStop || globalStop).message;
              } else {
                const evidence = await readReceiverPermissions({
                  adapter: bmAdapter,
                  context: bmContext,
                  pixelId,
                  signal
                });
                checkedAt = clock?.now?.() ?? Date.now();
                permissions = evidence.permissions ?? {};
                if (evidence.granted) {
                  verificationStatus = 'granted';
                  verificationReason = evidence.reason || '已具备权限';
                } else if (acceptedInfo) {
                  verificationStatus = 'accepted-pending';
                  verificationReason = '已接受，待验证 · ' + (evidence.reason || '权限核验中');
                } else if (pendingInfo) {
                  verificationStatus = 'pending-accept';
                  verificationReason = `待 B 接受 · 协议 ${pendingInfo.agreementId}`;
                } else {
                  verificationStatus = 'unverified';
                  verificationReason = evidence.reason || '权限待核验';
                }
                if (globalStopCodes.has(evidence.code)) {
                  receiverStop = { code: evidence.code, message: evidence.reason, retryAt: evidence.retryAt };
                  globalStop ??= receiverStop;
                }
              }
            } else if (bmContext.role === 'A') {
              verificationStatus = 'unverified';
              verificationReason = '来源 BM 视角 · 可发起跨 BM 分享或只读查询';
            }

            const creatorBmId =
              pendingInfo?.sourceBmId ||
              acceptedInfo?.sourceBmId ||
              (numericId(item.ownerBmId) ? item.ownerBmId : '');
            const creatorBmName =
              pendingInfo?.sourceBmName ||
              (creatorBmId && item.ownerBmId === creatorBmId && typeof item.ownerBmName === 'string' ? item.ownerBmName.trim() : '') ||
              (creatorBmId ? businessMap.get(creatorBmId) || '' : '') ||
              (typeof item.ownerBmName === 'string' ? item.ownerBmName.trim() : '');
            const viewerRole =
              bmContext.role === 'A'
                ? '分享方 / 管理'
                : verificationStatus === 'granted'
                  ? '已授权使用'
                  : pendingInfo
                    ? '待接收方确认'
                    : '关联可见';

            bmPixels.push({
              key: pixelKey(bmId, pixelId),
              pixelId,
              name: item.name || '',
              linkedBmId: bmId,
              linkedBmName: bmName,
              creatorBmId,
              creatorBmName,
              viewerRole,
              verificationStatus,
              verificationLabel: VERIFICATION_LABELS[verificationStatus] ?? VERIFICATION_LABELS.unverified,
              verificationReason,
              permissions,
              pendingAgreementId: pendingInfo?.agreementId || null,
              detailObjectId: item.detailObjectId || null,
              checkedAt
            });
          }

          if (!aborted && !signal?.aborted && !sessionSignal?.aborted) {
            completedBms += 1;
            const stageLabel = `正在拉取跨 BM 像素（已完成 ${completedBms} / ${totalBms} 个 BM）…`;
            state.progress = { completed: completedBms, total: totalBms, stageLabel };
            state.statusMessage = stageLabel;
            notify();
          }

          return { bmReport, bmPixels, pendingCount: bmPendingCount };
        },
        { shouldStop: () => Boolean(fatalScopeError || globalStop || aborted || signal?.aborted || sessionSignal?.aborted) }
      );

      if (aborted || signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '查询已取消' };
      }
      if (fatalScopeError) {
        return fatalScopeError;
      }

      for (let i = 0; i < slotResults.length; i += 1) {
        const slot = slotResults[i];
        if (!slot) continue;
        bmReports.push(slot.bmReport);
        pendingAgreementsTotal += slot.pendingCount;
        for (let j = 0; j < slot.bmPixels.length; j += 1) {
          collectedPixels.push(slot.bmPixels[j]);
          if (collectedPixels.length % 128 === 0) {
            await maybeYield(signal);
            if (signal?.aborted || sessionSignal?.aborted) {
              return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '查询已取消' };
            }
          }
        }
      }

      state.loaded = true;
      state.lastScope = { scope, pixelIds, bmIds };
      state.pixels = collectedPixels;
      state.bmReports = bmReports;
      const validKeys = new Set(collectedPixels.map(row => row.key));
      for (const key of [...state.selectedKeys]) {
        if (!validKeys.has(key)) state.selectedKeys.delete(key);
      }

      const incompleteReports = bmReports.filter(report => !report.complete);
      state.statusMessage = globalStop
        ? `已拉取 ${collectedPixels.length} 个像素（已完成 ${bmReports.length} / ${totalBms} 个 BM，因${globalStop.message || globalStop.code}已停止派发剩余 BM）`
        : incompleteReports.length
          ? `已拉取 ${collectedPixels.length} 个像素（部分 BM 分页完整性未知：${incompleteReports.map(r => r.bmName || r.bmId).join('、')}）`
          : `已拉取 ${collectedPixels.length} 个像素，涉及 ${bmReports.length} 个关联 BM（全部完整分页）`;
      state.progress = {
        completed: bmReports.length,
        total: totalBms,
        stageLabel: state.statusMessage
      };

      reportLoadedCounts?.({
        pixels: collectedPixels.length,
        pendingAgreements: pendingAgreementsTotal
      });
      return {
        ok: true,
        pixels: collectedPixels,
        bmReports,
        message: state.statusMessage,
        progress: { ...state.progress },
        ...(globalStop ? { stopped: globalStop } : {})
      };
    } finally {
      state.loading = false;
      notify();
    }
  }

  function setSearchText(value) {
    state.searchText = String(value ?? '');
    notify();
  }

  function selectPixelKey(key, checked = true) {
    if (!state.pixels.some(row => row.key === key)) return false;
    if (checked) state.selectedKeys.add(key);
    else state.selectedKeys.delete(key);
    notify();
    return true;
  }

  function selectAllVisible(checked = true) {
    for (const row of getFilteredPixels()) {
      if (checked) state.selectedKeys.add(row.key);
      else state.selectedKeys.delete(row.key);
    }
    notify();
  }

  function selectOnlyBm(bmId) {
    const next = new Set();
    for (const row of getSelectedPixels()) {
      if (row.linkedBmId === bmId) next.add(row.key);
    }
    state.selectedKeys.clear();
    for (const key of next) state.selectedKeys.add(key);
    notify();
  }

  function getFilteredPixels() {
    const query = state.searchText.trim().toLowerCase();
    if (!query) return state.pixels;
    return state.pixels.filter(row =>
      [row.name, row.pixelId, row.linkedBmId, row.linkedBmName, row.creatorBmId, row.creatorBmName]
        .some(field => String(field ?? '').toLowerCase().includes(query))
    );
  }

  function getSelectedPixels() {
    return state.pixels.filter(row => state.selectedKeys.has(row.key));
  }

  // --- Action 1: Cross-BM Share ---

  async function reviewCrossBmShare(targetBmId, { pixels, signal } = {}) {
    const picked = Array.isArray(pixels) ? pixels : getSelectedPixels();
    const trimmedTarget = String(targetBmId ?? '').trim();
    if (!numericId(trimmedTarget)) {
      return { ok: false, code: 'INVALID_INPUT', message: '请输入纯数字目标 BM ID' };
    }
    const groups = splitPixelSelectionBySourceBm(picked);
    if (!groups.length) {
      return { ok: false, code: 'EMPTY_SELECTION', message: '请先在像素表格中勾选至少 1 个像素' };
    }
    const selfTarget = groups.find(group => group.sourceBmId === trimmedTarget);
    if (selfTarget) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        message: `目标 BM ID（${trimmedTarget}）不能与来源 BM 相同`
      };
    }

    const reviewedGroups = [];
    let totalSendCount = 0;
    let totalSkipCount = 0;

    for (const group of groups) {
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }
      const { model, context: bmContext } = ensureShareWorkbench(group.sourceBmId);
      await model.queue.ready;

      // Clear any previous selection in this source BM's share model before selecting the current slice.
      for (const prev of model.selection()) {
        model.select(prev.pixelId, false);
      }

      const loadRes = await model.load({ sourceBmId: group.sourceBmId, signal });
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }
      if (!loadRes.items?.length && !loadRes.complete) {
        return { ok: false, code: loadRes.code || 'READ_FAILED', message: loadRes.message };
      }

      for (const pixel of group.pixels) {
        try {
          model.select(pixel.pixelId, true);
        } catch {
          return {
            ok: false,
            code: 'ITEM_NOT_FOUND',
            message: `来源 BM ${group.sourceBmId} 下未查到像素 ${pixel.pixelId}，请先刷新像素列表`
          };
        }
      }

      const review = await model.review(trimmedTarget, { signal });
      if (!review.ok) {
        return { ok: false, code: 'REVIEW_FAILED', sourceBmId: group.sourceBmId, message: review.message };
      }

      const classifiedRows = review.rows.map(row => {
        let precheckState = 'missing';
        if (row.status === 'skipped') {
          if (row.reason === '已具备权限') precheckState = 'granted';
          else if (String(row.reason || '').startsWith('待 B 接受')) precheckState = 'pending';
          else if (String(row.reason || '').startsWith('权限待核验')) precheckState = 'unverified';
          else precheckState = 'unverified';
        }
        return Object.freeze({
          ...row,
          precheckState,
          precheckLabel: SHARE_PRECHECK_LABELS[precheckState] ?? SHARE_PRECHECK_LABELS.unverified
        });
      });

      const skipCount = classifiedRows.length - review.sendCount;
      totalSendCount += review.sendCount;
      totalSkipCount += skipCount;

      reviewedGroups.push(
        Object.freeze({
          sourceBmId: group.sourceBmId,
          sourceBmName: group.sourceBmName || bmContext.bmName || '',
          pixels: group.pixels,
          model,
          review,
          rows: Object.freeze(classifiedRows),
          sendCount: review.sendCount,
          skipCount,
          canConfirm: Boolean(review.canConfirm && review.sendCount > 0),
          message: review.message
        })
      );
    }

    const canConfirm = reviewedGroups.some(group => group.canConfirm);
    return Object.freeze({
      ok: true,
      targetBmId: trimmedTarget,
      splitCount: reviewedGroups.length,
      groups: Object.freeze(reviewedGroups),
      totalPixels: reviewedGroups.reduce((acc, group) => acc + group.rows.length, 0),
      totalSendCount,
      totalSkipCount,
      canConfirm,
      message:
        reviewedGroups.length > 1
          ? `已按来源 BM 自动拆分为 ${reviewedGroups.length} 个独立串行批次`
          : '已完成来源 BM 分享预检'
    });
  }

  function confirmCrossBmShare(plan) {
    if (!plan?.ok || !Array.isArray(plan.groups) || !plan.canConfirm) {
      throw new Error('当前没有可提交的分享批次，请重新核对');
    }
    const batches = [];
    for (const group of plan.groups) {
      if (!group.canConfirm) continue;
      const batchId = group.model.confirm(group.review);
      batches.push({
        sourceBmId: group.sourceBmId,
        sourceBmName: group.sourceBmName,
        targetBmId: plan.targetBmId,
        batchId,
        sendCount: group.sendCount
      });
    }
    if (!batches.length) {
      throw new Error('没有符合提交条件的分享批次');
    }
    return { batches };
  }

  function beginTargetCorrection(sourceBmId, batchId) {
    const { model } = ensureShareWorkbench(sourceBmId);
    model.correct(batchId);
    const remaining = model.selection();
    return {
      sourceBmId,
      sourceBmName: businessMap.get(sourceBmId) || '',
      batchId,
      pixels: remaining,
      review: (newTargetBmId, options) => model.review(newTargetBmId, options),
      confirm: review => model.confirm(review),
      endCorrection: () => model.endCorrection()
    };
  }

  async function recheckSourceRestriction(sourceBmId) {
    const { model } = ensureShareWorkbench(sourceBmId);
    return model.recheckSource();
  }

  // --- Action 2: Pending Acceptance & ADR-0005 Verification ---

  async function listPendingAgreements({ bmId, sourceBmId = '', pixelId = '', signal } = {}) {
    const targetBmIds = bmId ? [bmId] : businesses.map(entry => entry.id);
    const items = [];
    const reports = [];
    for (const currentBmId of targetBmIds) {
      const { model, context: bmContext } = ensureAcceptWorkbench(currentBmId);
      const res = await model.list({ sourceBmId: sourceBmId.trim(), pixelId: pixelId.trim(), signal });
      reports.push({ bmId: currentBmId, bmName: bmContext.bmName, ...res });
      for (const item of res.items) {
        items.push({
          ...item,
          targetBmId: currentBmId,
          targetBmName: bmContext.bmName || businessMap.get(currentBmId) || ''
        });
      }
    }
    const complete = reports.every(r => r.complete);
    return {
      ok: complete || items.length > 0,
      complete,
      items,
      reports,
      message: reports.map(r => r.message).filter(Boolean).join('；') || `找到 ${items.length} 份待接收协议`
    };
  }

  async function inspectAgreement({ bmId, item, signal } = {}) {
    const { model } = ensureAcceptWorkbench(bmId);
    return model.inspect(item, { signal });
  }

  function armAgreement({ bmId, review } = {}) {
    const { model } = ensureAcceptWorkbench(bmId);
    return model.arm(review);
  }

  async function confirmAgreement({ bmId, review, signal } = {}) {
    const { model } = ensureAcceptWorkbench(bmId);
    return model.confirm(review, { signal });
  }

  function getAcceptRecords(bmId) {
    const targetBmIds = bmId ? [bmId] : businesses.map(entry => entry.id);
    const records = [];
    for (const currentBmId of targetBmIds) {
      try {
        const { model } = ensureAcceptWorkbench(currentBmId);
        for (const row of model.records()) {
          records.push({ ...row, targetBmId: row.targetBmId || currentBmId });
        }
      } catch {
        // Ignore unconfigured scopes.
      }
    }
    return records.sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0));
  }

  function getAcceptAvailability(bmId) {
    const { model } = ensureAcceptWorkbench(bmId);
    return model.availability();
  }

  async function acceptAgreementDirect({ bmId, item, signal } = {}) {
    const review = await inspectAgreement({ bmId, item, signal });
    if (signal?.aborted || sessionSignal?.aborted) {
      return { kind: 'blocked', message: '操作环境已切换' };
    }
    if (!review?.eligible) {
      return { kind: 'blocked', message: review?.message || '协议核对未通过', review };
    }
    if (!armAgreement({ bmId, review })) {
      return { kind: 'blocked', message: '协议状态已变化，请刷新后重试', review };
    }
    const result = await confirmAgreement({ bmId, review, signal });
    if (result?.kind === 'sent') {
      const pixelIds = (review.assets ?? [])
        .map(asset => asset.businessId)
        .filter(id => typeof id === 'string' && /^\d+$/.test(id));
      await refreshPendingVerification({
        bmId,
        agreementIds: [review.agreementId],
        pixelIds,
        signal
      });
    }
    return result;
  }

  async function refreshPendingVerification({ bmId, agreementIds = [], pixelIds = [], signal } = {}) {
    const { model, adapter: bmAdapter, context: bmContext } = ensureAcceptWorkbench(bmId);
    const refreshedRecords = [];
    const targetAgreementIds = agreementIds.length
      ? agreementIds
      : model.records().map(record => record.agreementId);

    for (const agreementId of targetAgreementIds) {
      if (signal?.aborted || sessionSignal?.aborted) break;
      try {
        const updated = await model.refresh(agreementId);
        refreshedRecords.push(updated);
      } catch {
        // Record may not exist yet in Browser Session native-guidance flow.
      }
    }

    const pendingRes = await model.list({ signal });
    const pendingSet = new Set();
    for (const agreement of pendingRes.items ?? []) {
      for (const pid of agreement.pixelIds ?? []) pendingSet.add(pid);
    }

    const probePixelIds = new Set(pixelIds);
    for (const row of state.pixels) {
      if (row.linkedBmId === bmId && ['pending-accept', 'accepted-pending', 'unverified'].includes(row.verificationStatus)) {
        probePixelIds.add(row.pixelId);
      }
    }

    const permissionChecks = [];
    for (const pixelId of probePixelIds) {
      if (signal?.aborted || sessionSignal?.aborted) break;
      const evidence = await readReceiverPermissions({
        adapter: bmAdapter,
        context: bmContext,
        pixelId,
        signal
      });
      permissionChecks.push({ pixelId, ...evidence });
      const row = state.pixels.find(item => item.linkedBmId === bmId && item.pixelId === pixelId);
      if (row) {
        row.permissions = evidence.permissions ?? {};
        row.checkedAt = clock?.now?.() ?? Date.now();
        if (evidence.granted) {
          row.verificationStatus = 'granted';
          row.verificationLabel = VERIFICATION_LABELS.granted;
          row.verificationReason = evidence.reason || '已具备权限';
          row.pendingAgreementId = null;
        } else if (pendingSet.has(pixelId)) {
          row.verificationStatus = 'pending-accept';
          row.verificationLabel = VERIFICATION_LABELS['pending-accept'];
        }
      }
    }

    notify();
    return {
      ok: true,
      bmId,
      refreshedRecords,
      pendingList: pendingRes,
      permissionChecks
    };
  }

  // --- Action 3: Assign Pixels to Ad Accounts ---

  async function prepareAssignment({ pixels, signal } = {}) {
    const picked = Array.isArray(pixels) ? pixels : getSelectedPixels();
    const check = validateAssignSelection(picked);
    if (!check.ok) return check;

    const { model, context: bmContext } = ensureAssignWorkbench(check.targetBmId);
    await model.queue.ready;

    const pixelRes = await model.loadPixels({ signal });
    if (signal?.aborted || sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作已取消' };
    }
    for (const prev of model.selection()) {
      model.selectPixel(prev.pixelId, false);
    }
    for (const pixel of check.pixels) {
      try {
        model.selectPixel(pixel.pixelId, true);
      } catch (error) {
        return {
          ok: false,
          code: 'INELIGIBLE_PIXELS',
          message: error?.message || `像素 ${pixel.pixelId} 当前尚未确认具备所需投放权限`
        };
      }
    }

    const accountRes = await model.loadAccounts({ signal });
    return {
      ok: true,
      targetBmId: check.targetBmId,
      targetBmName: check.targetBmName || bmContext.bmName || '',
      pixels: check.pixels,
      pixelLoad: pixelRes,
      accounts: accountRes.items,
      accountsComplete: accountRes.complete,
      accountMessage: accountRes.message,
      availability: model.availability()
    };
  }

  async function reviewAssignment({ targetBmId, accountIds, signal } = {}) {
    const { model } = ensureAssignWorkbench(targetBmId);
    return model.review(accountIds, { signal });
  }

  function confirmAssignment({ targetBmId, review } = {}) {
    const { model } = ensureAssignWorkbench(targetBmId);
    return model.confirm(review);
  }

  // --- Action 4: Read-only Share Query & Asset Lookup ---

  async function queryShareEvidence({ sourceBmId, targetBmId, pixelId, signal } = {}) {
    const sBm = String(sourceBmId ?? '').trim();
    const tBm = String(targetBmId ?? '').trim();
    const pId = String(pixelId ?? '').trim();
    if (!numericId(sBm) || !numericId(tBm) || !numericId(pId)) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        state: 'unverified',
        label: SHARE_PRECHECK_LABELS.unverified,
        message: '来源 BM ID、目标 BM ID 和像素 ID 均须为纯数字'
      };
    }
    if (sBm === tBm) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        state: 'unverified',
        label: SHARE_PRECHECK_LABELS.unverified,
        message: '来源 BM ID 与目标 BM ID 不能相同'
      };
    }
    const scoped = resolveScope(sBm, { role: 'A' });
    if (!scoped.ok) {
      return {
        ok: false,
        code: scoped.code,
        state: 'unverified',
        label: SHARE_PRECHECK_LABELS.unverified,
        message: scoped.message
      };
    }
    const input = { sourceBmId: sBm, targetBmId: tBm, pixelId: pId };
    const response = await scoped.adapter.execute('readShareEvidence', input, scoped.context, { signal });
    const checkedAt = clock?.now?.() ?? Date.now();
    if (!response.ok) {
      return {
        ok: false,
        code: response.code,
        state: 'unverified',
        label: SHARE_PRECHECK_LABELS.unverified,
        reason: '权限待核验 · ' + response.message,
        message: '权限待核验 · ' + response.message,
        permissions: {},
        pendingAgreement: null,
        checkedAt
      };
    }
    const classified = classifyShareEvidenceStatus(response.data, input);
    return {
      ok: true,
      ...classified,
      sourceBmId: sBm,
      targetBmId: tBm,
      pixelId: pId,
      permissions: response.data?.permissions ?? {},
      pendingAgreement: response.data?.pendingAgreement ?? null,
      checkedAt
    };
  }

  async function lookupAssets({ bmId, kind = 'pixels', businessId = '', signal } = {}) {
    const scoped = resolveScope(bmId, {
      role: context?.mode === 'fixture' && bmId === context?.bmId ? context.role : 'B'
    });
    if (!scoped.ok) {
      return {
        items: [],
        complete: false,
        pages: [],
        code: scoped.code,
        reason: scoped.message,
        message: '完整性未知 · ' + scoped.message
      };
    }
    const trimmedId = String(businessId ?? '').trim();
    const filters = trimmedId ? { businessId: trimmedId } : {};
    return readAssetList({
      adapter: scoped.adapter,
      context: scoped.context,
      kind: kind === 'accounts' ? 'accounts' : 'pixels',
      filters,
      signal
    });
  }

  function snapshot() {
    const filteredPixels = getFilteredPixels();
    const selectedPixels = getSelectedPixels();
    return {
      loaded: state.loaded,
      loading: state.loading,
      businesses: [...businesses],
      pixels: state.pixels,
      filteredPixels,
      selectedPixels,
      selectedKeys: new Set(state.selectedKeys),
      bmReports: state.bmReports,
      searchText: state.searchText,
      statusMessage: state.statusMessage,
      progress: state.progress ? { ...state.progress } : null
    };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function hasPersistedStorageBatch(prefix) {
    if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return false;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (typeof key === 'string' && key.startsWith(prefix) && key !== `${prefix}ids`) {
        return true;
      }
    }
    return false;
  }

  async function hasPersistedAreaBatch(prefix) {
    const area = globalThis.chrome?.storage?.local;
    if (!area || typeof area.get !== 'function') return false;
    const indexKey = `${prefix}ids`;
    try {
      const stored = (await area.get(indexKey))?.[indexKey];
      return Array.isArray(stored) && stored.length > 0;
    } catch {
      return false;
    }
  }

  function reattachPersistedQueues() {
    if (!opsQueue || !context?.mode || !numericId(context?.accountId) || sessionSignal?.aborted) return;
    const kinds =
      context.mode === 'fixture'
        ? context.role === 'A'
          ? ['share']
          : context.role === 'B'
            ? ['assign']
            : []
        : context.mode === 'live'
          ? ['share', 'assign']
          : [];
    if (!kinds.length) return;

    for (const bm of businesses) {
      for (const kind of kinds) {
        const prefix = `pixel.batch.v1.${context.mode}.${context.accountId}.${bm.id}.${kind}.`;
        const attach = () => {
          if (sessionSignal?.aborted) return;
          try {
            if (kind === 'share') ensureShareWorkbench(bm.id);
            else ensureAssignWorkbench(bm.id);
          } catch {
            // Ignore unconfigured scopes during passive queue reattachment.
          }
        };
        if (hasPersistedStorageBatch(prefix)) {
          attach();
        } else {
          void hasPersistedAreaBatch(prefix).then(found => {
            if (found) attach();
          });
        }
      }
    }
  }

  reattachPersistedQueues();

  async function reverifySelectedPixels({ signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    const selected = getSelectedPixels();
    if (!selected.length) {
      return { ok: false, code: 'EMPTY_SELECTION', message: '请先在像素表格中勾选至少 1 个像素' };
    }

    const byBm = new Map();
    for (const row of selected) {
      if (!numericId(row?.linkedBmId) || !numericId(row?.pixelId)) continue;
      if (!byBm.has(row.linkedBmId)) byBm.set(row.linkedBmId, []);
      byBm.get(row.linkedBmId).push(row);
    }

    let updatedCount = 0;
    let grantedCount = 0;
    let receiverStop = null;
    const nextRows = [...state.pixels];
    const indexByKey = new Map(nextRows.map((row, idx) => [row.key, idx]));

    try {
      for (const [bmId, rows] of byBm.entries()) {
        if (sessionSignal?.aborted || signal?.aborted) {
          return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核验已取消' };
        }
        const preferredRole = context?.mode === 'fixture' && bmId === context?.bmId ? context.role : 'B';
        const scoped = resolveScope(bmId, { role: preferredRole });
        if (!scoped.ok) {
          return scoped;
        }
        const { context: bmContext, adapter: bmAdapter } = scoped;
        const acceptedByPixel = bmContext.role === 'B' ? buildAcceptedPixelMap(bmId) : new Map();

        for (const row of rows) {
          if (sessionSignal?.aborted || signal?.aborted) {
            return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核验已取消' };
          }
          let verificationStatus = row.verificationStatus;
          let verificationReason = row.verificationReason;
          let permissions = row.permissions ?? {};
          let checkedAt = row.checkedAt ?? null;

          if (bmContext.role === 'B') {
            if (receiverStop) {
              verificationStatus = 'unverified';
              verificationReason = receiverStop.message;
            } else {
              const evidence = await readReceiverPermissions({
                adapter: bmAdapter,
                context: bmContext,
                pixelId: row.pixelId,
                signal
              });
              checkedAt = clock?.now?.() ?? Date.now();
              permissions = evidence.permissions ?? {};
              const acceptedInfo = acceptedByPixel.get(row.pixelId) ?? null;
              if (evidence.granted) {
                verificationStatus = 'granted';
                verificationReason = evidence.reason || '已具备权限';
                grantedCount += 1;
              } else if (acceptedInfo) {
                verificationStatus = 'accepted-pending';
                verificationReason = '已接受，待验证 · ' + (evidence.reason || '权限核验中');
              } else if (row.pendingAgreementId) {
                verificationStatus = 'pending-accept';
                verificationReason = `待 B 接受 · 协议 ${row.pendingAgreementId}`;
              } else {
                verificationStatus = 'unverified';
                verificationReason = evidence.reason || '权限待核验';
              }
              if (globalStopCodes.has(evidence.code)) {
                receiverStop = { code: evidence.code, message: evidence.reason, retryAt: evidence.retryAt };
              }
            }
          }

          const viewerRole =
            bmContext.role === 'A'
              ? '分享方 / 管理'
              : verificationStatus === 'granted'
                ? '已授权使用'
                : row.pendingAgreementId
                  ? '待接收方确认'
                  : '关联可见';

          const idx = indexByKey.get(row.key);
          if (idx !== undefined) {
            nextRows[idx] = {
              ...nextRows[idx],
              viewerRole,
              verificationStatus,
              verificationLabel: VERIFICATION_LABELS[verificationStatus] ?? VERIFICATION_LABELS.unverified,
              verificationReason,
              permissions,
              checkedAt
            };
            updatedCount += 1;
          }
        }
      }
      state.pixels = nextRows;
      return {
        ok: true,
        updatedCount,
        grantedCount,
        pixels: getSelectedPixels(),
        ...(receiverStop ? { stopped: receiverStop } : {})
      };
    } finally {
      notify();
    }
  }

  return {
    snapshot,
    subscribe,
    updatePixels,
    reverifySelectedPixels,
    setSearchText,
    selectPixelKey,
    selectAllVisible,
    selectOnlyBm,
    getFilteredPixels,
    getSelectedPixels,
    reviewCrossBmShare,
    confirmCrossBmShare,
    beginTargetCorrection,
    recheckSourceRestriction,
    listPendingAgreements,
    inspectAgreement,
    armAgreement,
    confirmAgreement,
    acceptAgreementDirect,
    getAcceptRecords,
    getAcceptAvailability,
    refreshPendingVerification,
    prepareAssignment,
    reviewAssignment,
    confirmAssignment,
    queryShareEvidence,
    lookupAssets,
    reattachPersistedQueues
  };
}
