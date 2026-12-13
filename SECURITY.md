# Telegram bot & server security audit — UsmonovTeam

- **Date:** 2026-12-13 · **Scope:** `src/server/*`, `server.ts`, `api/index.ts`, `firestore.rules`, `vercel.json`, client code that talks to the API.
- **Method:** source review, unit/guard tests (`npm test`), `vercel build` output run on plain Node, live `/api/health` and `getWebhookInfo` checks.
- **Bot API features used:** private chats, inline keyboards, contacts, photos, webhook with `secret_token`. No payments/Stars, no Mini App `initData` (the shop opens as a regular web page), no inline mode.
- **Out of scope:** the website as a web app (XSS/CSP/CORS) beyond the points listed below.

| Severity | Found | Fixed in this change |
| --- | --- | --- |
| Medium | 3 | 3 |
| Low | 4 | 4 |
| Info | 2 | 1 |

## Findings

### F-1 (Medium, CONFIRMED) — a customer could be told "sent" when the owner got nothing
**Where:** `telegramBotEngine.ts` `dispatchClientMessageToOwner`, `forwardPastedOrder`; `app.ts` `/api/orders` (`notifiedOwner`).
**What happened:** the owner notification's reply button carried the customer's first name in `callback_data`. A name of emoji or long Cyrillic pushed it over Telegram's 64-byte limit, Telegram rejected the whole message, and the bot still answered "✅ Отправлено владельцу". `/api/orders` reported `notifiedOwner: true` whenever a bot existed.
**Fix:** reply buttons carry only the numeric id (`r:<id>`); `sendMessage` reports failure; every "sent" message is conditional on delivery; `/api/orders` returns the real `notifiedOwner`; `/api/messages` returns 502 when undelivered.
**Guards:** every button the bot sends in tests is checked against the 64-byte limit; "client is never told sent when the owner did not receive the message"; "reply buttons carry only the client id".

### F-2 (Medium, CONFIRMED) — chat identity assumed via `chat.type` only
**Where:** `handleUpdate`, `handleCallbackQuery`.
**What happened:** messages were screened by `chat.type === 'private'` only; callbacks were not screened at all. Not exploitable on today's settings (`allowed_updates` = message, callback_query; the bot never posts into groups), but nothing enforced it.
**Fix:** require `chat.type === 'private'` **and** `chat.id === from.id`; callbacks whose message is in another chat are ignored.
**Guard:** "updates from groups, foreign chats or other bots are ignored".

### F-3 (Medium, CONFIRMED) — framing forgery in website messages
**Where:** `forwardWebsiteMessage` (`topic` from the request body).
**What happened:** `topic` could contain line breaks and was placed *before* the bot's own lines, so a visitor could forge lines such as "📱 … ✓". Phones entered on the site were also shown with "✓" as if verified.
**Fix:** `topic` is single-line and capped; only the message body is free text and it comes last; unverified phones are labelled "введён на сайте".

### F-4 (Low, CONFIRMED) — `/api/photo/:fileId` proxied any Telegram file
**What happened:** anyone holding a `file_id` of any file sent to the bot could download it through the site.
**Fix:** only `file_id`s that are a current product photo are served.

### F-5 (Low, CONFIRMED) — webhook secret compared with `!==`
**Fix:** constant-time comparison (`crypto.timingSafeEqual`). The header is checked before any update handling; missing header → 401.

### F-6 (Low, CONFIRMED) — personal data in dialog state kept indefinitely
**What happened:** `bot_sessions` (name, phone, draft message) and expired `auth_logins` were ignored after 24 h / 10 min but never deleted.
**Fix:** expired records are deleted when read, and every record carries `expiresAt` for a Firestore TTL policy (see README → "Автоудаление"). Privacy policy updated.

### F-7 (Low, CONFIRMED) — Firestore rules still allowed client writes to unused collections
**What happened:** legacy AI Studio rules let signed-in clients create `orders`/`users` documents.
**Fix:** rules now allow only reading `products`/`courses`; all writes go through the server (firebase-admin). Publish with `npm run deploy:rules`.

### I-1 (Info) — the owner could not sign in to the site through Telegram
Owner messages never reached the login handler. Fixed: `/start login_…` and contacts from the owner go through the client flow.

### I-2 (Info, UNVERIFIED, by design) — simple phone sign-in does not prove ownership of the number
Requested by the owner. Mitigations: fake-pattern and blocklist checks, rate limits, the owner sees "введён на сайте" and can block a number with one button. Settling it would need SMS or Telegram verification for every order.

## Table 1 — gate enumeration

| Entry point | Kind | Gate | Where | Before side effects? | Test |
| --- | --- | --- | --- | --- | --- |
| Any owner text/photo (`/start`, `/admin`, `/list`, `/add`, `/orders`, `/block`, `/unblock`, keyboard labels, wizard/edit/reply steps) | message | `isOwner(from.id)` routes to `handleOwnerMessage` | `handleUpdate` | yes (routing) | "owner gets admin panel, client gets client menu" |
| `a:*` (product admin) | callback | `/^(a\|o\|r):/` + `isOwner` | `handleCallbackQuery` | yes | "non-owner cannot trigger admin or order callbacks" |
| `o:*` (order status, block) | callback | same | same | yes | same |
| `r:<id>` (reply to client) | callback | same | same | yes | — (same gate as above) |
| `c:*` (catalog, write to owner) | callback | none, by design (public) | — | n/a | — |
| `/start`, `/catalog`, `/message`, `/myorders`, `/contacts`, `/start order`, `/start orders`, `/start signup`, pasted order | message | none, by design; anti-spam limits | — | n/a | "pasted order…", "sign-up from the site…" |
| `/start login_<token>` + contact | message | token must exist; `contact.user_id === from.id` | `completeTelegramLogin` | yes | "website sign-in through Telegram contact…" |
| `POST /api/telegram/webhook` | HTTP | `X-Telegram-Bot-Api-Secret-Token`, constant time | `app.ts` | yes | checked on `vercel build` output |
| `GET /api/telegram/setup` | HTTP | none, can only point the webhook at this site; 5/min | `app.ts` | n/a | — |
| `/api/orders`, `/api/messages`, `/api/me` | HTTP | HMAC-signed session | `requireSession` | yes | "orders: server prices…" |
| `/api/auth/*` | HTTP | Firestore rate limits per IP | `app.ts` | yes | "simple phone sign-in…" |
| `/api/photo/:fileId` | HTTP | product photo only | `app.ts` | yes | — |

**Can a new entry point be added ungated?** New owner commands — no: they are reachable only through `handleOwnerMessage`. A new callback prefix — yes, unless it is added to the `/^(a|o|r):/` gate; keep owner-only prefixes in that regex.

## Table 2 — untrusted input to sink

| Field | Reaches | Control | Verdict |
| --- | --- | --- | --- |
| `message.text` (client) | owner DM, last line | length cap; no `parse_mode` | SAFE |
| `contact.phone_number` | session, order, owner DM | `user_id === from.id`, `validatePhone` | SAFE |
| `from.first_name` | owner DM header | length cap; no `parse_mode`; not in `callback_data` | SAFE (F-1 fixed) |
| `callback_data` | store keys / Firestore doc ids | owner-gated first; ids from our own buttons | SAFE |
| login token | store key | `^[A-Za-z0-9_-]{8,40}$` | SAFE |
| site `name` | owner DM, order | `validateHumanName` (letters only) | SAFE |
| site `address`, `comment` | owner DM, order | whitespace collapsed to one line, caps | SAFE |
| site `topic` | owner DM | single line, cap | SAFE (F-3 fixed) |
| site message `body` | owner DM, last | length 3–1000 | SAFE |
| `fileId` | outbound URL to api.telegram.org | regex + product-photo check, fixed host | SAFE (F-4 fixed) |
| order `items` | prices, stock | server prices; Firestore transaction | SAFE |

## Checked and found clean
- Bot token never logged: Telegram errors log only `description`; the token-bearing file URL is used only inside `/api/photo` and is never logged or returned.
- No `parse_mode` anywhere → no entity/HTML injection into owner messages.
- `allowed_updates` = `message`, `callback_query` → guest, business, channel and inline updates are never delivered.
- Prices and totals are computed on the server; client prices are ignored (test).
- Stock reservation is a Firestore transaction; cancelling returns stock.
- Sessions: HMAC-SHA256, constant-time verify, 30-day expiry; key from `SESSION_SECRET` or derived from the Firebase key.
- CORS: allow-list (site, Capacitor origins, localhost).

## Could not settle
- Vercel firewall / DDoS settings: not visible with the access available. The API has its own per-IP limits.

## Considered and rejected
- IP allow-listing for the webhook: replaced by the secret token.
- TLS, at-rest encryption: provided by Vercel and Firestore.
- Mini App `initData` validation: the shop does not trust Telegram identity from the web page; it uses its own sign-in.
