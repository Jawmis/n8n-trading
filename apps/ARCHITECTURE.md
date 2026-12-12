# Application architecture

## Current scope

This is a local-only paper trading build for one developer. The client, API, and executor run under Bun on the Mac. Docker runs only MongoDB 8.0 as a single node replica set (`rs0`) with a named data volume and a loopback-only port. The replica set is required because account, ledger, and execution updates use Mongo transactions. The app uses synthetic fills and Kraken's public spot ticker as a reference feed; no private exchange API keys are used and no orders leave the application.

## Components and data flow

```mermaid
flowchart LR
  UI[React and Vite client] -->|authenticated HTTP| API[Bun and Express API]
  EX[Bun executor] -->|workflow claims and results| DB[(MongoDB rs0)]
  API --> DB
  EX -->|public ticker polling| K[Kraken public spot ticker]
  EX -->|quote snapshots| DB
  UI -->|portfolio, activity, and freshness| API
  EX -->|atomic account, ledger, and execution transaction| DB
```

`dev-local.ts` provisions ignored local secrets and the invitation code, starts MongoDB, initializes its replica set, and launches the three Bun processes. `local-paper-compose.yml` defines the single MongoDB service. `shared/kraken-feed.ts` polls BTC/USD, ETH/USD, and SOL/USD. `shared/paper-portfolio.ts` owns fixed-precision accounting, portfolio reads/resets, the append-only paper ledger, and short loss-limit closures. The API serves account state and reset controls. The executor evaluates price triggers against Kraken last trade, requires a fresh quote for order execution, and commits each paper fill with account and execution results in one database transaction.

## Paper accounting

Money is stored as integer USD micros and quantity as integer atoms; decimal strings are used at API boundaries. Long entries execute against ask plus configured slippage, short entries against bid minus slippage. Long exits use bid less slippage, short exits ask plus slippage. Estimated fees apply on entry and exit. Buying power equals cash less reserved opening notional; the order's notional plus estimated fee must fit available buying power. There is no leverage, partial fill, borrowing, funding, or cash transfer.

Synthetic short opening notional is reserved as its loss budget. On fresh quote refresh, the executor estimates the buy-to-close amount including close fee and slippage. At the reserved loss boundary, it records a forced close at the theoretical boundary price, frees the reserve, and updates the ledger/account atomically. This simulates a risk rule; it is not exchange liquidation behavior.

Order events are idempotent by execution and node. Account version checks guard concurrent account changes. Portfolio reset archives the ending cycle, records a reset ledger event, and creates a fresh cycle. The UI includes recent ledger events and archived cycle summaries.

## Interface consistency

The dashboard refreshes workflows, account balances, and feed readiness every five seconds and lists all workflows. Failed portfolio refreshes clear the displayed account values so an old balance is not presented as current. The timer editor exposes an optional 1–100 successful-run limit; blank means unlimited repetition. Trigger submissions contain only fields allowed for their trigger type.

Chart refreshes are scoped to workflow, asset, and interval. Responses for a previous selection or superseded request are discarded. Switching asset or workflow clears candles, fills, order overlays, stop overlays, and unconfirmed stop previews before loading the new selection.

## Operational controls and limits

The workflow editor pairs a Kraken candlestick chart with the React Flow graph. The chart uses an authenticated API proxy to Kraken public OHLC, needs no exchange API key, and is subject to Kraken availability and rate limits. Kraken returns at most 720 intervals, including the current interval. The UI refreshes every five seconds, defaults to 15 minutes, and supports BTC/USD, ETH/USD, and SOL/USD. Selecting a chart asset updates all draft trade actions and price triggers. The trigger editor can configure a timer or price crossing; each workflow has one trigger, and switching trigger type preserves the node's action connections. Chart clicks create or replace the workflow's single draft price trigger; direction defaults from the current fresh last-trade quote and remains editable. Trigger levels are rendered as labeled chart price lines and included in the visible price scale. Chart interval changes affect display only: published trigger crossings use Kraken last-trade quotes. Workflow fill markers are filtered to the current workflow and selected asset; average-entry lines summarize account positions.

Draft trigger levels and published trigger levels are displayed separately. Saving edits does not change the active published workflow; publish the saved revision to activate it.

Placing a price trigger on the chart converts the workflow's current trigger node to a price trigger while preserving its node ID and action connections. The workflow view lists recent paper executions and allows the owner to cancel pending executions or request cancellation of running ones. Cancellation stops future actions; a committed synthetic fill remains in the ledger and position history. The current paper trade action executes against a fresh quote when reached. Resting limit orders use the separate order ticket and order list on the chart.

The chart also has a separate paper limit order ticket. A limit order belongs to its owner, workflow, asset, and current account cycle. Opening orders reserve notional plus estimated fee from buying power when placed. The executor checks fresh Kraken quotes every poll and fills only when the simulated bid/ask plus slippage meets the limit; the account update, ledger fill, reservation release, and order status change commit in one Mongo transaction. An open order can be cancelled atomically to release its reservation. An order already filling cannot be cancelled; the completed fill remains in the ledger. Resetting a paper portfolio cancels its open orders. Reduce-only orders are checked against the position again at fill time. Limit orders are paper-only and do not submit exchange orders.

The selected-market panel shows each aggregated position's quantity, average entry, mark, estimated close, and unrealized P/L. Owners can reduce half, close one side, or confirm closing all sides for the selected asset with fresh quotes; each close is a reduce-only paper fill recorded in the ledger.

Position stops are persisted per owner, account cycle, asset, and long/short side. Dragging the average-entry line previews a protective stop and requires confirmation. Long stops must be below the current bid and trigger on bid; short stops must be above ask and trigger on ask. The executor closes the full remaining position at the next fresh quote with normal simulated fees and slippage. A triggered stop pauses its linked workflow and cancels that workflow's open limit orders. Partial closes update stop quantity; closing a side removes its stop. Stops stay active when a workflow is manually paused so position protection remains in place.

Live execution is blocked at API and executor startup and dispatch. Credentials and workflow sharing are disabled in this release. Signups require the local invitation code printed at startup. Quote freshness is bounded by `PRICE_FEED_MAX_AGE_MS`; stale data blocks order submission and crossings are reseeded after a data gap. The runner's backup uses Mongo shell Extended JSON; restore requires an explicit confirmation flag and replaces the local `trading` database.

This code is not an approval for commercial or public use. Before any outside-user pilot, stop and obtain appropriate securities/commodities, broker, privacy, consumer, tax, and entity advice. Add counsel-approved geography and eligibility checks, age and state attestation, terms/risk disclosures, privacy and retention policies, account deletion, abuse controls, production secrets, monitoring, recovery testing, and a security review. The current signup path and app are intentionally restricted to local testing.

## Verification gaps

The client production build and editor/DTO tests pass. The current executor test fixtures need reconciliation with the database-backed paper path: `execute.test.ts` waits on paper fill persistence, and `price-trigger.integration.test.ts` does not stub the limit-order and position-stop work performed by `pollOnce`. Both time out without those dependencies. The atomic fill, stop, order cancellation, reset, and restart paths still require a Mongo replica-set integration run before this architecture can be considered fully verified. Browser verification of chart drag behavior and responsive layouts is also outstanding.
