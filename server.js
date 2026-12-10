import { createApp } from './src/app.js';
import { openDb } from './src/db.js';
import { startBot } from './src/telegram.js';

const env = process.env;

const config = {
  botToken: env.BOT_TOKEN,
  staffIds: new Set(
    (env.STAFF_IDS || '')
      .split(',')
      .map((id) => Number(id.trim()))
      .filter(Boolean),
  ),
  cafeName: env.CAFE_NAME || 'Seen Cafe',
  goal: Math.max(Number.parseInt(env.STAMPS_GOAL, 10) || 10, 2),
  reward: env.REWARD || 'Free coffee',
  miniAppLink: (env.MINI_APP_LINK || '').replace(/[/?]+$/, ''),
};
const publicUrl = (env.PUBLIC_URL || '').replace(/\/+$/, '');
const port = Number(env.PORT) || 3000;

if (!config.botToken) {
  console.error('BOT_TOKEN is missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
if (config.staffIds.size === 0) {
  console.warn('STAFF_IDS is empty: nobody can give stamps yet. Send /id to the bot to get your ID.');
}

const db = openDb(env.DB_FILE || 'stamps.db');
const app = createApp({ db, config });

app.listen(port, () => {
  console.log(`${config.cafeName} stamp card is running on port ${port}`);
  if (publicUrl) {
    startBot({ botToken: config.botToken, publicUrl, cafeName: config.cafeName, apiBase: env.TELEGRAM_API });
  } else {
    console.warn('PUBLIC_URL is not set: the bot will not answer /start.');
  }
});
