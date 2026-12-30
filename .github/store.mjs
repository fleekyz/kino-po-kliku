import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const item = 'eooibphinbknjaippljhcgppokckiiap';
const base = 'https://chromewebstore.googleapis.com';

function versionParts(version) {
  if (typeof version !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(version))
    throw Error('Не удалось определить версию пакета.');
  const parts = version.split('.').map(Number);
  if (parts.join('.') !== version || parts.some(n => n > 65535) || !parts.some(Boolean))
    throw Error('Некорректная версия пакета.');
  return parts;
}

export async function uploadDraft({token, publisher, version, zip}, send = fetch, wait = delay) {
  if (!token || !/^[a-zA-Z0-9_-]{1,128}$/.test(publisher || '') || !/^\d+\.\d+\.\d+$/.test(version))
    throw Error('Проверьте параметры подключения и версию.');
  const next = versionParts(version);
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
  const submitted = status.submittedItemRevisionStatus;
  if ((submitted && !['REJECTED','CANCELLED'].includes(submitted.state)) || busy(status.lastAsyncUploadState))
    throw Error('В Google уже есть заявка или идёт загрузка. Проверьте статус в кабинете.');
  if (!status.publishedItemRevisionStatus)
    throw Error('Сначала завершите первую публикацию вручную в кабинете.');
  const published = status.publishedItemRevisionStatus.distributionChannels ?? [];
  if (!Array.isArray(published) || !published.length) throw Error('Нет сведений об опубликованной версии.');
  for (const channel of published) {
    const current = versionParts(channel.crxVersion);
    const difference = [0,1,2,3].map(i => (next[i] ?? 0) - (current[i] ?? 0)).find(Boolean);
    if (!(difference > 0)) throw Error('Нужна версия выше опубликованной.');
  }
  const result = await call(true);
  if ((!busy(result.uploadState) || result.crxVersion) && result.crxVersion !== version)
    throw Error('Версия ответа не совпадает с версией пакета.');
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
