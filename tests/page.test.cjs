const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname,'..','extension',name),'utf8');
const poster = 'https://avatars.mds.yandex.net/get-kinopoisk-image/1/current/100x150';

function page({origin='https://www.kinopoisk.ru',canonical,ogUrl,fetch,ogImage=poster} = {}) {
  let listener;
  const host = {attachShadow:()=>({append(){}}),append(){},replaceChildren(){},setAttribute(){},hasAttribute(){},addEventListener(){}};
  const document = {
    createElement:()=>host,body:{append(){}},title:'Дюна — Кинопоиск',
    querySelectorAll:()=>[],
    querySelector(selector) {
      if (selector.includes('canonical')) return {href:canonical};
      if (selector.includes('og:url')) return {content:ogUrl};
      if (selector.includes('og:image')) return {content:ogImage};
      if (selector.includes('poster')) return {src:poster.replace('current','recommendation')};
    }
  };
  const runtime = {id:'test', getURL:file=>'chrome-extension://test/'+file,
    onMessage:{addListener:fn=>{listener=fn;}}};
  const location = new URL(origin+'/film/7/');
  vm.runInNewContext(source('kino.js')+'\n'+source('page.js'),{
    document, location, chrome:{runtime,extension:{inIncognitoContext:true}}, window:{addEventListener(){},matchMedia:()=>({addEventListener(){}})}, Option:class {}, URL, fetch, AbortSignal,
    MutationObserver:class {observe(){}}, ResizeObserver:class {observe(){}}, requestAnimationFrame:fn=>fn()
  });
  return (message,sender={id:'test',url:runtime.getURL('popup.html')}) =>
    new Promise(resolve=>{if (!listener(message,sender,resolve)) resolve(null);});
}

const current = {type:'kinokino-card',key:'film/7'};
const more = {type:'kinokino-more',query:'Дюна'};
test('Poster comes from the current card, never a global recommendation', async () => {
  assert.equal((await page()(current)).poster,poster);
  assert.equal((await page({ogImage:null})(current)).poster,null);
  assert.equal((await page({canonical:'https://www.kinopoisk.ru/film/8/'})(current)).poster,null);
  assert.equal(await page()({...current,key:'series/7'}),null);
});

test('A conflicting canonical or Open Graph address invalidates title and poster together',async()=>{
  const good='https://www.kinopoisk.ru/film/7/';
  const old='https://www.kinopoisk.ru/film/8/';
  assert.equal((await page({canonical:good,ogUrl:good})(current)).title,'Дюна');
  for(const refs of [{canonical:old},{canonical:good,ogUrl:old},{ogUrl:old}]) {
    const result=await page(refs)(current);
    assert.equal(result.title,'');
    assert.equal(result.poster,null);
  }
});

test('Only this popup can request additional results on www, never for a URL', async () => {
  let calls = 0;
  const fetch = ()=>{calls++;};
  const send = page({fetch});
  assert.equal(await send(more,{id:'other',url:'chrome-extension://test/popup.html'}),null);
  assert.equal(await send(more,{id:'test',url:'https://www.kinopoisk.ru/'}),null);
  assert.equal(await send({...more,query:'example.org/path?token=x'}),null);
  assert.equal(await send({...more,query:'/share?token=x'}),null);
  assert.equal(await page({fetch,origin:'https://kinopoisk.ru'})(more),null);
  assert.equal(calls,0);
});

test('Concurrent identical queries share a request, omit credentials and return only card fields', async () => {
  let calls = 0;
  const send = page({fetch:async(url,options)=>{
    calls++;
    assert.equal(new URL(url).hostname,'graphql.kinopoisk.ru');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    const {variables} = JSON.parse(options.body);
    assert.equal(variables.withUserData,false);
    assert.equal(variables.keyword,more.query);
    const movie = {id:7,__typename:'Film',title:{russian:'Дюна'},cast:{},mainTrailer:{}};
    return {ok:true,json:async()=>({data:{suggest:{top:{movies:[{movie}]}}}})};
  }});
  const result = await Promise.all([send(more),send(more)]);
  assert.equal(calls,1);
  for (const {items} of result) {
    assert.equal(items[0].title,'Дюна');
    assert.ok(!('cast' in items[0]) && !('mainTrailer' in items[0]));
  }
  await send(more);
  assert.equal(calls,2);
});

test('Failed search can be retried', async () => {
  let calls=0;
  const send=page({fetch:async()=>({ok:++calls>1,json:async()=>({data:{suggest:{top:{movies:[]}}}})})});
  assert.ok((await send(more)).error);
  assert.equal((await send(more)).items.length,0);
});
