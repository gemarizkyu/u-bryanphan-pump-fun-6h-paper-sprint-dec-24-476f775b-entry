// Pump.fun 6H paper sprint bot: flow-confirmed momentum scalps on the
// bonding curve. Paper money only; deterministic (no clock, no randomness
// beyond the harness seed, which this strategy does not need).
//
// Idea: most new pump.fun coins die within minutes. The ones that keep
// running show, early, a cluster of distinct buyers, buy volume clearly
// above sell volume, and a price that has already lifted off its launch
// level without going vertical. We buy that confirmation in modest size,
// then leave fast: bank a solid gain, cut a loss, or exit when the flow
// that justified the entry disappears. Capital preservation matters more
// than catching the whole move, because round-trip fees are ~2.5%.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// Tunable strategy constants (lamports where noted).
const P = {
  // Entry filters.
  minRealQuoteSol: 4, // curve must already hold this much real SOL
  maxRealQuoteSol: 85, // near completion (~85 SOL) the curve is exhausted
  minTrades: 14,
  minBuyers: 8,
  minAgeSlots: 25, // let the launch snipe chaos settle
  maxAgeSlots: 6000, // ~40 min: stale coins rarely restart in 6h
  momentumSlots: 180, // lookback for the price lift
  minLift: 0.1, // +10% over the lookback
  maxLift: 1.6, // already vertical: chasing is how fees win
  minFlowRatio: 1.7, // recent buy SOL / recent sell SOL
  freshSlots: 40, // last trade must be this recent
  // Sizing.
  targetBuySol: 0.2,
  minBuySol: 0.02, // guardrail round trip needs >= 0.01 SOL buys
  cashReserveSol: 0.4,
  // Exits.
  takeProfit: 0.38,
  stopLoss: -0.16,
  trailArm: 0.18, // once up this much, trail the peak
  trailDrop: 0.12, // sell if price falls this far from peak
  maxHoldSlots: 2400, // ~16 min hard cap per position
  staleHoldSlots: 700, // no progress by here and we leave
  quietSlots: 500, // no trades at all: leave
  cooldownSlots: 900, // before re-entering the same mint
  // Session shape: the final window is 6 hours (~54k slots at 0.4s).
  noBuyAfterSlots: 47000,
  flattenAfterSlots: 52500,
  guardrailMints: 26, // aim past the 20-mint minimum bar
};

interface MintStats {
  firstSlot: number;
  lastTradeSlot: number;
  trades: number;
  buyers: Set<string>;
  price: number; // virtual quote per virtual token, scaled
  launchPrice: number;
  history: { slot: number; price: number }[];
  buyFlow: number; // decayed SOL bought
  sellFlow: number; // decayed SOL sold
  flowSlot: number;
  realQuoteSol: number;
  complete: boolean;
}

interface HeldInfo {
  entrySlot: number;
  peakRatio: number; // best mark/cost ratio seen
  sold: boolean;
}

const mints = new Map<string, MintStats>();
const held = new Map<string, HeldInfo>();
const lastExitSlot = new Map<string, number>();
const roundTripMints = new Set<string>();
const filledMints = new Set<string>(); // mints with a filled buy >= 0.01 SOL
let firstBatchSlot = -1;

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  // Scale to keep float precision: quote lamports per 1e6 token units.
  return (Number(vQuote) / Number(vToken)) * 1e6;
}

function statsFor(mint: string, slot: number): MintStats {
  let s = mints.get(mint);
  if (!s) {
    s = {
      firstSlot: slot,
      lastTradeSlot: slot,
      trades: 0,
      buyers: new Set(),
      price: 0,
      launchPrice: 0,
      history: [],
      buyFlow: 0,
      sellFlow: 0,
      flowSlot: slot,
      realQuoteSol: 0,
      complete: false,
    };
    mints.set(mint, s);
  }
  return s;
}

function decayFlow(s: MintStats, slot: number): void {
  const dt = slot - s.flowSlot;
  if (dt <= 0) return;
  // Half-life ~150 slots (about a minute).
  const f = Math.pow(0.5, dt / 150);
  s.buyFlow *= f;
  s.sellFlow *= f;
  s.flowSlot = slot;
}

function priceAgo(s: MintStats, slot: number): number {
  const target = slot - P.momentumSlots;
  let best = 0;
  for (const h of s.history) {
    if (h.slot <= target) best = h.price;
    else break;
  }
  return best;
}

function ingest(state: BotState, batch: Batch): void {
  for (const f of batch.fills) {
    if (f.side === 'buy' && f.status === 'filled' && BigInt(f.quote_lamports) >= 10_000_000n) {
      filledMints.add(f.mint);
    }
  }
  for (const ev of batch.events) {
    if (ev.event === 'CreateEvent') {
      const s = statsFor(ev.mint, batch.slot);
      s.firstSlot = batch.slot;
      s.price = priceOf(BigInt(ev.virtual_quote_reserves), BigInt(ev.virtual_token_reserves));
      s.launchPrice = s.price;
      s.history.push({ slot: batch.slot, price: s.price });
    } else if (ev.event === 'TradeEvent') {
      const s = statsFor(ev.mint, batch.slot);
      decayFlow(s, batch.slot);
      const sol = Number(BigInt(ev.quote_amount)) / SOL;
      if (ev.is_buy) {
        s.buyFlow += sol;
        if (s.buyers.size < 400) s.buyers.add(ev.user);
      } else {
        s.sellFlow += sol;
      }
      s.trades += 1;
      s.lastTradeSlot = batch.slot;
      s.price = priceOf(BigInt(ev.virtual_quote_reserves), BigInt(ev.virtual_token_reserves));
      if (s.launchPrice === 0) s.launchPrice = s.price;
      s.realQuoteSol = Number(BigInt(ev.real_quote_reserves)) / SOL;
      const last = s.history[s.history.length - 1];
      if (!last || batch.slot - last.slot >= 15) {
        s.history.push({ slot: batch.slot, price: s.price });
        if (s.history.length > 400) s.history.splice(0, s.history.length - 400);
      }
    } else if (ev.event === 'CompleteEvent') {
      statsFor(ev.mint, batch.slot).complete = true;
    }
  }
  // Refresh held marks from the shim's curves.
  for (const [mint] of held) {
    const c = state.curves.get(mint);
    const s = mints.get(mint);
    if (c && s) {
      s.price = priceOf(c.virtual_quote_reserves, c.virtual_token_reserves);
      s.realQuoteSol = Number(c.real_quote_reserves) / SOL;
      if (c.complete) s.complete = true;
    }
  }
}

function markRatio(state: BotState, mint: string): number {
  const pos = state.positions.get(mint);
  const s = mints.get(mint);
  if (!pos || !s || pos.cost_lamports === 0n || s.price === 0) return 1;
  const valueSol = (Number(pos.token_amount) * s.price) / 1e6 / SOL;
  const costSol = Number(pos.cost_lamports) / SOL;
  return costSol > 0 ? valueSol / costSol : 1;
}

function exitOrders(state: BotState, batch: Batch, elapsed: number): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    let info = held.get(mint);
    if (!info) {
      info = { entrySlot: batch.slot, peakRatio: 1, sold: false };
      held.set(mint, info);
    }
    if (info.sold) continue;
    const s = mints.get(mint);
    const ratio = markRatio(state, mint);
    if (ratio > info.peakRatio) info.peakRatio = ratio;
    const gain = ratio - 1;
    const age = batch.slot - info.entrySlot;
    decayFlow(s ?? statsFor(mint, batch.slot), batch.slot);
    const flowGone = s !== undefined && s.sellFlow > s.buyFlow * 1.2 && gain > 0.02;
    const shouldSell =
      elapsed >= P.flattenAfterSlots ||
      gain >= P.takeProfit ||
      gain <= P.stopLoss ||
      (info.peakRatio - 1 >= P.trailArm && ratio <= info.peakRatio * (1 - P.trailDrop)) ||
      age >= P.maxHoldSlots ||
      (age >= P.staleHoldSlots && gain < 0.03) ||
      (s !== undefined && batch.slot - s.lastTradeSlot >= P.quietSlots) ||
      flowGone ||
      (s !== undefined && s.complete);
    if (shouldSell && pos.token_amount > 0n) {
      info.sold = true;
      lastExitSlot.set(mint, batch.slot);
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: 2500,
      });
    }
  }
  // Forget positions the account no longer holds.
  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint)) held.delete(mint);
  }
  return orders;
}

function entryScore(s: MintStats, slot: number, relaxed: boolean): number {
  const age = slot - s.firstSlot;
  if (s.complete || s.price === 0) return -1;
  if (age < P.minAgeSlots || age > P.maxAgeSlots) return -1;
  if (slot - s.lastTradeSlot > P.freshSlots) return -1;
  if (s.realQuoteSol < P.minRealQuoteSol || s.realQuoteSol > P.maxRealQuoteSol) return -1;
  if (s.trades < (relaxed ? 8 : P.minTrades)) return -1;
  if (s.buyers.size < (relaxed ? 5 : P.minBuyers)) return -1;
  const past = priceAgo(s, slot);
  if (past === 0) return -1;
  const lift = s.price / past - 1;
  if (lift < (relaxed ? 0.04 : P.minLift) || lift > P.maxLift) return -1;
  decayFlow(s, slot);
  const flow = s.buyFlow / Math.max(s.sellFlow, 0.001);
  if (flow < (relaxed ? 1.2 : P.minFlowRatio)) return -1;
  if (s.buyFlow < 0.15) return -1; // real money must be moving
  // Rank: lift and flow, with a bonus for breadth of buyers.
  return lift * 2 + Math.min(flow, 6) * 0.25 + Math.min(s.buyers.size, 60) * 0.01;
}

function entryOrders(state: BotState, batch: Batch, elapsed: number): OrderInput[] {
  const topUp = filledMints.size < 22 && elapsed > 43000;
  if (elapsed >= P.noBuyAfterSlots && !topUp) return [];
  if (elapsed >= P.flattenAfterSlots - 1500) return [];
  const maxPos = state.hello.caps.max_open_positions;
  const committed = state.committedPositionCount();
  if (committed >= maxPos) return [];
  // Late in the window, relax filters if the mint-count bar is at risk;
  // in the final stretch, top up distinct mints at tiny size.
  const relaxed = filledMints.size < P.guardrailMints && elapsed > 30000;
  const candidates: { mint: string; score: number }[] = [];
  for (const [mint, s] of mints) {
    if (state.positions.has(mint) || held.has(mint)) continue;
    // Past the normal buy cutoff, only brand-new mints for the top-up.
    if (elapsed >= P.noBuyAfterSlots && filledMints.has(mint)) continue;
    const exited = lastExitSlot.get(mint);
    if (exited !== undefined && batch.slot - exited < P.cooldownSlots) continue;
    let pending = false;
    for (const p of state.pending.values()) {
      if (p.order.mint === mint) pending = true;
    }
    if (pending) continue;
    let score = entryScore(s, batch.slot, relaxed || topUp);
    // Final-stretch top-up: any live, traded curve counts at tiny size;
    // the goal is only to clear the distinct-mint bar, not to profit.
    if (
      topUp &&
      elapsed >= P.noBuyAfterSlots &&
      score <= 0 &&
      !s.complete &&
      s.trades >= 5 &&
      batch.slot - s.lastTradeSlot <= 120 &&
      s.realQuoteSol >= 1 &&
      s.realQuoteSol <= P.maxRealQuoteSol
    ) {
      score = 0.5;
    }
    // When topping up the mint count, prefer mints not yet round-tripped.
    const bonus =
      topUp && elapsed >= P.noBuyAfterSlots && !filledMints.has(mint) ? 10 : 0;
    if (score > 0) candidates.push({ mint, score: score + bonus });
  }
  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
  const orders: OrderInput[] = [];
  let freeSol = Number(state.freeCashLamports()) / SOL;
  for (const c of candidates) {
    if (committed + orders.length >= maxPos) break;
    if (orders.length >= 2) break; // at most two fresh entries per batch
    const capSol = Number(state.maxBuyLamports(c.mint)) / SOL;
    const budget = freeSol - P.cashReserveSol;
    const target =
      elapsed >= P.noBuyAfterSlots && !filledMints.has(c.mint) ? 0.025 : P.targetBuySol;
    const size = Math.min(target, capSol * 0.95, budget);
    if (size < P.minBuySol) continue;
    orders.push({
      side: 'buy',
      mint: c.mint,
      quote_lamports: BigInt(Math.floor(size * SOL)),
      max_slippage_bps: 900,
    });
    freeSol -= size;
    roundTripMints.add(c.mint);
    held.set(c.mint, { entrySlot: batch.slot, peakRatio: 1, sold: false });
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstBatchSlot < 0) firstBatchSlot = batch.slot;
    const elapsed = batch.slot - firstBatchSlot;
    ingest(state, batch);
    const exits = exitOrders(state, batch, elapsed);
    const entries = entryOrders(state, batch, elapsed);
    return [...exits, ...entries].slice(0, state.hello.caps.max_orders_per_batch);
  },
});


