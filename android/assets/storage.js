/* Shared offline storage. Keep the database name, version and object stores stable. */
(function () {
  'use strict';
  /* ================= IndexedDB ================= */
  var DB = null;
  function openDB() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('stocktake-db', 2);
      r.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('pmeta')) db.createObjectStore('pmeta', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = function () {
        DB = r.result;
        DB.onversionchange = function () { try { DB.close(); } catch (e) { } DB = null; };
        res(DB);
      };
      r.onerror = function () { rej(r.error); };
      r.onblocked = function () { rej(new Error('本地数据库被其他已打开的窗口占用（旧版本页面），请关闭本应用的其他标签页/窗口后重新打开')); };
    });
  }
  function req(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function store(name, mode) { return DB.transaction(name, mode).objectStore(name); }
  function dbGetAll(name) { return req(store(name, 'readonly').getAll()); }
  function dbGet(name, key) { return req(store(name, 'readonly').get(key)); }
  function dbPut(name, val) { return req(store(name, 'readwrite').put(val)); }
  function dbDel(name, key) { return req(store(name, 'readwrite').delete(key)); }
  function dbClear(name) { return req(store(name, 'readwrite').clear()); }

  window.StocktakeStorage = {
    open: openDB,
    getAll: dbGetAll,
    count: function (name) { return req(store(name, 'readonly').count()); },
    get: dbGet,
    put: dbPut,
    remove: dbDel,
    clear: dbClear,
    transaction: function (names, mode) { return DB.transaction(names, mode); }
  };
})();
