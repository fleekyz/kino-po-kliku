const {test,before,after,beforeEach} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright-core');

let ctx, popup, p, url;
const pageErrors = [];
const poster = 'https://avatars.mds.yandex.net/get-kinopoisk-image/1/cover/100x150';
const card = {type:'film',id:'7'};
const click = selector => p.locator(selector).first().click();
const view = name => click('[data-view="'+name+'"]');
const send = message => p.evaluate(m=>chrome.runtime.sendMessage(m),message);
const state = async () => (await send({action:'read'})).state;
const render = (count,selector='.result') =>
  p.waitForFunction(([n,s])=>document.querySelectorAll(s).length===n,[count,selector]);
const thumbnail = () => p.evaluate(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=100; canvas.height=150;
  return canvas.toDataURL('image/webp').split(',')[1];
});

async function load() {
  await p.goto(url);
  await p.waitForFunction(()=>ready);
}

before(async () => {
  const executablePath = process.env.CHROME_PATH || (process.platform === 'win32' ?
    path.join(process.env.LOCALAPPDATA,'Google/Chrome/Application/chrome.exe') : '/usr/bin/google-chrome');
  ctx = await chromium.launchPersistentContext('', {
    headless:true, executablePath, ignoreDefaultArgs:['--disable-extensions'],
    args:['--enable-unsafe-extension-debugging','--host-resolver-rules=MAP * ~NOTFOUND',
      '--proxy-server=http://127.0.0.1:1','--disable-background-networking']
  });
  ctx.setDefaultTimeout(5000);
  const cdp = await ctx.browser().newBrowserCDPSession();
  const {id} = await cdp.send('Extensions.loadUnpacked',{path:path.resolve(__dirname,'../extension')});
  popup = 'chrome-extension://'+id;
  url = popup+'/popup.html';
  await ctx.route(/^https?:/,route=>route.abort());
  p = await ctx.newPage();
  p.on('pageerror',error=>pageErrors.push(error.message));
  // Seed the last schema without posters. The real worker upgrades it on first use.
  await p.goto(popup+'/icon48.png');
  await p.evaluate(item=>new Promise((resolve,reject)=>{
    const open = indexedDB.open('kino-po-kliku',1);
    open.onupgradeneeded = ()=>open.result.createObjectStore('lists');
    open.onsuccess = ()=>{
      const db = open.result;
      const tx = db.transaction('lists','readwrite');
      tx.objectStore('lists').put({favorites:[item],history:[]},'library');
      tx.oncomplete = ()=>{db.close();resolve();};
      tx.onabort = reject;
    };
    open.onerror = reject;
  }),card);
});

beforeEach(load);
after(async () => {
  await ctx?.close();
  assert.deepEqual(pageErrors,[]);
});

test('Upgrades old lists and fills a title without a poster while offline', async () => {
  await view('favorites');
  assert.match(await p.locator('.title').innerText(),/7/);
  await view('search');
  await p.evaluate(item=>{
    records = [{...item,title:'Дюна',years:'2021'}];
    display(0);
  },card);
  await p.waitForFunction(()=>library.favorites[0].title==='Дюна');
  await load();
  await view('favorites');
  await p.fill('input','дюн');
  assert.equal(await p.locator('.title').innerText(),'Дюна');
  await send({action:'unsave',item:card});
});

test('Popup follows color changes without reloading or clearing the search', async () => {
  await p.fill('input','kinopoisk.ru/film/7/');
  for (const [colorScheme,background,accent] of [
    ['dark','rgb(23, 23, 27)','rgb(197, 246, 91)'],
    ['light','rgb(255, 255, 255)','rgb(56, 104, 0)']
  ]) {
    await p.emulateMedia({colorScheme});
    assert.equal(await p.evaluate(()=>getComputedStyle(document.body).backgroundColor),background);
    assert.equal(await p.locator('#sections [aria-pressed=true]').evaluate(el=>getComputedStyle(el).color),accent);
    assert.equal(await p.locator('input').inputValue(),'kinopoisk.ru/film/7/');
    assert.ok(await p.isVisible('.result'));
  }
  await p.emulateMedia({colorScheme:null});
});

test('A stalled image never delays the save message, even on immediate popup close', async () => {
  await p.evaluate(({card,poster})=>{
    Kino.loadPoster=()=>new Promise(()=>{});
    records=[{...card,poster}];
    display(0);
    document.querySelector('.save').click();
  },{card,poster});
  await p.close();
  p = await ctx.newPage();
  p.on('pageerror',error=>pageErrors.push(error.message));
  await load();
  assert.equal((await state()).favorites[0]?.id,card.id);
  await send({action:'unsave',item:card});
});

test('Posters are batched, cached, shared and removed only with the last reference', async () => {
  const data = await thumbnail();
  for (let id=1; id<=4; id++) await send({action:'save',item:{type:'film',id,title:'Кино '+id},thumbnail:data});
  await send({action:'visit',item:{type:'film',id:1}});
  await load();
  await p.evaluate(()=>{
    window.reads=0;
    const original=chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage=m=>{if(m.action==='posters') window.reads++;return original(m);};
  });
  await view('favorites');
  await render(4,'.cover canvas');
  await p.fill('input','к');
  await p.fill('input','ки');
  await render(4,'.cover canvas');
  assert.equal(await p.evaluate(()=>window.reads),1);
  for (let id=1; id<=4; id++) await send({action:'unsave',item:{type:'film',id}});
  assert.deepEqual((await send({action:'read'})).posterKeys,['film/1']);
  await send({action:'clear'});
  await send({action:'backfill',item:{type:'film',id:1},thumbnail:data});
  assert.deepEqual((await send({action:'read'})).posterKeys,[]);
});

for (const initial of [2,4]) {
  test('Pagination resumes at the first new card after '+initial+' results', async () => {
    await p.evaluate(count=>{
      const items=Array.from({length:5},(_,i)=>({type:'film',id:String(i+1)}));
      records=items.slice(0,count);
      input.value='Дюна';
      canExpand=true;
      chrome.tabs.query=async()=>[{id:123}];
      chrome.tabs.sendMessage=async()=>({items});
      display(0);
    },initial);
    await click('#next');
    await p.waitForFunction(()=>!loadingMore);
    assert.deepEqual(await p.evaluate(()=>records.map(i=>i.id)),['1','2','3','4','5']);
    assert.equal(await p.evaluate(()=>page),initial===2?0:1);
    if (initial===2) await click('#next');
    assert.match(await p.locator('.title').innerText(),/5/);
  });
}

async function failRead() {
  await p.evaluate(async()=>{
    const original=chrome.runtime.sendMessage;
    chrome.runtime.sendMessage=async()=>({ok:false});
    await change('read');
    chrome.runtime.sendMessage=original;
  });
}

test('Storage errors show a retry instead of an empty list', async () => {
  await failRead();
  await view('history');
  assert.equal(await p.locator('#status').textContent(),'');
  assert.ok(await p.isVisible('#retryLists'));
  await click('#retryLists');
  await p.waitForFunction(()=>ready);
  assert.ok(await p.isHidden('#warning'));
});

test('A failed clear blocks deletion until a fresh read and a new confirmation', async()=>{
  await send({action:'visit',item:card});
  await load();
  await view('history');
  await click('#clearHistory');
  await p.evaluate(()=>{
    const original=chrome.runtime.sendMessage;
    chrome.runtime.sendMessage=async()=>{chrome.runtime.sendMessage=original;return {ok:false};};
  });
  await click('#confirmClear');
  await p.locator('#retryLists').waitFor();
  assert.ok(await p.isHidden('#historyTools'));
  assert.ok(await p.isHidden('#confirmation'));
  await p.evaluate(async()=>{await change('clear');await change('forget',{item:{type:'film',id:'7'}});});
  assert.equal((await state()).history.length,1);
  await click('#retryLists');
  await render(1);
  await click('#clearHistory');
  await click('#confirmClear');
  await render(0);
  assert.deepEqual((await state()).history,[]);
});

test('Retry restores the title, year and poster for an already pasted link',async()=>{
  await send({action:'save',item:{...card,title:'Дюна',years:'2021'},thumbnail:await thumbnail()});
  try {
    await failRead();
    await p.fill('input','kinopoisk.ru/film/7/');
    assert.match(await p.locator('.title').innerText(),/7/);
    await click('#retryLists');
    await render(1,'.cover canvas');
    assert.equal(await p.locator('.title').innerText(),'Дюна');
    assert.match(await p.locator('.meta').innerText(),/2021/);
    assert.equal(await p.locator('.save').getAttribute('aria-pressed'),'true');
  } finally { await send({action:'unsave',item:card}); }
});

test('The popup checks the tab after writing history before replacing a page',async()=>{
  const updates=await p.evaluate(async item=>{
    const original='https://www.kinopoisk.ru/film/7/';
    const updates=[];
    let tab;
    window.close=()=>{};
    chrome.tabs.get=async()=>tab;
    chrome.tabs.update=async(id,{url})=>updates.push([id,url]);
    for (const next of [{url:original},{url:original+'cast/'},{url:original,pendingUrl:original+'cast/'},
      {url:original.replace('film','series')},{}]) {
      tab={id:123,url:original};
      chrome.runtime.sendMessage=async()=>{tab=next;return {state:library};};
      await openItem(item,tab);
    }
    return updates;
  },card);
  assert.deepEqual(updates,[[123,'https://www.kinokino.vip/film/7/']]);
  assert.match(await p.locator('#status').innerText(),/изменилась/);
});

test('Four search results use indexed lookups even with 5000 favorites',async()=>{
  const calls=await p.evaluate(async()=>{
    const favorites=Array.from({length:5000},(_,i)=>({type:'film',id:String(i+1)}));
    chrome.runtime.sendMessage=async()=>({state:{favorites,history:[]}});
    await change('read');
    const key=Kino.key;
    let count=0;
    Kino.key=item=>{count++;return key(item);};
    records=favorites.slice(-4);
    display(0);
    return count;
  });
  assert.ok(calls<100,'key lookups: '+calls);
  await render(4,'.save[aria-pressed="true"]');
});

test('Failed history writes still open the movie and warn on the next launch', async () => {
  const target=await p.evaluate(async item=>{
    chrome.runtime.sendMessage=async()=>({ok:false});
    window.close=()=>{};
    let target;
    chrome.tabs.create=async tab=>{target=tab.url;};
    await openItem(item);
    return target;
  },card);
  assert.equal(target,'https://www.kinokino.vip/film/7/');
  await load();
  await p.locator('#warning').waitFor();
  assert.match(await p.locator('#warning').innerText(),/историю/);
});

test('Stale search results cannot replace the next query', async () => {
  const ids = await p.evaluate(async()=>{
    let finish;
    Kino.search=q=>q==='old'?new Promise(r=>{finish=r;}):[{id:'2',type:'film'}];
    const pending=search('old');
    await search('new');
    finish([{id:'1',type:'film'}]);
    await pending;
    return records.map(i=>i.id);
  });
  assert.deepEqual(ids,['2']);
});

test('Incognito navigation does not contact the library', async () => {
  const calls = await p.evaluate(async item=>{
    let accesses=0;
    privateWindow=true;
    chrome.runtime.sendMessage=async()=>{accesses++;};
    chrome.tabs.create=async()=>{};
    window.close=()=>{};
    await openItem(item);
    await change('save',{item});
    return accesses;
  },card);
  assert.equal(calls,0);
});

test('Worker finishes a slow poster after navigation and keeps its URL out of storage', async () => {
  const worker=ctx.serviceWorkers().find(w=>w.url()===popup+'/background.js');
  await worker.evaluate(()=>{
    self.originalFetch=self.fetch;
    self.fetch=(url,options)=>new Promise(resolve=>{
      self.posterRequest={url,credentials:options.credentials,redirect:options.redirect};
      self.finish=async()=>{
        const canvas=new OffscreenCanvas(100,150);
        canvas.getContext('2d').fillRect(0,0,100,150);
        resolve(new Response(await canvas.convertToBlob({type:'image/png'})));
      };
    });
  });
  try {
    const result=await send({action:'visit',item:{...card,poster}});
    assert.equal(result.state.history[0].poster,undefined);
    assert.equal(result.hasPoster,false);
    assert.deepEqual(await worker.evaluate(()=>self.posterRequest),{url:poster,credentials:'omit',redirect:'error'});
    await load();
    await view('history');
    await worker.evaluate(()=>self.finish());
    await render(1,'.cover canvas');
    assert.deepEqual((await send({action:'read'})).posterKeys,['film/7']);
  } finally {
    await worker.evaluate(()=>{self.fetch=self.originalFetch;});
    await send({action:'clear'});
  }
});

test('A thumbnail quota failure retries only the card, in a fresh transaction', async () => {
  const worker=ctx.serviceWorkers().find(w=>w.url()===popup+'/background.js');
  await worker.evaluate(()=>{
    self.originalPut=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){
      if (this.name==='posters') throw new DOMException('Test quota','QuotaExceededError');
      return self.originalPut.apply(this,args);
    };
  });
  try {
    const result=await send({action:'save',item:card,thumbnail:await thumbnail()});
    assert.equal(result.state.favorites[0].id,card.id);
    assert.deepEqual((await send({action:'read'})).posterKeys,[]);
  } finally {
    await worker.evaluate(()=>{IDBObjectStore.prototype.put=self.originalPut;});
    await send({action:'unsave',item:card});
  }
});

async function firstPage() {
  await p.evaluate(()=>{
    input.value='Дюна';
    records=[1,2,3,4].map(id=>({id:String(id),type:'film'}));
    canExpand=true;
    display(0);
    chrome.tabs.query=async()=>[{id:123}];
  });
}

test('Switching views during tab discovery starts a fresh lookup',async()=>{
  await firstPage();
  const result=await p.evaluate(async()=>{
    const query=chrome.tabs.query;
    let resolve;
    chrome.tabs.query=()=>new Promise(r=>{resolve=r;});
    chrome.tabs.sendMessage=async()=>({items:[{type:'film',id:'5'}]});
    const first=advance();
    switchView('favorites');
    switchView('search');
    resolve([{id:123}]);
    await first;
    chrome.tabs.query=query;
    await advance();
    return [page,records.length,$('#openKP').hidden];
  });
  assert.deepEqual(result,[1,5,true]);
});

test('A silent tab times out and pagination can be retried',async()=>{
  await firstPage();
  await p.evaluate(()=>{
    chrome.tabs.sendMessage=()=>new Promise(()=>{});
    const schedule=window.setTimeout;
    window.setTimeout=(fn,ms)=>schedule(fn,ms===10000?0:ms);
  });
  await click('#next');
  await p.waitForFunction(()=>!loadingMore);
  assert.match(await p.locator('#status').innerText(),/повторить/);
  assert.ok(await p.isEnabled('#next'));
  await p.evaluate(()=>{chrome.tabs.sendMessage=async()=>({items:[{type:'film',id:'5'}]});});
  await click('#next');
  await render(1);
  assert.match(await p.locator('.title').innerText(),/5/);
});

test('The missing-tab prompt fits a 600px popup with four results in both themes',async()=>{
  await firstPage();
  await p.evaluate(async()=>{chrome.tabs.query=async()=>[];await advance();});
  assert.ok(await p.isVisible('#openKP'));
  for (const colorScheme of ['light','dark']) {
    await p.emulateMedia({colorScheme});
    const size=await p.evaluate(()=>[document.body.scrollHeight,$('footer').getBoundingClientRect().bottom]);
    assert.ok(Math.max(...size)<=600,'popup size: '+size);
    await render(4);
  }
  await p.emulateMedia({colorScheme:null});
});

test('Switching views during expansion keeps one request and the first new card', async () => {
  await firstPage();
  const result = await p.evaluate(async()=>{
    let resolve;
    let calls=0;
    const items = [{type:'film',id:'5'}];
    chrome.tabs.sendMessage=()=>{calls++;return new Promise(r=>{resolve=r;});};
    const first=advance();
    await Promise.resolve();
    switchView('favorites');
    switchView('search');
    const second=advance();
    resolve({items});
    await Promise.all([first,second]);
    return [calls,page,records.length];
  });
  assert.deepEqual(result,[1,1,5]);
});

test('The page button follows the visible toolbar and the system theme', async()=>{
  const tab=await ctx.newPage();
  try {
    await tab.route('https://www.kinopoisk.ru/**',route=>route.fulfill({
      contentType:'text/html',body:'<div class="styles_header__a"><div class="styles_buttons__a">A</div></div>'}));
    await tab.goto('https://www.kinopoisk.ru/film/22/');
    const host=tab.locator('#kinokino-shortcut');
    await host.waitFor();
    await tab.evaluate(()=>{
      const old=document.querySelector('.styles_header__a');
      old.hidden=true;
      const fresh=document.createElement('div');
      fresh.className='styles_header__b';
      const actions=document.createElement('div');
      actions.className='styles_buttons__b';
      actions.textContent='B';
      fresh.append(actions);
      document.body.append(fresh);
    });
    await tab.locator('.styles_buttons__b + #kinokino-shortcut').waitFor();
    assert.equal(await host.count(),1);
    // Inspect the closed shadow root without exposing it to page scripts.
    const cdp=await ctx.newCDPSession(tab);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const {root}=await cdp.send('DOM.getDocument',{depth:-1,pierce:true});
    const button=node=>node.nodeName==='BUTTON'?node:
      [...(node.children||[]),...(node.shadowRoots||[])].map(button).find(Boolean);
    const {nodeId}=button(root);
    for (const [colorScheme,expected] of [['dark','rgb(27, 27, 32)'],['light','rgb(197, 246, 91)']]) {
      await tab.emulateMedia({colorScheme});
      // The background transitions for 150 ms inside the closed shadow root.
      const deadline=Date.now()+2000;
      let background;
      do {
        await tab.evaluate(()=>new Promise(requestAnimationFrame));
        const {computedStyle}=await cdp.send('CSS.getComputedStyleForNode',{nodeId});
        background=computedStyle.find(x=>x.name==='background-color').value;
      } while (background!==expected && Date.now()<deadline);
      assert.equal(background,expected);
    }
  } finally {await tab.close();}
});

test('The page button records the current card and opens only the normalized target', async () => {
  const tab=await ctx.newPage();
  try {
    await tab.route('https://www.kinopoisk.ru/**',route=>route.fulfill({
      contentType:'text/html; charset=utf-8',body:'<h1>Проверка</h1>'}));
    await tab.route('https://www.kinokino.vip/**',route=>route.fulfill({body:'ok'}));
    await tab.goto('https://www.kinopoisk.ru/series/99/?private=test');
    await tab.locator('#kinokino-shortcut').click();
    await tab.waitForURL('https://www.kinokino.vip/series/99/');
    assert.equal(await tab.evaluate(()=>document.referrer),'');
    const [item]=(await state()).history;
    assert.equal(item.title,'Проверка');
    assert.equal(item.type,'series');
    assert.equal(item.id,'99');
  } finally {
    await tab.close();
    await send({action:'clear'});
  }
});

test('A saved search poster is encoded once and survives an offline reload', async () => {
  await p.route(poster,route=>route.fulfill({path:path.resolve(__dirname,'../extension/icon128.png'),
    contentType:'image/png',headers:{'access-control-allow-origin':'*'}}));
  await p.evaluate(({card,poster})=>{
    const encode=Kino.thumbnail;
    window.encodes=0;
    Kino.thumbnail=img=>{window.encodes++;return encode(img);};
    records=[{...card,poster,title:'Кино'}];
    display(0);
  },{card,poster});
  await render(1,'.cover img');
  await click('.save');
  await p.waitForFunction(()=>library.favorites.length===1);
  await view('favorites');
  await render(1,'.cover canvas');
  await view('search');
  await render(1,'.cover img');
  assert.equal(await p.evaluate(()=>window.encodes),1);
  await p.unroute(poster);
  await load();
  await view('favorites');
  await render(1,'.cover canvas');
  await send({action:'unsave',item:card});
});
