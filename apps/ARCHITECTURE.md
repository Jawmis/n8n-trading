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

## Workflow workspace presentation

The workflow view uses a compact header for save/run/activity, a separate saved/published state strip, and a market/canvas split. Editing tools sit in the strategy canvas toolbar; duplicate/delete live in the overflow menu. Repeated failures are grouped into a linked execution summary. Positions, asset-specific orders, and the limit ticket sit in keyboard-accessible tabs below the chart. This keeps candles prominent while preserving position closing, stops, order cancellation, and buying-power context. Chart and canvas stack on narrower screens; the desktop workspace accounts for safety/recovery banners in its viewport height. Canvas nodes distinguish triggers from entry/exit actions, show timer run limits, and expose market, quantity, and guard price. Clicking blank canvas no longer opens an action sheet; adding trades is explicit.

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

## Recovery, command identity, and live updates

The implementation remains TypeScript/Bun. Rust adoption requires profiling evidence that a bounded component prevents meeting the responsiveness target. MongoDB remains the only Docker service.

The runner supervises API, executor, and client independently. It probes health every three seconds, terminates a service after 30 seconds without readiness/progress, and restarts with exponential delays. Five failures in two minutes stop automatic recovery. The runner exposes origin-restricted, loopback-only status and retry endpoints on its separately selected `RUNNER_PORT`; the client displays stopped/recovering services and offers a retry. Typing `r` in the runner terminal also retries stopped services. A feed outage does not fail process readiness. Stopping the runner sends SIGTERM, then forces termination after five seconds if needed. API and executor run directly under Bun; restarting the runner loads backend code edits.

Before launching app services, the runner backs up the explicitly selected `trading` database to ignored local storage. New schema fields and indexes are additive. The executor pauses accounts during startup reconciliation, verifies cash, realized P/L, fees, position quantities/reserves/basis, and pending order reservations against a transactionally consistent ledger/order snapshot, and resumes only previously unpaused accounts that pass. New accounts start paused pending verification. Emergency pauses persist across restart. A failed check blocks new exposure and cancels open entry orders. The account banner exposes recheck/resume; a failing check cannot be bypassed by clicking resume. Existing history and reset cycles are preserved.

Emergency entry pause is separate from the legacy global kill switch: it blocks opening fills and entry limit placement in the account transaction, cancels open entry orders, and permits stops, manual closes, and reduce-only exits. A resume performs reconciliation before changing the pause flag. Stop processing runs first; a stage-level protection failure prevents entry processing that pass. Timers and order processing have isolated errors. Stops pause their linked workflow before closing; entry fills contend on the workflow document so pause and fill cannot independently commit from stale state. Interrupted stop claims are retried after 30 seconds with a stable ledger event ID. Expired queued market-entry workflows are canceled after ten seconds; timers resume from current time without replaying missed intervals. Price crossings are reseeded at executor startup and after stale-data gaps.

Limit placements require an `Idempotency-Key` and save a unique owner/request key. Manual closes require a stable command key and deduplicate in the fill transaction. Repeated cancellations return the original canceled order. Client commands retain their key across ambiguous failures and page reloads; conflicting payloads are rejected. Intentional subsequent commands receive a new key. `Close all` first pauses all workflows capable of opening the selected asset and cancels its entry orders, then closes each side using reduce-only commands; partial failures remain visible.

An authenticated SSE connection is shared by client components. Fill, reset, forced-close, order, and pause transactions write owner-scoped notification records to a Mongo outbox. The API polls committed notifications and quote snapshots every 500ms. Reconnects use a cursor and refresh authoritative snapshots; periodic snapshots repair gaps, including concurrent transaction commit ordering. Streams renew authentication every minute. Client watchdogs detect interrupted streams, reconnect with backoff, preserve chart/editor state, and age quotes locally. The chart applies incremental candle updates, fits content only initially, and offers `Return to live`; full OHLC snapshots run every 30 seconds. Interim candles use received ticker samples and are corrected by Kraken OHLC snapshots, including volume. This does not claim tick-complete exchange candles. Quote age is bounded by the simulator's freshness window; disconnected clients cannot initiate chart actions until reconnected. The upstream public ticker remains polled; the one-second target measures delivery after data is received, not exchange-to-screen latency.

The local non-auth API request budget is 6,000 requests per 15-minute window so normal workflow/status refreshes do not throttle the workspace. Sign-in and sign-up remain limited to ten attempts per window.

## Verification and limits

Automated checks cover duplicate fills/closes, transactional notifications, pause/cancellation/resume, ledger mismatch detection, interrupted-stop recovery, ten concurrent enabled BTC/ETH/SOL workflows sharing an account, authenticated quote streaming, process crashes, stalled-child replacement, and the five-failure restart limit. Database checks create and remove isolated `trading_recovery_test_*` databases and never reset the user's trading database. The authenticated stream test delivered stored quotes within one second; ten concurrent paper executions completed and reconciled in about one second on this Mac. These are bounded local checks, not availability or trading-performance guarantees.

The earlier executor test timeouts were addressed by isolating unrelated poll stages in the crossing fixture and replacing the obsolete no-database-success expectation with a no-fill failure assertion. Actual successful persisted execution is covered by the ten-workflow integration test.

Visual browser verification of drag behavior, historical chart navigation, and recovery banners remains outstanding when browser access is unavailable. Extended outage and soak testing remain follow-up acceptance checks. No local process can execute a protective stop while the Mac is asleep or the executor/database is unavailable. After a gap, stops execute from fresh quotes with normal simulated costs; no historical fills are invented. The existing synthetic short loss-budget rule remains a theoretical boundary-close simulation as described above. Outbox retention/compaction is not yet automatic; MongoDB disk use should be monitored during long local runs.
