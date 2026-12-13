export function readGraphParam(url, init, name) {
  if (init?.body instanceof URLSearchParams && init.body.has(name)) {
    return init.body.get(name);
  }
  const parsed = url instanceof URL ? url : new URL(String(url));
  return parsed.searchParams.get(name);
}

export function isGraphWrite(init = {}) {
  return (init.method || 'GET').toUpperCase() === 'POST' &&
    !(init.body instanceof URLSearchParams && init.body.get('method')?.toLowerCase() === 'get');
}
