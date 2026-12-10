import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import QRCode from 'qrcode';
import { verifyInitData } from './telegram.js';

const STAMP_CODE_MS = 2 * 60 * 1000; // staff QR lives 2 minutes
const REDEEM_CODE_MS = 5 * 60 * 1000; // customer reward QR lives 5 minutes
const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');

/** Pulls the one-time token out of scanned text: "s_<token>" or a t.me link ending in it. */
function readToken(text, kind) {
  if (typeof text !== 'string' || text.length > 300) return null;
  const match = new RegExp(`(?:^|[^0-9A-Za-z])${kind}_([0-9a-f]{32})$`).exec(text.trim());
  return match ? match[1] : null;
}

function qrSvg(text) {
  return QRCode.toString(text, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#2b1a12', light: '#ffffff' },
  });
}

export function createApp({ db, config }) {
  const { botToken, staffIds, cafeName, goal, reward, miniAppLink } = config;
  const now = config.now ?? Date.now;

  const sql = {
    saveUser: db.prepare(
      `INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name`,
    ),
    user: db.prepare('SELECT id, name, stamps, redeemed FROM users WHERE id = ?'),
    addStamps: db.prepare('UPDATE users SET stamps = stamps + ? WHERE id = ?'),
    takeReward: db.prepare(
      'UPDATE users SET stamps = stamps - ?, redeemed = redeemed + 1 WHERE id = ? AND stamps >= ?',
    ),
    newCode: db.prepare(
      'INSERT INTO codes (token, kind, value, created_by, expires_at) VALUES (?, ?, ?, ?, ?)',
    ),
    code: db.prepare('SELECT * FROM codes WHERE token = ?'),
    useCode: db.prepare(
      `UPDATE codes SET used_by = ?, used_at = ?
       WHERE token = ? AND kind = ? AND used_by IS NULL AND expires_at > ?`,
    ),
    log: db.prepare('INSERT INTO events (user_id, kind, amount, staff_id, at) VALUES (?, ?, ?, ?, ?)'),
    today: db.prepare('SELECT kind, SUM(amount) AS total FROM events WHERE at >= ? GROUP BY kind'),
  };

  /** Runs fn inside a transaction. If fn returns an error object, nothing is saved. */
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec(result?.error ? 'ROLLBACK' : 'COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function todayStats() {
    const midnight = new Date(now()).setHours(0, 0, 0, 0);
    const stats = { stamps: 0, rewards: 0 };
    for (const row of sql.today.all(midnight)) {
      if (row.kind === 'stamp') stats.stamps = row.total;
      if (row.kind === 'redeem') stats.rewards = row.total;
    }
    return stats;
  }

  // ---- who is calling? ------------------------------------------------------

  function auth(req, res, next) {
    const initData = (req.get('authorization') || '').replace(/^tma /, '');
    const tgUser = verifyInitData(initData, botToken);
    if (!tgUser) return res.status(401).json({ error: 'Please open this app from Telegram.' });

    const name =
      [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ').slice(0, 64) || 'Guest';
    sql.saveUser.run(tgUser.id, name, now());
    req.user = sql.user.get(tgUser.id);
    req.isStaff = staffIds.has(tgUser.id);
    next();
  }

  function staffOnly(req, res, next) {
    if (!req.isStaff) return res.status(403).json({ error: 'Staff only.' });
    next();
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(PUBLIC_DIR, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.get('/healthz', (req, res) => res.send('ok'));

  const api = express.Router();
  api.use(auth);
  app.use('/api', api);

  // ---- customer ---------------------------------------------------------------

  api.get('/me', (req, res) => {
    res.json({
      cafe: cafeName,
      goal,
      reward,
      user: req.user,
      isStaff: req.isStaff,
      today: req.isStaff ? todayStats() : undefined,
    });
  });

  // Customer scanned the staff QR -> add stamps.
  api.post('/stamp', (req, res) => {
    const token = readToken(req.body?.code, 's');
    if (!token) return res.status(400).json({ error: 'That is not a stamp QR code.' });

    const result = transaction(() => {
      const used = sql.useCode.run(req.user.id, now(), token, 'stamp', now());
      if (used.changes !== 1) return { error: 'This QR code has expired or was already used. Please ask for a new one.' };
      const code = sql.code.get(token);
      sql.addStamps.run(code.value, req.user.id);
      sql.log.run(req.user.id, 'stamp', code.value, code.created_by, now());
      return { added: code.value };
    });
    if (result.error) return res.status(410).json(result);

    res.json({ added: result.added, user: sql.user.get(req.user.id) });
  });

  // Customer wants the reward -> give them a QR for staff to scan.
  api.post('/redeem', async (req, res) => {
    if (req.user.stamps < goal) {
      return res.status(400).json({ error: `You need ${goal} stamps first.` });
    }
    const token = crypto.randomBytes(16).toString('hex');
    sql.newCode.run(token, 'redeem', 1, req.user.id, now() + REDEEM_CODE_MS);
    const code = `r_${token}`;
    res.json({ code, svg: await qrSvg(code), expiresIn: REDEEM_CODE_MS });
  });

  // ---- staff ------------------------------------------------------------------

  // Staff makes a one-time stamp QR for the customer to scan.
  api.post('/staff/code', staffOnly, async (req, res) => {
    const asked = Number.parseInt(req.body?.stamps, 10) || 1;
    const stamps = Math.min(Math.max(asked, 1), goal);
    const token = crypto.randomBytes(16).toString('hex');
    sql.newCode.run(token, 'stamp', stamps, req.user.id, now() + STAMP_CODE_MS);

    // With a t.me link inside, the QR also works with the normal phone camera.
    const code = miniAppLink ? `${miniAppLink}?startapp=s_${token}` : `s_${token}`;
    res.json({ token, code, svg: await qrSvg(code), stamps, expiresIn: STAMP_CODE_MS });
  });

  // Staff screen asks: has the customer scanned it yet?
  api.get('/staff/code/:token', staffOnly, (req, res) => {
    const code = sql.code.get(req.params.token);
    if (!code || code.kind !== 'stamp') return res.status(404).json({ error: 'Code not found.' });
    const customer = code.used_by ? sql.user.get(code.used_by) : null;
    res.json({
      used: Boolean(code.used_by),
      expired: !code.used_by && code.expires_at <= now(),
      stamps: code.value,
      customer: customer && { name: customer.name, stamps: customer.stamps },
    });
  });

  // Staff scanned a customer's reward QR -> take the stamps off the card.
  api.post('/staff/redeem', staffOnly, (req, res) => {
    const token = readToken(req.body?.code, 'r');
    if (!token) return res.status(400).json({ error: 'That is not a reward QR code.' });

    const result = transaction(() => {
      const code = sql.code.get(token);
      if (!code || code.kind !== 'redeem') return { error: 'Reward code not found.' };
      const used = sql.useCode.run(req.user.id, now(), token, 'redeem', now());
      if (used.changes !== 1) return { error: 'This reward code has expired or was already used.' };
      const taken = sql.takeReward.run(goal, code.created_by, goal);
      if (taken.changes !== 1) return { error: 'This customer does not have enough stamps.' };
      sql.log.run(code.created_by, 'redeem', 1, req.user.id, now());
      return { customerId: code.created_by };
    });
    if (result.error) return res.status(410).json(result);

    const customer = sql.user.get(result.customerId);
    res.json({ reward, customer: { name: customer.name, stamps: customer.stamps }, today: todayStats() });
  });

  // ---- errors -------------------------------------------------------------------

  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return res.status(400).json({ error: 'Bad request.' });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}
