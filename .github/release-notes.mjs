import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function releaseNotes(changelog, version) {
  const sections = changelog.split(/^## /m).slice(1)
    .filter(section => section.split('\n', 1)[0].trim() === version);
  const body = sections[0]?.split('\n').slice(1).join('\n').trim();
  if (!/^\d+\.\d+\.\d+$/.test(version) || sections.length !== 1 || !body)
    throw Error('Для версии ' + version + ' нужен один непустой раздел ## в CHANGELOG.md');

  return body + '\n\n---\n\n[Установить из Chrome Web Store](https://chromewebstore.google.com/detail/eooibphinbknjaippljhcgppokckiiap) · ' +
    'Google публикует обновления после проверки. Версия в магазине может отличаться.\n\n' +
    'Для ручной установки скачайте `KinoPoKliku-' + version + '-store.zip`, распакуйте архив и выберите «Загрузить распакованное расширение» в режиме разработчика на `chrome://extensions`.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(releaseNotes(readFileSync('CHANGELOG.md', 'utf8'), process.argv[2]));
