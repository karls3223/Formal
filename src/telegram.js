import crypto from 'node:crypto';

const DAY = 24 * 60 * 60;

/**
 * Checks the `initData` string Telegram gives a Mini App.
 * Returns the Telegram user ({ id, first_name, ... }) or null if it is fake or too old.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function verifyInitData(initData, botToken, maxAgeSeconds = DAY) {
  if (!initData || !botToken) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');

  const checkString = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = crypto.createHmac('sha256', secret).update(checkString).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  const age = Date.now() / 1000 - Number(params.get('auth_date'));
  if (!(age < maxAgeSeconds)) return null;

  try {
    const user = JSON.parse(params.get('user'));
    return Number.isSafeInteger(user?.id) ? user : null;
  } catch {
    return null;
  }
}

/** Builds a signed initData string. Used by tests and local previews only. */
export function signInitData(user, botToken, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams({ auth_date: String(authDate), user: JSON.stringify(user) });
  const checkString = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .sort()
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(checkString).digest('hex'));
  return params.toString();
}

/**
 * A tiny bot: adds the "open app" menu button and answers /start and /id.
 * Uses long polling, so run only one copy of the server.
 */
export function startBot({ botToken, publicUrl, cafeName, apiBase = 'https://api.telegram.org' }) {
  let running = true;

  async function call(method, body, timeoutMs = 15_000) {
    const res = await fetch(`${apiBase}/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`${method}: ${data.description}`);
    return data.result;
  }

  async function onMessage(message) {
    const text = (message.text || '').trim();
    const chat_id = message.chat.id;
    if (text.startsWith('/id')) {
      await call('sendMessage', { chat_id, text: `Your Telegram ID: ${message.from.id}` });
    } else if (text.startsWith('/start')) {
      await call('sendMessage', {
        chat_id,
        text: `Welcome to ${cafeName}! Collect a stamp with every drink.`,
        reply_markup: {
          inline_keyboard: [[{ text: 'Open my stamp card', web_app: { url: publicUrl } }]],
        },
      });
    }
  }

  async function loop() {
    try {
      await call('setChatMenuButton', {
        menu_button: { type: 'web_app', text: 'Stamps', web_app: { url: publicUrl } },
      });
    } catch (err) {
      console.error('Bot: could not set the menu button –', err.message);
    }

    let offset = 0;
    while (running) {
      try {
        const updates = await call(
          'getUpdates',
          { offset, timeout: 30, allowed_updates: ['message'] },
          40_000,
        );
        for (const update of updates) {
          offset = update.update_id + 1;
          if (update.message) await onMessage(update.message).catch((err) => console.error('Bot:', err.message));
        }
      } catch (err) {
        if (!running) break;
        console.error('Bot:', err.message);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }

  loop();
  return () => {
    running = false;
  };
}
