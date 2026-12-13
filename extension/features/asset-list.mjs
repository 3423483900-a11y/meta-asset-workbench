const lists = {
  pixels: { operation: 'listPixels', assetType: 'pixel', locator: 'businessId' },
  accounts: { operation: 'listAdAccounts', assetType: 'adAccount', locator: 'businessId' },
  agreements: { operation: 'listPendingAgreements', locator: 'agreementId' },
  agreementAssets: { operation: 'listAgreementAssets', locator: 'assetType + businessId' }
};

const textId = value => typeof value === 'string' && value.trim() ? value : null;

function assetRow(row, list, context) {
  if (list === lists.agreements) {
    return {
      agreementId: textId(row?.agreementId), sourceBmId: textId(row?.sourceBmId),
      sourceBmName: typeof row?.sourceBmName === 'string' ? row.sourceBmName : '',
      pixelIds: Array.isArray(row?.pixelIds) ? row.pixelIds.map(textId).filter(Boolean) : []
    };
  }
  const reportedType = textId(row?.assetType);
  const assetType = list.assetType ?? (reportedType?.toLowerCase() === 'unknown' ? null : reportedType);
  const conflictingType = list.assetType && row?.assetType != null && row.assetType !== list.assetType;
  const businessId = conflictingType ? null : textId(row?.businessId);
  const mapping = row?.detailMapping;
  const mapped = businessId && mapping && mapping.assetType === assetType &&
    mapping.accountId === context.accountId && mapping.bmId === context.bmId &&
    mapping.businessId === businessId && mapping.objectId === row.id;
  const projected = {
    assetType, businessId, name: typeof row?.name === 'string' ? row.name : '',
    detailObjectId: mapped ? textId(mapping.objectId) : null
  };
  if (list === lists.pixels) {
    const ownerBmId = textId(row?.ownerBmId);
    const ownerBmName = typeof row?.ownerBmName === 'string' ? row.ownerBmName.trim() : '';
    if (ownerBmId) projected.ownerBmId = ownerBmId;
    if (ownerBmName) projected.ownerBmName = ownerBmName;
    if (row?.pixelSourceEdge === 'owned' || row?.pixelSourceEdge === 'client') {
      projected.pixelSourceEdge = row.pixelSourceEdge;
    }
    if (Array.isArray(row?.permittedTasks)) {
      projected.permittedTasks = row.permittedTasks
        .filter(task => typeof task === 'string' && task.trim())
        .map(task => task.trim());
    }
  }
  return projected;
}

// A missing field cannot establish whether this row belongs to the filtered scope.
function matchesFilters(kind, filters, item, rawRow) {
  if (filters.businessId && item.businessId && item.businessId !== filters.businessId) return false;
  if (kind === 'agreementAssets' && filters.assetType) {
    return item.assetType ? item.assetType === filters.assetType : null;
  }
  if (kind !== 'agreements') return true;
  let verified = true;
  for (const field of ['agreementId', 'sourceBmId']) {
    if (!filters[field]) continue;
    if (!item[field]) verified = false;
    else if (item[field] !== filters[field]) return false;
  }
  if (filters.pixelId && !item.pixelIds.includes(filters.pixelId)) {
    if (rawRow?.pixelIdsComplete !== false && Array.isArray(rawRow?.pixelIds) && rawRow.pixelIds.every(textId)) return false;
    verified = false;
  }
  return verified ? true : null;
}

export async function readAssetList({ adapter, context, kind, filters = {}, signal }) {
  const list = lists[kind];
  const scope = {
    kind, filters: { ...filters }, locator: list.locator,
    accountId: context?.accountId ?? null, bmId: context?.bmId ?? null, mode: context?.mode ?? null
  };
  const pages = [];
  const items = [];
  const seenCursors = new Set();
  const seenItems = new Set();
  const incomplete = (code, reason) => ({
    items, complete: false, fullAgreement: false, pages, scope, code, reason, message: '完整性未知 · ' + reason
  });
  if (!textId(scope.accountId) || !textId(scope.bmId)) {
    return incomplete('IDENTITY_UNVERIFIED', '请先核实当前 FB 账号和 BM');
  }
  if (kind === 'agreementAssets' && !textId(scope.filters.agreementId)) {
    return incomplete('AGREEMENT_UNVERIFIED', '请先核实协议 ID');
  }
  let cursor = null;
  let missingPixel = false;
  let unverifiedFilter = false;
  while (true) {
    if (signal?.aborted) return incomplete('QUERY_CHANGED', '查询环境或筛选条件已切换');
    const response = await adapter.execute(list.operation, { ...scope.filters, cursor }, context, { signal });
    if (signal?.aborted) return incomplete('QUERY_CHANGED', '查询环境或筛选条件已切换');
    if (!response.ok) {
      const limited = ['CONTRACT_UNCONFIGURED', 'CONTRACT_VERSION_MISMATCH', 'CONFIG_UNAVAILABLE'].includes(response.code);
      return {...incomplete(response.code, (limited ? '读取能力受限 · ' : '') + response.message),
        ...(Number.isFinite(response.retryAt) ? {retryAt:response.retryAt} : {})};
    }
    const { items: rows, page_info: info } = response.data ?? {};
    if (!Array.isArray(rows)) return incomplete('INVALID_PAGE', '响应缺少资产列表');
    if (kind === 'agreementAssets' && response.data.agreementId !== scope.filters.agreementId) {
      return incomplete('AGREEMENT_UNVERIFIED', '本页协议 ID 无法与所选协议对应');
    }
    for (const row of rows) {
      const item = assetRow(row, list, context);
      let matches = matchesFilters(kind, scope.filters, item, row);
      if (matches === null && kind === 'agreements' && scope.filters.pixelId && item.agreementId &&
          row.pixelIdsComplete === false && !item.pixelIds.includes(scope.filters.pixelId)) {
        const detail = await readAssetList({adapter,context,signal,kind:'agreementAssets',filters:{agreementId:item.agreementId}});
        if (!detail.fullAgreement) {
          return {...incomplete(detail.code, '无法核对协议的完整资产清单 · ' + detail.reason),
            ...(Number.isFinite(detail.retryAt) ? {retryAt:detail.retryAt} : {})};
        }
        item.pixelIds = detail.items.filter(asset => asset.assetType === 'pixel').map(asset => asset.businessId);
        matches = matchesFilters(kind, scope.filters, item, item);
      }
      if (matches === null) unverifiedFilter = true;
      if (!matches) continue;
      const key = kind === 'agreements' ? item.agreementId :
        item.assetType && item.businessId && JSON.stringify([item.assetType, item.businessId]);
      if (key && seenItems.has(key)) continue;
      if (key) seenItems.add(key);
      items.push(item);
    }
    const flag = info?.has_next_page;
    const next = info?.end_cursor;
    pages.push({ cursor, hasNextPage: flag, endCursor: next });
    if (flag === false) {
      const absent = response.data.confirmedAbsent;
      missingPixel = kind === 'pixels' && context.role === 'A' && !!textId(scope.filters.businessId) &&
        absent?.assetType === 'pixel' && absent.businessId === scope.filters.businessId &&
        absent.bmId === scope.bmId && absent.accountId === scope.accountId;
      break;
    }
    if (flag !== true) return incomplete('UNKNOWN_END', '缺少明确的末页标志');
    if (typeof next !== 'string' || !next.trim()) return incomplete('MISSING_CURSOR', '续页缺少可用游标');
    if (seenCursors.has(next)) return incomplete('REPEATED_CURSOR', '续页游标重复');
    seenCursors.add(next);
    cursor = next;
  }
  if (unverifiedFilter) return incomplete('UNVERIFIED_FILTER', '部分条目缺少核对筛选条件所需的字段');
  const unresolved = items.some(row => kind === 'agreements' ? !row.agreementId : !row.businessId || !row.assetType);
  if (unresolved) return incomplete('UNVERIFIED_ASSET', '资产身份待核实，请核对业务编号与类型');
  const reason = '本次查询已读到明确末页';
  const message = items.length ? '找到 ' + items.length + ' 项' :
    missingPixel ? '查询不到对应的像素 ID' : '当前可见范围内未查到匹配项';
  const fullAgreement = kind === 'agreementAssets' && Object.keys(scope.filters).every(key => key === 'agreementId');
  return { items, complete: true, fullAgreement, pages, scope, code: missingPixel && !items.length ? 'PIXEL_NOT_FOUND' : 'END', reason, message };
}
