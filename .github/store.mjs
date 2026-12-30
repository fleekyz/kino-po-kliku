import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const item = 'eooibphinbknjaippljhcgppokckiiap';
const base = 'https://chromewebstore.googleapis.com';

export async function uploadDraft({token, publisher, version, zip}, send = fetch, wait = delay) {
  if (!token || !/^[a-zA-Z0-9_-]{1,128}$/.test(publisher || '') || !/^\d+\.\d+\.\d+$/.test(version))
    throw Error('Проверьте параметры подключения и версию.');
  const path = '/v2/publishers/' + publisher + '/items/' + item;
  async function call(upload = false) {
    const url = base + (upload ? '/upload' + path + ':upload' : path + ':fetchStatus');
    const headers = {Authorization:'Bearer ' + token};
    if (upload) headers['Content-Type'] = 'application/zip';
    const response = await send(url, {method:upload ? 'POST' : 'GET', headers,
      body:upload ? zip : undefined, redirect:'error', signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('Chrome Web Store API, HTTP ' + response.status + '. Проверьте доступ и состояние карточки.');
    const result = await response.json();
    if (result.itemId !== item) throw Error('Google вернул другой идентификатор расширения.');
    return result;
  }

  const busy = state => ['IN_PROGRESS','UPLOAD_IN_PROGRESS'].includes(state);
  const status = await call();
  if (status.submittedItemRevisionStatus || busy(status.lastAsyncUploadState))
    throw Error('В Google уже есть заявка или идёт загрузка. Проверьте статус в кабинете.');
  if (!status.publishedItemRevisionStatus)
    throw Error('Сначала завершите первую публикацию вручную в кабинете.');
  const published = status.publishedItemRevisionStatus.distributionChannels ?? [];
  if (published.some(channel => channel.crxVersion === version))
    throw Error('Эта версия уже опубликована.');
  const result = await call(true);
  if (result.crxVersion && result.crxVersion !== version) throw Error('Версия ответа не совпадает с версией пакета.');
  let state = result.uploadState;
  for (let i=0; busy(state) && i<15; i++) {
    await wait(4000);
    state = (await call()).lastAsyncUploadState;
  }
  if (!['SUCCEEDED','UPLOAD_SUCCEEDED'].includes(state))
    throw Error('Загрузка не подтверждена. Проверьте черновик в кабинете перед повторной попыткой.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {ACCESS_TOKEN:token, PUBLISHER:publisher, VERSION:version} = process.env;
  await uploadDraft({token, publisher, version, zip:await readFile('dist/package.zip')});
  console.log('Загружен черновик ' + version + '. Заявка на проверку не отправлялась.');
}
