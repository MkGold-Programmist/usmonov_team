/**
 * Long-running server (local dev, Render, Railway, VPS, Docker).
 * On Vercel the same API runs as a serverless function: see api/index.ts.
 */
import express from 'express';
import compression from 'compression';
import path from 'node:path';
import dotenv from 'dotenv';
import { createApp, createServices } from './src/server/app.js';
import { callTelegramApi, configureBotProfile, ensureWebhook } from './src/server/telegramApi.js';
import type { TelegramUpdate } from './src/server/telegramBotEngine.js';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const services = createServices({ serverless: false });
const app = express();
// gzip for the website and API (Vercel compresses on its own)
app.use(compression({ filter: (req, res) => !req.path.endsWith('/stream') && compression.filter(req, res) }));
app.use(createApp(services));

for (const w of services.warnings) console.warn(`⚠️  ${w}`);
console.log(
  services.firebase
    ? `Firebase подключён (проект ${services.firebase.projectId}) — данные в Firestore.`
    : 'Режим без Firebase — данные в папке data/.'
);

app.use(
  '/uploads/products',
  express.static(services.catalog.getUploadsDir(), { maxAge: '7d', fallthrough: false })
);

/** Default: the server asks Telegram for updates itself (no public URL needed). */
function startPolling(botToken: string): () => void {
  let stopped = false;
  let offset = 0;
  let controller: AbortController | null = null;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  void (async () => {
    await callTelegramApi(botToken, 'deleteWebhook', { drop_pending_updates: false }).catch(() => null);
    const username = await configureBotProfile(botToken, { ownerIds: services.ownerIds, appUrl: services.appUrl }).catch(() => null);
    if (username) services.botUsername = username;
    console.log(`Telegram-бот @${services.botUsername} запущен (polling). Владельцы: ${services.ownerIds.join(', ')}`);

    while (!stopped) {
      try {
        controller = new AbortController();
        const updates = await callTelegramApi<TelegramUpdate[]>(
          botToken,
          'getUpdates',
          { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] },
          controller.signal
        );
        if (!updates.ok || !Array.isArray(updates.result)) {
          await sleep(3000);
          continue;
        }
        for (const update of updates.result) {
          offset = Math.max(offset, update.update_id + 1);
          try {
            await services.bot!.handleUpdate(update);
          } catch (err) {
            console.error('Telegram update error:', err instanceof Error ? err.message : err);
          }
        }
      } catch (err) {
        if (stopped) break;
        if (!(err instanceof Error && err.message.includes('abort'))) await sleep(3000);
      }
    }
  })();

  return () => {
    stopped = true;
    controller?.abort();
  };
}

async function start() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(process.cwd(), 'dist');
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  await services.catalog.ready().catch((err) => console.error('Catalog init error:', err));

  let stopPolling: (() => void) | null = null;
  if (services.botToken && services.bot) {
    if (process.env.TELEGRAM_MODE === 'webhook') {
      const r = await ensureWebhook(services.botToken, { ownerIds: services.ownerIds, appUrl: services.appUrl, force: true });
      console.log(r.ok ? `Telegram webhook: ${r.url}` : `Webhook не настроен: ${r.error}`);
    } else {
      stopPolling = startPolling(services.botToken);
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`UsmonovTeam server listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    stopPolling?.();
    server.close();
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void start();
