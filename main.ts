import { pathToFileURL } from 'node:url';
import { runBot, type Bot, type BotState, type Batch, type OrderInput, type Mark } from './vendor/makefun-bot.ts';

export interface Parameters {
  window: number;
  minAge: number;
  minReserve: number;
  maxReserve: number;
  buyers: number;
  netFlow: number;
  acceleration: number;
  minRise: number;
  maxRise: number;
  nearHigh: number;
  lifetimeNearHigh: number;
  minBuySlots: number;
  buyFraction: number;
  walletClip: number;
  maxWalletShare: number;
  confirmSlots: number;
  confirmRise: number;
  freshBuyers: number;
  initialSol: number;
  addSol: number;
  positionSol: number;
  addStep: number;
  stop: number;
  takeProfit: number;
  takeFraction: number;
  trail: number;
  trailArm: number;
  maxHold: number;
  stale: number;
  buySlip: number;
  probeSol: number;
  coverage: number;
  coverageSeconds: number;
}

export const DEFAULTS: Parameters = {
  window: 150,
  minAge: 2000,
  minReserve: 3,
  maxReserve: 70,
  buyers: 5,
  netFlow: 1.2,
  acceleration: 1,
  minRise: 0.03,
  maxRise: 1,
  nearHigh: 0.985,
  lifetimeNearHigh: 0.90,
  minBuySlots: 3,
  buyFraction: 0.70,
  walletClip: 1,
  maxWalletShare: 0.75,
  confirmSlots: 3,
  confirmRise: 0.006,
  freshBuyers: 1,
  initialSol: 0.16,
  addSol: 0,
  positionSol: 0.16,
  addStep: 0.025,
  stop: 0.12,
  takeProfit: 0.20,
  takeFraction: 1,
  trail: 0.18,
  trailArm: 0.08,
  maxHold: 800,
  stale: 240,
  buySlip: 900,
  probeSol: 0.012,
  coverage: 26,
  coverageSeconds: 5400,
};

interface Print {
  slot: number;
  price: number;
  quote: number;
  buy: boolean;
  user: string;
}

interface Watch {
  born: number;
  tape: Print[];
  armed: number;
  armPrice: number;
  armBuyers: Set<string>;
  cooldown: number;
  attempts: number;
  protocolFee: bigint;
  creatorFee: bigint;
  peakPrice: number;
}

interface Trade {
  probe: boolean;
  opened: number;
  lastAdd: number;
  lastPrice: number;
  peakUnit: number;
  trimmed: boolean;
  invested: bigint;
}

interface Pressure {
  price: number;
  net: number;
  recentNet: number;
  buyers: Set<string>;
  score: number;
  ready: boolean;
}

const SOL = 1_000_000_000;
const lamports = (amount: number): bigint => BigInt(Math.floor(amount * SOL));

function measure(watch: Watch, slot: number, params: Parameters): Pressure {
  while (watch.tape.length > 1 && watch.tape[1].slot < slot - params.window) watch.tape.shift();
  const tape = watch.tape;
  const latest = tape[tape.length - 1];
  if (latest === undefined) return { price: 0, net: 0, recentNet: 0, buyers: new Set(), score: 0, ready: false };
  const wallets = new Map<string, number>();
  const buySlots = new Set<number>();
  let net = 0;
  let recentNet = 0;
  let buyQuote = 0;
  let totalQuote = 0;
  let high = 0;
  for (const print of tape) {
    if (print.slot < slot - params.window) continue;
    const signed = print.buy ? print.quote : -print.quote;
    totalQuote += print.quote;
    net += signed;
    if (print.slot >= slot - params.window / 3) recentNet += signed;
    if (print.buy) {
      buySlots.add(print.slot);
      buyQuote += print.quote;
      wallets.set(print.user, (wallets.get(print.user) ?? 0) + print.quote);
    }
    high = Math.max(high, print.price);
  }
  let largest = 0;
  let distributed = 0;
  for (const quote of wallets.values()) {
    largest = Math.max(largest, quote);
    distributed += Math.min(quote, params.walletClip);
  }
  const rise = latest.price / tape[0].price - 1;
  const ready = slot - watch.born >= params.minAge && latest.slot === slot && latest.buy &&
    wallets.size >= params.buyers && net >= params.netFlow &&
    recentNet > Math.max(params.netFlow / 4, (net - recentNet) * params.acceleration) &&
    rise >= params.minRise && rise <= params.maxRise && latest.price >= high * params.nearHigh &&
    latest.price >= watch.peakPrice * params.lifetimeNearHigh && buySlots.size >= params.minBuySlots &&
    buyQuote >= totalQuote * params.buyFraction &&
    largest <= buyQuote * params.maxWalletShare && distributed >= params.netFlow;
  return {
    price: latest.price,
    net,
    recentNet,
    buyers: new Set(wallets.keys()),
    score: distributed + wallets.size * 0.2 + recentNet * 0.15,
    ready,
  };
}

function closeValue(state: BotState, mint: string, mark: Mark | undefined, watch: Watch): bigint {
  const holding = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (holding === undefined || curve === undefined) return 0n;
  const useMark = mark !== undefined && mark.slot >= curve.reserves_slot;
  const quote = useMark ? BigInt(mark.virtual_quote_reserves) : curve.virtual_quote_reserves;
  const tokens = useMark ? BigInt(mark.virtual_token_reserves) : curve.virtual_token_reserves;
  const real = useMark ? BigInt(mark.real_quote_reserves) : curve.real_quote_reserves;
  let gross = holding.token_amount * quote / (tokens + holding.token_amount);
  if (gross > real) gross = real;
  const fees = (gross * watch.protocolFee + 9999n) / 10000n + (gross * watch.creatorFee + 9999n) / 10000n;
  const value = gross - fees - state.txFeeLamports();
  return value > 0n ? value : 0n;
}

export function createBot(overrides: Partial<Parameters> = {}): Bot {
  const params = { ...DEFAULTS, ...overrides };
  const watches = new Map<string, Watch>();
  const trades = new Map<string, Trade>();
  const marks = new Map<string, Mark>();
  const covered = new Set<string>();
  const intents = new Map<string, 'buy' | 'trim' | 'exit'>();
  let firstTime: number | null = null;
  let lastTime = 0;
  let peakEquity = 10;
  let paused = false;

  return {
    onBatch(state: BotState, batch: Batch) {
      const touched = new Set<string>();
      for (const event of batch.events) {
        if (event.block_time !== null) {
          if (firstTime === null) firstTime = event.block_time;
          lastTime = Math.max(lastTime, event.block_time);
        }
        let watch = watches.get(event.mint);
        if (watch === undefined) {
          watch = {
            born: event.slot, tape: [], armed: -1, armPrice: 0, armBuyers: new Set(), cooldown: -1,
            attempts: 0, protocolFee: BigInt(state.hello.fees.protocol_bps_fallback),
            creatorFee: BigInt(state.hello.fees.creator_bps_fallback),
            peakPrice: 0,
          };
          watches.set(event.mint, watch);
        }
        if (event.event === 'TradeEvent') {
          const tokens = Number(event.virtual_token_reserves);
          watch.peakPrice = Math.max(watch.peakPrice, Number(event.virtual_quote_reserves) / tokens);
          watch.tape.push({
            slot: event.slot, price: Number(event.virtual_quote_reserves) / tokens,
            quote: Number(event.quote_amount) / SOL, buy: event.is_buy, user: event.user,
          });
          if (BigInt(event.fee_basis_points) > 0n) {
            watch.protocolFee = BigInt(event.fee_basis_points);
            watch.creatorFee = BigInt(event.creator_fee_basis_points);
          }
          touched.add(event.mint);
        }
      }
      for (const mark of batch.marks) marks.set(mark.mint, mark);
      for (const fill of batch.fills) {
        const intent = intents.get(fill.client_id);
        intents.delete(fill.client_id);
        const trade = trades.get(fill.mint);
        if (fill.status !== 'filled' || trade === undefined) continue;
        if (fill.side === 'buy') trade.invested += BigInt(fill.quote_lamports);
        if (intent === 'trim') trade.trimmed = true;
        if (fill.side === 'sell' && !state.positions.has(fill.mint) && trade.invested >= 10_000_000n) covered.add(fill.mint);
      }
      const pending = new Set<string>();
      for (const item of state.pending.values()) pending.add(item.order.mint);
      for (const [mint] of trades) {
        if (state.positions.has(mint) || pending.has(mint)) continue;
        trades.delete(mint);
        const watch = watches.get(mint);
        if (watch !== undefined) {
          watch.cooldown = state.slot + 600;
          watch.armed = -1;
        }
      }
      const signals = new Map<string, Pressure>();
      for (const mint of touched) signals.set(mint, measure(watches.get(mint)!, state.slot, params));
      let equity = Number(state.cash) / SOL;
      for (const [mint] of state.positions) equity += Number(closeValue(state, mint, marks.get(mint), watches.get(mint)!)) / SOL;
      peakEquity = Math.max(peakEquity, equity);
      if (equity < peakEquity * 0.85) paused = true;
      const orders: OrderInput[] = [];
      let free = state.freeCashLamports();
      let room = state.hello.caps.max_open_positions - state.committedPositionCount();
      const tx = state.txFeeLamports();
      const sendSell = (mint: string, fraction: number, action: 'trim' | 'exit') => {
        const holding = state.positions.get(mint)!;
        const amount = fraction === 1 ? holding.token_amount : holding.token_amount * BigInt(Math.floor(fraction * 10000)) / 10000n;
        if (amount <= 0n || free < tx || orders.length >= state.hello.caps.max_orders_per_batch) return;
        const client_id = state.clientId();
        intents.set(client_id, action);
        orders.push({ side: 'sell', client_id, mint, token_amount: amount, max_slippage_bps: 10000 });
        pending.add(mint);
        free -= tx;
      };
      const sendBuy = (mint: string, desired: number, probe: boolean, price: number) => {
        let amount = lamports(desired);
        const cap = state.maxBuyLamports(mint) * 92n / 100n;
        if (amount > cap) amount = cap;
        if (amount < lamports(probe ? params.probeSol : 0.012) || free < amount + 2n * tx ||
          orders.length >= state.hello.caps.max_orders_per_batch) return false;
        const client_id = state.clientId();
        intents.set(client_id, 'buy');
        orders.push({ side: 'buy', client_id, mint, quote_lamports: amount, max_slippage_bps: params.buySlip });
        pending.add(mint);
        free -= amount + tx;
        const trade = trades.get(mint);
        if (trade === undefined) {
          trades.set(mint, { probe, opened: state.slot, lastAdd: state.slot, lastPrice: price, peakUnit: 0, trimmed: false, invested: 0n });
          room -= 1;
          if (!probe) watches.get(mint)!.attempts += 1;
        } else {
          trade.lastAdd = state.slot;
          trade.lastPrice = price;
        }
        return true;
      };

      for (const [mint, holding] of state.positions) {
        if (pending.has(mint)) continue;
        const trade = trades.get(mint);
        const watch = watches.get(mint);
        if (trade === undefined || watch === undefined) continue;
        if (trade.probe) {
          sendSell(mint, 1, 'exit');
          continue;
        }
        const value = closeValue(state, mint, marks.get(mint), watch);
        const ratio = Number(value) / Number(holding.cost_lamports);
        const unit = Number(value) / Number(holding.token_amount);
        trade.peakUnit = Math.max(trade.peakUnit, unit);
        const costUnit = Number(holding.cost_lamports) / Number(holding.token_amount);
        const trailHit = trade.peakUnit >= costUnit * (1 + params.trailArm) && unit < trade.peakUnit * (1 - params.trail);
        const last = watch.tape[watch.tape.length - 1];
        if (paused || ratio <= 1 - params.stop || (trade.trimmed && ratio < 1.015) || trailHit ||
          state.slot - trade.opened >= params.maxHold || (last !== undefined && state.slot - last.slot > params.stale)) {
          sendSell(mint, 1, 'exit');
        } else if (!trade.trimmed && ratio >= 1 + params.takeProfit && params.takeFraction > 0) {
          sendSell(mint, params.takeFraction, 'trim');
        } else {
          const signal = signals.get(mint);
          const remaining = params.positionSol - Number(trade.invested) / SOL;
          if (!paused && !trade.trimmed && signal?.ready && ratio > 1.025 && signal.price >= trade.lastPrice * (1 + params.addStep) &&
            state.slot - trade.lastAdd >= 8 && remaining >= 0.012) {
            sendBuy(mint, Math.min(params.addSol, remaining), false, signal.price);
          }
        }
      }

      const candidates: { mint: string; signal: Pressure }[] = [];
      for (const [mint, signal] of signals) {
        const watch = watches.get(mint)!;
        const curve = state.curves.get(mint)!;
        const reserve = Number(curve.real_quote_reserves) / SOL;
        if (curve.complete || reserve < params.minReserve || reserve > params.maxReserve || watch.attempts >= 2 ||
          watch.cooldown > state.slot || trades.has(mint) || pending.has(mint)) continue;
        if (!signal.ready) {
          if (watch.armed >= 0 && state.slot - watch.armed > params.window) watch.armed = -1;
          continue;
        }
        if (watch.armed < 0 || state.slot - watch.armed > params.window) {
          watch.armed = state.slot;
          watch.armPrice = signal.price;
          watch.armBuyers = signal.buyers;
        }
        let newBuyers = 0;
        for (const buyer of signal.buyers) if (!watch.armBuyers.has(buyer)) newBuyers += 1;
        if (state.slot - watch.armed >= params.confirmSlots && signal.price >= watch.armPrice * (1 + params.confirmRise) &&
          newBuyers >= params.freshBuyers) candidates.push({ mint, signal });
      }
      candidates.sort((left, right) => right.signal.score - left.signal.score);
      let mainCount = 0;
      for (const trade of trades.values()) if (!trade.probe) mainCount += 1;
      if (!paused) for (const candidate of candidates) {
        if (room <= 0 || mainCount >= 4) break;
        if (sendBuy(candidate.mint, params.initialSol, false, candidate.signal.price)) mainCount += 1;
      }

      const projected = new Set(covered);
      let probeCount = 0;
      for (const [mint, trade] of trades) {
        projected.add(mint);
        if (trade.probe) probeCount += 1;
      }
      const target = Math.ceil(params.coverage * Math.min(1, (lastTime - (firstTime ?? lastTime)) / params.coverageSeconds));
      if (room > 0 && probeCount === 0 && projected.size < target) {
        for (const mint of touched) {
          const watch = watches.get(mint)!;
          const curve = state.curves.get(mint)!;
          const signal = signals.get(mint)!;
          const last = watch.tape[watch.tape.length - 1];
          if (projected.has(mint) || pending.has(mint) || curve.complete || watch.cooldown > state.slot ||
            state.slot - watch.born < 80 || watch.tape.length < 6 || !last.buy ||
            curve.real_quote_reserves < lamports(3)) continue;
          if (sendBuy(mint, params.probeSol, true, signal.price)) break;
        }
      }
      return orders;
    },
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await runBot(createBot());
