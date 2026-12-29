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

test('Manifest V3, browser permissions and package contents', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  for (const n of manifest.version.split('.')) assert.ok(Number(n) <= 65535 && String(Number(n)) === n);
  const origins = ['https://www.kinopoisk.ru/*','https://kinopoisk.ru/*'];
  assert.deepEqual(manifest.host_permissions, origins);
  assert.deepEqual(manifest.permissions ?? [], []);
  assert.equal(manifest.content_scripts.length,1);
  assert.deepEqual(manifest.content_scripts[0].matches, origins);
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.match(manifest.content_security_policy.extension_pages, /script-src 'self';/);
  const expected = ['manifest.json','kino.js','page.js','popup.js','popup.css','popup.html',
    'icon16.png','icon32.png','icon48.png','icon128.png'];
  assert.deepEqual(fs.readdirSync(dir).sort(), expected.sort());
  for (const f of expected) assert.ok(fs.lstatSync(path.join(dir,f)).isFile());
  for (const name of expected.filter(s => s.endsWith('.js'))) new vm.Script(read(name), { filename:name });
});

test('Links keep only the film or series identifier', () => {
  assert.equal(Kino.target(Kino.parseLink('https://www.kinopoisk.ru/series/1381125/?from=test#cast')),
    'https://www.kinokino.vip/series/1381125/');
  assert.equal(Kino.target(Kino.parseLink('kinopoisk.ru/film/258687')),
    'https://www.kinokino.vip/film/258687/');
  for (const url of ['https://kinopoisk.ru.invalid/film/3/', 'https://www.kinopoisk.ru/name/7/',
    'https://example.com/film/7/', 'https://kinopoisk.ru/series/1abc/']) assert.equal(Kino.parseLink(url),null);
  for (const id of ['0','hello','2?x',-1,{},null]) assert.equal(Kino.target({type:'film',id}), null);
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
  assert.match(read('popup.js'),/crossOrigin\s*=\s*'anonymous'/);
});
