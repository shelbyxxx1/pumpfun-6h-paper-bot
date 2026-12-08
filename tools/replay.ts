import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createBot, type Parameters } from '../main.ts';
import { BotState, PUMP_PROGRAM_ID, type ChainEvent, type Hello, type Order, type Fill, type Batch, type Account } from '../vendor/makefun-bot.ts';

type Reserves = { quote: bigint; tokens: bigint; realQuote: bigint; realTokens: bigint };
type Market = { recorded: Reserves; quoteImpact: bigint; tokenImpact: bigint; slot: number; complete: boolean; last: ChainEvent | null };
type Waiting = { order: Order; seq: number; index: number; decided: number; due: number; snapshot: Reserves };
type Owned = { tokens: bigint; cost: bigint; bought: bigint; net: bigint; opened: number };
export type Dataset = { events: ChainEvent[][]; hello: Hello; end: number };

const ceilFee = (amount: bigint, rate: bigint) => (amount * rate + 9999n) / 10000n;
const minimum = (left: bigint, right: bigint) => left < right ? left : right;

function scramble(input: bigint): bigint {
  const mask = (1n << 64n) - 1n;
  let value = input & mask;
  value = (value ^ value >> 30n) * 0xbf58476d1ce4e5b9n & mask;
  value = (value ^ value >> 27n) * 0x94d049bb133111ebn & mask;
  return value ^ value >> 31n;
}

function draw(seed: bigint, parts: bigint[]): bigint {
  const increment = 0x9e3779b97f4a7c15n;
  let value = scramble(seed + increment);
  for (const part of parts) value = scramble((value ^ part) + increment);
  return value;
}

export function loadDataset(kitPath: string, dataPath = join(kitPath, 'dataset')): Dataset {
  const kit = JSON.parse(readFileSync(join(kitPath, 'kit.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(dataPath, 'manifest.json'), 'utf8'));
  const hash = createHash('sha256').update(`agent-fun/seed/v1\0${kit.bundle_sha256}\0dev\0${kit.dataset_sha256}`).digest();
  const hello: Hello = {
    type: 'hello', protocol: 'agent-fun/replay/v2', seed: hash.readBigUInt64BE().toString(),
    universe: { program: PUMP_PROGRAM_ID, quote: 'SOL', mayhem: 'excluded', exclude_cashback: true, sample: manifest.universe.sample },
    capital: { lamports: '10000000000' },
    caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
    latency_slots: 2,
    fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
  };
  const events: ChainEvent[][] = [];
  for (const file of manifest.files) {
    const contents = gunzipSync(readFileSync(join(dataPath, file.path))).toString('utf8');
    for (const line of contents.trimEnd().split('\n')) {
      const raw = JSON.parse(line);
      const selected = Object.fromEntries(Object.entries(raw).filter(([key]) => [
        'event', 'mint', 'slot', 'block_time', 'chain_seq', 'user', 'is_buy', 'quote_amount',
        'virtual_token_reserves', 'virtual_quote_reserves', 'real_token_reserves', 'real_quote_reserves',
        'fee_basis_points', 'creator_fee_basis_points',
      ].includes(key))) as unknown as ChainEvent;
      const previous = events[events.length - 1];
      if (previous !== undefined && previous[0].slot === selected.slot) previous.push(selected);
      else events.push([selected]);
    }
  }
  return { events, hello, end: manifest.window.end_slot };
}

function shifted(market: Market): Reserves {
  const raw = market.recorded;
  let numerator = 1n;
  let denominator = 1n;
  if (market.tokenImpact > raw.realTokens) {
    numerator = raw.realTokens;
    denominator = market.tokenImpact;
  }
  if (market.quoteImpact < 0n && raw.realQuote * denominator < -market.quoteImpact * numerator) {
    numerator = raw.realQuote;
    denominator = -market.quoteImpact;
  }
  const quote = market.quoteImpact * numerator / denominator;
  const tokens = market.tokenImpact * numerator / denominator;
  return { quote: raw.quote + quote, tokens: raw.tokens - tokens, realQuote: raw.realQuote + quote, realTokens: raw.realTokens - tokens };
}

function buyQuote(spend: bigint, reserve: Reserves, rates: bigint[]) {
  const preliminary = spend * 10000n / (10000n + rates[0] + rates[1]);
  let protocol = ceilFee(preliminary, rates[0]);
  let creator = ceilFee(preliminary, rates[1]);
  let quote = preliminary - (preliminary + protocol + creator > spend ? preliminary + protocol + creator - spend : 0n);
  let tokens = quote <= 1n ? 0n : (quote - 1n) * reserve.tokens / (reserve.quote + quote - 1n);
  if (tokens > reserve.realTokens) {
    tokens = reserve.realTokens;
    quote = tokens === 0n ? 0n : tokens * reserve.quote / (reserve.tokens - tokens) + 1n;
    protocol = ceilFee(quote, rates[0]);
    creator = ceilFee(quote, rates[1]);
  }
  return { quote, tokens, fees: protocol + creator, paid: quote + protocol + creator };
}

function sellQuote(tokens: bigint, reserve: Reserves, rates: bigint[], force = false) {
  let quote = tokens * reserve.quote / (reserve.tokens + tokens);
  if (force) quote = minimum(quote, reserve.realQuote);
  const fees = ceilFee(quote, rates[0]) + ceilFee(quote, rates[1]);
  return { quote, fees, paid: quote - fees };
}

export function replay(dataset: Dataset, params: Partial<Parameters> = {}) {
  const bot = createBot(params);
  const state = new BotState(dataset.hello);
  const markets = new Map<string, Market>();
  const positions = new Map<string, Owned>();
  const ledger = new Map<string, bigint>();
  const trips: { mint: string; opened: number; closed: number; bought: number; pnl: number }[] = [];
  const decisions: { mint: string; opened: number; age: number; reserve: number; price: number; size: number }[] = [];
  const births = new Map<string, number>();
  const waiting: Waiting[] = [];
  const spent = new Map<string, bigint>();
  const rejects: Record<string, number> = {};
  let undelivered: Fill[] = [];
  let cash = BigInt(dataset.hello.capital.lamports);
  const initial = cash;
  const tx = state.txFeeLamports();
  const failKey = draw(BigInt(dataset.hello.seed), [0x6661696c2d6b6579n]);
  let fills = 0;
  let failures = 0;
  let peak = Number(cash);
  let drawdown = 0;
  let forced = 0;
  const recordCash = (mint: string, delta: bigint) => {
    cash += delta;
    ledger.set(mint, (ledger.get(mint) ?? 0n) + delta);
    const position = positions.get(mint);
    if (position !== undefined) position.net += delta;
  };
  const ratesFor = (market: Market, landing: number | null) => {
    const event = market.last;
    return event?.event === 'TradeEvent' && (landing === null || event.slot === landing) && BigInt(event.fee_basis_points) > 0n
      ? [BigInt(event.fee_basis_points), BigInt(event.creator_fee_basis_points)] : [95n, 30n];
  };
  const finishTrip = (mint: string, slot: number) => {
    const position = positions.get(mint)!;
    trips.push({ mint, opened: position.opened, closed: slot, bought: Number(position.bought) / 1e9, pnl: Number(position.net) / 1e9 });
    positions.delete(mint);
  };
  const baseFill = (item: Waiting): Fill => ({
    client_id: item.order.client_id, mint: item.order.mint, side: item.order.side, status: 'filled', reason: null,
    decided_slot: item.decided, slot: item.due, quote_lamports: '0', token_amount: '0', fee_lamports: '0', tx_fee_lamports: '0', fee_fallback: false,
  });
  const resolveOrder = (item: Waiting) => {
    const fill = baseFill(item);
    const order = item.order;
    const market = markets.get(order.mint);
    const reject = (reason: Fill['reason']) => {
      rejects[reason!] = (rejects[reason!] ?? 0) + 1;
      undelivered.push({ ...fill, status: 'rejected', reason });
    };
    if (item.due > dataset.end) return reject('after_end');
    if (market === undefined) return reject('not_in_universe');
    if (market.complete) return reject('token_complete');
    const reserve = shifted(market);
    const rates = ratesFor(market, item.due);
    let position = positions.get(order.mint);
    let tokenAmount: bigint;
    let quote: bigint;
    let fee: bigint;
    let paid: bigint;
    if (order.side === 'buy') {
      const amount = BigInt(order.quote_lamports);
      if (position === undefined && positions.size >= 5) return reject('max_open_positions');
      const key = `${item.seq}:${order.mint}`;
      const sum = (spent.get(key) ?? 0n) + amount;
      if (sum * 10000n > item.snapshot.realQuote * 100n) return reject('max_order_size');
      spent.set(key, sum);
      const actual = buyQuote(amount, reserve, rates);
      const expected = buyQuote(amount, item.snapshot, rates);
      if (actual.tokens === 0n) return reject('zero_amount');
      if (actual.tokens * 10000n < expected.tokens * BigInt(10000 - order.max_slippage_bps)) return reject('max_slippage');
      if (cash < amount + tx) return reject('insufficient_cash');
      tokenAmount = actual.tokens;
      quote = actual.quote;
      fee = actual.fees;
      paid = actual.paid;
    } else {
      tokenAmount = BigInt(order.token_amount);
      if (position === undefined || tokenAmount > position.tokens) return reject('insufficient_tokens');
      const actual = sellQuote(tokenAmount, reserve, rates);
      const expected = sellQuote(tokenAmount, item.snapshot, rates);
      if (actual.quote > reserve.realQuote) return reject('max_order_size');
      if (actual.paid <= 0n) return reject('zero_amount');
      if (actual.paid * 10000n < expected.paid * BigInt(10000 - order.max_slippage_bps)) return reject('max_slippage');
      if (cash < tx) return reject('insufficient_cash');
      quote = actual.quote;
      fee = actual.fees;
      paid = actual.paid;
    }
    if (draw(failKey, [0x6661696c65642d74n, BigInt(item.seq), BigInt(item.index)]) % 10000n < 200n) {
      recordCash(order.mint, -tx);
      failures += 1;
      undelivered.push({ ...fill, status: 'failed', tx_fee_lamports: tx.toString() });
      return;
    }
    if (order.side === 'buy') {
      if (position === undefined) {
        position = { tokens: 0n, cost: 0n, bought: 0n, net: 0n, opened: item.due };
        positions.set(order.mint, position);
      }
      position.tokens += tokenAmount;
      position.cost += paid;
      position.bought += paid;
      recordCash(order.mint, -paid - tx);
      market.quoteImpact += quote;
      market.tokenImpact += tokenAmount;
    } else {
      position!.cost -= position!.cost * tokenAmount / position!.tokens;
      position!.tokens -= tokenAmount;
      recordCash(order.mint, paid - tx);
      market.quoteImpact -= quote;
      market.tokenImpact -= tokenAmount;
      if (position!.tokens === 0n) finishTrip(order.mint, item.due);
    }
    fills += 1;
    undelivered.push({ ...fill, quote_lamports: paid.toString(), token_amount: tokenAmount.toString(), fee_lamports: fee.toString(), tx_fee_lamports: tx.toString() });
  };
  const closeForced = (mint: string, slot: number, reason: string) => {
    const position = positions.get(mint)!;
    const market = markets.get(mint)!;
    const result = sellQuote(position.tokens, shifted(market), ratesFor(market, null), true);
    const abandon = result.paid < tx;
    if (!abandon) {
      recordCash(mint, result.paid - tx);
      market.quoteImpact -= result.quote;
      market.tokenImpact -= position.tokens;
    }
    undelivered.push({ client_id: `_${reason}_${forced++}`, mint, side: 'sell', status: 'filled', reason: null,
      slot, decided_slot: slot, quote_lamports: abandon ? '0' : result.paid.toString(), token_amount: position.tokens.toString(),
      fee_lamports: abandon ? '0' : result.fees.toString(), tx_fee_lamports: abandon ? '0' : tx.toString(), fee_fallback: false });
    finishTrip(mint, slot);
  };
  const account = (): Account => ({ cash_lamports: cash.toString(), positions: [...positions.keys()].sort().map(mint => {
    const position = positions.get(mint)!;
    return { mint, token_amount: position.tokens.toString(), cost_lamports: position.cost.toString() };
  }) });
  let seq = 0;
  for (const events of dataset.events) {
    const slot = events[0].slot;
    while (waiting.length && waiting[0].due < slot) resolveOrder(waiting.shift()!);
    const completed: string[] = [];
    for (const event of events) {
      if (event.event === 'CompleteEvent') {
        markets.get(event.mint)!.complete = true;
        completed.push(event.mint);
      } else {
        if (event.event === 'CreateEvent') births.set(event.mint, slot);
        let market = markets.get(event.mint);
        if (market === undefined) {
          market = { recorded: { quote: 0n, tokens: 0n, realQuote: 0n, realTokens: 0n }, quoteImpact: 0n, tokenImpact: 0n, slot, complete: false, last: null };
          markets.set(event.mint, market);
        }
        market.recorded = { quote: BigInt(event.virtual_quote_reserves), tokens: BigInt(event.virtual_token_reserves),
          realQuote: event.event === 'CreateEvent' ? 0n : BigInt(event.real_quote_reserves), realTokens: BigInt(event.real_token_reserves) };
        market.slot = slot;
        if (event.event === 'TradeEvent') market.last = event;
      }
    }
    for (const mint of completed) if (positions.has(mint)) closeForced(mint, slot, 'complete');
    while (waiting.length && waiting[0].due === slot) resolveOrder(waiting.shift()!);
    const wanted = new Set(positions.keys());
    for (const item of waiting) if (markets.has(item.order.mint)) wanted.add(item.order.mint);
    const marks = [...wanted].sort().map(mint => {
      const market = markets.get(mint)!;
      const reserve = shifted(market);
      return { mint, slot: market.slot, virtual_quote_reserves: reserve.quote.toString(), virtual_token_reserves: reserve.tokens.toString(),
        real_quote_reserves: reserve.realQuote.toString(), real_token_reserves: reserve.realTokens.toString() };
    });
    let equity = cash;
    for (const [mint, position] of positions) {
      const market = markets.get(mint)!;
      const net = sellQuote(position.tokens, shifted(market), ratesFor(market, null), true).paid - tx;
      if (net > 0n) equity += net;
    }
    peak = Math.max(peak, Number(equity));
    drawdown = Math.max(drawdown, (peak - Number(equity)) / peak);
    const batch: Batch = { type: 'batch', seq, slot, events, marks, fills: undelivered, account: account() };
    undelivered = [];
    state.applyBatch(batch);
    const orders = state.toOrders(bot.onBatch(state, batch));
    state.recordOrders(orders);
    for (const [index, order] of orders.entries()) {
      const snapshot = shifted(markets.get(order.mint)!);
      waiting.push({ order, seq, index, decided: slot, due: slot + 2, snapshot });
      if (order.side === 'buy' && !positions.has(order.mint)) decisions.push({ mint: order.mint, opened: slot + 2,
        age: slot - births.get(order.mint)!, reserve: Number(snapshot.realQuote) / 1e9,
        price: Number(snapshot.quote) / Number(snapshot.tokens), size: Number(order.quote_lamports) / 1e9 });
    }
    seq += 1;
  }
  for (const item of waiting) resolveOrder(item);
  for (const mint of [...positions.keys()].sort()) closeForced(mint, dataset.end, 'flatten');
  const perCoin = [...ledger].map(([mint, pnl]) => ({ mint, pnl: Number(pnl) / 1e9 })).sort((left, right) => right.pnl - left.pnl);
  const gains = perCoin.reduce((sum, coin) => sum + Math.max(0, coin.pnl), 0);
  const best = perCoin.slice(0, 3).reduce((sum, coin) => sum + Math.max(0, coin.pnl), 0);
  return { netSol: Number(cash - initial) / 1e9, fills, coins: ledger.size,
    qualifying: new Set(trips.filter(trip => trip.bought >= 0.01).map(trip => trip.mint)).size,
    drawdown, failures, rejects, topThreeShare: gains ? best / gains : null, withoutTopThree: Number(cash - initial) / 1e9 - best, trips, perCoin, decisions };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kitPath, variants = '[{}]'] = process.argv.slice(2);
  if (!kitPath) throw new Error('Usage: node tools/replay.ts KIT_PATH \'[{"window":72}]\' [--trips]');
  const dataset = loadDataset(kitPath);
  for (const changes of JSON.parse(variants)) {
    const result = replay(dataset, changes);
    const { trips, perCoin, decisions, ...summary } = result;
    console.log(JSON.stringify({ changes, ...summary, ...(process.argv.includes('--trips') ? { trips, perCoin } : {}) }));
  }
}
