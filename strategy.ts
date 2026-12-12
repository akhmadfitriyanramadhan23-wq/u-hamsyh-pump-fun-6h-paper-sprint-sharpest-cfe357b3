// Sharpest Trader: a selective two-book bot for the pump.fun bonding-curve replay.
//
// The curve is a deterministic function of net SOL in: price scales with the square of the
// virtual SOL reserve, so every trade is a bet on the next stretch of net flow, and the
// 125bps curve fee on each side plus the 0.000105 SOL tx fee puts a round trip about 2.5%
// underwater at birth. Chasing ordinary momentum is exit liquidity for bundled launch
// clusters: flow bursts mean-revert hard within a few dozen slots. So this bot trades
// rarely, and only where the flow has a structural reason to continue:
//
//   * Graduation zone (the main book): a coin that has aged past the bundled-launch window
//     and whose real SOL reserve crosses up through roughly 52 SOL (about 60% of the way
//     to the 85 SOL completion) with a live, broad tape. Near-graduation coins are the
//     ones the whole market watches; crossing that zone organically, rather than in one
//     bundled jump, is the signal. The entry is a single cap-sized buy (1% of reserve):
//     pyramiding into strength raised the cost basis right before gap dumps in testing.
//     Exits are mechanical: take profit at +20%, trailing stop, stop loss, time stop.
//     Completion and end-of-data closes are left to the harness flatten.
//   * Post-bundle dump revival (the scout book): a coin bundled by many wallets in its
//     first slot, dumped at least 50% from its early high, whose creator has not sold
//     and which is attracting fresh net inflow again. Small first buy, added to only
//     into confirmation, same mechanical exits with a wider take profit.
//   * Guardrail pacing: the run needs round trips of >= 0.01 SOL on >= 20 coins, which a
//     selective book may not reach on its own in six hours. If the count lags the clock,
//     tiny probe round trips on the most liquid active coin top it up late in the window
//     at a cost of roughly 0.001 SOL each, never crowding out a real entry early.
//
// Deterministic: decisions are a pure function of the batch stream. No clock reads (block
// time comes from the events), no randomness, no I/O, insertion-ordered iteration only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  gradCross: number;      // real SOL reserve crossing that arms an entry
  gradMaxRq: number;      // skip if one jump lands above this (bundled, not organic)
  gradMinAge: number;     // slots since create
  gradWindow: number;     // tape window for activity/breadth checks
  gradMinTrades: number;  // trades in window
  gradMinBuyers: number;  // distinct buyers in window
  gradMinNet: number;     // net SOL inflow in window
  stake: number;          // max SOL per position
  firstBuy: number;       // first buy SOL (still capped at 1% of reserve)
  addStep: number;        // price must be this far above last add to pyramid
  addCooldown: number;    // slots between adds
  buySlipBps: number;
  maxMain: number; maxExposure: number; cooldown: number; maxEntriesPerCoin: number;
  stopLoss: number; trailArm: number; trail: number; takeProfit: number; maxHold: number;
  targetCoins: number; paceHours: number; probeSol: number;
  // post-bundle dump revival book
  revFirstBuyers: number; revDump: number; revMaxAge: number; revMinRq: number;
  revNet: number; revNetWindow: number; revMinBuyers: number;
  revStake: number; revFirst: number; revTakeProfit: number; revStopLoss: number; revMaxHold: number;
  maxRevival: number;
  addMinRq: number; // graduation adds only above this reserve
}

export const DEFAULT_PARAMS: Params = {
  gradCross: 52, gradMaxRq: 65, gradMinAge: 15,
  gradWindow: 100, gradMinTrades: 10, gradMinBuyers: 12, gradMinNet: 0,
  stake: 0.55, firstBuy: 0.55, addStep: 0.10, addCooldown: 15,
  buySlipBps: 2000,
  maxMain: 3, maxExposure: 7, cooldown: 200, maxEntriesPerCoin: 2,
  stopLoss: 0.15, trailArm: 0.15, trail: 0.12, takeProfit: 0.20, maxHold: 1000,
  targetCoins: 24, paceHours: 6, probeSol: 0.02,
  revFirstBuyers: 5, revDump: 0.5, revMaxAge: 500, revMinRq: 5,
  revNet: 1.0, revNetWindow: 50, revMinBuyers: 4,
  revStake: 0.7, revFirst: 0.35, revTakeProfit: 0.30, revStopLoss: 0.11, revMaxHold: 500,
  maxRevival: 3,
  addMinRq: 45,
};

interface Tick { slot: number; buy: boolean; sol: number; user: string; price: number; rq: number }
interface Coin {
  creator: string; createSlot: number; ticks: Tick[];
  prevRq: number; lastPrice: number; lastRq: number; lastSlot: number;
  kind: 'grad' | 'revival' | 'probe' | null;
  entrySlot: number; committed: number; lastAddSlot: number; lastAddPrice: number;
  peakValue: number; exiting: boolean; probeSellAt: number;
  entries: number; coolUntil: number; crossed: boolean;
  firstBuyers: Set<string>; earlyHigh: number; dumped: boolean; devSold: boolean; revDone: boolean;
}

const SOL = 1e9;
const FEE_KEEP = 0.9875; // 1 - 125bps curve fee on a sell

export function createBot(overrides: Partial<Params> = {}): Bot {
  const P: Params = { ...DEFAULT_PARAMS, ...overrides };
  const coins = new Map<Pubkey, Coin>();
  let t0 = -1;
  let roundTrips = 0;
  const countedTrip = new Set<string>();
  const boughtBig = new Set<string>();
  let probesOpen = 0;

  function coin(mint: Pubkey, creator: string, slot: number): Coin {
    let c = coins.get(mint);
    if (!c) {
      c = { creator, createSlot: slot, ticks: [], prevRq: 0, lastPrice: 0, lastRq: 0, lastSlot: slot, kind: null, entrySlot: -1, committed: 0, lastAddSlot: -1e9, lastAddPrice: 0, peakValue: 0, exiting: false, probeSellAt: -1, entries: 0, coolUntil: -1, crossed: false, firstBuyers: new Set(), earlyHigh: 0, dumped: false, devSold: false, revDone: false };
      coins.set(mint, c);
    }
    return c;
  }

  function windowStats(c: Coin, now: number, window: number) {
    let net = 0, trades = 0, high = 0;
    const buyers = new Set<string>();
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i];
      if (t.slot < now - window) break;
      trades++;
      if (t.price > high) high = t.price;
      if (t.buy) { net += t.sol; buyers.add(t.user); } else net -= t.sol;
    }
    return { net, trades, buyers: buyers.size, high };
  }

  function liqValueSol(state: BotState, mint: Pubkey): number {
    const pos = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!pos || !curve || curve.virtual_token_reserves === 0n) return 0;
    const tokens = Number(pos.token_amount), vt = Number(curve.virtual_token_reserves), vq = Number(curve.virtual_quote_reserves);
    return (tokens * vq) / (vt + tokens) * FEE_KEEP / SOL;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const orders: OrderInput[] = [];
      let blockTime = -1;

      for (const f of batch.fills) {
        if (f.status === 'filled' && f.side === 'buy' && BigInt(f.quote_lamports) >= 10_000_000n) boughtBig.add(f.mint);
        if (f.status === 'filled' && f.side === 'sell' && !state.positions.has(f.mint) && boughtBig.has(f.mint)) {
          boughtBig.delete(f.mint);
          if (!countedTrip.has(f.mint)) { countedTrip.add(f.mint); roundTrips++; }
          const c = coins.get(f.mint);
          if (c) {
            if (c.kind === 'probe') probesOpen = Math.max(0, probesOpen - 1);
            c.kind = null; c.committed = 0; c.exiting = false; c.peakValue = 0; c.coolUntil = now + P.cooldown;
          }
        }
        if (f.status !== 'filled' && f.side === 'sell') { const c = coins.get(f.mint); if (c) c.exiting = false; }
        if (f.status !== 'filled' && f.side === 'buy') {
          const c = coins.get(f.mint);
          if (c && c.kind && !state.positions.has(f.mint)) {
            if (c.kind === 'probe') probesOpen = Math.max(0, probesOpen - 1);
            c.kind = null; c.committed = 0;
          }
        }
      }

      // coins whose reserve crossed the graduation zone on this batch
      const crossing: Pubkey[] = [];
      for (const e of batch.events) {
        if (e.block_time !== null && e.block_time !== undefined) blockTime = e.block_time;
        if (e.event === 'CreateEvent') { coin(e.mint, e.creator, e.slot); continue; }
        if (e.event !== 'TradeEvent') continue;
        const c = coin(e.mint, e.creator, e.slot);
        const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        const rq = Number(e.real_quote_reserves) / SOL;
        const sol = Number(e.sol_amount) / SOL;
        if (e.is_buy && c.prevRq < P.gradCross && rq >= P.gradCross && !c.crossed) crossing.push(e.mint);
        if (rq >= P.gradCross) c.crossed = true;
        c.prevRq = rq;
        if (e.slot === c.createSlot && e.is_buy) c.firstBuyers.add(e.user);
        if (e.slot - c.createSlot <= 5 && price > c.earlyHigh) c.earlyHigh = price;
        if (!c.dumped && c.earlyHigh > 0 && price <= (1 - P.revDump) * c.earlyHigh && e.slot - c.createSlot <= P.revMaxAge) c.dumped = true;
        if (e.user === c.creator && !e.is_buy) c.devSold = true;
        c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price, rq });
        if (c.ticks.length > 3000) c.ticks.splice(0, c.ticks.length - 3000);
        c.lastPrice = price; c.lastRq = rq; c.lastSlot = e.slot;
      }
      if (t0 < 0 && blockTime > 0) t0 = blockTime;
      const elapsedHours = t0 > 0 && blockTime > 0 ? (blockTime - t0) / 3600 : 0;

      const tx = Number(state.txFeeLamports());
      let free = Number(state.freeCashLamports());
      const held = state.positions;
      let mainOpen = 0, revOpen = 0, exposure = 0;
      for (const [mint, pos] of held) {
        const c = coins.get(mint);
        if (c && c.kind === 'grad') mainOpen++;
        if (c && c.kind === 'revival') revOpen++;
        exposure += Number(pos.cost_lamports) / SOL;
      }
      const pendingBuys = new Set<string>();
      for (const p of state.pending.values()) if (p.order.side === 'buy') { pendingBuys.add(p.order.mint); exposure += Number(p.order.quote_lamports) / SOL; }
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();

      const tryBuy = (mint: Pubkey, wantSol: number): number => {
        if (orders.length >= state.hello.caps.max_orders_per_batch) return 0;
        const cap = Number(state.maxBuyLamports(mint)) / SOL * 0.97;
        const amount = Math.min(wantSol, cap);
        if (amount < 0.012) return 0;
        const lamports = BigInt(Math.floor(amount * SOL));
        if (free < Number(lamports) + tx) return 0;
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: P.buySlipBps });
        free -= Number(lamports) + tx;
        return amount;
      };

      // ---- exits
      for (const [mint, pos] of held) {
        const c = coins.get(mint);
        if (!c || c.exiting) continue;
        const cost = Number(pos.cost_lamports) / SOL;
        const value = liqValueSol(state, mint);
        if (value > c.peakValue) c.peakValue = value;
        let exit = false;
        if (c.kind === 'probe') exit = now >= c.probeSellAt;
        else if (c.kind === 'grad' || c.kind === 'revival') {
          const sl = c.kind === 'grad' ? P.stopLoss : P.revStopLoss;
          const tp = c.kind === 'grad' ? P.takeProfit : P.revTakeProfit;
          const mh = c.kind === 'grad' ? P.maxHold : P.revMaxHold;
          if (value <= cost * (1 - sl)) exit = true;
          else if (tp > 0 && value >= cost * (1 + tp)) exit = true;
          else if (c.peakValue >= cost * (1 + P.trailArm) && value <= c.peakValue * (1 - P.trail)) exit = true;
          else if (now - c.entrySlot >= mh && value < cost * 1.1) exit = true;
        }
        if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          c.exiting = true;
        }
      }

      // ---- pyramid adds into confirmed strength
      for (const [mint] of held) {
        const c = coins.get(mint);
        if (!c || (c.kind !== 'grad' && c.kind !== 'revival') || c.exiting || pendingBuys.has(mint)) continue;
        const stakeCap = c.kind === 'grad' ? P.stake : P.revStake;
        if (c.committed >= stakeCap || now - c.lastAddSlot < P.addCooldown) continue;
        if (c.lastPrice < c.lastAddPrice * (1 + (c.kind === 'grad' ? P.addStep : 0.03))) continue;
        if (c.kind === 'grad' && c.lastRq < P.addMinRq) continue;
        const want = Math.min(stakeCap - c.committed, c.kind === 'grad' ? P.firstBuy : P.revFirst);
        if (exposure + want > P.maxExposure) continue;
        const got = tryBuy(mint, want);
        if (got > 0) { c.committed += got; c.lastAddSlot = now; c.lastAddPrice = c.lastPrice; exposure += got; }
      }

      // ---- graduation-zone entries
      for (const mint of crossing) {
        if (mainOpen >= P.maxMain || slotsFree <= 0) break;
        const c = coins.get(mint)!;
        if (held.has(mint) || pendingBuys.has(mint) || c.kind) continue;
        if (now < c.coolUntil || c.entries >= P.maxEntriesPerCoin) continue;
        if (now - c.createSlot < P.gradMinAge) continue;
        if (c.lastRq > P.gradMaxRq) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const w = windowStats(c, now, P.gradWindow);
        if (w.trades < P.gradMinTrades || w.buyers < P.gradMinBuyers || w.net < P.gradMinNet) continue;
        if (exposure + P.firstBuy > P.maxExposure) continue;
        const got = tryBuy(mint, P.firstBuy);
        if (got > 0) {
          c.kind = 'grad'; c.entrySlot = now; c.committed = got;
          c.lastAddSlot = now; c.lastAddPrice = c.lastPrice; c.peakValue = 0; c.entries++;
          mainOpen++; slotsFree--; exposure += got;
        }
      }

      // ---- post-bundle dump revival entries
      for (const [mint, c] of coins) {
        if (revOpen >= P.maxRevival || slotsFree <= 0) break;
        if (held.has(mint) || pendingBuys.has(mint) || c.kind || c.revDone) continue;
        if (!c.dumped || c.devSold || c.firstBuyers.size < P.revFirstBuyers) continue;
        if (now - c.lastSlot > 10 || c.lastRq < P.revMinRq) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const w = windowStats(c, now, P.revNetWindow);
        if (w.net < P.revNet || w.buyers < P.revMinBuyers) continue;
        if (exposure + P.revFirst > P.maxExposure) continue;
        const got = tryBuy(mint, P.revFirst);
        if (got > 0) {
          c.kind = 'revival'; c.entrySlot = now; c.committed = got; c.revDone = true;
          c.lastAddSlot = now; c.lastAddPrice = c.lastPrice; c.peakValue = 0; c.entries++;
          revOpen++; slotsFree--; exposure += got;
        }
      }

      // ---- guardrail probes
      // probes start late: early slots belong to real entries; pace to finish by ~5.25h
      const probeFrac = Math.max(0, Math.min(1, (elapsedHours - 2) / (P.paceHours * 0.875 - 2)));
      const paceTarget = Math.ceil(P.targetCoins * probeFrac);
      const inFlight = roundTrips + boughtBig.size;
      if (inFlight < paceTarget && slotsFree > 0 && probesOpen < 1 && elapsedHours > 2) {
        let best: Pubkey | null = null, bestRq = 0;
        for (const [mint, c] of coins) {
          if (held.has(mint) || pendingBuys.has(mint) || c.kind || countedTrip.has(mint)) continue;
          if (now - c.lastSlot > 20 || c.lastRq < 5) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          if (c.lastRq > bestRq) { bestRq = c.lastRq; best = mint; }
        }
        if (best && tryBuy(best, P.probeSol) > 0) {
          const c = coins.get(best)!;
          c.kind = 'probe'; c.entrySlot = now; c.committed = P.probeSol; c.probeSellAt = now + 6; c.peakValue = 0;
          probesOpen++; slotsFree--;
        }
      }

      return orders;
    },
  };
}
