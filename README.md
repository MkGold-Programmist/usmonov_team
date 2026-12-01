# UsmonovTeam — сайт, приложение и Telegram-бот

Зал вольной борьбы UsmonovTeam (Худжанд): расписание, магазин экипировки, заказы и связь с владельцем.

Один сервер (`server.ts`) отдаёт сайт, API заказов и запускает Telegram-бота. Товары, заказы и чёрный список хранятся в **Firebase Firestore**. Сайт, приложения Android/iOS и бот видят одни и те же данные в реальном времени.

```
 Владелец ──► Telegram-бот ──► Firestore (products) ──► сайт / Android / iOS
 Клиент   ──► сайт/приложение ──► вход по номеру ──► заказ ──► бот присылает владельцу
```

## Что умеет

**Владелец** (бот узнаёт его по Telegram ID из `OWNER_TELEGRAM_IDS`):
- 📦 Товары: изменить цену, остаток (±1/±5 или точное число), название, размеры, описание, фото, «хит»; удалить товар;
- ➕ Добавить товар пошагово с фото (фото загружается в Firebase Storage);
- 🛒 Заказы: подтвердить, «в доставке», выполнен, отменить (товар возвращается на склад);
- 🚫 «Фейк»: отменить заказ и заблокировать номер одной кнопкой; `/block +992…`, `/unblock +992…`;
- ↩️ Ответить клиенту прямо из бота.

**Остальные пользователи бота:**
- 🛍 каталог с фото и ценами, 🌐 магазин внутри Telegram (Mini App), ✉️ написать владельцу,
  📦 мои заказы и статусы, 📍 контакты и расписание.

**Сайт и приложение:**
- новый минималистичный дизайн в цветах логотипа, удобная мобильная версия (нижнее меню, корзина-шторка, «назад» на Android);
- светлая и тёмная тема с переключателем (по умолчанию — как в системе/Telegram);
- если сервер недоступен, заказ отправляется владельцу в WhatsApp/Telegram с готовым текстом;
- промокоды убраны из корзины;
- простой вход: имя + номер телефона (проверка формата, фейковых номеров и чёрного списка, без SMS). По желанию номер можно подтвердить через Telegram — тогда статусы заказа приходят в бот;
- заказ требует подтверждённый номер, имя и адрес (или самовывоз).

### Защита от фейковых заказов
- номер проверяется на формат и «фейковые» шаблоны (0000000, 1234567…); в заказе владелец видит, подтверждён ли номер через Telegram или введён вручную (тогда стоит позвонить);
- сессия подписана сервером (HMAC), подделать имя/номер в запросе невозможно;
- цены и сумма считаются на сервере, остаток резервируется транзакцией;
- лимиты: 1 заказ в минуту и 6 в сутки на номер, не больше 3 неподтверждённых, 10 заказов в час с одного IP, общий лимит запросов;
- проверка имени (без «тест», «прикол», повторов), адреса, скрытое поле-ловушка для ботов;
- владелец блокирует номер/Telegram-аккаунт кнопкой — после этого вход, заказы и сообщения запрещены.

## 1. Настройка

1. Скопируйте `.env.example` в `.env` и заполните.
2. **Бот:** создайте бота у [@BotFather](https://t.me/BotFather) → токен в `TELEGRAM_BOT_TOKEN`. Свой Telegram ID (узнать у @userinfobot) → `OWNER_TELEGRAM_IDS`. Команды, описание и кнопка «Магазин» настраиваются автоматически при запуске сервера.
3. **Firebase:** Firebase Console → Project settings → Service accounts → *Generate new private key*. Содержимое JSON → `FIREBASE_SERVICE_ACCOUNT` (одной строкой или base64). При первом запуске пустая коллекция `products` заполнится текущим каталогом.
4. **Правила Firestore:** опубликуйте `firestore.rules` (`firebase deploy --only firestore:rules` или вставьте в консоли). Товары читают все, записывает только сервер.
5. **Вход по SMS (выключен по умолчанию):** чтобы включить — Authentication → Sign-in method → *Phone*, тариф Blaze и `AUTH_SMS_ENABLED=true`.
6. **Фото товаров:** включите Firebase Storage. Если Storage не включён, фото сохраняются на сервере в `uploads/`.

## 2. Запуск

```bash
npm install
```

```bash
npm run dev
```

Продакшен (нужен HTTPS-адрес в `APP_URL`). На хостинге с прокси может понадобиться `NODE_USE_ENV_PROXY=1`:

```bash
npm run build && npm start
```

Или Docker (Render, Railway, Fly.io, VPS):

```bash
docker build -t usmonovteam . && docker run -p 3000:3000 --env-file .env usmonovteam
```

Тесты: `npm test` · проверка типов: `npm run lint`.

## 3. Приложения для Google Play и App Store

Приложения — это Capacitor-обёртка над сайтом. Перед сборкой укажите адрес сервера:
`VITE_API_BASE_URL=https://ваш-сервер` (в `.env` или переменной GitHub `API_BASE_URL`).

### Android (AAB для Google Play)
1. Один раз создайте ключ загрузки и **храните его в надёжном месте** (без него нельзя выпускать обновления):
   ```bash
   keytool -genkey -v -keystore upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```
2. Создайте `android/keystore.properties` (в git не попадает):
   ```
   storeFile=/полный/путь/upload.jks
   storePassword=...
   keyAlias=upload
   keyPassword=...
   ```
3. Сборка: `npm run android:aab` → `android/app/build/outputs/bundle/release/app-release.aab` (загружается в Play Console). APK: `npm run android:apk`.

### iOS (IPA для App Store)
Нужен Mac с Xcode и аккаунт Apple Developer ($99/год).
```bash
npm run ios:open
```
В Xcode: Signing & Capabilities → выберите Team → Product → Archive → Distribute App → App Store Connect.

### Без своего компьютера — GitHub Actions
Workflow `.github/workflows/mobile-build.yml` собирает AAB/APK (Linux) и IPA (macOS). Запуск: вкладка **Actions → Mobile build → Run workflow**. Секреты (Settings → Secrets and variables → Actions):

| Секрет | Что это |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 upload.jks` |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | пароли и алиас ключа |
| `IOS_CERT_P12_BASE64`, `IOS_CERT_PASSWORD` | сертификат Apple Distribution (.p12) |
| `IOS_PROVISION_PROFILE_BASE64` | App Store provisioning profile |
| `IOS_TEAM_ID` | Team ID из Apple Developer |

Переменная (Variables): `API_BASE_URL` — адрес сервера. Готовые файлы — в артефактах запуска.

**Автоматический релиз:** когда секреты заданы, создайте тег версии (GitHub → Releases → *Draft a new release* → *Choose a tag* → `v1.3.0` → *Create new tag* → *Publish*) — workflow соберёт подписанные APK/AAB и прикрепит их к релизу сам.

### Для публикации понадобится
- иконка 512×512 (`public/pwa-512x512.png`), скриншоты телефона, описание;
- политика конфиденциальности (приложение собирает имя, номер и адрес для доставки заказов);
- ID приложения: `com.usmonovteam.app`.

## Структура

```
server.ts                       API, раздача сайта, запуск бота
src/server/telegramBotEngine.ts бот: владелец / клиенты / заказы
src/server/catalogStore.ts      каталог: Firestore или файл (локально)
src/server/orderService.ts      заказы и анти-фрод
src/server/authService.ts       вход по номеру, сессии, блок-лист
src/App.tsx, src/components/    интерфейс сайта и приложения
android/, ios/                  нативные проекты Capacitor
```
