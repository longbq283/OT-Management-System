const prefix = 'ot-workspace:draft:';
const memory = new Map();

export function clearDrafts() {
  memory.clear();
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch { /* No browser storage in this context. */ }
}

export function draftStore(account) {
  const namespace = prefix + account + ':';
  function get(key) {
    if (memory.has(key)) return memory.get(key);
    try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
  }
  return {
    last() {
      let keys = [...memory.keys()];
      try { keys.push(...Object.keys(sessionStorage)); } catch { /* memory only */ }
      return keys.filter(k => k.startsWith(namespace)).map(get).filter(d => d?.selection)
        .sort((a,b) => b.time - a.time)[0]?.selection;
    },
    read(key, length) {
      const draft = get(namespace + key);
      if (typeof draft?.unit === 'string' && Array.isArray(draft.values) && draft.values.length === length &&
        draft.values.every(v => typeof v === 'string')) return draft;
    },
    write(key, draft) {
      memory.set(namespace + key, draft);
      try { sessionStorage.setItem(namespace + key, JSON.stringify(draft)); return true; }
      catch { return false; }
    },
    delete(key) {
      memory.delete(namespace + key);
      try { sessionStorage.removeItem(namespace + key); } catch { /* memory only */ }
    }
  };
}
