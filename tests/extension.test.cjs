const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '..', 'extension');
const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
const load = fetch => vm.runInNewContext(read('kino.js') + '\nKino;', { URL, fetch });
const Kino = load();
const manifest = JSON.parse(read('manifest.json'));

test('Local privacy policy covers this version, all destinations and the site preference',()=>{
  const policy=fs.readFileSync(path.join(dir,'../PRIVACY.md'),'utf8');
  assert.ok(policy.includes(manifest.version));
  assert.ok(policy.includes('chrome.storage.local'));
  for (const host of Kino.kinoHosts) assert.ok(policy.includes(host),host);
  assert.match(policy,/HEAD/);
  assert.match(policy,/не чаще раза в час/);
  for (const site of ['lordfilm','mirror','kinokino']) {
    const url=new URL(Kino.target({type:'film',id:'326'},site));
    assert.ok(policy.includes(url.hostname),url.hostname);
  }
});

test('Protocol-relative card links discard private parameters locally', () => {
  const link = Kino.parseLink('//www.kinopoisk.ru/series/1381125/?test=1#cast');
  assert.equal(Kino.target(link,'kinokino'), 'https://kinokino.vip/series/1381125/');
  assert.equal(Kino.target(link,'lordfilm'),'https://303.lordfilm64.com/index.php?do=search&subaction=search&story=1381125');
});

test('LordFilm uses the selected host, strips private parameters and handles short film IDs',()=>{
  const search = (item,site='lordfilm')=>new URL(Kino.target(item,site));
  const film = {type:'film',id:'326',title:'Побег из Шоушенка (фильм, 1994) — Кинопоиск'};
  assert.equal(search(film).searchParams.get('story'),'Побег из Шоушенка');
  assert.equal(search({...film,id:'258687',title:'Интерстеллар'}).searchParams.get('story'),'258687');
  assert.equal(search({...film,id:435,title:'Зелёная миля (1999)'}).searchParams.get('story'),'Зелёная миля');
  assert.equal(search({...film,type:'series',title:'Сериал & фильм'},'mirror').searchParams.get('story'),'Сериал & фильм');
  for (const title of [undefined,'https://example.org/private','/share?token=test','а']) {
    assert.equal(search({...film,title},'mirror').href,'https://rm.lordfilm5.pro/index.php?do=search&subaction=search&story=326');
  }
  for (const bad of [null,undefined,'toString','__proto__','https://example.org','unknown'])
    assert.equal(Kino.target(film,bad),null);
  assert.equal(Kino.target({...film,type:'person'},'lordfilm'),null);
  assert.equal(Kino.target({...film,id:'1&x=secret'},'mirror'),null);
});

test('Likely addresses and URIs cannot reach title search', async () => {
  let calls = 0;
  const client = load(() => { calls++; });
  for (const value of ['//www.kinopoisk.ru/film/3/?test=1','https://example.org','example.org/share?code=DEMO',
    '/share?token=DEMO','../share','(example.org/share)','example.xn--p1ai/share','intranet/share?code=DEMO',
    '?token=DEMO','#token=DEMO','（пример.рф/файл）','/private','(example.org/share?token=DEMO)',
    'mailto:test@example.org','test@example.org','tel:123','localhost:3000/secret','привет.рф/a',
    '127.0.0.1/x','[::1]:8000','ftp://test.org','kinopoisk.ru/name/7/','data:text/plain,x','tg:resolve','']) {
    await assert.rejects(client.search(value));
  }
  assert.equal(calls,0);
});

test('Movie titles with punctuation still work', () => {
  for (const title of ['Дюна: Часть вторая','Mission: Impossible','1+1','9 1/2 недель','Мистер и миссис Смит','Face/Off','Кто я?','#живой'])
    assert.ok(Kino.isTitle(title),title);
});

test('Search normalizes numeric IDs and distinguishes film from series', () => {
  const first = {id:7,__typename:'Film',title:{original:'Movie'}};
  const movies = [first,{...first,id:'7'},{...first,__typename:'TvSeries'}].map(movie=>({movie}));
  const records = Kino.suggestions({suggest:{top:{movies}}});
  assert.deepEqual(Array.from(records,Kino.key),['film/7','series/7']);
  const firstNew = Kino.appendCards(records,[{type:'series',id:7},null,{type:'film',id:8}]);
  assert.equal(firstNew,2);
  assert.equal(records[2].id,'8');
});

test('Search fills only missing fields without changing history order or timestamps', async () => {
  const {Library} = await import('../extension/library.js');
  const item = {id:'7',type:'film'};
  const state = Library.apply(undefined,{action:'save',item});
  Library.apply(state,{action:'visit',item},123);
  state.favorites[0].title = 'Избранное';
  const card = {...item,title:'Фильм',years:'2022',rating:'7.1',poster:'ignored'};
  assert.equal(Library.fillDetails(state,card),true);
  assert.equal(state.favorites[0].title,'Избранное');
  assert.deepEqual(state.history[0],{...item,title:'Фильм',years:'2022',rating:'7.1',time:123});
  assert.equal(Library.fillDetails(state,card),false);
  assert.equal(Library.fillDetails(state,{...card,id:'8'}),false);
});

test('A padded, truncated WebP header cannot throw', async () => {
  const {Library} = await import('../extension/library.js');
  for (const length of [28,29]) {
    const header = Buffer.alloc(length);
    header.write('RIFF');
    header.writeUInt32LE(length-8,4);
    header.write('WEBPVP8 ',8);
    header.writeUInt16LE(100,26);
    assert.equal(Library.validThumbnail(header.toString('base64')),false);
  }
});

test('Manifest V3, browser permissions and package contents', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  for (const n of manifest.version.split('.')) assert.ok(Number(n) <= 65535 && String(Number(n)) === n);
  const origins = ['https://www.kinopoisk.ru/*','https://kinopoisk.ru/*'];
  assert.deepEqual(manifest.host_permissions, origins);
  assert.deepEqual(manifest.optional_host_permissions, ['https://kinokino.vip/*','https://kinokino.red/*','https://brogiro.lat/*']);
  assert.deepEqual([...Kino.checkPermission.origins],manifest.optional_host_permissions);
  assert.ok(manifest.description.length<=132);
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.equal(manifest.content_scripts.length,1);
  assert.deepEqual(manifest.content_scripts[0].matches, origins);
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.match(manifest.content_security_policy.extension_pages, /script-src 'self';/);
  assert.deepEqual(manifest.background, {service_worker:'background.js',type:'module'});
  const packageFiles = ['manifest.json','kino.js','page.js','popup.js','popup.css','popup.html','library.js','background.js',
    'icon16.png','icon32.png','icon48.png','icon128.png'];
  const expected = [...packageFiles, 'README.md'];
  assert.deepEqual(fs.readdirSync(dir).sort(), expected.sort());
  for (const f of expected) assert.ok(fs.lstatSync(path.join(dir,f)).isFile());
  for (const name of ['kino.js','page.js','popup.js']) new vm.Script(read(name), { filename:name });
});

test('Settings normalize legacy and invalid choices and always keep a visible default',()=>{
  assert.equal(Kino.preferences({site:'mirror'}).lord,'mirror');
  const invalid=Kino.preferences({site:'external',theme:'pink',only:'other',lord:'example.org'});
  assert.deepEqual([invalid.primary.id,invalid.theme,invalid.only,invalid.lord],['kinokino','auto','both','lordfilm']);
  for(const only of ['kinokino','lordfilm','both']) {
    const prefs=Kino.preferences({site:'kinokino',only,lord:'mirror'});
    assert.ok(prefs.enabled.includes(prefs.primary));
    assert.equal(prefs.primary.id,only==='lordfilm'?'mirror':'kinokino');
    assert.equal(prefs.enabled.length,only==='both'?2:1);
  }
});

test('Only known checked hosts may replace the KinoKino address',()=>{
  const item={type:'series',id:'1381125'};
  for(const host of ['kinokino.red','brogiro.lat','kinokino.vip']) {
    assert.equal(Kino.target(item,'kinokino',host),'https://'+host+'/series/1381125/');
    assert.equal(Kino.target(item,'mirror',host),Kino.target(item,'mirror'));
  }
  for(const host of [null,'brogiro.lat@evil.com','kinokino.vip/other','https://other.example','down'])
    assert.equal(Kino.target(item,'kinokino',host),'https://kinokino.vip/series/1381125/');
});

test('Links keep only the film or series identifier', () => {
  assert.equal(Kino.target(Kino.parseLink('https://www.kinopoisk.ru/series/1381125/?from=test#cast'),'kinokino'),
    'https://kinokino.vip/series/1381125/');
  assert.equal(Kino.target(Kino.parseLink('kinopoisk.ru/film/258687'),'kinokino'),
    'https://kinokino.vip/film/258687/');
  for (const url of ['https://kinopoisk.ru.invalid/film/3/', 'https://www.kinopoisk.ru/name/7/',
    'https://example.com/film/7/', 'https://kinopoisk.ru/series/1abc/']) assert.equal(Kino.parseLink(url),null);
  for (const id of ['0','hello','2?x',-1,{},null]) assert.equal(Kino.target({type:'film',id},'kinokino'), null);
});

test('Search lists remove duplicate entries, preserve series and restrict poster URLs', () => {
  const film = {id:2,__typename:'Film',title:{original:'Movie'},productionYear:2020,
    gallery:{posters:{vertical:{avatarsUrl:'//example.org/get-kinopoisk-image/12/title-id'}}}};
  const series = {id:3,__typename:'TvSeries',title:{russian:'Сериал'},releaseYears:[{start:2020,end:2021}]};
  const items = Kino.suggestions({suggest:{top:{topResult:{global:film},
    movies:[{movie:film},{movie:series},{movie:{__typename:'Person'}}]}}});
  assert.equal(items.length,2);
  assert.equal(items[0].poster,'https://avatars.mds.yandex.net/get-kinopoisk-image/12/title-id/100x150');
  assert.equal(items[1].type,'series');
  assert.equal(items[1].years,'2020–2021');
});

test('Poster loading accepts only normalized thumbnails on the configured host', async () => {
  const url = 'https://avatars.mds.yandex.net/get-kinopoisk-image/12/title-id/100x150';
  assert.equal(Kino.posterUrl('//avatars.mds.yandex.net/get-kinopoisk-image/12/title-id/600x900'),url);
  assert.equal(Kino.posterUrl(url),url);
  for (const bad of [url+'?id=1',url+'#test',url.replace('yandex.net','example.com'),
    url.replace('/100x150','/original'),url.replace('https:','http:'),'data:image/svg+xml,test']) {
    assert.equal(await Kino.loadPoster(bad),null);
  }
  assert.equal(Kino.thumbnail(null),null);
});

test('A thumbnail is shared across lists until the last reference is removed', async () => {
  const {Library} = await import('../extension/library.js');
  const item = {id:25,type:'series'};
  const state = Library.apply(undefined,{action:'save',item});
  Library.apply(state,{action:'visit',item});
  assert.deepEqual([...Library.keys(state)],['series/25']);
  Library.apply(state,{action:'visit',item:{type:'film',id:25}});
  assert.deepEqual([...Library.keys(state)],['series/25','film/25']);
  Library.apply(state,{action:'clear'});
  assert.deepEqual([...Library.keys(state)],['series/25']);
  Library.apply(state,{action:'unsave',item});
  assert.equal(Library.keys(state).size,0);
});

test('WebP header checks allow 100x150 Chrome thumbnails and reject oversized or animated data', async () => {
  const {Library} = await import('../extension/library.js');
  const header = Buffer.alloc(40);
  header.write('RIFF');
  header.writeUInt32LE(header.length-8,4);
  header.write('WEBPVP8 ',8);
  header.writeUInt16LE(100,26);
  header.writeUInt16LE(150,28);
  assert.ok(Library.validThumbnail(header.toString('base64')));
  header.write('X',15);
  header.writeUInt32LE(10,16);
  header.writeUIntLE(99,24,3);
  header.writeUIntLE(149,27,3);
  assert.ok(Library.validThumbnail(header.toString('base64')));
  header[20] = 2;
  assert.equal(Library.validThumbnail(header.toString('base64')),false);
  header[20] = 0;
  header[24] = 50;
  for (const bad of [header.toString('base64'), null, 'UklGR', 'A'.repeat(33000), 'https://example.com/']) {
    assert.equal(Library.validThumbnail(bad),false);
  }
});

test('Anonymous title search uses only the configured endpoint', async () => {
  const client = load(async (url, options) => {
    assert.equal(url.origin,'https://www.kinopoisk.ru');
    assert.equal(url.pathname,'/api/suggest/v2/');
    assert.equal(url.searchParams.get('query'),'Тест & кино');
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
    return {ok:true,json:async()=>({suggest:{top:{movies:[]}}})};
  });
  assert.equal((await client.search('Тест & кино')).length,0);
  assert.match(read('page.js'),/credentials:\s*'omit'/);
  assert.match(read('kino.js'),/crossOrigin\s*=\s*'anonymous'/);
});

test('Favorites survive history deletion and contain only card details', async () => {
  const {Library} = await import('../extension/library.js');
  const item = {id:25,type:'film',title:'Тест',rating:'8.2',years:'2022',poster:'https://example.com/',
    query:'private',time:555,rawUrl:'https://kinopoisk.ru/film/25/?from=search'};
  const state = Library.apply(undefined,{action:'visit',item},10);
  Library.apply(state,{action:'save',item:state.history[0]});
  Library.apply(state,{action:'save',item:{type:'film',id:'25'}});
  assert.deepEqual(state.favorites,[{id:'25',type:'film',title:'Тест',years:'2022',rating:'8.2'}]);
  assert.deepEqual(state.history,[{...state.favorites[0],time:10}]);
  Library.apply(state,{action:'forget',item});
  assert.equal(state.history.length,0);
  assert.equal(state.favorites.length,1);
  Library.apply(state,{action:'visit',item});
  Library.apply(state,{action:'clear'});
  assert.equal(state.history.length,0);
  assert.equal(state.favorites.length,1);
  Library.apply(state,{action:'unsave',item});
  assert.deepEqual(state.favorites,[]);
});

test('History keeps the latest 100 distinct cards, moves repeats to the top and preserves titles', async () => {
  const {Library} = await import('../extension/library.js');
  const state = Library.apply(undefined,{action:'read'});
  for(let id=1; id<=101; id++) {
    Library.apply(state,{action:'visit',item:{type:'series',id,title:'Серия '+id}},id);
  }
  assert.equal(state.history.length,100);
  assert.equal(state.history.at(-1).id,'2');
  Library.apply(state,{action:'visit',item:{type:'series',id:'20'}},500);
  assert.equal(state.history[0].title,'Серия 20');
  assert.equal(state.history[0].time,500);
  assert.equal(state.history[1].id,'101');
  assert.equal(state.history.filter(c=>c.id==='20').length,1);
  assert.throws(()=>Library.apply(state,{action:'visit',item:{type:'series',id:'1/2'}}));
  assert.throws(()=>Library.apply(state,{action:'save',item:{type:'bad',id:'2'}}));
  assert.equal(state.history.length,100);
});

test('Only popup manages lists, page may report only its own card, incognito is excluded', async () => {
  const {Library} = await import('../extension/library.js');
  const runtime = {id:'test', getURL:file=>'chrome-extension://test/'+file};
  const url = 'https://www.kinopoisk.ru/film/25/?x=1';
  const page = {id:runtime.id,frameId:0,url,tab:{id:42,incognito:false,url}};
  const popup = {id:runtime.id,url:runtime.getURL('popup.html')};
  const visit = {action:'open',site:'kinokino',host:'brogiro.lat',sourceTab:{id:1,url:'https://example.org/'},
    item:{type:'film',id:'25',title:'Фильм — Кинопоиск',extra:'ignore'}};
  const authorize = (message,sender) => Library.authorize(message,sender,runtime);
  assert.deepEqual(authorize(visit,page),{popup:false,message:{action:'open',site:'kinokino',
    sourceTab:{id:42,url},allowShort:false,item:{type:'film',id:'25',title:'Фильм'}}});
  for (const action of ['read','clear','save','unsave','forget','posters','backfill','visit','check']) {
    assert.equal(authorize({action},page),null);
    assert.ok(authorize({action},popup).popup);
  }
  const moved = {...page,url:'https://www.kinopoisk.ru/film/250/'};
  assert.deepEqual(authorize(visit,moved),authorize(visit,page));
  assert.equal(authorize({...visit,item:{type:'film',id:'250'}},moved),null);
  for(const override of [{id:'foreign'},{frameId:1},{tab:{url,incognito:true}},{tab:{}},{tab:{url,pendingUrl:url}},
    {tab:{url:'https://www.kinopoisk.ru/series/25/'}},{tab:{url:'https://www.kinopoisk.ru/film/250/'}},
    {tab:{url:'https://www.kinopoisk.ru.invalid/film/25/'}},{tab:{url:'http://www.kinopoisk.ru/film/25/'}},
    {url:'https://kinopoisk.ru/film/25/'},
    {url:'https://example.com/film/25/'},{url:'http://kinopoisk.ru/film/25/'}]) {
    assert.equal(authorize(visit,{...page,...override}),null);
  }
  assert.equal(authorize({action:'read'},{...popup,tab:{incognito:true}}),null);
  for (const poster of ['https://example.org/get-kinopoisk-image/1/img/100x150','http://localhost/']) {
    assert.equal(authorize({...visit,item:{...visit.item,poster}},page).message.item.poster,undefined);
  }
});
