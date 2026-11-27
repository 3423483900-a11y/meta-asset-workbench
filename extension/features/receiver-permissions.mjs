export const permissionNames = {advertise:'投放广告',analyzeEvents:'查看、分析事件数据'};
const businessId = value => typeof value === 'string' && /^\d+$/.test(value);

/** Check B's evidence against the exact pixel business ID and receiving BM. */
export async function readReceiverPermissions({adapter,context,pixelId,signal}) {
  const insufficient = reason => ({granted:false,permissions:{},reason});
  if (context?.role !== 'B' || !businessId(context.accountId) || !businessId(context.bmId) || !businessId(pixelId) || signal?.aborted) {
    return {...insufficient('当前接收方身份或像素编号待核实'),code:'IDENTITY_UNVERIFIED'};
  }
  const input = {targetBmId:context.bmId,pixelId};
  const response = await adapter.execute('readReceiverPermissions',input,context,{signal});
  if (!response.ok) return {...insufficient(response.message),code:response.code,retryAt:response.retryAt};
  const evidence = response.data;
  if (signal?.aborted || evidence?.targetBmId !== input.targetBmId || evidence?.pixelId !== pixelId) {
    return insufficient('权限证据未能对应当前接收方和像素业务编号');
  }
  const permissions = {};
  const missing = [], unknown = [];
  for (const [key,label] of Object.entries(permissionNames)) {
    const value = evidence.permissions?.[key];
    permissions[key] = typeof value === 'boolean' ? value : null;
    if (permissions[key] === false) missing.push(label);
    if (permissions[key] === null) unknown.push(label);
  }
  const granted = !missing.length && !unknown.length;
  const reasons = [];
  if (missing.length) reasons.push('缺少' + missing.join('、'));
  if (unknown.length) reasons.push(unknown.join('、')+'权限待核验');
  return {granted,permissions,reason:granted ? '已具备权限' : reasons.join(' · ')};
}
