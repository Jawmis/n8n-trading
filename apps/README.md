# Local paper trading

This workspace is a local development simulator. It places no broker orders, accepts no trading credentials, and is not prepared for outside users or public deployment. Paper order fills require a fresh Kraken spot quote and are committed atomically with the account ledger.

## Requirements

- Bun 1.4.5 (the current workspace package pins this version)
- Docker Desktop running locally
- Dependencies installed from the monorepo root (`bun install`)

## Start and stop

From the monorepo root:

```sh
bun apps/dev-local.ts start
```

This creates `apps/.env.local` with local secrets and an invitation code on first run, starts a MongoDB 8.0 single node replica set in Docker, takes a backup of the `trading` database, then runs the API, executor, and Vite client directly under Bun with independent crash/stall recovery. The runner checks API, executor health, and client ports, choosing the next available loopback port when a default is occupied, and prints the client URL and invitation code. API and database ports bind to loopback. Ctrl+C stops the app process groups and leaves MongoDB data running.

```sh
bun apps/dev-local.ts stop
```

Stop removes the MongoDB container but preserves its named volume. Starting again reuses the data. The local runner initializes the `rs0` replica set if needed.

## Backups

```sh
bun apps/dev-local.ts backup
bun apps/dev-local.ts restore apps/.local-paper/backups/paper-<timestamp>.ejson --confirm
```

Backups live under ignored `apps/.local-paper/backups/`. Restore drops and replaces the local `trading` database; the explicit `--confirm` flag is required. Keep backups private because they contain account and workflow data.

## Recovery controls

Restart the runner once after this upgrade to load its new supervision and client environment settings. It shows service recovery in the UI and stops automatic retries after five failures in two minutes. Use **Retry stopped services** or type `r` and Enter in the runner terminal. A stopped runner must be restarted from the terminal.

Accounts expose **Emergency pause entries** and **Recheck and resume entries**. New accounts require a successful recheck before opening trades. Pausing entries preserves protective stops and reduce-only exits. `Close all` pauses the selected asset's entry workflows and cancels entry orders before closing. The chart reconnects automatically, preserves your historical view, and offers **Return to live**.

Run focused recovery checks from the monorepo root against the local replica set:

```sh
RUN_INTEGRATION_TESTS=1 bun test ./apps/shared/recovery.integration.test.ts
RUN_INTEGRATION_TESTS=1 bun test ./apps/backend/reliability.integration.ts
bun test ./apps/local-supervisor.test.ts
```

These checks use separate temporary test databases. The architecture document describes exact guarantees, simulation assumptions, and remaining verification limits.

## Paper simulator behavior

For a clean local walkthrough, open the dashboard and choose **Create BTC demo**. It creates a paused, published workflow that buys 0.0001 BTC every 10 seconds for six successful runs. Review the chart and position controls, then enable it to start. Edit the timer to change its interval or optional successful-run limit (1–100; blank repeats until paused). The dashboard refreshes balances and workflow status every five seconds. The paper account is preserved; the demo does not reset balances or positions.

- Each user receives a shared $10,000 USD-denominated paper account across workflows. No deposits or withdrawals exist.
- Orders use Kraken public spot bid/ask, one immediate full simulated fill, 0.80% estimated fees and 10 bps extra slippage by default. The last trade is used for price-trigger crossings.
- Buying power reserves order notional, fees are charged to cash, leverage is disabled, and short positions are synthetic and unleveraged. Each short reserves its opening notional as its maximum loss budget and closes at that limit.
- Long and short positions in the same asset can coexist. Reduce-only orders can only close the opposing position and cannot exceed its size.
- Stale or missing quotes block fills and make equity/P&L unavailable where positions cannot be marked. The portfolio shows account balances, positions, quote freshness, activity, and archived reset cycles.
- Reset archives the prior cycle and starts a new $10,000 cycle. Existing execution history remains available.

These settings are simulation assumptions, not trading performance or execution claims. Do not enable live trading or expose this application to users. See [ARCHITECTURE.md](./ARCHITECTURE.md) for component boundaries, transaction handling, and future release gates.
