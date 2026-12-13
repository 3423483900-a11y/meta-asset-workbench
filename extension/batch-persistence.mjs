/** The queue owns its scope's Web Lock. The synchronous journal survives a tab
 * closing mid-write. Chrome storage holds structured records for the extension. */
export function createBatchPersistence(area, journal, prefix, scopeKeys, upgrade) {
  const index = prefix + 'ids';
  const ids = new Set();
  let tail = Promise.resolve(true);

  function write(key, value) {
    const patch = {[key]:structuredClone(value)};
    if (key.startsWith(prefix)) {
      ids.add(key.slice(prefix.length));
      patch[index] = [...ids];
    }
    // Serialize snapshots so a slow older save cannot overwrite a newer one.
    tail = tail.then(() => area.set(patch)).then(() => true, () => false);
    return tail;
  }

  function remove(id) {
    ids.delete(id);
    journal.removeItem(prefix + id);
    tail = tail
      .then(async () => {
        await area.set({ [index]: [...ids] });
        if (typeof area.remove === 'function') await area.remove(prefix + id);
        return true;
      })
      .catch(() => false);
    return tail;
  }

  async function restore() {
    const stored = (await area.get(index))[index] ?? [];
    if (!Array.isArray(stored) || stored.some(id => typeof id !== 'string' || !/^[\w-]+$/.test(id) || id === 'ids')) {
      throw new Error('批次索引无效');
    }
    for (const id of stored) ids.add(id);
    for (let i = 0; i < journal.length; i++) {
      const key = journal.key(i);
      if (key?.startsWith(prefix)) ids.add(key.slice(prefix.length));
    }
    const keys = [...scopeKeys, ...Array.from(ids, id => prefix + id)];
    const saved = await area.get(keys);
    const migration = {};
    for (const key of keys) {
      const local = journal.getItem(key);
      if (local === null && !Object.hasOwn(saved, key)) {
        if (key.startsWith(prefix)) throw new Error('批次记录缺失');
        continue;
      }
      // The journal can contain a newer dispatch than Chrome. Upgrade the winning
      // record before copying it in either direction, including on first launch.
      const value = upgrade(key, local === null ? saved[key] : JSON.parse(local));
      const serialized = JSON.stringify(value);
      if (local !== serialized) journal.setItem(key, serialized);
      if (JSON.stringify(saved[key]) !== serialized) migration[key] = value;
    }
    if (ids.size !== stored.length) migration[index] = [...ids];
    if (Object.keys(migration).length) await area.set(migration);
  }

  return {
    restore() {
      const restoring = restore();
      tail = restoring.then(() => true, () => false);
      return restoring;
    },
    write, remove, flushed:() => tail
  };
}
