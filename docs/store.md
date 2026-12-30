# Загрузка черновика в Chrome Web Store

[Открыть GitHub Actions](https://github.com/fleekyz/kino-po-kliku/actions/workflows/store-draft.yml) · [Кабинет разработчика](https://chrome.google.com/webstore/devconsole)

## Как выпустить обновление

1. Убедитесь, что в `main` находится нужный код, а версия в `extension/manifest.json` увеличена. Проверьте изменения и отсутствие несохранённых правок в черновике магазина.
2. В GitHub Actions откройте «Черновик Chrome Web Store» → **Run workflow**, выберите `main` и введите номер версии. Без галочки выполняется только проверка пакета. Для загрузки в существующую карточку поставьте галочку и начните новый запуск.
3. Проверьте результат задания **draft**. При сбое после отправки ZIP сначала откройте кабинет и проверьте, принял ли Google архив. Повторный запуск старого задания пропускает загрузку.
4. В кабинете проверьте версию, скриншоты, описание, публичную политику конфиденциальности и видимость в разделе «Распространение». Отправьте обновление на проверку вручную.

При первой публикации и изменении видимости используйте кабинет Google. Загрузчик требует версию выше опубликованной во всех каналах. Он останавливается, если первая публикация не завершена, идёт загрузка, есть активная заявка или её статус неизвестен. После отмены или отклонения заявки можно загрузить исправленный черновик. Загрузчик не меняет видимость, не отменяет проверку и не публикует обновление. Если доступ к API не подключён, скачайте ZIP из обычной сборки и загрузите его в кабинет самостоятельно.

## Однократная настройка для владельца

В общедоступном сценарии видны имена настроек и идентификаторы репозитория и владельца. Адрес сервисного аккаунта, идентификатор издателя и путь к провайдеру задавайте в настройках GitHub Actions. Не вставляйте в исходники ключи, токены или содержимое файлов с учётными данными.

Нужны отдельный проект Google Cloud, [сервисный аккаунт Chrome Web Store](https://developer.chrome.com/docs/webstore/service-accounts) и [Workload Identity Federation](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines). Связанный аккаунт может управлять всеми расширениями издателя. Привязывайте его только после проверки правила доступа. Не создавайте JSON-ключи, не назначайте роли владельца или редактора проекта.

В новом выделенном проекте откройте Cloud Shell. Замените значение `PROJECT` на идентификатор своего проекта. Команды создают новый пул для этого репозитория и не рассчитаны на повторное применение к чужому пулу.

```bash
(
set -eu
PROJECT='YOUR_PROJECT_ID'
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
ACCOUNT="kino-drafts@$PROJECT.iam.gserviceaccount.com"
gcloud services enable chromewebstore.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project="$PROJECT"
gcloud iam service-accounts create kino-drafts --project="$PROJECT" --display-name="Kino draft uploads"
gcloud iam workload-identity-pools create kino-github --project="$PROJECT" --location=global --display-name="Kino GitHub"
gcloud iam workload-identity-pools providers create-oidc kino-actions \
  --project="$PROJECT" --location=global --workload-identity-pool=kino-github \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.repository_id" \
  --attribute-condition="assertion.repository_id=='1516981687' && assertion.repository_owner_id=='164619053' && assertion.actor_id=='164619053' && assertion.event_name=='workflow_dispatch' && assertion.ref=='refs/heads/main' && assertion.workflow_ref=='fleekyz/kino-po-kliku/.github/workflows/store-draft.yml@refs/heads/main'"
gcloud iam service-accounts add-iam-policy-binding "$ACCOUNT" \
  --project="$PROJECT" --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/kino-github/subject/1516981687"
echo "CWS_PROVIDER=projects/$NUMBER/locations/global/workloadIdentityPools/kino-github/providers/kino-actions"
echo "CWS_SERVICE_ACCOUNT=$ACCOUNT"
)
```

В [настройках Actions](https://github.com/fleekyz/kino-po-kliku/settings/secrets/actions) добавьте **Repository secrets** с полученными значениями `CWS_PROVIDER` и `CWS_SERVICE_ACCOUNT`. В `CWS_PUBLISHER_ID` запишите [идентификатор издателя](https://developer.chrome.com/docs/webstore/using-api#obtain_your_publisher_id) из настроек издателя Google. Эти три значения — идентификаторы. Постоянный токен доступа не нужен.

В кабинете Chrome Web Store добавьте адрес `CWS_SERVICE_ACCOUNT` в настройках аккаунта издателя. Если там уже есть другой аккаунт, проверьте, какие процессы его используют, прежде чем менять привязку.

Сборка и тесты выполняются отдельно от задания с доступом к Google. Для доступа используется [временный токен](https://github.com/google-github-actions/auth) со сроком действия пять минут. Проверяйте изменения в `.github/` перед каждым выпуском. Чтобы отключить доступ, отвяжите сервисный аккаунт в кабинете и отключите провайдера в Google Cloud.
