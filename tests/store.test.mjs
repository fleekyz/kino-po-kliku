import test from 'node:test';
import assert from 'node:assert/strict';
import {runStore} from '../.github/store.mjs';
import {releaseNotes} from '../.github/release-notes.mjs';

test('Релиз включает только раздел нужной версии и имя её ZIP', () => {
  const log = '# История\r\n## 1.3.40\r\nДругое\r\n## 1.3.4\r\n### Поиск\r\n- Фильтры\r\n## 1.3.3\r\nСтарое';
  const notes = releaseNotes(log, '1.3.4');
  assert.match(notes, /^### Поиск\r\n- Фильтры/);
  assert.match(notes, /KinoPoKliku-1\.3\.4-store\.zip/);
  assert.doesNotMatch(notes, /Другое|Старое/);
  for (const bad of ['', '## 1.3.4\n ', log + '\n## 1.3.4\nПовтор'])
    assert.throws(() => releaseNotes(bad, '1.3.4'), /CHANGELOG/);
});

const itemId = 'eooibphinbknjaippljhcgppokckiiap';
const options = {token:'test', publisher:'test-id', version:'1.3.0', zip:Buffer.from('test'),mode:'draft'};
const published = {publishedItemRevisionStatus:{distributionChannels:[{crxVersion:'1.2.0'}]}};
const status = 'https://chromewebstore.googleapis.com/v2/publishers/test-id/items/'+itemId+':fetchStatus';
const upload = 'https://chromewebstore.googleapis.com/upload/v2/publishers/test-id/items/'+itemId+':upload';
const publish = status.replace(':fetchStatus',':publish');
const simulate = (...responses) => run('draft',...responses);
function run(mode,...responses) {
  const calls = [];
  const result = runStore({...options,mode}, async (url, request) => {
    calls.push(url);
    assert.equal(request.redirect,'error');
    assert.equal(request.headers.Authorization,'Bearer test');
    assert.equal(request.method,url === status ? 'GET' : 'POST');
    if (url === publish) {
      assert.equal(request.headers['Content-Type'],'application/json');
      assert.deepEqual(JSON.parse(request.body),{publishType:'DEFAULT_PUBLISH',skipReview:false});
    } else assert.equal(request.body,url === upload ? options.zip : undefined);
    const response = responses.shift();
    assert.ok(response);
    return {ok:!response.status, status:response.status, json:async()=>({itemId,...response})};
  }, async()=>{});
  return {result,calls};
}

test('Draft upload only checks the item and sends one ZIP', async()=>{
  const {result,calls}=simulate(published,{uploadState:'SUCCEEDED',crxVersion:'1.3.0'});
  await result;
  assert.deepEqual(calls,[status,upload]);
});

test('Pending review, first publication, existing version and wrong item block uploads', async()=>{
  for (const response of [{}, {...published, submittedItemRevisionStatus:{state:'PENDING_REVIEW'}},
    {...published,lastAsyncUploadState:'IN_PROGRESS'}, {...published,itemId:'other'},
    {publishedItemRevisionStatus:{distributionChannels:[{crxVersion:'1.3.0'}]}},{status:403}]) {
    const {result,calls}=simulate(response);
    await assert.rejects(result);
    assert.deepEqual(calls,[status]);
  }
});

test('Asynchronous processing is polled without resending the ZIP', async()=>{
  const {result,calls}=simulate(published,{uploadState:'IN_PROGRESS'},
    {lastAsyncUploadState:'IN_PROGRESS'},{lastAsyncUploadState:'SUCCEEDED'});
  await result;
  assert.deepEqual(calls,[status,upload,status,status]);
});

test('Unexpected responses, timeouts and processing failures cannot report success', async()=>{
  for (const response of [{status:400},{uploadState:'FAILED'},{uploadState:'SUCCEEDED'},{uploadState:'SUCCEEDED',crxVersion:'1.2.0'},
    {uploadState:'IN_PROGRESS'},{}]) {
    const {result,calls}=simulate(published,response,...Array(15).fill({lastAsyncUploadState:'IN_PROGRESS'}));
    await assert.rejects(result);
    assert.equal(calls.filter(u=>u===upload).length,1);
  }
});

for (const state of ['REJECTED','CANCELLED']) {
  test(state + ' does not block a corrected draft', async () => {
    const {result,calls} = simulate({...published,submittedItemRevisionStatus:{state}},
      {uploadState:'SUCCEEDED',crxVersion:options.version});
    await result;
    assert.deepEqual(calls,[status,upload]);
  });
}

test('Staged, pending and unknown submissions never trigger a POST', async () => {
  for (const state of ['STAGED','PENDING_REVIEW','UNKNOWN',undefined]) {
    const {result,calls} = simulate({...published,submittedItemRevisionStatus:{state}});
    await assert.rejects(result);
    assert.deepEqual(calls,[status]);
  }
});

test('Every published channel must have a known and strictly lower numeric version', async () => {
  for (const versions of [[],['1.10.0'],['1.3'],['1.3.0.0'],['1.2.9','1.3.0.1'],['bad'],[undefined]]) {
    const {result,calls} = simulate({publishedItemRevisionStatus:{
      distributionChannels:versions.map(crxVersion=>({crxVersion}))}});
    await assert.rejects(result);
    assert.deepEqual(calls,[status]);
  }
});

test('Invalid versions are rejected before contacting the store', async () => {
  for (const version of ['01.3.2','1.65536.0','0.0.0']) {
    await assert.rejects(runStore({...options,version}, () => assert.fail('Unexpected request')), /версия пакета/);
  }
});

test('Access check only reads the existing item, even during review', async () => {
  const {result,calls} = run('check',{...published,submittedItemRevisionStatus:{state:'PENDING_REVIEW'}});
  await result;
  assert.deepEqual(calls,[status]);
});

test('Only release mode submits the verified package for review and automatic publication', async () => {
  const {result,calls} = run('release',published,{uploadState:'SUCCEEDED',crxVersion:options.version},
    {state:'PENDING_REVIEW'});
  assert.match(await result,/PENDING_REVIEW/);
  assert.deepEqual(calls,[status,upload,publish]);
});

test('Release waits for the async upload to finish before publishing once', async () => {
  const {result,calls} = run('release',published,{uploadState:'IN_PROGRESS'},
    {lastAsyncUploadState:'SUCCEEDED'},{state:'PUBLISHED'});
  await result;
  assert.deepEqual(calls,[status,upload,status,publish]);
});

test('Invalid mode, active review or failed upload cannot publish', async () => {
  for (const attempt of [run('invalid'), run('release',{...published,submittedItemRevisionStatus:{state:'STAGED'}}),
    run('release',published,{uploadState:'SUCCEEDED',crxVersion:'1.2.0'}),
    run('release',published,{uploadState:'IN_PROGRESS'},{lastAsyncUploadState:'FAILED'})]) {
    await assert.rejects(attempt.result);
    assert.ok(!attempt.calls.includes(publish));
  }
});

test('An unexpected review status or API failure never retries a submission', async () => {
  for (const response of [{status:403},{state:'REJECTED'},{state:'STAGED'},{itemId:'other'},{}]) {
    const {result,calls} = run('release',published,{uploadState:'SUCCEEDED',crxVersion:options.version},response);
    await assert.rejects(result);
    assert.deepEqual(calls,[status,upload,publish]);
  }
});
