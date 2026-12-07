# BTC Ledger v3 — Strategy

## The competition (verified from the official kit)

- **Bounty:** `u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`,
  $50 total (1st $30, 2nd $14, 3rd $6), Top 3. Deadline 2026-12-11T12:00:00Z.
- **True asset universe: ETH, SOL, RAY quoted in BTC.** The title says 14 and
  the brief says 15, but make.fun records only 4 series including BTC, so
  only 3 tradeable assets exist. (No other asset ever appears in a candle.)
- **Mechanics:** start 1 BTC = 10^12 pBTC. 15-minute candles, 288 steps per
  72 h window. Per step the bot sees one line per asset in ETH, SOL, RAY
  order and must answer one decision per line: `hold`, `buy N%` or `sell N%`
  (N = 20–100, percent of total equity). Decisions at step *k* fill at step
  *k+1*’s **open**, with a 0.3% fee (keep 9970/10000) each way. All positions
  auto-sell at the final close with fee. Minimum 1 filled trade for prize
  eligibility.
- **Score:** `score = floor(final_BTC × keep)` where `keep` is the minimum
  over the equity curve of `equity / running_peak` (exact fraction, first
  occurrence on ties). Equivalently `final_BTC × (1 − worst_drawdown)`.
  The equity curve starts at 1 BTC, is marked at every step’s closes, and
  ends with the post-close final BTC. Ties: higher final BTC → earlier
  receipt → lower entry id.
- **Windows:** practice Dec 1–4 (288 steps, in the kit); final replay
  Dec 11 12:15Z – Dec 14 12:00Z (288 steps), results due 5 Jan 2027.
  **The prize is decided on the final replay, not on practice.** House bots
  may hold paid places (prize refunds, no move-up).
- **Precision:** BTC-quoted prices are `floor(usd × 10^12 / btc_usd)` per
  candle (open uses BTC open, close uses BTC close). All ledger math is
  exact integer (BigInt); every division floors. This entry mirrors the
  harness ledger exactly, including the pending-order rules (an order that
  cannot fill at the next step — no candle, zero qty, insufficient BTC —
  is rejected and dropped) and the decision-time state (a line’s decision
  sees that asset’s close already updated, the other assets’ closes from
  the previous step).

## The entry (main.ts, single file)

Deterministic, pure function of the candle stream. No clock, no randomness,
no network, no `rmSync`, no `eval`/`Function`/dynamic base64. Exact-integer
`BigInt` arithmetic; return computations use floor division so the entry
reproduces the research simulator bit-for-bit.

### Momentum core (carried over from v2, unchanged)

- Entry: at step ≥ 12, the asset with the best 12-step return, if that
  return is > +0.30% **and** the basket mean 12-step return is > +0.20%
  → buy 50% of total equity.
- Scale-in: once the position is +1.00% above the entry close, buy the
  remaining cash (clamped to 20–100% of equity).
- Trailing stop: sell all when the close falls 4.00% below the running high.
- One momentum entry per window; 48-step cooldown after an exit; no entries
  after step 264.

### Dip module (new in v3, separate budget)

- Entry: at step 12–264, no position open, fewer than 2 dip entries so far,
  the asset with the **worst** 12-step return, if that return is < −1.00%
  **and** the 48-step basket return (using whatever history exists, min 6
  steps) is > −1.00% (i.e. a dip, not a crash) → buy 20%.
- Exit: sell all when the close rises +1.00% above the entry close
  (take the recovery), or falls −2.00% below it (cut a deeper dip).
- The dip budget is separate from the momentum budget: a dip trade never
  consumes or blocks the momentum entry, and vice versa.

### Fallback (prize eligibility only)

- At step 264 only, if no momentum entry has happened yet, buy 20% of the
  strongest 24-step asset. Moved from step 216 (v2) to step 264 to cut
  downtrend exposure — the fallback exists only to guarantee ≥ 1 filled
  trade, and a late, small trade is the cheapest way to buy eligibility.

## Why this shape

The practice window is two regimes: a flat first half (ETH +0.06%) and a
strong second-half rally (ETH +9.40%). v2’s momentum core captures the rally
but loses on downtrends and reversed windows (it enters falling markets on
weak 12-step bounces). The grid search over the momentum family (stops,
profit-protection, regime filters, re-entry, entry size) found **no variant
that dominates v2** — tighter stops protect the tail but stop out in the flat
half and miss the rally; regime filters block the early entry the rally score
depends on. The dip module is a genuinely different return source
(mean-reversion on the worst asset in a non-crashing basket) that is
additive precisely because it has its own budget: it lifts the rally score
(it bought RAY at a gap-down open on the practice window and rode the
recovery), lifts the reversed window by 6.5 points, and never blocks the
momentum entry.

## Validation (exact-integer Python simulator, parity-verified)

The simulator was validated to reproduce official `grade-local` on v2 to the
pBTC (score 1055107337543, final 1074437693722, DD 17991 ppm, 2 trades) and
the TypeScript entry reproduces the simulator’s decisions 864/864 on the
practice window. Every number below comes from that simulator; the official
`grade-local` run on this repo is the final check.

| Window | v3 | v2 |
| --- | --- | --- |
| Practice (dev) | **1.0625** (final 1.0816, DD 1.77%, 3 trades) | 1.0551 (1.0744, 1.80%, 2) |
| Half 1 (flat) | 0.9850 | 0.9869 |
| Half 2 (rally) | **1.0416** | 1.0352 |
| Time-reversed | **0.9835** | 0.9183 |
| Sign-negated | 0.9327 | 0.9327 |
| Flat | 1.0000 (0 trades) | 1.0000 (0 trades) |
| Steady −0.10%/step | **0.9886** | 0.9817 |
| Steady +0.10%/step | 1.2944 | 1.2944 |
| Halves swapped | **0.9121** | 0.8809 |
| Rally-then-crash | 0.9225 | **0.9340** |
| Fresh 48-window block-bootstrap (seeds 123+999, never tuned on) | mean 0.9981, p10 0.9377, min 0.9224 | mean 1.0017, p10 0.9446, min 0.9202 |

Selection objective (pre-registered before the final choice): a
rally-heavy realistic expected score over practice + halves + steady
trends + fresh bootstrap + fresh regime windows. v3 scores 1.0073 vs v2’s
1.0029; its worst case across all tested windows is 0.9121 vs v2’s 0.8809.

## What was tried and rejected (with evidence)

- **Tighter stops (2%) + profit-protection (1.5% stop once +2%):** best
  worst-case (0.972) but practice falls to 0.978–0.985 — the flat half stops
  the position out before the rally, and with one entry per window there is
  no second chance.
- **Regime filter (48-step basket ≥ 0/+1%):** blocks v2’s early step-19
  entry; practice collapses to 0.936 with one entry, recovers only to ~1.047
  with re-entry.
- **Re-entry (2–3 momentum entries):** recovers practice to ~1.047 and lifts
  the bootstrap mean above 1.008, but the adversarial worst case drops to
  0.88 — re-entries compound losses in reversed windows.
- **Late-rider (enter only on a confirmed strong regime, 70–100% size):**
  never reached the top of any ranking; waiting for confirmation costs more
  rally than it saves in chop.
- **Second-half mean-reversion with a volatility gate (independent second
  model’s proposal):** realistic score 1.0382 vs v2’s 1.0380, worse bootstrap
  — rejected on evidence. Its critique was still used: the final selection
  weights the lower tail, not just the rally mean.
- **DP/beam schedule optimized on practice:** not submitted — a fixed
  schedule tuned to Dec 1–4’s exact shape cannot generalize to Dec 11–14;
  the parameterized policy above is the robust form of the same idea.

## Remaining weaknesses (honest)

1. **Sign-negated window 0.9327** (unchanged from v2): in a sustained
   downtrend the dip module can buy into a falling market (its −1% basket
   floor is a weak crash filter) and the momentum entry can fire on a
   dead-cat bounce. The loss is bounded by the 20% dip size and the −2%
   dip stop, but it is real.
2. **Bootstrap mean 0.9981 < v2’s 1.0017:** on a random regime-mixed window
   the extra dip trades cost ~0.4 points in fees and whipsaw. v3 wins on
   the deterministic regime windows and the fresh regime shapes, not on
   the random-mix mean — the edge is regime-conditional, not universal.
3. **Rally-then-crash 0.9225 < v2’s 0.9340:** if the final window rallies
   then crashes in the last 48 steps, the dip module’s crash exposure
   costs ~1.2 points. The 200 bps dip stop is the compromise (150 bps
   protects the crash better but whipsaws; 300 bps is worse in a crash).
4. **Flat window = 0 trades:** if the final window is perfectly flat the
   entry makes no trade and is prize-ineligible. In real continuous price
   data the fallback at step 264 fires (some asset is always strictly best
   by 24-step return); the exact-tie failure needs all three assets to have
   identical 24-step returns, which does not occur outside synthetic data.
5. **Single-asset concentration:** the entry holds one asset at a time.
   The assets are 0.58–0.82 correlated, so diversification would add
   little, but an idiosyncratic crash in the held asset is unhedged.
6. **All tuning used one practice window.** The bootstrap + fresh regime
   windows mitigate this, but the final window is still one unseen draw;
   no strategy in this family can guarantee a Top 3 finish.

## Reproduce

```sh
# practice score via the official kit (from the kit directory):
node cli/makefun.mjs grade-local --kit . \
  --bot /path/to/btc-ledger-14-assets-v3 --driver process --worktree --json
# expected: score 1.062465, final 1.081637, drawdown 17724 ppm (1.7724%),
# 3 trades. Verified twice locally with identical result_sha256.
```

The research simulator, grids, and selection logs live outside this repo
(`~/workspace/makefun/tmp/btc-ledger-v3-work/`): `sim.py` (exact-integer
ledger, parity-verified), `lab.py` (strategy), `suite.py` (windows),
`grid1–6.py`, `validate.py`, `select.py`, `select2.py`, `final_check.py`.
