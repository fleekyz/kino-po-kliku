'use strict';

import {Library} from './library.js';

function transact(message) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('kino-po-kliku', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('lists');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const write = message.action !== 'read';
      const tx = db.transaction('lists', write ? 'readwrite' : 'readonly');
      const store = tx.objectStore('lists');
      const read = store.get('library');
      let state;
      read.onsuccess = () => {
        try {
          state = Library.apply(read.result, message);
          if (write) store.put(state, 'library');
        } catch { tx.abort(); }
      };
      tx.oncomplete = () => resolve(state);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const request = Library.authorize(message, sender, chrome.runtime);
  if (!request) return;
  transact(request.message).then(
    state => reply(request.popup ? {state} : {ok:true}),
    () => reply({ok:false})
  );
  return true;
});
