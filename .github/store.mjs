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

export async function runStore({token, publisher, version, zip, mode}, send = fetch, wait = delay) {
  if (!['check','draft','release'].includes(mode)) throw Error('Неизвестный режим.');
  if (!token || !/^[a-zA-Z0-9_-]{1,128}$/.test(publisher || '') || !/^\d+\.\d+\.\d+$/.test(version))
    throw Error('Проверьте параметры подключения и версию.');
  const next = versionParts(version);
  const path = '/v2/publishers/' + publisher + '/items/' + item;
  async function call(method = 'fetchStatus') {
    const url = base + (method === 'upload' ? '/upload' : '') + path + ':' + method;
    const headers = {Authorization:'Bearer ' + token};
    let body;
    if (method === 'upload') {
      headers['Content-Type'] = 'application/zip';
      body = zip;
    } else if (method === 'publish') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({publishType:'DEFAULT_PUBLISH',skipReview:false});
    }
    const response = await send(url, {method:body ? 'POST' : 'GET', headers, body,
      redirect:'error', signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error('Chrome Web Store API '+method+', HTTP ' + response.status + '. Проверьте доступ и состояние карточки.');
    const result = await response.json();
    if (result.itemId !== item) throw Error('Google вернул другой идентификатор расширения.');
    return result;
  }

  const busy = state => ['IN_PROGRESS','UPLOAD_IN_PROGRESS'].includes(state);
  const status = await call();
  if (mode === 'check') return 'Доступ к карточке подтверждён. Изменений нет.';
  if (!zip?.length) throw Error('Пустой архив.');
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
  const result = await call('upload');
  if ((!busy(result.uploadState) || result.crxVersion) && result.crxVersion !== version)
    throw Error('Версия ответа не совпадает с версией пакета.');
  let state = result.uploadState;
  for (let i=0; busy(state) && i<15; i++) {
    await wait(4000);
    state = (await call()).lastAsyncUploadState;
  }
  if (!['SUCCEEDED','UPLOAD_SUCCEEDED'].includes(state))
    throw Error('Загрузка не подтверждена. Проверьте черновик в кабинете перед повторной попыткой.');
  if (mode === 'draft') return 'Загружен черновик ' + version + '. Заявка на проверку не отправлялась.';
  const submission = await call('publish');
  if (!['PENDING_REVIEW','PUBLISHED','PUBLISHED_TO_TESTERS'].includes(submission.state))
    throw Error('Отправка не подтверждена. Проверьте состояние заявки в кабинете.');
  return 'Версия ' + version + ' отправлена. Статус Google — ' + submission.state;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {ACCESS_TOKEN:token, PUBLISHER:publisher, VERSION:version, MODE:mode} = process.env;
  const zip = mode === 'check' ? undefined : await readFile('dist/package.zip');
  console.log(await runStore({token, publisher, version, mode, zip}));
}
