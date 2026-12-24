# Nel Noventix Systems

Pi mainnet autopilot. Watches a wallet's claimable balances, claims each one the
instant its unlock predicate clears, then forwards `(claimed - keep)` to a fixed
destination.

## Two modes

**Browser** — `npm run dev`. The passphrase stays in the page, signing happens
locally with WebCrypto. Connecting derives the wallet but does not start
balance polling; press **Start autopilot** to begin watching. Only alive while
the tab is open.

**Headless** — `npm run headless`. Same engine, runs in Node with no browser.
This is the only mode that is genuinely 24/7.

**Served** — `npm start`. Builds the UI and serves it from Express, with the
engine running server-side and the browser attached to it over SSE. The tab can
close and the autopilot keeps going.

**Vercel** — `npm run build` creates a static deployment in `dist`. The browser
runs the engine after **Start autopilot** is pressed; Vercel does not run the
watcher itself, so the browser tab must stay open. The optional backend project
deployed from `server/` is a stateless, fixed-upstream Pi Horizon relay; it
does not hold wallet keys or run a watcher.

For local development, leave **Optional Horizon relay** blank to call the
configured Horizon endpoint directly. The passphrase and signing stay in the
browser, and balance polling begins only after **Start autopilot**.

## Setup

    npm install
    cp .env.example .env      # fill in PI_PHRASE and DEST
    npm run headless          # or: npm start

## How the timing works

- A local watcher loop runs every `TICK_MS` against cached unlock timestamps.
  That is the millisecond layer. Browsers clamp nested timers to ~4 ms, so
  anything below that is nominal.
- Horizon is refreshed every `POLL_MS`. No browser can do 1000 HTTP round trips
  per second.
- Claim fires on the tick that crosses an unlock, is signed, and is submitted
  immediately. Settlement waits for the next ledger close (~5 s) — a protocol
  floor, not a code limit.

## Safety notes

- Unaudited. Run it against a small wallet before pointing it at a real balance.
- Keep at least the base reserve on the wallet or claims fail `op_underfunded`.
- `.env` holds a plaintext seed. Lock down file permissions.
- If the direct Horizon call is blocked, `PROXY=true` relays through a CORS proxy.
  Relays see your traffic but never your key.