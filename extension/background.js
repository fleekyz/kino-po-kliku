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

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const request = Library.authorize(message, sender, chrome.runtime);
  if (!request) return;
  const {action, item, items, thumbnail} = request.message;
  if (action === 'posters' && (!Array.isArray(items) || items.length > 4 ||
      !items.every(card => Kino.target(card)))) return;
  transact(request.message).catch(error => {
    if (!thumbnail || error?.name !== 'QuotaExceededError') throw error;
    return transact({...request.message, thumbnail:null});
  }).then(result => {
    reply(request.popup ? result : {ok:true});
    if (['visit','save'].includes(action) && !result.hasPoster && !thumbnail && item.poster)
      finishPoster(item).catch(() => {}); // Missing pictures can be filled from search later.
  }, () => {
    if (action === 'visit') chrome.action.setBadgeText({text:'!'});
    reply({ok:false});
  });
  return true;
});
