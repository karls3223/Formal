import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { signInitData, startBot, verifyInitData } from '../src/telegram.js';

const BOT_TOKEN = '123456:TEST-TOKEN';
const STAFF = { id: 1, first_name: 'Sam' };
const ANNA = { id: 2, first_name: 'Anna', last_name: 'Lee' };
const BEN = { id: 3, first_name: 'Ben' };

let clock = new Date(2026, 0, 15, 12).getTime(); // the server's clock: noon, so "today" never flips mid-test
let server;
let base;

before(async () => {
  const app = createApp({
    db: openDb(':memory:'),
    config: {
      botToken: BOT_TOKEN,
      staffIds: new Set([STAFF.id]),
      cafeName: 'Seen Cafe',
      goal: 3,
      reward: 'Free coffee',
      miniAppLink: '',
      now: () => clock,
    },
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;
});

after(() => server.close());

/** Calls the API as a Telegram user. Returns [status, json]. */
async function call(user, path, body) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'tma ' + (typeof user === 'string' ? user : signInitData(user, BOT_TOKEN)),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return [res.status, await res.json()];
}

async function giveStamps(customer, stamps = 1) {
  const [, made] = await call(STAFF, '/api/staff/code', { stamps });
  return call(customer, '/api/stamp', { code: made.code });
}

test('initData: accepts real data, rejects fake, changed and old data', () => {
  const good = signInitData(ANNA, BOT_TOKEN);
  assert.equal(verifyInitData(good, BOT_TOKEN).id, ANNA.id);

  assert.equal(verifyInitData(good, 'another:token'), null);
  assert.equal(verifyInitData(good.replace('Anna', 'Evil'), BOT_TOKEN), null);
  assert.equal(verifyInitData('', BOT_TOKEN), null);
  assert.equal(verifyInitData('user=%7B%22id%22%3A1%7D&auth_date=1', BOT_TOKEN), null);

  const twoDaysAgo = Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60;
  assert.equal(verifyInitData(signInitData(ANNA, BOT_TOKEN, twoDaysAgo), BOT_TOKEN), null);
});

test('the API refuses callers that are not from Telegram', async () => {
  const [status] = await call('user=%7B%22id%22%3A1%7D&auth_date=1&hash=00', '/api/me');
  assert.equal(status, 401);
});

test('a new customer starts with an empty card', async () => {
  const [status, me] = await call(ANNA, '/api/me');
  assert.equal(status, 200);
  assert.deepEqual(me.user, { id: 2, name: 'Anna Lee', stamps: 0, redeemed: 0 });
  assert.equal(me.goal, 3);
  assert.equal(me.isStaff, false);
  assert.equal(me.today, undefined);
});

test('customers cannot use staff actions', async () => {
  assert.equal((await call(ANNA, '/api/staff/code', { stamps: 1 }))[0], 403);
  assert.equal((await call(ANNA, '/api/staff/redeem', { code: 'r_' + '0'.repeat(32) }))[0], 403);
  assert.equal((await call(ANNA, '/api/staff/code/abc'))[0], 403);
});

test('scanning the staff QR adds a stamp, and the code works only once', async () => {
  const [, made] = await call(STAFF, '/api/staff/code', { stamps: 1 });
  assert.match(made.code, /^s_[0-9a-f]{32}$/);
  assert.match(made.svg, /^<svg/);

  let [, seen] = await call(STAFF, `/api/staff/code/${made.token}`);
  assert.equal(seen.used, false);

  const [status, result] = await call(ANNA, '/api/stamp', { code: made.code });
  assert.equal(status, 200);
  assert.equal(result.added, 1);
  assert.equal(result.user.stamps, 1);

  [, seen] = await call(STAFF, `/api/staff/code/${made.token}`);
  assert.equal(seen.used, true);
  assert.deepEqual(seen.customer, { name: 'Anna Lee', stamps: 1 });

  // Ben took a photo of the same QR: no stamp for him, and none extra for Anna.
  assert.equal((await call(BEN, '/api/stamp', { code: made.code }))[0], 410);
  assert.equal((await call(ANNA, '/api/stamp', { code: made.code }))[0], 410);
  assert.equal((await call(ANNA, '/api/me'))[1].user.stamps, 1);
});

test('a stamp QR stops working after 2 minutes', async () => {
  const [, made] = await call(STAFF, '/api/staff/code', { stamps: 1 });
  clock += 2 * 60 * 1000 + 1;
  assert.equal((await call(BEN, '/api/stamp', { code: made.code }))[0], 410);
  assert.equal((await call(STAFF, `/api/staff/code/${made.token}`))[1].expired, true);
  assert.equal((await call(BEN, '/api/me'))[1].user.stamps, 0);
});

test('made-up codes are refused', async () => {
  for (const code of ['hello', 's_123', 's_' + 'f'.repeat(32), 'r_' + 'f'.repeat(32), '', null, 42]) {
    const [status] = await call(BEN, '/api/stamp', { code });
    assert.ok(status === 400 || status === 410, `${code} -> ${status}`);
  }
  assert.equal((await call(BEN, '/api/me'))[1].user.stamps, 0);
});

test('one code can give several stamps, but never more than a full card', async () => {
  const [, result] = await giveStamps(BEN, 2);
  assert.equal(result.added, 2);
  assert.equal(result.user.stamps, 2);

  const [, big] = await call(STAFF, '/api/staff/code', { stamps: 999 });
  assert.equal(big.stamps, 3);
  const [, odd] = await call(STAFF, '/api/staff/code', { stamps: -5 });
  assert.equal(odd.stamps, 1);
});

test('no reward before the card is full', async () => {
  const [status] = await call(ANNA, '/api/redeem', {});
  assert.equal(status, 400);
});

test('full card: customer shows a reward QR, staff scans it, the stamps are taken once', async () => {
  await giveStamps(ANNA, 3); // Anna had 1 -> now 4, goal is 3
  const [status, reward] = await call(ANNA, '/api/redeem', {});
  assert.equal(status, 200);
  assert.match(reward.code, /^r_[0-9a-f]{32}$/);

  // Only staff can accept it, and not through the stamp endpoint.
  assert.equal((await call(BEN, '/api/staff/redeem', { code: reward.code }))[0], 403);
  assert.equal((await call(ANNA, '/api/stamp', { code: reward.code }))[0], 400);

  const [okStatus, done] = await call(STAFF, '/api/staff/redeem', { code: reward.code });
  assert.equal(okStatus, 200);
  assert.deepEqual(done.customer, { name: 'Anna Lee', stamps: 1 });
  assert.equal(done.reward, 'Free coffee');

  // Scanning the same reward QR again does nothing.
  assert.equal((await call(STAFF, '/api/staff/redeem', { code: reward.code }))[0], 410);
  const [, me] = await call(ANNA, '/api/me');
  assert.equal(me.user.stamps, 1);
  assert.equal(me.user.redeemed, 1);
});

test('two reward QRs cannot be used for one full card', async () => {
  await giveStamps(BEN, 1); // Ben had 2 -> now 3
  const [, first] = await call(BEN, '/api/redeem', {});
  const [, second] = await call(BEN, '/api/redeem', {});
  assert.equal((await call(STAFF, '/api/staff/redeem', { code: first.code }))[0], 200);
  assert.equal((await call(STAFF, '/api/staff/redeem', { code: second.code }))[0], 410);
  assert.equal((await call(BEN, '/api/me'))[1].user.stamps, 0);
});

test('a reward QR stops working after 5 minutes and the stamps stay', async () => {
  await giveStamps(BEN, 3);
  const [, reward] = await call(BEN, '/api/redeem', {});
  clock += 5 * 60 * 1000 + 1;
  assert.equal((await call(STAFF, '/api/staff/redeem', { code: reward.code }))[0], 410);
  assert.equal((await call(BEN, '/api/me'))[1].user.stamps, 3);
});

test('a stamp QR with a t.me link inside works too (phone camera scan)', async () => {
  const app = createApp({
    db: openDb(':memory:'),
    config: {
      botToken: BOT_TOKEN,
      staffIds: new Set([STAFF.id]),
      cafeName: 'Seen Cafe',
      goal: 10,
      reward: 'Free coffee',
      miniAppLink: 'https://t.me/seencafe_bot/stamps',
    },
  });
  const linked = app.listen(0);
  await new Promise((resolve) => linked.once('listening', resolve));
  const saved = base;
  base = `http://localhost:${linked.address().port}`;
  try {
    const [, made] = await call(STAFF, '/api/staff/code', {});
    assert.match(made.code, /^https:\/\/t\.me\/seencafe_bot\/stamps\?startapp=s_[0-9a-f]{32}$/);
    // In-app scan sends the whole link; a camera scan sends only the start parameter.
    const startParam = new URL(made.code).searchParams.get('startapp');
    assert.equal((await call(ANNA, '/api/stamp', { code: startParam }))[1].user.stamps, 1);
    const [, again] = await call(STAFF, '/api/staff/code', {});
    assert.equal((await call(ANNA, '/api/stamp', { code: again.code }))[1].user.stamps, 2);
  } finally {
    base = saved;
    linked.close();
  }
});

test('staff see today’s numbers', async () => {
  const [, me] = await call(STAFF, '/api/me');
  assert.equal(me.isStaff, true);
  assert.deepEqual(me.today, { stamps: 10, rewards: 2 }); // 1 + 2 + 3 + 1 + 3 stamps given above
});

test('the bot sets the menu button and answers /start and /id', async () => {
  const sent = [];
  let polls = 0;
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const data = JSON.parse(body);
      let result = true;
      if (method === 'getUpdates') {
        polls += 1;
        result =
          polls === 1
            ? [
                { update_id: 10, message: { text: '/start', chat: { id: 77 }, from: { id: 77 } } },
                { update_id: 11, message: { text: '/id', chat: { id: 77 }, from: { id: 77 } } },
              ]
            : [];
        if (polls > 1) assert.equal(data.offset, 12);
      } else {
        sent.push({ method, data });
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, result }));
    });
  });
  await new Promise((resolve) => fake.listen(0, resolve));

  const stop = startBot({
    botToken: BOT_TOKEN,
    publicUrl: 'https://stamps.example.com',
    cafeName: 'Seen Cafe',
    apiBase: `http://localhost:${fake.address().port}`,
  });
  while (sent.length < 3) await new Promise((resolve) => setTimeout(resolve, 20));
  stop();
  fake.close();
  fake.closeAllConnections();

  assert.equal(sent[0].method, 'setChatMenuButton');
  assert.equal(sent[0].data.menu_button.web_app.url, 'https://stamps.example.com');
  assert.equal(sent[1].method, 'sendMessage');
  assert.equal(sent[1].data.reply_markup.inline_keyboard[0][0].web_app.url, 'https://stamps.example.com');
  assert.equal(sent[2].data.text, 'Your Telegram ID: 77');
});
