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
    await p.waitForFunction(theme=>document.documentElement.dataset.theme===theme,colorScheme);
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

async function captureTabs(t) {
  const worker=ctx.serviceWorkers()[0];
  await p.evaluate(()=>{window.close=()=>{};});
  await worker.evaluate(()=>{
    self.originalTabs={create:chrome.tabs.create,update:chrome.tabs.update,get:chrome.tabs.get};
    self.targets=[];
    chrome.tabs.create=async({url})=>targets.push(url);
  });
  t.after(async()=>{await worker.evaluate(()=>Object.assign(chrome.tabs,originalTabs));});
  return worker;
}

test('A replaced or pending tab cannot create a history entry',async t=>{
  const worker=await captureTabs(t);
  const original='https://www.kinopoisk.ru/film/7/';
  await worker.evaluate(()=>{
    chrome.tabs.get=async()=>self.tab;
    chrome.tabs.update=async(id,{url})=>targets.push([id,url]);
  });
  for (const next of [{url:original+'cast/'},{url:original,pendingUrl:original+'cast/'},
    {url:original.replace('film','series')},{},{url:original}]) {
    await worker.evaluate(next=>{self.tab={id:123,...next};},next);
    await p.evaluate(([item,url])=>openItem(item,{id:123,url}),[card,original]);
    if (next.url!==original || next.pendingUrl) {
      assert.match(await p.locator('#status').innerText(),/изменилась/);
      assert.equal((await state()).history.length,0);
    }
  }
  assert.deepEqual(await worker.evaluate(()=>targets),[[123,'https://kinokino.vip/film/7/']]);
  assert.equal((await state()).history.length,1);
  await send({action:'clear'});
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

test('Failed history writes still open the movie and warn on the next launch', async t=>{
  const worker=await captureTabs(t);
  await worker.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(){
      IDBObjectStore.prototype.put=put;
      throw Error('Storage failure');
    };
  });
  await p.evaluate(item=>openItem(item),card);
  assert.deepEqual(await worker.evaluate(()=>targets),['https://kinokino.vip/film/7/']);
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

test('Site choice persists across views and restarts, without changing cards or private preferences',async t=>{
  const item={type:'series',id:'1381125',title:'Магическая битва'};
  await send({action:'save',item});
  await send({action:'visit',item});
  try {
    await load();
    assert.equal(await p.inputValue('#site'),'kinokino');
    await p.fill('input','kinopoisk.ru/series/1381125/?private=test');
    await click('#settingsButton');
    await p.selectOption('#site','lordfilm');
    await p.selectOption('#lord','mirror');
    await click('#done');
    assert.equal(await p.locator('.title').innerText(),item.title);
    await p.waitForFunction(async()=>(await chrome.storage.local.get('site')).site==='mirror');
    await load();
    assert.equal(await p.inputValue('#site'),'mirror');
    const worker=await captureTabs(t);
    for (const section of ['favorites','history','search']) {
      await view(section);
      if (section==='search') await p.fill('input','kinopoisk.ru/series/1381125/?private=test');
      await click('.open');
      await p.waitForFunction(()=>!opening);
    }
    assert.deepEqual(await worker.evaluate(()=>targets),
      Array(3).fill('https://rm.lordfilm5.pro/index.php?do=search&subaction=search&story=1381125'));
    assert.equal((await state()).history.length,1);
    const stored=await p.evaluate(async()=>{
      const root=document.createElement('span');
      let options,update;
      await Kino.bindSettings(root,true,document.createElement('span'),(prefs,change)=>{options=prefs;update=change});
      const initial=options.primary.id;
      await update({theme:'light',only:'lordfilm'});
      return [initial,options.primary.id,root.dataset.theme,(await chrome.storage.local.get('site')).site];
    });
    assert.deepEqual(stored,['kinokino','lordfilm','light','mirror']);
    await p.evaluate(()=>chrome.storage.local.set({site:'https://example.org/'}));
    await p.waitForFunction(()=>prefs.primary.id==='kinokino');
  } finally {
    await p.evaluate(()=>chrome.storage.local.clear());
    await send({action:'unsave',item});
    await send({action:'clear'});
  }
});

test('Settings preserve pagination, theme and visible providers through reloads',async()=>{
  try {
    await p.emulateMedia({colorScheme:'dark'});
    await firstPage();
    await p.evaluate(()=>{records.push({id:'5',type:'film'});display(1);});
    await click('#settingsButton');
    await click('#themes [data-theme=light]');
    await click('#resources [data-provider=kinokino]');
    assert.ok(await p.isDisabled('#resources [data-provider=lordfilm]'));
    assert.ok(await p.isDisabled('#site'));
    assert.ok(await p.isDisabled('#fallback'));
    await p.keyboard.press('Escape');
    assert.equal(await p.inputValue('input'),'Дюна');
    assert.equal(await p.evaluate(()=>page),1);
    await render(1,'.sources button');
    assert.equal(await p.locator('.sources button').innerText(),'LordFilm');
    await load();
    assert.equal(await p.getAttribute('html','data-theme'),'light');
    assert.equal(await p.inputValue('#site'),'lordfilm');
    await click('#settingsButton');
    await click('#resources [data-provider=kinokino]');
    await click('#resources [data-provider=lordfilm]');
    assert.ok(await p.isHidden('#address'));
    await click('#themes [data-theme=auto]');
    await click('#done');
    assert.equal(await p.getAttribute('html','data-theme'),'dark');
    assert.equal(await p.inputValue('#site'),'kinokino');
  } finally {
    await p.emulateMedia({colorScheme:null});
    await p.evaluate(()=>chrome.storage.local.clear());
  }
});

test('Individual buttons never change the default in search, favorites and history',async t=>{
  const item={type:'series',id:'1381125',title:'Магическая битва'};
  try {
    await send({action:'save',item});
    await load();
    const worker=await captureTabs(t);
    await p.fill('input','kinopoisk.ru/series/1381125/');
    for (const section of ['search','favorites','history']) {
      if(section==='history') await p.evaluate(()=>change('read'));
      if(section!=='search') await view(section);
      for (const selector of ['.sources [data-provider=lordfilm]','.sources [data-provider=kinokino]']) {
        await click(selector);
        await p.waitForFunction(()=>!opening);
      }
      await p.press('input','Enter');
      await p.waitForFunction(()=>!opening);
    }
    const kino='https://kinokino.vip/series/1381125/';
    const lord='https://303.lordfilm64.com/index.php?do=search&subaction=search&story=1381125';
    assert.deepEqual(await worker.evaluate(()=>targets),Array(3).fill([lord,kino,kino]).flat());
    assert.equal(await p.inputValue('#site'),'kinokino');
  } finally {
    await send({action:'unsave',item});
    await send({action:'clear'});
  }
});

test('Three HEAD probes share one hour even on failure, concurrent requests and popup reload',async()=>{
  const worker=ctx.serviceWorkers()[0];
  assert.equal(await send({action:'check'}),'off');
  await worker.evaluate(()=>{
    globalThis.restore={fetch,now:Date.now,contains:chrome.permissions.contains};
    globalThis.clock=Date.now();
    Date.now=()=>clock;
    chrome.permissions.contains=async()=>true;
    globalThis.probes=[];
    globalThis.working=['brogiro.lat'];
    globalThis.fetch=async(url,{method,credentials,redirect,referrerPolicy,cache,signal})=>{
      probes.push([url,method,credentials,redirect,referrerPolicy,cache,signal instanceof AbortSignal]);
      const host=new URL(url).hostname;
      if(!working.length && host==='brogiro.lat') throw Error('timeout');
      return {ok:working.includes(host),status:working.length?302:503};
    };
  });
  try {
    const check=()=>send({action:'check'});
    const count=()=>worker.evaluate(()=>probes.length);
    assert.deepEqual(await Promise.all([check(),check(),check()]),Array(3).fill('brogiro.lat'));
    assert.deepEqual(await worker.evaluate(()=>probes),
      ['kinokino.vip','kinokino.red','brogiro.lat'].map(h=>['https://'+h+'/','HEAD','omit','manual','no-referrer','no-store',true]));
    await load();
    await worker.evaluate(()=>{clock+=3599999;working=[];});
    assert.equal(await check(),'brogiro.lat');
    assert.equal(await count(),3);
    await worker.evaluate(()=>clock++);
    assert.equal(await check(),'down');
    await worker.evaluate(()=>{clock+=3599999;working=['brogiro.lat','kinokino.red'];});
    assert.equal(await check(),'down');
    assert.equal(await count(),6);
    await worker.evaluate(()=>clock++);
    assert.equal(await check(),'kinokino.red');
    await worker.evaluate(()=>{clock+=3600000;working.push('kinokino.vip');});
    assert.equal(await check(),'kinokino.vip');
    assert.equal(await count(),12);
  } finally {
    await worker.evaluate(()=>{
      globalThis.fetch=restore.fetch;
      Date.now=restore.now;
      chrome.permissions.contains=restore.contains;
    });
    await p.evaluate(()=>chrome.storage.local.clear());
  }
});

test('Opt-in checks wait on fast Enter, respect a manual choice and stop in private mode',async t=>{
  try {
    const worker=await captureTabs(t);
    await p.evaluate(()=>{
      window.checks=0;
      chrome.permissions.request=async()=>false;
      chrome.permissions.remove=async()=>true;
      const send=chrome.runtime.sendMessage;
      chrome.runtime.sendMessage=m=>{
        if(m.action!=='check') return send(m);
        window.checks++;
        return new Promise(resolve=>{window.finish=resolve;});
      };
    });
    await p.fill('input','kinopoisk.ru/series/1381125/?secret=yes');
    await click('#settingsButton');
    await click('#fallback');
    assert.equal(await p.getAttribute('#fallback','aria-checked'),'false');
    assert.equal(await p.evaluate(()=>checks),0);
    await p.evaluate(()=>{chrome.permissions.request=async()=>true;});
    await p.selectOption('#lord','mirror');
    await click('#fallback');
    await click('#done');
    await p.press('input','Enter');
    assert.equal(await p.evaluate(()=>checks),1);
    await p.evaluate(()=>finish('down'));
    await p.waitForFunction(()=>!opening);
    assert.match(await p.locator('#enterSite').innerText(),/LordFilm/);
    await click('.sources [data-provider=kinokino]');
    await p.evaluate(()=>finish('down'));
    await p.waitForFunction(()=>!opening);
    await click('.open');
    await p.evaluate(()=>finish('brogiro.lat'));
    await p.waitForFunction(()=>!opening);
    assert.deepEqual(await worker.evaluate(()=>targets),[
      'https://rm.lordfilm5.pro/index.php?do=search&subaction=search&story=1381125',
      'https://kinokino.vip/series/1381125/','https://brogiro.lat/series/1381125/'
    ]);
    await p.evaluate(()=>{privateWindow=true;refresh();});
    assert.equal(await p.evaluate(()=>checks),3);
    await p.evaluate(()=>{privateWindow=false;});
    await click('#settingsButton');
    await click('#fallback');
    await click('#done');
    await p.fill('input','kinopoisk.ru/film/326/');
    assert.equal(await p.evaluate(()=>checks),3);
  } finally {
    await p.evaluate(()=>chrome.storage.local.clear());
    await send({action:'clear'});
  }
});

test('A later manual choice cancels the pending check even for the same card',async t=>{
  const worker=await captureTabs(t);
  try {
    await p.evaluate(()=>{
      autoSwitch=true;
      const send=chrome.runtime.sendMessage;
      chrome.runtime.sendMessage=m=>m.action==='check'?new Promise(r=>window.finish=r):send(m);
    });
    for (const id of ['4504336','1381125']) {
      await p.fill('input','kinopoisk.ru/series/1381125/');
      await p.press('input','Enter');
      if (id!=='1381125') await p.fill('input','kinopoisk.ru/film/'+id+'/');
      await click('.sources [data-provider=lordfilm]');
      await p.evaluate(()=>finish('brogiro.lat'));
      await p.waitForFunction(()=>!opening && !probing);
      assert.equal((await state()).history[0].id,id);
    }
    assert.deepEqual(await worker.evaluate(()=>targets),['4504336','1381125'].map(id=>
      'https://303.lordfilm64.com/index.php?do=search&subaction=search&story='+id));
  } finally { await send({action:'clear'}); }
});

test('A failed tab creation never records a visit and success returns only an acknowledgement',async t=>{
  const worker=await captureTabs(t);
  const msg={action:'open',site:'kinokino',item:card};
  try {
    await worker.evaluate(()=>{chrome.tabs.create=async()=>{throw Error('new tab failed');};});
    assert.deepEqual(await send(msg),{error:'navigation'});
    assert.equal((await state()).history.length,0);
    await worker.evaluate(()=>{chrome.tabs.create=async()=>{};});
    assert.deepEqual(await send(msg),{ok:true});
    assert.equal((await state()).history[0].id,card.id);
  } finally { await send({action:'clear'}); }
});

test('A real tab opening can close the popup before the worker saves history',async()=>{
  const target='https://kinokino.vip/series/1381125/';
  await ctx.route(target,route=>route.fulfill({body:'ok'}));
  const worker=ctx.serviceWorkers()[0];
  await worker.evaluate(()=>{
    self.createTab=chrome.tabs.create;
    const pause=new Promise(resolve=>{self.resumeOpen=resolve;});
    chrome.tabs.create=async options=>{
      const tab=await createTab(options);
      await pause;
      return tab;
    };
  });
  let tab;
  try {
    const opened=ctx.waitForEvent('page');
    await p.fill('input','kinopoisk.ru/series/1381125/');
    await click('.open');
    tab=await opened;
    await tab.waitForURL(target);
    await p.close();
    await worker.evaluate(()=>resumeOpen());
    p=await ctx.newPage();
    p.on('pageerror',error=>pageErrors.push(error.message));
    await load();
    await p.waitForFunction(async()=> (await chrome.runtime.sendMessage({action:'read'})).state.history.length===1);
    assert.deepEqual((await state()).history.map(item=>item.id),['1381125']);
  } finally {
    await worker.evaluate(()=>{chrome.tabs.create=createTab;resumeOpen();});
    await ctx.unroute(target);
    await tab?.close();
    await send({action:'clear'});
  }
});

test('LordFilm uses saved titles and requires an explicit choice for unknown short IDs',async t=>{
  const worker=await captureTabs(t);
  const item={type:'film',id:'326'};
  try {
    await p.fill('input','kinopoisk.ru/film/326/');
    await click('.sources [data-provider=lordfilm]');
    await p.locator('#shortId').waitFor();
    assert.equal((await state()).history.length,0);
    await click('#byNumber');
    await p.waitForFunction(()=>!opening);
    await send({action:'save',item:{...item,title:'Побег из Шоушенка'}});
    await click('.sources [data-provider=lordfilm]');
    await p.waitForFunction(()=>!opening);
    assert.deepEqual((await worker.evaluate(()=>targets)).map(u=>new URL(u).searchParams.get('story')),
      ['326','Побег из Шоушенка']);
  } finally {
    await send({action:'unsave',item});
    await send({action:'clear'});
  }
});

test('Interrupted checks and rejected HEAD requests keep the hour limit without forcing LordFilm',async()=>{
  const worker=ctx.serviceWorkers()[0];
  await worker.evaluate(()=>{
    self.originalCheck={fetch,contains:chrome.permissions.contains};
    chrome.permissions.contains=async()=>true;
    self.count=0;
    self.fetch=async()=>{count++;return {ok:false,status:405};};
  });
  try {
    await p.evaluate(()=>chrome.storage.local.set({kinoCheck:{at:Date.now()-4000,status:'interrupted'}}));
    assert.equal(await send({action:'check'}),'interrupted');
    assert.equal(await worker.evaluate(()=>count),0);
    await p.evaluate(()=>chrome.storage.local.set({kinoCheck:{at:Date.now()-3600001,status:'interrupted'}}));
    assert.equal(await send({action:'check'}),'unknown');
    assert.equal(await send({action:'check'}),'unknown');
    assert.equal(await worker.evaluate(()=>count),3);
  } finally {
    await worker.evaluate(()=>{self.fetch=originalCheck.fetch;chrome.permissions.contains=originalCheck.contains;});
    await p.evaluate(()=>chrome.storage.local.clear());
  }
});

test('A theme change after a failed read preserves provider settings and avoids redundant checks',async()=>{
  try {
    const stored=await p.evaluate(async()=>{
      const local=chrome.storage.local;
      await local.set({only:'lordfilm',site:'mirror',lord:'mirror'});
      const get=local.get;
      local.get=async()=>{local.get=get;throw Error('offline');};
      let save;
      await Kino.bindSettings(document.createElement('span'),false,document.createElement('span'),
        (_,change)=>{save=change;});
      await save({theme:'light'});
      return local.get(null);
    });
    assert.deepEqual(stored,{only:'lordfilm',site:'mirror',lord:'mirror',theme:'light'});
    await p.evaluate(()=>chrome.storage.local.clear());
    await load();
    await p.fill('input','kinopoisk.ru/film/326/');
    await p.evaluate(()=>{
      autoSwitch=true;
      window.originalButton=$('#results .sources button');
      window.checks=0;
      const send=chrome.runtime.sendMessage;
      chrome.runtime.sendMessage=m=>m.action==='check'?(checks++,Promise.resolve('down')):send(m);
    });
    await click('#settingsButton');
    await click('#themes [data-theme=dark]');
    await p.waitForFunction(async()=>(await chrome.storage.local.get('theme')).theme==='dark');
    await click('#done');
    assert.deepEqual(await p.evaluate(()=>[checks,originalButton.isConnected]),[0,true]);
  } finally { await p.evaluate(()=>chrome.storage.local.clear()); }
});

test('A pasted link reuses only the matching tab title and preserves saved metadata',async()=>{
  const found=await p.evaluate(async()=>{
    const url='https://www.kinopoisk.ru/film/326/';
    chrome.tabs.sendMessage=async()=>{throw Error('Tab loaded before installation');};
    currentItem=await currentCard({id:42,url,title:'Побег из Шоушенка (1994) — Кинопоиск'});
    const paste=link=>{
      input.value=link;
      refresh();
      return new URL(Kino.target(records[0],'lordfilm')).searchParams.get('story');
    };
    const queries=[paste(url+'?private=test'),paste(url.replace('film','series')),paste(url.replace('326','435'))];
    await change('save',{item:{type:'film',id:'326',years:'1994'}});
    queries.push(paste(url),records[0].years);
    await change('unsave',{item:currentItem});
    return queries;
  });
  assert.deepEqual(found,['Побег из Шоушенка','326','435','Побег из Шоушенка','1994']);
});

test('Site storage errors are visible, separate from library errors and cleared on recovery',async()=>{
  await p.evaluate(()=>{
    const local=chrome.storage.local;
    const save=local.set;
    local.set=async()=>{local.set=save;throw Error('Quota');};
  });
  await click('#settingsButton');
  await p.selectOption('#site','lordfilm');
  await p.locator('#siteWarning').waitFor();
  assert.match(await p.locator('#siteWarning').innerText(),/временн/);
  assert.equal(await p.inputValue('#site'),'lordfilm');
  await click('#done');
  await failRead();
  assert.ok(await p.isVisible('#warning'));
  assert.ok(await p.isVisible('#siteWarning'));
  await click('#retryLists');
  await p.waitForFunction(()=>ready);
  assert.ok(await p.isVisible('#siteWarning'));
  await click('#settingsButton');
  await p.selectOption('#site','kinokino');
  await p.waitForFunction(async()=>(await chrome.storage.local.get('site')).site==='kinokino');
  assert.ok(await p.isHidden('#siteWarning'));
  await p.evaluate(()=>chrome.storage.local.clear());
  await p.evaluate(async()=>{
    chrome.storage.local.get=async()=>{throw Error('Read error');};
    await Kino.bindSettings(document.createElement('div'),false,$('#siteWarning'),()=>{});
  });
  assert.match(await p.locator('#siteWarning').innerText(),/прочитать/);
});

for (const stage of ['fresh','header before URL','old header','old canonical','missing header']) {
  test('Same-document navigation records the live card with '+stage,async()=>{
    const tab=await ctx.newPage();
    try {
      await tab.route('https://www.kinopoisk.ru/**',route=>route.fulfill({
        contentType:'text/html; charset=utf-8',
        body:'<title>Побег из Шоушенка (фильм, 1994) — Кинопоиск</title><link rel="canonical" href="/film/326/"><h1>Побег из Шоушенка (1994)</h1>'}));
      await tab.route('https://303.lordfilm64.com/**',route=>route.fulfill({body:'ok'}));
      await p.evaluate(()=>chrome.storage.local.set({site:'lordfilm'}));
      await tab.goto('https://www.kinopoisk.ru/film/326/');
      const host=tab.locator('#kinokino-shortcut');
      await host.waitFor();
      await tab.evaluate(stage=>{
        const h1=document.querySelector('h1');
        if(stage==='header before URL') h1.textContent='Зеленая миля (1999)';
        history.pushState({},'','/film/435/');
        if(stage!=='old canonical') document.querySelector('link').href=location.href;
        if(stage==='fresh'||stage==='old canonical') h1.textContent='Зеленая миля (1999)';
        if(stage==='missing header') h1.remove();
        return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      },stage);
      const card=await p.evaluate(async()=>{
        const [live]=await chrome.tabs.query({url:'https://www.kinopoisk.ru/film/435/'});
        return currentCard(live);
      });
      const expected=stage==='fresh'||stage==='header before URL'?'Зеленая миля (1999)':'';
      assert.equal(card.title,expected);
      const height=(await host.boundingBox()).height;
      await host.click();
      if (!expected) {
        await tab.waitForFunction(h=>document.querySelector('#kinokino-shortcut').getBoundingClientRect().height>h,height);
        await host.click({position:{x:45,y:20}});
      }
      await tab.waitForURL(u=>u.host==='303.lordfilm64.com');
      assert.equal(new URL(tab.url()).searchParams.get('story'),expected?'Зеленая миля':'435');
      const {history}=await state();
      assert.equal(history.length,1);
      assert.equal(history[0].id,'435');
      assert.equal(history[0].title,expected);
    } finally {
      await tab.close();
      await p.evaluate(()=>chrome.storage.local.clear());
      await send({action:'clear'});
    }
  });
}

test('The page and popup share one selector and short IDs use a clean movie title',async()=>{
  const tab=await ctx.newPage();
  try {
    await tab.route('https://www.kinopoisk.ru/**',route=>route.fulfill({
      contentType:'text/html; charset=utf-8',body:'<h1>Побег из Шоушенка (1994)</h1>'}));
    await tab.route('https://rm.lordfilm5.pro/**',route=>route.fulfill({body:'ok'}));
    await click('#settingsButton');
    await p.selectOption('#lord','mirror');
    await click('#done');
    await tab.goto('https://www.kinopoisk.ru/film/326/?private=test');
    await tab.locator('#kinokino-shortcut').waitFor();
    await tab.keyboard.press('Tab');
    await tab.keyboard.press('Tab');
    await tab.keyboard.press('ArrowDown');
    await p.waitForFunction(()=>prefs.primary.id==='mirror');
    await tab.locator('#kinokino-shortcut').click();
    await tab.waitForURL(url=>url.hostname==='rm.lordfilm5.pro');
    const url=new URL(tab.url());
    assert.equal(url.searchParams.get('story'),'Побег из Шоушенка');
    assert.equal(url.searchParams.has('private'),false);
    assert.equal(await tab.evaluate(()=>document.referrer),'');
    assert.equal((await state()).history[0].id,'326');
  } finally {
    await tab.close();
    await p.evaluate(()=>chrome.storage.local.clear());
    await send({action:'clear'});
  }
});

test('The page button records the current card and opens only the normalized target', async () => {
  const tab=await ctx.newPage();
  try {
    await tab.route('https://www.kinopoisk.ru/**',route=>route.fulfill({
      contentType:'text/html; charset=utf-8',body:'<h1>Проверка</h1>'}));
    await tab.route('https://kinokino.vip/**',route=>route.fulfill({body:'ok'}));
    await p.evaluate(()=>chrome.storage.local.set({site:'lordfilm'}));
    await tab.goto('https://www.kinopoisk.ru/series/99/?private=test');
    const host=tab.locator('#kinokino-shortcut');
    await host.waitFor();
    const oldWidth=(await host.boundingBox()).width;
    await click('#settingsButton');
    await p.selectOption('#site','kinokino');
    await tab.waitForFunction(w=>document.querySelector('#kinokino-shortcut').getBoundingClientRect().width!==w,oldWidth);
    await tab.locator('#kinokino-shortcut').click();
    await tab.waitForURL('https://kinokino.vip/series/99/');
    assert.equal(await tab.evaluate(()=>document.referrer),'');
    const [item]=(await state()).history;
    assert.equal(item.title,'Проверка');
    assert.equal(item.type,'series');
    assert.equal(item.id,'99');
  } finally {
    await tab.close();
    await p.evaluate(()=>chrome.storage.local.clear());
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
