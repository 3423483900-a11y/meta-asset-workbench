// Operation and stage names are local constants. Only numeric response metadata may accompany them.
export function logLiveWarning(operation, { stage, status, code, subcode }) {
  const detail = { stage };
  if (Number.isInteger(status)) detail.status = status;
  if (Number.isSafeInteger(code)) detail.code = code;
  if (Number.isSafeInteger(subcode)) detail.subcode = subcode;
  console.warn('[MetaWorkbench][Live]', operation, detail);
}
