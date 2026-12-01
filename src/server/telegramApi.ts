import crypto from 'node:crypto';
import path from 'node:path';
import type { TelegramReplyMarkup, TelegramTransport } from './telegramBotEngine.js';

export type TelegramResponse<T> = { ok: boolean; result?: T; description?: string };

export async function callTelegramApi<T = unknown>(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<TelegramResponse<T>> {
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return (await resp.json().catch(() => ({ ok: false }))) as TelegramResponse<T>;
}

/**
 * Bot token from TELEGRAM_BOT_TOKEN. Tolerates quotes, spaces or line breaks around it
 * (common when pasting into a hosting dashboard).
 */
export function getBotToken(raw = process.env.TELEGRAM_BOT_TOKEN): string | null {
  const match = String(raw || '').match(/\d{6,}:[A-Za-z0-9_-]{30,}/);
  return match ? match[0] : null;
}

/** True when TELEGRAM_BOT_TOKEN is set but does not look like a bot token. */
export function botTokenLooksInvalid(raw = process.env.TELEGRAM_BOT_TOKEN): boolean {
  return Boolean(raw && raw.trim() && raw.trim() !== 'MY_TELEGRAM_BOT_TOKEN' && !getBotToken(raw));
}

/** Secret Telegram sends in X-Telegram-Bot-Api-Secret-Token with every webhook call. */
export function webhookSecret(botToken: string): string {
  const fromEnv = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (fromEnv && /^[A-Za-z0-9_-]{16,256}$/.test(fromEnv)) return fromEnv;
  return crypto.createHash('sha256').update(`webhook:${botToken}`).digest('hex').slice(0, 48);
}

/** Resolves a Telegram file_id to its temporary download URL (contains the token — never expose it). */
export async function getTelegramFileUrl(botToken: string, fileId: string): Promise<string> {
  const meta = await callTelegramApi<{ file_path?: string }>(botToken, 'getFile', { file_id: fileId });
  const filePath = meta.result?.file_path;
  if (!meta.ok || !filePath) throw new Error('Telegram не вернул путь к файлу.');
  if (filePath.includes('..') || !/^[a-zA-Z0-9_\-/.]+$/.test(filePath)) {
    throw new Error('Некорректный путь файла Telegram.');
  }
  return `https://api.telegram.org/file/bot${botToken}/${filePath}`;
}

export function createTelegramTransport(botToken: string): TelegramTransport {
  return {
    sendMessage: async (chatId, text, replyMarkup?: TelegramReplyMarkup) => {
      const res = await callTelegramApi(botToken, 'sendMessage', {
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (!res.ok) console.warn('sendMessage failed:', res.description);
    },
    sendPhoto: async (chatId, photo, caption, replyMarkup) => {
      const res = await callTelegramApi(botToken, 'sendPhoto', {
        chat_id: chatId,
        photo,
        caption,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      return res.ok;
    },
    editMessageText: async (chatId, messageId, text, replyMarkup) => {
      const res = await callTelegramApi(botToken, 'editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text,
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
      if (!res.ok && res.description && !res.description.includes('message is not modified')) {
        await callTelegramApi(botToken, 'sendMessage', {
          chat_id: chatId,
          text,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
      }
    },
    answerCallbackQuery: async (callbackQueryId, text) => {
      await callTelegramApi(botToken, 'answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(text ? { text, show_alert: true } : {}),
      });
    },
    downloadPhoto: async (fileId) => {
      const url = await getTelegramFileUrl(botToken, fileId);
      const fileResp = await fetch(url);
      if (!fileResp.ok) throw new Error(`Ошибка загрузки фото (HTTP ${fileResp.status}).`);
      return { buffer: Buffer.from(await fileResp.arrayBuffer()), extension: path.extname(url) || '.jpg' };
    },
  };
}

/** Bot profile: commands for clients and for owners, Mini App menu button, descriptions. */
export async function configureBotProfile(botToken: string, opts: { ownerIds: string[]; appUrl: string }): Promise<string | null> {
  const me = await callTelegramApi<{ username?: string }>(botToken, 'getMe', {});
  await callTelegramApi(botToken, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'Главное меню' },
      { command: 'catalog', description: 'Каталог экипировки' },
      { command: 'message', description: 'Написать владельцу' },
      { command: 'myorders', description: 'Мои заказы' },
      { command: 'contacts', description: 'Контакты и график' },
      { command: 'cancel', description: 'Отменить действие' },
    ],
  });
  for (const ownerId of opts.ownerIds) {
    await callTelegramApi(botToken, 'setMyCommands', {
      scope: { type: 'chat', chat_id: Number(ownerId) },
      commands: [
        { command: 'admin', description: 'Панель владельца' },
        { command: 'list', description: 'Товары и остатки' },
        { command: 'add', description: 'Добавить товар' },
        { command: 'orders', description: 'Активные заказы' },
        { command: 'block', description: 'Заблокировать номер: /block +992…' },
        { command: 'unblock', description: 'Разблокировать номер' },
        { command: 'cancel', description: 'Отменить действие' },
      ],
    });
  }
  if (/^https:\/\//.test(opts.appUrl)) {
    await callTelegramApi(botToken, 'setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Магазин', web_app: { url: opts.appUrl } },
    });
  }
  await callTelegramApi(botToken, 'setMyShortDescription', {
    short_description: 'Зал вольной борьбы UsmonovTeam (Худжанд): экипировка, заказы, связь с тренером.',
  });
  await callTelegramApi(botToken, 'setMyDescription', {
    description:
      'Официальный бот UsmonovTeam.\n\n🛍 Каталог борцовской экипировки\n🌐 Магазин прямо в Telegram\n✉️ Сообщение владельцу и тренеру\n📦 Статусы ваших заказов',
  });
  return me.ok ? me.result?.username || null : null;
}

/**
 * Points the bot's webhook at `${appUrl}/api/telegram/webhook` (only if it is not already there)
 * and refreshes the bot profile. Returns what was done.
 */
export async function ensureWebhook(
  botToken: string,
  opts: { ownerIds: string[]; appUrl: string; force?: boolean }
): Promise<{ ok: boolean; url: string; changed: boolean; error?: string; pending?: number }> {
  const url = `${opts.appUrl}/api/telegram/webhook`;
  if (!/^https:\/\//.test(opts.appUrl)) {
    return { ok: false, url, changed: false, error: 'Нужен HTTPS-адрес сайта (APP_URL).' };
  }
  const info = await callTelegramApi<{ url?: string; pending_update_count?: number }>(botToken, 'getWebhookInfo', {});
  if (!opts.force && info.ok && info.result?.url === url) {
    return { ok: true, url, changed: false, pending: info.result?.pending_update_count };
  }
  const set = await callTelegramApi(botToken, 'setWebhook', {
    url,
    secret_token: webhookSecret(botToken),
    allowed_updates: ['message', 'callback_query'],
    max_connections: 20,
  });
  if (!set.ok) return { ok: false, url, changed: false, error: set.description };
  await configureBotProfile(botToken, opts).catch(() => null);
  return { ok: true, url, changed: true };
}
