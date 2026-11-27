import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, stat } from 'node:fs/promises';

const root = new URL('../extension/', import.meta.url);

test('the unpacked extension ships its service worker and every script or style referenced by its workbench', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.action);
  const html = await readFile(new URL('workbench.html', root), 'utf8');
  const references = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi)].map(match => match[1]);
  assert.ok(references.length, 'the workbench must load its application');
  for (const file of [manifest.background.service_worker, ...references]) {
    const resolved = new URL(file, root);
    assert.ok(resolved.href.startsWith(root.href), 'application assets ship in the unpacked extension');
    assert.ok((await stat(resolved)).isFile(), file);
  }
});
