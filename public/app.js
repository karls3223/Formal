const tg = window.Telegram?.WebApp;
const $ = (id) => document.getElementById(id);

const TILTS = [-9, 6, -4, 11, -7, 5, -12, 8, -3, 9]; // each stamp sits a little crooked
const PHONE_ONLY = ['tdesktop', 'weba', 'webk', 'unknown'];

let state = null; // { cafe, goal, reward, user: { id, name, stamps, redeemed }, isStaff, today }
let qty = 1; // stamps the staff is about to give
let sheet = null; // timers of the open QR sheet

// ---- helpers ------------------------------------------------------------------

async function api(path, body) {
  const res = await fetch('/api' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: 'tma ' + tg.initData },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function buzz(type) {
  tg.HapticFeedback?.notificationOccurred(type);
}

let toastTimer;
function toast(text, bad = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  if (bad) buzz('error');
}

/** Opens Telegram's QR scanner and passes the scanned text to onText. */
function scanQr(text, onText) {
  if (!tg.showScanQrPopup || !tg.isVersionAtLeast('6.4') || PHONE_ONLY.includes(tg.platform)) {
    toast('QR scanning works in Telegram on your phone.', true);
    return;
  }
  tg.showScanQrPopup({ text }, (scanned) => {
    onText(scanned);
    return true; // close the scanner
  });
}

// ---- customer card ----------------------------------------------------------------

/** Draws everything. Stamps from slot number `freshFrom` on are new and get the stamp animation. */
function render(freshFrom = Infinity) {
  const { cafe, goal, reward, user, isStaff, today } = state;
  const shown = Math.min(user.stamps, goal);
  const extra = user.stamps - shown;
  const ready = user.stamps >= goal;

  document.title = cafe;
  $('cafe').textContent = cafe;
  $('deal').textContent = `${goal} stamps = ${reward}`;
  $('countNow').textContent = shown;
  $('countGoal').textContent = `/${goal}`;
  $('who').textContent = user.name;
  $('extra').textContent = extra > 0 ? `+${extra} for your next card` : `Card no. ${user.id}`;

  const slots = $('slots');
  slots.setAttribute('aria-label', `${shown} of ${goal} stamps`);
  slots.replaceChildren();
  for (let i = 0; i < goal; i++) {
    const slot = document.createElement('div');
    slot.className = 'slot';
    if (i === goal - 1) slot.classList.add('last');
    slot.textContent = i === goal - 1 ? 'FREE' : i + 1;
    if (i < shown) {
      slot.classList.add('full');
      slot.textContent = '';
      slot.style.setProperty('--r', `${TILTS[i % TILTS.length]}deg`);
      slot.innerHTML = '<svg><use href="#stamp"/></svg>';
      if (i >= freshFrom) {
        slot.classList.add('fresh');
        slot.style.setProperty('--d', `${(i - freshFrom) * 0.14}s`);
      }
    }
    slots.append(slot);
  }

  $('status').textContent = ready
    ? `Your reward is ready: ${reward}`
    : `${plural(goal - user.stamps, 'more stamp')} to go`;
  $('redeemBtn').hidden = !ready;
  $('redeemBtn').textContent = `Redeem: ${reward}`;

  $('tabs').hidden = !isStaff;
  if (isStaff && today) {
    $('today').innerHTML = `Today: <b>${plural(today.stamps, 'stamp')}</b> given · <b>${plural(today.rewards, 'reward')}</b>`;
  }
  $('qty').textContent = qty;
  $('less').disabled = qty <= 1;
  $('more').disabled = qty >= goal;
}

async function refresh() {
  try {
    state = await api('/me');
    render();
  } catch {
    /* keep showing what we have */
  }
}

/** Sends a scanned stamp code to the server. */
async function collect(code) {
  try {
    const result = await api('/stamp', { code });
    const had = Math.min(state.user.stamps, state.goal);
    state.user = result.user;
    render(had);
    buzz('success');
    toast(state.user.stamps >= state.goal ? `Card full! ${state.reward} is yours.` : `+${plural(result.added, 'stamp')}`);
  } catch (err) {
    toast(err.message, true);
  }
}

async function redeem() {
  const before = state.user.redeemed;
  await showCode({
    title: state.reward,
    text: 'Show this code to the staff.',
    create: () => api('/redeem', {}),
    // done when staff has scanned it
    check: async () => {
      const me = await api('/me');
      if (me.user.redeemed === before) return null;
      state = me;
      render();
      return { title: 'Enjoy!', text: `${state.reward} redeemed.` };
    },
  });
}

// ---- staff ------------------------------------------------------------------------

async function showStampQr() {
  let token;
  const given = qty;
  await showCode({
    title: plural(given, 'stamp'),
    text: 'Ask the customer to scan this code.',
    create: async () => {
      const code = await api('/staff/code', { stamps: given });
      token = code.token;
      return code;
    },
    // done when the customer has scanned it
    check: async () => {
      const code = await api('/staff/code/' + token);
      if (!code.used) return null;
      qty = 1;
      refresh();
      return { title: 'Stamped!', text: `${code.customer.name} now has ${plural(code.customer.stamps, 'stamp')}.` };
    },
  });
}

function scanReward() {
  scanQr('Scan the customer’s reward code', async (code) => {
    try {
      const result = await api('/staff/redeem', { code });
      state.today = result.today;
      render();
      openSheet(result.reward, `For ${result.customer.name}. Stamps left: ${result.customer.stamps}.`);
      showDone();
    } catch (err) {
      toast(err.message, true);
    }
  });
}

// ---- QR sheet -----------------------------------------------------------------------

function openSheet(title, text) {
  closeSheet();
  sheet = {};
  $('sheetTitle').textContent = title;
  $('sheetText').textContent = text;
  $('sheetQr').hidden = true;
  $('sheetDone').hidden = true;
  $('sheetTimer').hidden = true;
  $('sheetLeft').hidden = true;
  $('sheetAgain').hidden = true;
  $('sheet').hidden = false;
  tg.BackButton?.show();
}

function closeSheet() {
  if (!sheet) return;
  clearInterval(sheet.tick);
  clearInterval(sheet.poll);
  sheet = null;
  $('sheet').hidden = true;
  tg.BackButton?.hide();
}

function showDone() {
  clearInterval(sheet.tick);
  clearInterval(sheet.poll);
  $('sheetQr').hidden = true;
  $('sheetTimer').hidden = true;
  $('sheetLeft').hidden = true;
  $('sheetAgain').hidden = true;
  $('sheetDone').hidden = false;
  buzz('success');
}

/**
 * Shows a one-time QR code with a countdown.
 * create() asks the server for { svg, expiresIn }.
 * check() returns { title, text } once the other person has scanned the code.
 */
async function showCode({ title, text, create, check }) {
  let code;
  try {
    code = await create();
  } catch (err) {
    toast(err.message, true);
    return;
  }

  openSheet(title, text);
  const mine = sheet;
  const deadline = Date.now() + code.expiresIn;
  $('sheetQr').innerHTML = code.svg; // SVG made by our own server
  $('sheetQr').classList.remove('off');
  $('sheetQr').hidden = false;
  $('sheetTimer').hidden = false;
  $('sheetLeft').hidden = false;
  $('sheetAgain').onclick = () => showCode({ title, text, create, check });

  // Has the other person scanned it yet?
  let busy = false;
  const look = async () => {
    if (busy) return false;
    busy = true;
    const result = await check().catch(() => null);
    busy = false;
    if (!result || sheet !== mine) return false;
    $('sheetTitle').textContent = result.title;
    $('sheetText').textContent = result.text;
    showDone();
    return true;
  };
  mine.poll = setInterval(look, 1500);

  const tick = async () => {
    const left = Math.max(deadline - Date.now(), 0);
    const seconds = Math.ceil(left / 1000);
    $('sheetBar').style.transform = `scaleX(${left / code.expiresIn})`;
    $('sheetLeft').textContent = `Code works for ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    if (left) return;

    clearInterval(mine.tick);
    clearInterval(mine.poll);
    if (await look()) return; // scanned in the last second
    if (sheet !== mine || !$('sheetDone').hidden) return;
    $('sheetLeft').textContent = 'This code has expired.';
    $('sheetQr').classList.add('off');
    $('sheetAgain').hidden = false;
  };
  tick();
  mine.tick = setInterval(tick, 250);
}

// ---- start --------------------------------------------------------------------------

function showTab(name) {
  $('view-card').hidden = name !== 'card';
  $('view-staff').hidden = name !== 'staff';
  for (const button of $('tabs').children) button.classList.toggle('on', button.dataset.tab === name);
}

function showGate(text) {
  if (text) $('gateText').textContent = text;
  $('gate').hidden = false;
}

async function start() {
  if (!tg?.initData) return showGate();
  tg.ready();
  tg.expand();

  try {
    state = await api('/me');
  } catch (err) {
    return showGate(err.message);
  }

  $('scanBtn').onclick = () => scanQr('Scan the QR code at the counter', collect);
  $('redeemBtn').onclick = redeem;
  $('stampQrBtn').onclick = showStampQr;
  $('scanRewardBtn').onclick = scanReward;
  const dismiss = () => { closeSheet(); refresh(); };
  $('sheetClose').onclick = dismiss;
  $('less').onclick = () => { qty = Math.max(qty - 1, 1); render(); };
  $('more').onclick = () => { qty = Math.min(qty + 1, state.goal); render(); };
  $('tabs').onclick = (event) => event.target.dataset.tab && showTab(event.target.dataset.tab);
  tg.BackButton?.onClick(dismiss);
  document.addEventListener('visibilitychange', () => !document.hidden && !sheet && refresh());

  render();
  $('app').hidden = false;

  // Opened by scanning a stamp QR with the phone camera: collect it right away.
  const startParam = tg.initDataUnsafe?.start_param || '';
  const fromCamera = startParam.startsWith('s_');
  showTab(state.isStaff && !fromCamera ? 'staff' : 'card');
  if (fromCamera) collect(startParam);
}

start();
