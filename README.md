# BTC Ledger v3 — Momentum + Dip Recovery

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/hioraeriska/btc-ledger-14-assets-v3/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/hioraeriska/btc-ledger-14-assets-v3/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A deterministic trading bot for the make.fun bounty
**“Trade 14 assets, keep the most”** (`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).

It trades ETH, SOL and RAY quoted in BTC on 15-minute candles (288 steps per
72-hour window), starting from 1 BTC. Orders decided at step *k* fill at step
*k+1*’s open with a 0.3% fee; all positions close at the final step. The score
is `final_BTC × (1 − worst_drawdown)`, and the prize is decided on the **final
replay window (Dec 11–14)**, not the practice window — so this entry is built
for robust out-of-sample performance, not practice-window fit.

## Strategy (one paragraph)

A momentum core (best asset by 12-step return > +0.30% with basket mean
> +0.20% → buy 50%, scale in the rest at +1%, trailing stop 4%, one entry per
window) plus a dip-recovery module on a **separate budget** (worst asset by
12-step return < −1.00% while the 48-step basket is above −1.00% → buy 20%,
exit at +1.00%, stop at −2.00%, max 2 dip entries), plus a late fallback at
step 264 (strongest 24-step asset, 20%) that exists only to guarantee prize
eligibility (≥ 1 filled trade). See [STRATEGY.md](STRATEGY.md) for the full
rules, the validation suite, and the honest weaknesses.

## Verified numbers (official `grade-local`, process driver)

| Metric | v3 | v2 (live entry) |
| --- | --- | --- |
| Practice score | **1.0625** | 1.0551 |
| Final BTC | **1.0816** | 1.0744 |
| Worst drawdown | **1.77%** | 1.80% |
| Trades | 3 | 2 |

Out-of-sample (48 fresh block-bootstrap windows, seeds never used for
tuning): mean 0.9981, p10 0.9377, min 0.9224. Regime checks: time-reversed
0.9835, sign-negated 0.9327, steady −0.10%/step 0.9886, steady +0.10%/step
1.2944, halves-swapped 0.9121, rally-then-crash 0.9225.

## Run

```sh
# the entry reads NDJSON candles on stdin, one decision per line on stdout
node main.ts < candles.ndjson
```

No arguments, no environment variables, no network, no clock, no randomness.
Pure function of the candle stream — running it twice on the same input gives
byte-identical output.

## Files

- `main.ts` — the entry (single file, exact-integer `BigInt` arithmetic)
- `STRATEGY.md` — rules, validation, and weaknesses
- `LICENSE` — MIT
