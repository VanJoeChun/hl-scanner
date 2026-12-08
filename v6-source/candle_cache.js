/* Completed-candle cache only. Live quotes and funding never enter this store. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.HLCandleCache = factory(root.HLCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (C) {
  'use strict';
  const SCHEMA = 1, LOOKBACK = 220, MIN_BARS = 150, MAX_DELTA_BARS = 48, FULL_REFRESH_MS = 6*3600000;
  const copy = rows => rows.map(k => ({...k}));

  function create({fetchRows, store, now = () => Date.now(), onStats} = {}) {
    if (typeof fetchRows !== 'function') throw Error('fetchRows is required');
    const memory = new Map();
    let diskEnabled = Boolean(store);
    const stats = {memoryHits:0,diskHits:0,coldFetches:0,deltaFetches:0,storageErrors:0};
    function count(key) {
      stats[key]++;
      try { if (onStats) onStats({...stats}); } catch (_) { /* Diagnostics cannot stop a scan. */ }
    }
    function validate(entry, coin, interval, ms) {
      if (!entry || entry.schema !== SCHEMA || entry.coin !== coin || entry.interval !== interval || !Array.isArray(entry.rows) || entry.rows.length < MIN_BARS || entry.rows.length > LOOKBACK) return null;
      const rows = entry.rows;
      // A stored snapshot is canonical; duplicates or reordering indicate damaged/old schema data.
      if (rows.some((k,i) => !Number.isSafeInteger(k?.t) || (i && k.t !== rows[i-1].t + ms))) return null;
      try {
        const end = rows.at(-1).t + ms;
        const fullFetchedAt = Number.isFinite(entry.fullFetchedAt) ? entry.fullFetchedAt : entry.savedAt;
        return {schema:SCHEMA,coin,interval,rows:C.closedCandles(rows,interval,end,MIN_BARS),end,savedAt:entry.savedAt,fullFetchedAt};
      } catch (_) { return null; }
    }
    async function read(key) {
      if (!diskEnabled) return null;
      try { return await store.get(key); }
      catch (_) { diskEnabled = false; count('storageErrors'); return null; }
    }
    async function save(key, entry) {
      const current = memory.get(key);
      if (current && current.end > entry.end) return; // An older concurrent scan cannot replace newer memory.
      memory.set(key,entry);
      if (!diskEnabled) return;
      try { await store.set(key,{schema:SCHEMA,coin:entry.coin,interval:entry.interval,rows:copy(entry.rows),savedAt:entry.savedAt,fullFetchedAt:entry.fullFetchedAt}); }
      catch (_) { diskEnabled = false; count('storageErrors'); }
    }
    async function get(coin, interval, asOf, context) {
      const ms = C.intervals[interval];
      if (typeof coin !== 'string' || !coin || !Number.isFinite(ms) || ms <= 0 || !Number.isFinite(asOf)) throw Error('Invalid candle cache request');
      const key = coin + '|' + interval, expectedEnd = Math.floor(asOf/ms)*ms;
      let source = 'memory', entry = validate(memory.get(key),coin,interval,ms);
      if (!entry) { source = 'disk'; entry = validate(await read(key),coin,interval,ms); }
      const clock = now(), fullAge = entry ? clock-entry.fullFetchedAt : Infinity;
      const withinFullRefresh = Boolean(entry && Number.isFinite(fullAge) && fullAge>=-1000 && fullAge<FULL_REFRESH_MS);
      if (withinFullRefresh && entry.end === expectedEnd) {
        // Run the same completed/latest/continuity checks against this scan's own cutoff.
        const result = C.closedCandles(entry.rows,interval,asOf,MIN_BARS);
        memory.set(key,entry); count(source === 'memory' ? 'memoryHits' : 'diskHits');
        return result;
      }
      const deltaBars = entry ? (expectedEnd-entry.end)/ms : Infinity;
      let result;
      let fullFetchedAt;
      if (withinFullRefresh && Number.isInteger(deltaBars) && deltaBars > 0 && deltaBars <= MAX_DELTA_BARS) {
        count('deltaFetches');
        const start = entry.rows[Math.max(0,entry.rows.length-2)].t;
        const raw = await fetchRows(coin,interval,start,asOf,context);
        // Validate the delta independently so conflicting duplicates are not silently overwritten.
        const fresh = C.closedCandles(raw,interval,asOf,1);
        const merged = new Map(entry.rows.map(k => [k.t,k]));
        for (const k of fresh) merged.set(k.t,k); // Refresh overlapping closed bars from the exchange.
        const rows = Array.from(merged.values()).filter(k => k.t >= expectedEnd-LOOKBACK*ms).sort((a,b) => a.t-b.t);
        result = C.closedCandles(rows,interval,asOf,MIN_BARS);
        fullFetchedAt = entry.fullFetchedAt;
      } else {
        // Missing, damaged, future, or old snapshots use the original full request window.
        count('coldFetches');
        const raw = await fetchRows(coin,interval,asOf-LOOKBACK*ms,asOf,context);
        result = C.closedCandles(raw,interval,asOf,MIN_BARS).slice(-LOOKBACK);
        fullFetchedAt = now();
      }
      // Only a successful, complete snapshot becomes reusable. Never return stale data on failure.
      const saved = {schema:SCHEMA,coin,interval,rows:copy(result),end:expectedEnd,savedAt:now(),fullFetchedAt};
      await save(key,saved);
      return result;
    }
    return {get,stats};
  }

  function createIndexedDBStore(indexedDB) {
    const DB = 'hl_mobile_v6_candle_cache_v1', TABLE = 'candles', TIMEOUT_MS = 1500;
    let opening = null;
    function open() {
      if (!opening) opening = new Promise((resolve,reject) => {
        if (!indexedDB || typeof indexedDB.open !== 'function') { reject(Error('IndexedDB unavailable')); return; }
        let settled = false;
        const timer = setTimeout(() => { settled = true; reject(Error('IndexedDB open timeout')); },TIMEOUT_MS);
        let request;
        try { request = indexedDB.open(DB,1); }
        catch (e) { clearTimeout(timer); reject(e); return; }
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(TABLE)) request.result.createObjectStore(TABLE);
        };
        request.onsuccess = () => {
          clearTimeout(timer);
          const db = request.result;
          if (settled) { db.close(); return; }
          settled = true;
          db.onversionchange = () => { db.close(); opening = null; };
          resolve(db);
        };
        request.onerror = () => { clearTimeout(timer); settled = true; reject(request.error || Error('IndexedDB open failed')); };
        request.onblocked = () => { clearTimeout(timer); settled = true; reject(Error('IndexedDB blocked')); };
      });
      return opening;
    }
    async function operation(mode, key, value) {
      const db = await open();
      return new Promise((resolve,reject) => {
        let tx, result;
        const timer = setTimeout(() => { try { tx?.abort(); } catch (_) {} reject(Error('IndexedDB operation timeout')); },TIMEOUT_MS);
        try {
          tx = db.transaction(TABLE,mode);
          const table = tx.objectStore(TABLE), request = mode === 'readonly' ? table.get(key) : table.put(value,key);
          request.onsuccess = () => { result = request.result; };
          request.onerror = () => { clearTimeout(timer); reject(request.error || Error('IndexedDB request failed')); };
          tx.oncomplete = () => { clearTimeout(timer); resolve(mode === 'readonly' ? result ?? null : undefined); };
          tx.onabort = tx.onerror = () => { clearTimeout(timer); reject(tx.error || Error('IndexedDB transaction failed')); };
        } catch (e) { clearTimeout(timer); reject(e); }
      });
    }
    return {get:key => operation('readonly',key),set:(key,value) => operation('readwrite',key,value)};
  }
  return {create,createIndexedDBStore,SCHEMA,LOOKBACK,MAX_DELTA_BARS,FULL_REFRESH_MS};
});
