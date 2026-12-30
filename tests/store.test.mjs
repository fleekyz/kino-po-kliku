import test from 'node:test';
import assert from 'node:assert/strict';
import {uploadDraft} from '../.github/store.mjs';

const itemId = 'eooibphinbknjaippljhcgppokckiiap';
const options = {token:'test', publisher:'test-id', version:'1.3.0', zip:Buffer.from('test')};
const published = {publishedItemRevisionStatus:{distributionChannels:[{crxVersion:'1.2.0'}]}};
const status = 'https://chromewebstore.googleapis.com/v2/publishers/test-id/items/'+itemId+':fetchStatus';
const upload = 'https://chromewebstore.googleapis.com/upload/v2/publishers/test-id/items/'+itemId+':upload';
function simulate(...responses) {
  const calls = [];
  const result = uploadDraft(options, async (url, request) => {
    calls.push(url);
    assert.equal(request.redirect,'error');
    assert.equal(request.headers.Authorization,'Bearer test');
    assert.equal(request.method,url === upload ? 'POST' : 'GET');
    assert.equal(request.body,url === upload ? options.zip : undefined);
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
    await assert.rejects(uploadDraft({...options,version}, () => assert.fail('Unexpected request')), /версия пакета/);
  }
});
