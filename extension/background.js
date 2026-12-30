'use strict';

import {Library} from './library.js';

function transact(message) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('kino-po-kliku', 2);
    open.onupgradeneeded = event => {
      if (event.oldVersion < 1) open.result.createObjectStore('lists');
      open.result.createObjectStore('posters');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const write = !['read','poster'].includes(message.action);
      const tx = db.transaction(['lists','posters'], write ? 'readwrite' : 'readonly');
      const posters = tx.objectStore('posters');
      tx.onabort = () => reject(tx.error);
      db.close();
      if (message.action === 'poster') {
        const poster = posters.get(Library.key(message.item));
        tx.oncomplete = () => resolve({thumbnail:poster.result});
        return;
      }
      const store = tx.objectStore('lists');
      const read = store.get('library');
      let state;
      read.onsuccess = () => {
        try {
          const before = write && Library.keys(read.result);
          if (message.action === 'backfill') {
            const key = Library.key(message.item);
            if (before.has(key) && Library.validThumbnail(message.thumbnail)) {
              const check = posters.getKey(key);
              check.onsuccess = () => {
                if (!check.result) posters.put(message.thumbnail, key);
              };
            }
            return;
          }
          state = Library.apply(read.result, message);
          if (write) {
            store.put(state, 'library');
            const after = Library.keys(state);
            for (const key of before) if (!after.has(key)) posters.delete(key);
            if (['visit','save'].includes(message.action) && Library.validThumbnail(message.thumbnail))
              posters.put(message.thumbnail, Library.key(message.item));
          }
        } catch { tx.abort(); }
      };
      tx.oncomplete = () => resolve({state});
    };
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const request = Library.authorize(message, sender, chrome.runtime);
  if (!request) return;
  if (message.action === 'poster' && (!message.item || !Kino.target(message.item))) return;
  transact(request.message).catch(error => {
    // Saving a card should still work when a thumbnail exceeds the storage quota.
    if (!request.message.thumbnail || error?.name !== 'QuotaExceededError') throw error;
    return transact({...request.message, thumbnail:null});
  }).then(
    result => reply(request.popup ? result : {ok:true}),
    () => reply({ok:false})
  );
  return true;
});
