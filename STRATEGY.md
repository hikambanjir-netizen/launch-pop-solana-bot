# Launch Pop — strategy note

## What the bot does

Trades 10 SOL of paper money on a replay of pump.fun bonding-curve events.
One position per coin, at most 5 open, max order 100 bps of real reserve, 16
orders per batch max. A round trip must be at least 0.01 SOL on at least 20
distinct mints (the competition's activity guardrail) — this bot clears it on
the dev window with 57 mints.

## Measurements that shaped it (kit dev window: 24 h, 2026-11-02/03, 1,222 coins)

- The median new coin is +17% three slots after creation, then decays toward
  its create price. Buying the launch spike loses: by the time 4 distinct
  buyers have appeared, the pop is ~77% done.
- Coins with 8+ distinct non-creator buyers in their first 3 slots hit 1.5×
  within 100 slots 93% of the time — but the run-up happens *before* the 4th
  buyer arrives, so that signal is not tradeable at entry.
- Only ~16% of coins ever exceed 1.5× their first-trade price; the median
  hold-to-end return is 0.85×.
- Fees are ~4.6% per round trip on a 0.01 SOL stake (2 × 105,000 lamports tx
  fees + 2 × 1.25% curve fee), so small stakes bleed: the entry must clear a
  high bar to be worth it.

## Entry rule (the edge)

Wait out the first 2 slots, then buy only coins that have **not** popped yet:

- age 2–40 slots, watched up to 45 slots after creation
- price ≤ 1.15× create price (runup cap — the key lever)
- real quote reserve ≥ 1 SOL (the 1% cap then allows a ≥0.01 SOL order)
- creator has not sold; creator's buy ≤ 2.5 SOL; ≤ 6 distinct buyers
- size = min(0.05 SOL, 1% of real reserve × 0.97), skipped below 0.01 SOL

About a quarter of these coins run +50% within 30 slots. Coins bought at
age 0–1 are poison — the fill lands on the spike — and loosening the runup cap
to 1.18 or 1.20 adds only losers. Scale-ins, dip-buys, partial take-profits
and wider age windows were all swept and rejected (see below).

## Exit rule

- Take profit +50%
- Stop loss −8%
- Trailing stop 15% once the position is up 10%
- Max hold 30 slots
- Exit at once if the creator sells (creator exit is the strongest bad-news
  signal in this data)

## Sweep history (dev window, sim mean over 4 fail keys; grade-local confirms)

| config | net SOL | trips |
| --- | --- | --- |
| launch entry, TP15/SL10/hold12 | −0.578 | 379 |
| delayed entry (age ≥2), TP15/SL15/hold6 | −0.010 | 50 |
| delayed, TP50/SL08/hold30 | +0.017 | 50 |
| delayed, maxAge 40, TP50/SL08/hold30 | +0.017 | 56 |
| **final: maxAge 40, trail 15%** | **+0.019** | **56** |
| runup 1.18 instead of 1.15 | −0.002 | 69 |
| runup 1.20 | −0.007 | 68 |
| age 0–1 entries included | −0.082 | 126 |
| maxAge 250 (more coins) | +0.008 | 78 |
| partial TP (half at +25%) | +0.005 | 49 |
| dip-buy / scale-in variants | −0.07 … −0.28 | — |

Grade-local (process driver, the harness's own grader) on the final config:
**+0.0186 SOL**, 57 round trips / 57 mints, 26.3% win rate, 0.16% max
drawdown, 0.022 SOL fees. Per-6-hour slices of dev (final-window length):
net −0.003 / +0.014 / −0.001 / +0.009, 8–19 trips each — the edge is real
but thin, and it leans on the right tail: a few coins running +50% pay for
many small −8% cuts.

## Guardrail note

The final window is 6 h. On the dev window this bot trades ~12 coins per 6 h
slice, ~56 per 24 h. If the final feed is the full unsampled stream (~4,900
coins per 6 h), it trades ~200 coins and clears the 20-mint guardrail with a
wide margin. If the final were sampled 1/16 like the dev kit, it would trade
~12 coins and miss the guardrail — but no config that reaches 20+ sampled
coins stays net-positive on dev, so the design optimises for the (much more
likely) unsampled final and keeps the best positive-PnL config.

## Determinism

`strategy.ts` is a pure function of the batches: insertion-ordered maps only,
sets are counted never iterated, no clock, no randomness, no environment
reads, no I/O. The two graded executions produce byte-identical action logs.
