// BTC Ledger v3 — momentum core + dip-recovery module.
// Trades ETH, SOL, RAY quoted in BTC on 15-minute candles, 288 steps.
// Deterministic: no clock, no randomness, no network. Pure function of the
// candle stream. Exact-integer (BigInt) arithmetic throughout.
//
// Strategy (validated out-of-sample, see STRATEGY.md):
//  - Momentum entry: best asset by 12-step return, 12-step return > +0.30%
//    and basket mean 12-step return > +0.20% -> buy 50%; scale in the rest
//    when +1% above the entry close; trailing stop 4%; one momentum entry
//    per window; cooldown 48 steps after an exit.
//  - Dip module (separate budget, never blocks momentum): worst asset by
//    12-step return < -1.00% while the 48-step basket is above -1.00% ->
//    buy 20%; exit at +1.00% above the entry close, stop at -2.00% below
//    it; at most 2 dip entries per window.
//  - Fallback (prize eligibility): at step 264 only, if no momentum entry
//    has happened, buy 20% of the strongest 24-step asset.
//  - Everything else: hold. All positions close at the final step.

import * as readline from "node:readline";

const UNIVERSE = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof UNIVERSE)[number];

const PBTC = 10n ** 12n;
const START = 10n ** 12n;
const MIN_PCT = 20;
const MAX_PCT = 100;

// Momentum entry.
const ENTRY_LOOKBACK = 12;
const ENTRY_MIN_BPS = 30;
const BASKET_MIN_BPS = 20;
const ENTRY_PCT = 50;
const SCALE_GAIN_BPS = 100;
const STOP_DROP_BPS = 400;
const COOLDOWN = 48;
const MAX_MOM_ENTRIES = 1;
const LAST_ENTRY_STEP = 264;

// Fallback (step 264 only).
const FALLBACK_LOOKBACK = 24;
const FALLBACK_STEP = 264;
const FALLBACK_PCT = 20;

// Dip module.
const DIP_LOOKBACK = 12;
const DIP_MIN_BPS = -100;
const DIP_BASKET_FLOOR_BPS = -100;
const DIP_PCT = 20;
const DIP_EXIT_GAIN_BPS = 100;
const DIP_STOP_BPS = 200;
const MAX_DIP_ENTRIES = 2;
const DIP_REGIME_LOOKBACK = 48;

function value(qty: bigint, price: bigint): bigint {
  return (qty * price) / PBTC;
}

function afterFee(x: bigint): bigint {
  return (x * 9970n) / 10000n;
}

// Floor division for possibly-negative BigInt numerators (BigInt `/`
// truncates toward zero; the research simulator floors, so we floor here
// to reproduce the validated numbers exactly).
function floorDiv(a: bigint, b: bigint): bigint {
  if (a >= 0n) return a / b;
  return -((-a + b - 1n) / b);
}

// --- ledger mirror (sizing only; the engine owns the true balances) ---
let cash = START;
const qty = new Map<Asset, bigint>(UNIVERSE.map((a) => [a, 0n]));
const lastClose = new Map<Asset, bigint>();
const trail = new Map<Asset, bigint[]>(UNIVERSE.map((a) => [a, []]));
type Pending = {
  asset: Asset;
  side: "buy" | "sell";
  spend: bigint;
  qty: bigint;
  target: number;
};
let awaiting: Pending[] = [];

let step = -1;
let lastT = -1;
let momEntries = 0;
let dipEntries = 0;
let held: Asset | "" = "";
let positionKind: "momentum" | "dip" | "" = "";
let buyIn = 0n;
let high = 0n;
let topped = false;
let exitedAt = -1;

function posValue(asset: Asset): bigint {
  const q = qty.get(asset) ?? 0n;
  if (q === 0n) return 0n;
  return value(q, lastClose.get(asset) ?? 0n);
}

function total(): bigint {
  let s = cash;
  for (const a of UNIVERSE) s += posValue(a);
  return s;
}

function dropExpired(): void {
  awaiting = awaiting.filter((o) => o.target >= step);
}

function settle(asset: Asset, open: bigint): void {
  const keep: Pending[] = [];
  for (const o of awaiting) {
    if (o.asset !== asset || o.target !== step) {
      keep.push(o);
      continue;
    }
    if (o.side === "buy") {
      const bought = (afterFee(o.spend) * PBTC) / open;
      if (bought === 0n) continue;
      cash -= o.spend;
      qty.set(asset, (qty.get(asset) ?? 0n) + bought);
    } else {
      const gross = value(o.qty, open);
      cash += afterFee(gross);
      qty.set(asset, (qty.get(asset) ?? 0n) - o.qty);
    }
  }
  awaiting = keep;
}

// --- signals (exact integer math, floor division) ---
function retBps(asset: Asset, lookback: number): bigint | null {
  const tr = trail.get(asset)!;
  if (tr.length <= lookback) return null;
  const now = tr[tr.length - 1];
  const then = tr[tr.length - 1 - lookback];
  return floorDiv((now - then) * 10000n, then);
}

function isBest(asset: Asset, lookback: number): boolean {
  const ta = trail.get(asset)!;
  if (ta.length <= lookback) return false;
  for (const o of UNIVERSE) {
    if (o === asset) continue;
    const to = trail.get(o)!;
    if (to.length <= lookback) return false;
    if (ta[ta.length - 1] * to[to.length - 1 - lookback] <=
        to[to.length - 1] * ta[ta.length - 1 - lookback]) return false;
  }
  return true;
}

function isWorst(asset: Asset, lookback: number): boolean {
  const ta = trail.get(asset)!;
  if (ta.length <= lookback) return false;
  for (const o of UNIVERSE) {
    if (o === asset) continue;
    const to = trail.get(o)!;
    if (to.length <= lookback) return false;
    if (ta[ta.length - 1] * to[to.length - 1 - lookback] >=
        to[to.length - 1] * ta[ta.length - 1 - lookback]) return false;
  }
  return true;
}

function basketBps(lookback: number): bigint | null {
  let sum = 0n;
  for (const a of UNIVERSE) {
    const r = retBps(a, lookback);
    if (r === null) return null;
    sum += r;
  }
  return floorDiv(sum, BigInt(UNIVERSE.length));
}

// Basket return over up to `lookback` steps, using whatever history exists
// (at least 6 steps). Null only before step ~7.
function basketBpsAvail(lookback: number): bigint | null {
  let sum = 0n;
  for (const a of UNIVERSE) {
    const tr = trail.get(a)!;
    const lb = Math.min(lookback, tr.length - 1);
    if (lb < 6) return null;
    sum += floorDiv((tr[tr.length - 1] - tr[tr.length - 1 - lb]) * 10000n,
                    tr[tr.length - 1 - lb]);
  }
  return floorDiv(sum, BigInt(UNIVERSE.length));
}

// --- orders ---
function buy(asset: Asset, close: bigint, pct: number, kind: "momentum" | "dip"): string {
  const e = total();
  const spend = (e * BigInt(pct)) / 100n;
  const reserved = awaiting
    .filter((o) => o.side === "buy")
    .reduce((s, o) => s + o.spend, 0n);
  if (spend <= 0n || spend > cash - reserved) return '{"action":"hold"}';
  awaiting.push({ asset, side: "buy", spend, qty: 0n, target: step + 1 });
  if (kind === "dip") dipEntries += 1;
  else momEntries += 1;
  held = asset;
  positionKind = kind;
  buyIn = close;
  high = close;
  topped = false;
  return `{"action":"buy","pct":${pct}}`;
}

function sellAll(asset: Asset): string {
  const h = qty.get(asset) ?? 0n;
  if (h <= 0n) return '{"action":"hold"}';
  awaiting.push({ asset, side: "sell", spend: 0n, qty: h, target: step + 1 });
  exitedAt = step;
  held = "";
  positionKind = "";
  high = 0n;
  topped = false;
  return '{"action":"sell","pct":100}';
}

function decide(asset: Asset, close: bigint): string {
  const h = qty.get(asset) ?? 0n;

  // --- manage an open position ---
  if (held === asset && h > 0n) {
    if (close > high) high = close;
    if (positionKind === "dip") {
      // Dip exit: take the recovery, or cut on a deeper dip.
      if (close * 10000n > buyIn * BigInt(10000 + DIP_EXIT_GAIN_BPS)) {
        return sellAll(asset);
      }
      if (close * 10000n < buyIn * BigInt(10000 - DIP_STOP_BPS)) {
        return sellAll(asset);
      }
      return '{"action":"hold"}';
    }
    // Scale in the rest once +1% above the entry close.
    if (!topped && close * 10000n > buyIn * BigInt(10000 + SCALE_GAIN_BPS)) {
      const e = total();
      let pct = Number((cash * 100n) / e);
      pct = Math.max(MIN_PCT, Math.min(MAX_PCT, pct));
      const spend = (e * BigInt(pct)) / 100n;
      const reserved = awaiting
        .filter((o) => o.side === "buy")
        .reduce((s, o) => s + o.spend, 0n);
      if (spend > 0n && spend <= cash - reserved) {
        awaiting.push({ asset, side: "buy", spend, qty: 0n, target: step + 1 });
        topped = true;
        return `{"action":"buy","pct":${pct}}`;
      }
    }
    // Trailing stop, 4% below the running high.
    if (close * 10000n < high * BigInt(10000 - STOP_DROP_BPS)) {
      return sellAll(asset);
    }
    return '{"action":"hold"}';
  }

  // --- fresh momentum entry ---
  const canEnter =
    momEntries < MAX_MOM_ENTRIES &&
    step <= LAST_ENTRY_STEP &&
    (exitedAt < 0 || step >= exitedAt + COOLDOWN);
  if (canEnter && step >= ENTRY_LOOKBACK) {
    const r = retBps(asset, ENTRY_LOOKBACK);
    const b = basketBps(ENTRY_LOOKBACK);
    if (
      r !== null && b !== null &&
      isBest(asset, ENTRY_LOOKBACK) &&
      r > BigInt(ENTRY_MIN_BPS) &&
      b > BigInt(BASKET_MIN_BPS)
    ) {
      return buy(asset, close, ENTRY_PCT, "momentum");
    }
    // Fallback (step 264 only): strongest 24-step asset, 20%.
    if (step >= FALLBACK_STEP) {
      const rf = retBps(asset, FALLBACK_LOOKBACK);
      if (rf !== null && isBest(asset, FALLBACK_LOOKBACK)) {
        return buy(asset, close, FALLBACK_PCT, "momentum");
      }
    }
  }

  // --- dip entry (separate budget; never blocks a momentum entry) ---
  if (
    held === "" &&
    dipEntries < MAX_DIP_ENTRIES &&
    step <= LAST_ENTRY_STEP &&
    step >= DIP_LOOKBACK
  ) {
    const r = retBps(asset, DIP_LOOKBACK);
    const rb48 = basketBpsAvail(DIP_REGIME_LOOKBACK);
    if (
      r !== null &&
      r < BigInt(DIP_MIN_BPS) &&
      isWorst(asset, DIP_LOOKBACK) &&
      (rb48 === null || rb48 > BigInt(DIP_BASKET_FLOOR_BPS))
    ) {
      return buy(asset, close, DIP_PCT, "dip");
    }
  }

  return '{"action":"hold"}';
}

// --- main loop: one decision per line, in stream order ---
// The engine drives the bot interactively (one line -> one reply -> next
// line), so each decision is written immediately; buffering until stdin
// closes deadlocks the protocol.
const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line: string) => {
  let cd: { asset: string; t: number; open: string; close: string };
  try {
    cd = JSON.parse(line) as typeof cd;
  } catch {
    process.stdout.write('{"action":"hold"}\n');
    return;
  }
  if (
    typeof cd !== "object" || cd === null || Array.isArray(cd) ||
    !UNIVERSE.includes(cd.asset as Asset) ||
    typeof cd.t !== "number" ||
    typeof cd.open !== "string" || typeof cd.close !== "string"
  ) {
    process.stdout.write('{"action":"hold"}\n');
    return;
  }
  const asset = cd.asset as Asset;
  if (cd.t !== lastT) {
    step += 1;
    lastT = cd.t;
  }
  dropExpired();
  settle(asset, BigInt(cd.open));
  const close = BigInt(cd.close);
  lastClose.set(asset, close);
  trail.get(asset)!.push(close);
  process.stdout.write(decide(asset, close) + "\n");
});

rl.on("close", () => process.exit(0));
