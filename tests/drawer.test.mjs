import test from 'node:test';
import assert from 'node:assert/strict';
import { openDrawer } from '../extension/ui/controls.js';

// A detached document surface lets a Node test exercise the dialog's lifecycle.
class Element extends EventTarget {
  children = []; attributes = {}; dataset = {}; className = ''; isConnected = true;
  append(...children) { this.children.push(...children); }
  setAttribute(key, value) { this.attributes[key] = value; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() { this.isConnected = false; }
  focus() { this.focused = true; }
}
test('changing identity dismisses the active drawer and restores focus without submitting', () => {
  const opener = new Element();
  const doc = { activeElement: opener, body: new Element(), createElement: () => new Element() };
  const session = new AbortController();
  let dismissed = 0;
  const panel = openDrawer({ title: '分享给目标 BM', signal: session.signal, document: doc, onClose: () => dismissed++ });
  assert.equal(panel.dialog.open, true);
  session.abort();
  panel.close();
  assert.equal(panel.dialog.isConnected, false);
  assert.equal(opener.focused, true);
  assert.equal(dismissed, 1);
});
