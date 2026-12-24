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

**Vercel** — `npm run build` creates a static deployment in `dist`. With no
backend URL configured, Vercel serves the UI and the browser runs the engine
after **Start autopilot** is pressed. Vercel does not run the watcher itself;
the browser must stay open.

The UI can use a separate persistent backend by setting its backend URL in the
Transport panel. Configure the backend with a strong `API_TOKEN` and set
`FRONTEND_ORIGIN` to the exact deployed UI origin. Enter the token in the UI
when connecting; do not put it in a `VITE_` variable or commit it. The backend
uses `BACKEND_ONLY=true` when deployed separately. Deploy the repository root
because the backend imports shared modules from `core/`; `npm start` starts the
service. Wallet keys are held in backend process memory and are not written to
disk.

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