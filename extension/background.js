'use strict';

import {Library} from './library.js';

function transact({action, item, items, thumbnail}) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('kino-po-kliku', 2);
    let expired = false;
    let tx;
    const timeout = setTimeout(() => {
      expired = true;
      if (tx) {
        try { tx.abort(); } catch { /* Already committed. */ }
      } else reject(Error('Database unavailable'));
    }, 1800);
    open.onupgradeneeded = event => {
      if (event.oldVersion < 1) open.result.createObjectStore('lists');
      open.result.createObjectStore('posters');
    };
    open.onerror = () => { clearTimeout(timeout); reject(open.error); };
    open.onsuccess = () => {
      const db = open.result;
      if (expired) return db.close();
      const write = !['read','posters'].includes(action);
      tx = db.transaction(['lists','posters'], write ? 'readwrite' : 'readonly');
      const posters = tx.objectStore('posters');
      const result = {};
      tx.onabort = () => { clearTimeout(timeout); reject(tx.error); };
      tx.oncomplete = () => { clearTimeout(timeout); resolve(result); };
      db.close();
      if (action === 'posters') {
        result.images = {};
        for (const card of items) {
          const key = Kino.key(card);
          const request = posters.get(key);
          request.onsuccess = () => { result.images[key] = request.result ?? null; };
        }
        return;
      }
      const store = tx.objectStore('lists');
      const read = store.get('library');
      read.onsuccess = () => {
        try {
          const before = write && Library.keys(read.result);
          if (action === 'backfill') {
            if (!before.has(Kino.key(item))) return;
            if (Library.fillDetails(read.result, item)) {
              store.put(read.result, 'library');
              result.updated = true;
            }
          } else {
            result.state = Library.apply(read.result, {action, item});
            if (!write) {
              const keys = posters.getAllKeys();
              keys.onsuccess = () => { result.posterKeys = keys.result; };
              return;
            }
            store.put(result.state, 'library');
            const after = Library.keys(result.state);
            for (const key of before) if (!after.has(key)) posters.delete(key);
          }
          if (!['save','visit','backfill'].includes(action)) return;
          const key = Kino.key(item);
          const check = posters.getKey(key);
          check.onsuccess = () => {
            result.hasPoster = Boolean(check.result);
            if (!result.hasPoster && Library.validThumbnail(thumbnail)) {
              try {
                posters.put(thumbnail, key);
                result.hasPoster = true;
              } catch (error) {
                tx.abort();
                reject(error);
              }
            }
          };
        } catch { tx.abort(); }
      };
    };
  });
}

// A click may close the popup or navigate away before the poster finishes loading.
async function finishPoster(item) {
  const url = Kino.posterUrl(item.poster);
  if (!url || url !== item.poster) return;
  const response = await fetch(url, {credentials:'omit', referrerPolicy:'no-referrer',
    redirect:'error', signal:AbortSignal.timeout(7000)});
  if (!response.ok) return;
  const blob = await response.blob();
  if (blob.size > 512000 || !/^image\/(jpeg|webp|png|avif)$/.test(blob.type)) return;
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(100, 150);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, 100, 150);
  bitmap.close();
  const webp = await canvas.convertToBlob({type:'image/webp', quality:0.85});
  if (webp.size > 24576) return;
  const thumbnail = btoa(String.fromCharCode(...new Uint8Array(await webp.arrayBuffer())));
  const result = await transact({action:'backfill', item, thumbnail});
  if (result.hasPoster) await chrome.runtime.sendMessage({type:'poster-ready', key:Kino.key(item)});
}

// One check for every popup in this profile, including across worker restarts.
let pendingCheck;
async function checkKinoKino() {
  if (!await chrome.permissions.contains(Kino.checkPermission)) return 'off';
  const {kinoCheck} = await chrome.storage.local.get('kinoCheck');
  const at = Date.now();
  if (Number.isSafeInteger(kinoCheck?.at) && at >= kinoCheck.at && at - kinoCheck.at < 3600000)
    return kinoCheck.status;
  // Reserve the hour before sending anything, even if Chrome exits mid-request.
  await chrome.storage.local.set({kinoCheck:{at,status:'interrupted'}});
  const results = await Promise.all(Kino.kinoHosts.map(probe));
  const status = results.find(host => Kino.kinoHosts.includes(host)) ||
    (results.includes('unknown') ? 'unknown' : 'down');
  await chrome.storage.local.set({kinoCheck:{at,status}});
  return status;
}

async function probe(host) {
  try {
    const response = await fetch('https://' + host + '/', {
      method:'HEAD', credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store',
      redirect:'manual', signal:AbortSignal.timeout(3000)
    });
    // Redirects do not confirm that the destination works. Probe known hosts independently.
    if (response.ok) return host;
    return [403,405,429,501].includes(response.status) ? 'unknown' : null;
  } catch { return null; }
}

// A successful navigation can close the popup before it can record history.
async function openCard(request) {
  const {item,site} = request;
  if (!Kino.key(item)) return {error:'invalid'};
  if (site !== 'kinokino' && !Kino.lordQuery(item)) {
    const {state} = await transact({action:'read'}).catch(() => ({}));
    if (state) {
      for (const list of [state.favorites,state.history]) {
        const saved = list.find(entry => Kino.key(entry) === Kino.key(item));
        if (saved && Kino.lordQuery(saved)) { item.title = saved.title; break; }
      }
    }
  }
  const result = await Kino.navigate(request);
  if (!result.ok) return result;
  try {
    await storeCard({...request,action:'visit'});
  } catch {
    await chrome.action.setBadgeText({text:'!'});
  }
  return result;
}

async function storeCard(message) {
  const {action,item,thumbnail} = message;
  const result = await transact(message).catch(error => {
    if (!thumbnail || error?.name !== 'QuotaExceededError') throw error;
    return transact({...message,thumbnail:null});
  });
  if (['visit','save'].includes(action) && !result.hasPoster && !thumbnail && item.poster)
    finishPoster(item).catch(() => {}); // Missing pictures can be filled from search later.
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const request = Library.authorize(message, sender, chrome.runtime);
  if (!request) return;
  const {action, items} = request.message;
  if (action === 'open') {
    openCard(request.message).then(reply, () => reply({error:'navigation'}));
    return true;
  }
  if (action === 'check' && request.popup) {
    pendingCheck ??= checkKinoKino().finally(() => { pendingCheck = null; });
    pendingCheck.then(reply, () => reply('unknown'));
    return true;
  }
  if (action === 'posters' && (!Array.isArray(items) || items.length > 4 ||
      !items.every(Kino.key))) return;
  storeCard(request.message).then(reply, () => reply({ok:false}));
  return true;
});
