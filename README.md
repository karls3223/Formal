# Seen Cafe stamp card

A Telegram Mini App. Customers collect a stamp for every drink by scanning a QR code. 10 stamps = a free coffee.

## How it works

**Customer**
1. Opens the bot and taps **Open my stamp card**.
2. Buys a drink, taps **Scan QR**, and scans the code on the staff phone. A stamp appears.
3. With a full card, taps **Redeem** and shows the reward QR to the staff.

**Staff** (same app, extra **Staff** tab)
1. Pick how many drinks, tap **Show stamp QR**. The customer scans it.
2. For a reward, tap **Scan reward QR** and scan the customer's code.

Every QR code works once and expires fast (stamp: 2 minutes, reward: 5 minutes), so a photo of a code is useless.

## Setup

1. In Telegram, open **@BotFather**, send `/newbot`, and copy the token.
2. Put this project on a host that runs Node.js 22.13 or newer and gives you an `https://` address.
3. Copy `.env.example` to `.env` and fill in `BOT_TOKEN` and `PUBLIC_URL`.
4. Start it:
   ```
   npm install
   npm start
   ```
5. Send `/id` to your bot. Put the number in `STAFF_IDS` (several staff: `111,222,333`) and restart.
6. Send `/start` to your bot and open the card.

Optional: in @BotFather send `/newapp` to get a link like `https://t.me/your_bot/stamps`. Put it in `MINI_APP_LINK`. Then customers can also scan the stamp QR with their normal phone camera.

## Settings (`.env`)

| Name | What it is | Default |
| --- | --- | --- |
| `BOT_TOKEN` | Bot token from @BotFather | required |
| `PUBLIC_URL` | Your `https://` address | needed for `/start` |
| `STAFF_IDS` | Telegram IDs that can give stamps | nobody |
| `CAFE_NAME` | Name on the card | Seen Cafe |
| `STAMPS_GOAL` | Stamps for one reward | 10 |
| `REWARD` | What the customer gets | Free coffee |
| `MINI_APP_LINK` | `t.me` link of the Mini App | off |
| `DB_FILE` | Where stamps are saved | `stamps.db` |
| `PORT` | Port | 3000 |

## Good to know

- Stamps are saved in the file `stamps.db`. Keep it on a disk that is not wiped when the host restarts, and back it up.
- Run one copy of the server only.
- QR scanning needs Telegram on a phone. Telegram Desktop has no scanner.
- Tests: `npm test`
