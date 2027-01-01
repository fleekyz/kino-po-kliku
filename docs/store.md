# Выпуск в Chrome Web Store

[Открыть GitHub Actions](https://github.com/fleekyz/kino-po-kliku/actions/workflows/store-draft.yml) · [Кабинет разработчика](https://chrome.google.com/webstore/devconsole)

Обычный push в `main` и pull request только проверяют сборку. Для выпуска владелец отправляет **новый тег** вида `vX.Y.Z` на последний коммит `main`. Номер должен совпадать с `extension/manifest.json` и быть выше версии каждого опубликованного канала.

## Перед выпуском

1. Убедитесь, что проверки `main` прошли. Сверьте сведения о данных и публичную политику конфиденциальности с кодом расширения.
2. Проверьте в кабинете видимость, описание и скриншоты. При отправке пакета могут уйти на проверку и сохранённые в кабинете изменения. Не изменяйте черновик одновременно с выпуском.
3. Проверьте, что предыдущая заявка завершена. Первую публикацию и смену видимости выполняйте в кабинете магазина.

### Сведения для кабинета

1. Сверьте [публичную политику](https://gist.github.com/fleekyz/cd00e583c1863db8e15392af198e4c74) с [PRIVACY.md](../PRIVACY.md). При выпуске обновите файл `privacy.md` в существующем Gist, сохранив ссылку. Проверьте, что в открытой версии указаны оба адреса LordFilm, три адреса KinoKino, необязательная проверка, передача номера или названия и локальное хранение настроек и результата проверки. Отправка тега сама по себе Gist не обновляет.
2. Если в обновлении изменились разрешения, загрузите ZIP в существующую карточку вручную или через режим `draft`. Сверьте поля конфиденциальности после загрузки. Обновите [описание и четыре скриншота](../store/README.md) и сохраните черновик. Завершите отправку в кабинете. Не отправляйте ту же версию повторно по тегу.
3. Проверьте, соответствует ли переход на каждый из сайтов [правилам Chrome Web Store](https://developer.chrome.com/docs/webstore/program-policies/malicious-and-prohibited). Прошлое одобрение расширения не подтверждает права на показ фильмов.

Текст для поля обоснования `storage`

> В chrome.storage.local сохраняются тема, включённые сайты, сайт по умолчанию и адрес LordFilm. Они применяются в окне расширения и на кнопке Кинопоиска. При включённой проверке сохраняются время и результат последнего цикла, чтобы не повторять запросы чаще раза в час. Настройки и результат проверки не синхронизируются между устройствами и не записываются в инкогнито.

Единственное назначение

> Найти нужный фильм или сериал по названию или ссылке Кинопоиска и открыть его на выбранном пользователем сайте. Избранное и история открытий помогают повторно найти ту же карточку.

Обоснование доступа к хостам

> На www.kinopoisk.ru и kinopoisk.ru расширение распознаёт карточки и добавляет кнопку перехода. www.kinopoisk.ru также нужен для подсказок и загрузки дополнительных результатов из вкладки Кинопоиска. Только по желанию пользователя расширение запрашивает доступ к kinokino.vip, kinokino.red и brogiro.lat. При показе или открытии карточек оно отправляет HEAD на главную каждого адреса не чаще раза в час без cookie, исходной ссылки, названия и ID фильма. Проверка выбирает отвечающий адрес или предлагает переход на LordFilm. На проверяемых сайтах сценарии не внедряются. Доступ к хостам LordFilm не запрашивается.

Перед отправкой сверьте раздел передачи данных с [политикой](../PRIVACY.md) и [описанием для магазина](../store/README.md). Учитывайте поисковый текст, загрузку постеров, передачу номера или названия при переходе и видимость IP-адреса для проверяемых сайтов. В разделе удалённого кода укажите, что весь исполняемый код входит в пакет. Проверка использует только статус ответа.

### Выпуск по тегу

Добавьте в [CHANGELOG.md](../CHANGELOG.md) один раздел `## X.Y.Z` с описанием изменений. Подзаголовки внутри него начинайте с `###`. При отсутствии, повторе или пустом разделе сборка по тегу остановится до загрузки в магазин.

После успешной отправки в магазин отдельное задание публикует [релиз GitHub](https://github.com/fleekyz/kino-po-kliku/releases) с тем же ZIP и описанием из этого раздела. Релиз может выйти раньше одобрения Google. Ручные запуски релиз не создают. Если сбой произошёл только на шаге GitHub, проверьте черновики Releases и оформите релиз по существующему тегу с файлами из `checked-package` (хранятся сутки). Переименуйте `package.zip` в `KinoPoKliku-X.Y.Z-store.zip`.

Для отправки релиза из PowerShell выполните в проверенной локальной копии `main` следующие команды. **Последняя команда отправляет пакет на модерацию через GitHub Actions.**

```powershell
$version = (Get-Content -Raw extension/manifest.json | ConvertFrom-Json).version
git push origin "HEAD:refs/tags/v$version"
```

GitHub сверяет коммит и версию, запускает тесты, собирает ZIP и передаёт проверенный архив в отдельное задание. Оно проверяет статус карточки, загружает ZIP и вызывает [publish](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish) с обычной проверкой и публикацией после одобрения. Видимость остаётся прежней. Успешная отправка ещё не означает, что модерация завершена.

При сбое откройте кабинет и проверьте состояние заявки **до** повторных действий. Повторный запуск задания не отправит пакет снова. Если пакет уже принят, завершите работу с черновиком вручную. Не перемещайте старые теги.

## Ручные режимы

В «Выпуск в Chrome Web Store» выберите **Run workflow**, ветку `main` и точный номер версии без `v`.

| Режим | Что происходит |
| --- | --- |
| `build` | Только тесты и ZIP, без авторизации в Google |
| `check` | Тесты, сборка и чтение статуса карточки без изменений |
| `draft` | Тесты, сборка и загрузка ZIP в черновик без отправки на модерацию |

## Однократная настройка для владельца

В общедоступном сценарии видны имена настроек и идентификаторы репозитория и владельца. Адрес сервисного аккаунта, идентификатор издателя и путь к провайдеру задавайте в настройках GitHub Actions. Не вставляйте в исходники ключи, токены или содержимое файлов с учётными данными.

Нужны отдельный проект Google Cloud, [сервисный аккаунт Chrome Web Store](https://developer.chrome.com/docs/webstore/service-accounts) и [Workload Identity Federation](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines). Связанный аккаунт может управлять всеми расширениями издателя. Привязывайте его только после проверки правила доступа. Не создавайте JSON-ключи, не назначайте роли владельца или редактора проекта.

Если интеграция уже работает, пропустите этот раздел. В новом выделенном проекте откройте Cloud Shell. Замените значение `PROJECT` на идентификатор своего проекта. Команды создают новый пул для этого репозитория и не рассчитаны на повторное применение к чужому пулу.

```bash
(
set -eu
PROJECT='YOUR_PROJECT_ID'
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
ACCOUNT="kino-publisher@$PROJECT.iam.gserviceaccount.com"
gcloud services enable chromewebstore.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project="$PROJECT"
gcloud iam service-accounts create kino-publisher --project="$PROJECT" --display-name="Kino Chrome Web Store publisher"
gcloud iam workload-identity-pools create kino-github --project="$PROJECT" --location=global --display-name="Kino GitHub"
gcloud iam workload-identity-pools providers create-oidc kino-actions \
  --project="$PROJECT" --location=global --workload-identity-pool=kino-github \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.repository_id" \
  --attribute-condition="assertion.repository_id=='1516981687' && assertion.repository_owner_id=='164619053' && assertion.actor_id=='164619053' && assertion.run_attempt=='1' && assertion.workflow_ref=='fleekyz/kino-po-kliku/.github/workflows/store-draft.yml@'+assertion.ref && ((assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main') || (assertion.event_name=='push' && assertion.ref.matches('^refs/tags/v[0-9]+[.][0-9]+[.][0-9]+$')))"
gcloud iam service-accounts add-iam-policy-binding "$ACCOUNT" \
  --project="$PROJECT" --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/kino-github/subject/1516981687"
echo "CWS_PROVIDER=projects/$NUMBER/locations/global/workloadIdentityPools/kino-github/providers/kino-actions"
echo "CWS_SERVICE_ACCOUNT=$ACCOUNT"
)
```

В [настройках Actions](https://github.com/fleekyz/kino-po-kliku/settings/secrets/actions) добавьте **Repository secrets** с полученными значениями `CWS_PROVIDER` и `CWS_SERVICE_ACCOUNT`. В `CWS_PUBLISHER_ID` запишите [идентификатор издателя](https://developer.chrome.com/docs/webstore/using-api#obtain_your_publisher_id) из настроек издателя Google. Эти три значения — идентификаторы. Постоянный токен доступа не нужен.

В кабинете Chrome Web Store добавьте адрес `CWS_SERVICE_ACCOUNT` в настройках аккаунта издателя. Если там уже есть другой аккаунт, проверьте, какие процессы его используют, прежде чем менять привязку.

После привязки запустите ручной режим `check`. Сборка и тесты выполняются отдельно от задания с доступом к Google. Для доступа используется [временный токен](https://github.com/google-github-actions/auth) со сроком действия пять минут. Проверяйте изменения в `.github/` перед каждым выпуском. Чтобы отключить доступ, отвяжите сервисный аккаунт в кабинете и отключите провайдера в Google Cloud.
