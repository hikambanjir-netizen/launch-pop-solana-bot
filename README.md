# Launch Pop — pump.fun 6h paper-trading bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/hikambanjir-netizen/launch-pop-solana-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/hikambanjir-netizen/launch-pop-solana-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A deterministic Solana memecoin paper-trading bot for make.fun's **$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot** — it trades 10 SOL of paper money on a replay of pump.fun bonding-curve events and wins by finishing with net PnL above zero after fees.

## The idea

A new pump.fun coin pops right after creation: on the dev window the median coin is already +17% three slots in, then it decays back toward its create price. Buying the pop at launch loses — the fill lands at the top of the spike. The tradeable edge is the coins that do **not** pop at once: wait at least 2 slots, then buy while the price is still within +15% of create, with at least 1 SOL of real reserve behind it. Those coins keep a live upside (about a quarter of them run +50% within 30 slots) while the instant poppers are skipped.

**Entries** — per coin, once, while it is 2–40 slots old and still under watch (45 slots):
- price ≤ 1.15× its create price, real quote reserve ≥ 1 SOL
- creator has not sold, creator's buy ≤ 2.5 SOL, ≤ 6 distinct buyers so far
- size: min(0.05 SOL, 1% of real reserve × 0.97), floored at 0.01 SOL

**Exits** — take profit +50%, cut at −8%, a 15% trailing stop once up 10%, never hold past 30 slots, exit at once if the creator sells.

## Dev-window result (grade-local, process driver)

| metric | value |
| --- | --- |
| net PnL | **+0.0186 SOL** |
| return | +0.19% on 10 SOL |
| round trips | 57 (57 distinct mints) |
| win rate | 26.3% |
| max drawdown | 0.16% |
| fees paid | 0.022 SOL |
| rejected / failed txs | 0 / 1 |

For comparison, the kit's example entries on the same dev window: equal-weight −0.019 SOL, sniper −0.465 SOL, reversion −4.07 SOL, momentum −9.49 SOL, hold-cash 0.000 SOL.

The strategy is fully deterministic — a pure function of the batches the harness sends, no clock, no randomness, no I/O — so the harness's two graded runs produce byte-identical action logs.

## Layout

- `main.ts` — entrypoint: wires the strategy to the harness SDK.
- `strategy.ts` — the Launch Pop strategy (all rules and parameters).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK, vendored unchanged.
- `STRATEGY.md` — the full design note: measurements, sweep history, guardrail analysis.
- `.makefun/owner.json` — payout wallet binding.

## Run it

```sh
# from the competition kit directory
node cli/makefun.mjs grade-local --kit . --bot /path/to/launch-pop-solana-bot --driver process
```

Node 22+ is enough (`--driver process`); no Docker needed.

<sub>Entered on [make.fun](https://make.fun/?ref=dfkzjsa3&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
