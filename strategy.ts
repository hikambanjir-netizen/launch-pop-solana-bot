// Launch Pop strategy for agent-fun/replay/v2 (pump.fun bonding curves).
//
// Idea (measured on the kit's dev window before writing this): a new pump.fun
// coin pops right after creation — the median coin is already +17% three slots
// in — and then decays back toward its create price. Buying the pop at launch
// loses: the fill lands at the top of the spike. The tradeable edge is the
// coins that do NOT pop at once: wait at least 2 slots, then buy while the
// price is still within +15% of create, with at least 1 SOL of real reserve
// behind it. Those coins keep a live upside (about a quarter of them run
// +50% within 30 slots) while the instant poppers are skipped. Exits: take
// profit +50%, cut -8%, a 15% trailing stop once up 10%, never hold past
// 30 slots, out at once if the creator sells.
//
// Every decision is a pure function of the batches the harness sends: no clock,
// no randomness, no I/O, no environment reads. Iteration is over
// insertion-ordered maps fed by the batch stream (sets are only ever counted,
// never iterated), so the two graded executions produce byte-identical logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000n;
// Curve fee on a sell: 95 bps protocol + 30 bps creator.
const FEE_BPS = 125n;
const BPS = 10_000n;

export interface Params {
  /** Entry window: slots since CreateEvent in which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Second-chance window: keep watching a coin that passed the filters but
   * was too small to buy, while its price has not run away. */
  watchAge: number;
  /** Stake per coin (SOL). Buys are also capped at 1% of the curve's real
   * SOL reserve, so early buys are usually smaller than this. */
  stakeSol: number;
  /** Smallest buy worth paying the tx fee for; also the guardrail floor:
   * a round trip only counts toward the 20-coin bar at >= 0.01 SOL. */
  minBuySol: number;
  /** The curve must hold at least this much real SOL or the 1% cap cannot
   * fund a guardrail-counting buy. */
  minRealSol: number;
  /** Creator's own buy in the create slot, SOL window: a launch with no
   * creator buy at all, or a giant one, is skipped. */
  minDevBuySol: number;
  maxDevBuySol: number;
  /** Distinct non-creator buyers seen before entry, at most: a launch
   * bundled by many wallets in its first slots is a dump in waiting. */
  maxBuyers: number;
  /** Price now over create price, at most: do not chase a pop already done. */
  maxRunup: number;
  /** Skip the coin when the creator has sold before entry. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps): a buy whose price jumps more than
   * this in the 2-slot latency is refused. Sells go out at 10000. */
  buySlipBps: number;
  /** Exits, as fractions of cost (cost + buy tx fees). */
  takeProfit: number;
  stopLoss: number;
  /** Trailing stop: once up trailArm, exit on a trail fall from the peak. */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots, whatever the price. */
  maxHold: number;
  /** Exit at once when the creator sells while we hold. */
  exitOnDevSell: boolean;
}

// The settings main.ts trades with. Chosen on the dev window with the kit's
// local simulator (tools/sim.ts port in sweep-tools/), preferring flat
// regions of the grid over a single best cell.
export const DEFAULT_PARAMS: Params = {
  minAge: 2,
  maxAge: 40,
  watchAge: 45,
  stakeSol: 0.05,
  minBuySol: 0.01,
  minRealSol: 1.0,
  minDevBuySol: 0.0,
  maxDevBuySol: 2.5,
  maxBuyers: 6,
  maxRunup: 1.15,
  skipDevSold: true,
  buySlipBps: 1500,
  takeProfit: 0.5,
  stopLoss: 0.08,
  trailArm: 0.1,
  trail: 0.15,
  maxHold: 30,
  exitOnDevSell: true,
};

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  buyers: Set<Pubkey>;
  netBuy: bigint;
  trades: number;
  lastPrice: number;
  lastTradeSlot: number;
  done: boolean;
  // A buy was decided for this coin (in flight or filled): one decision
  // per coin, unless the buy is rejected while still young.
  entered: boolean;
}

interface Held {
  openedSlot: number;
  peak: bigint;
  txPaid: bigint;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against reserves (vq, vt) pays, curve fee off. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();

  const coinOf = (mint: Pubkey, slot: number): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        createSlot: slot,
        creator: '',
        vq0: 0n,
        vt0: 1n,
        devBuy: 0n,
        devSold: false,
        buyers: new Set(),
        netBuy: 0n,
        trades: 0,
        lastPrice: 0,
        lastTradeSlot: slot,
        done: false,
        entered: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Fold this batch's events into the coin tapes. */
  const readEvents = (batch: Batch): void => {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinOf(e.mint, e.slot);
        c.createSlot = e.slot;
        c.creator = e.creator;
        c.vq0 = BigInt(e.virtual_quote_reserves);
        c.vt0 = BigInt(e.virtual_token_reserves);
        c.lastPrice = c.vt0 === 0n ? 0 : Number(c.vq0) / Number(c.vt0);
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint, e.slot);
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        const vq = BigInt(e.virtual_quote_reserves);
        const vt = BigInt(e.virtual_token_reserves);
        if (vt !== 0n) c.lastPrice = Number(vq) / Number(vt);
        if (e.is_buy) {
          c.netBuy += sol;
          if (e.user === c.creator) {
            if (e.slot === c.createSlot) c.devBuy += sol;
          } else {
            c.buyers.add(e.user);
          }
        } else {
          c.netBuy -= sol;
          if (e.user === c.creator) c.devSold = true;
        }
      } else {
        // CompleteEvent: the curve is done, never buy it again.
        coinOf(e.mint, e.slot).done = true;
      }
    }
  };

  /** Track opens, closes and tx fees from this batch's fills. */
  const readFills = (state: BotState, batch: Batch): void => {
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      if (f.side === 'sell') {
        // A sell resolves (filled or rejected) either way: the position
        // is gone or the exit must be tried again.
        selling.delete(f.mint);
        if (f.status === 'filled') {
          const h = held.get(f.mint);
          if (h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        }
        continue;
      }
      if (f.status !== 'filled') {
        // The opening buy never filled: allow a retry while the coin is
        // still young (readFills runs before entries).
        const c = coins.get(f.mint);
        if (c !== undefined && !state.positions.has(f.mint)) {
          let stillPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === f.mint && po.order.side === 'buy') stillPending = true;
          }
          if (!stillPending) c.entered = false;
        }
        continue;
      }
      let h = held.get(f.mint);
      if (h === undefined) {
        const c = coins.get(f.mint);
        h = {
          openedSlot: f.slot,
          peak: 0n,
          txPaid: 0n,
          devSoldAtOpen: c?.devSold ?? false,
        };
        held.set(f.mint, h);
      }
      h.txPaid += BigInt(f.tx_fee_lamports);
    }
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      readFills(state, batch);
      const slot = batch.slot;
      const orders: OrderInput[] = [];
      const capOrders = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pending = new Set<string>();
      for (const po of state.pending.values()) {
        pending.add(`${po.order.mint}|${po.order.side}`);
      }

      // ---- Exits first, in mint order (deterministic). ----
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= capOrders) break;
        if (selling.has(mint) || pending.has(`${mint}|sell`)) continue;
        const pos = state.positions.get(mint)!;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        let h = held.get(mint);
        if (h === undefined) {
          const c = coins.get(mint);
          h = { openedSlot: slot, peak: 0n, txPaid: 0n, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        const mk = marks.get(mint);
        const vq = mk !== undefined ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk !== undefined ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        const value = sellValue(pos.token_amount, vq, vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.peak) h.peak = value;
        const c = coins.get(mint);
        let exitNow = false;
        if (basis > 0n) {
          const valueNum = Number(value);
          const basisNum = Number(basis);
          if (valueNum >= basisNum * (1 + p.takeProfit)) exitNow = true;
          else if (valueNum <= basisNum * (1 - p.stopLoss)) exitNow = true;
          else if (
            Number(h.peak) >= basisNum * (1 + p.trailArm) &&
            valueNum <= Number(h.peak) * (1 - p.trail)
          ) {
            exitNow = true;
          }
        }
        if (slot - h.openedSlot >= p.maxHold) exitNow = true;
        if (p.exitOnDevSell && c !== undefined && c.devSold && !h.devSoldAtOpen) exitNow = true;
        if (!exitNow) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // ---- Entries: one buy per coin, inside the launch window. ----
      // hello: each batch of orders is decided here, one batch per slot.
      let free = state.freeCashLamports();
      let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
      for (const e of batch.events) {
        if (orders.length >= capOrders || openSlots <= 0) break;
        if (e.event !== 'CreateEvent' && e.event !== 'TradeEvent') continue;
        const mint = e.mint;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.entered) continue;
        if (state.positions.has(mint) || held.has(mint)) continue;
        if (pending.has(`${mint}|buy`) || pending.has(`${mint}|sell`)) continue;
        const age = slot - c.createSlot;
        if (age < p.minAge || age > p.watchAge) {
          if (age > p.watchAge) c.done = true;
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        // Rug filter: creator sold, or a giant creator buy, or too many
        // wallets piled in at once, or the pop already ran away.
        if (p.skipDevSold && c.devSold) {
          c.done = true;
          continue;
        }
        if (c.devBuy > BigInt(Math.round(p.maxDevBuySol * 1e9))) {
          c.done = true;
          continue;
        }
        if (c.devBuy < BigInt(Math.round(p.minDevBuySol * 1e9))) continue;
        if (c.buyers.size > p.maxBuyers) {
          c.done = true;
          continue;
        }
        if (c.vt0 !== 0n && c.lastPrice > (Number(c.vq0) / Number(c.vt0)) * p.maxRunup) {
          c.done = true;
          continue;
        }
        if (curve.real_quote_reserves < BigInt(Math.round(p.minRealSol * 1e9))) {
          // Too small to fund a guardrail-counting buy yet; keep watching
          // while the coin is young.
          continue;
        }
        // Size: the stake, the 1%-of-real-reserve cap (97% for margin),
        // and the cash left, whichever is smallest.
        const capLamports = (state.maxBuyLamports(mint) * 97n) / 100n;
        const stake = BigInt(Math.round(p.stakeSol * 1e9));
        const amount = stake < capLamports ? stake : capLamports;
        if (amount < BigInt(Math.round(p.minBuySol * 1e9))) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        openSlots -= 1;
        // One decision per coin: do not re-enter it this run (a rejected
        // buy clears this flag in readFills instead).
        c.entered = true;
      }
      return orders;
    },
  };
}
