// Append text as text nodes, including asset names returned by a transport.
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value') node[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  node.append(...children.flat(Infinity).filter(c => c != null && c !== false));
  return node;
}

// Native modal semantics provide Escape dismissal, a focus trap and inert background.
export function openDrawer({title, signal, onClose, document: doc = globalThis.document}) {
  const opener = doc.activeElement;
  const dialog = doc.createElement('dialog');
  dialog.className = 'flow-drawer';
  dialog.setAttribute('aria-label', title);
  const head = doc.createElement('header');
  const heading = doc.createElement('h2');
  heading.textContent = title;
  const cross = doc.createElement('button');
  cross.type = 'button'; cross.textContent = '×'; cross.setAttribute('aria-label', '关闭抽屉');
  head.append(heading, cross);
  const body = doc.createElement('div'); body.className = 'flow-drawer-body';
  const footer = doc.createElement('footer');
  dialog.append(head, body, footer);
  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', close);
    dialog.remove();
    if (opener?.isConnected) opener.focus();
    onClose?.();
  }
  function close() {
    if (closed) return;
    if (dialog.open) dialog.close();
    cleanup();
  }
  cross.addEventListener('click', close);
  dialog.addEventListener('close', cleanup, { once: true });
  if (!signal?.aborted) {
    doc.body.append(dialog); dialog.showModal();
    signal?.addEventListener('abort', close, { once: true });
  } else cleanup();
  return { dialog, heading, body, footer, close };
}
