/* History store: every finished game, kept in IndexedDB (room for tens of thousands of games).
   Falls back to localStorage if IndexedDB is unavailable. */
(function (root) {
  'use strict';
  const DB = 'kakuro', STORE = 'history', LS = 'kakuro.history';
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise(resolve => {
      if (!root.indexedDB) return resolve(null);
      let req;
      try { req = indexedDB.open(DB, 1); } catch (e) { return resolve(null); }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'uid' }).createIndex('finishedAt', 'finishedAt');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    return dbp;
  }
  function lsAll() { try { return JSON.parse(localStorage.getItem(LS)) || []; } catch (e) { return []; } }
  function lsSave(list) { try { localStorage.setItem(LS, JSON.stringify(list)); } catch (e) { } }
  function tx(db, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode); const st = t.objectStore(STORE);
      let out; Promise.resolve(fn(st)).then(v => { out = v; });
      t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
    });
  }
  function reqP(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

  const History = {
    async all() {
      const db = await open();
      const list = db ? await tx(db, 'readonly', st => reqP(st.getAll())) : lsAll();
      return list.sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0));
    },
    async put(items) {
      if (!Array.isArray(items)) items = [items];
      const db = await open();
      if (db) return tx(db, 'readwrite', st => { for (const it of items) st.put(it); });
      const list = lsAll(); const byId = new Map(list.map(x => [x.uid, x]));
      for (const it of items) byId.set(it.uid, it); lsSave(Array.from(byId.values()));
    },
    async get(uid) {
      const db = await open();
      if (db) return tx(db, 'readonly', st => reqP(st.get(uid)));
      return lsAll().find(x => x.uid === uid);
    },
    async remove(uid) {
      const db = await open();
      if (db) return tx(db, 'readwrite', st => { st.delete(uid); });
      lsSave(lsAll().filter(x => x.uid !== uid));
    },
    async count() { return (await this.all()).length; }
  };
  root.KakuroHistory = History;
})(self);
