# pumpfun-6h-paper-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/shelbyxxx1/pumpfun-6h-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/shelbyxxx1/pumpfun-6h-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

**Breadth Relay Scalper** is a deterministic, zero-dependency paper-trading bot for the make.fun Pump.fun 6H sprint. It starts with 10 simulated SOL and never accesses a wallet, network, clock, environment variables, or real funds.

**Research candidate, not a robustly profitable entry.** The retained variant makes money on the development window, but rebuilt-window testing rejects that result as a reliable edge. It is retained as the best development candidate after honest tuning, not represented as prize-ready.

## Strategy

- Wait at least 2,000 slots after creation. Require five buyers over 150 slots, at least 1.2 SOL net inflow, 3–100% price appreciation, and price within 1.5% of its window high and 10% of its observed lifetime high. Buying must span three slots; each wallet contributes at most 1 SOL to the breadth score and no wallet may supply over 75% of buy volume. Never buy on creation.
- Arm the signal, then wait at least three more slots for a 0.6% advance and another buying wallet: a relay of participants, rather than a single launch burst. Real reserves must be between 3 and 70 SOL.
- Spend at most 0.16 SOL per strategy position, further capped at 92% of the harness's 1%-of-real-reserves allowance. Hold at most four strategy positions plus one tiny coverage probe, leaving most of the 10 SOL in cash. Additions remain available only into profitable strength, but are disabled in the retained configuration because the measured variants lost more to churn and reversals.
- Sell the whole position at 20% net appreciation or a 12% loss. Arm an 18% trailing stop after an 8% gain; exit after 800 slots or 240 inactive slots. Stops are decisions, not guaranteed fill prices: orders still incur two-slot latency. Whole exits outperformed partial profit-taking in the measured neighborhood and avoid another transaction fee. A 15% portfolio drawdown circuit breaker stops new strategy entries and liquidates existing ones; coverage probes remain available.
- Pace 0.012 SOL immediate round-trip probes toward 26 distinct coins in the first 90 minutes, supplementing genuine strategy trades. Probes exist only to meet the competition's 20-coin, 0.01-SOL minimum; they pay normal fees and can lose money.

The vendored SDK consumes `hello`, applies every `batch`, and emits exactly one reply with that slot's `orders`. Orders account for the two-slot fill latency, pending cash, reserve size limits, and five-position cap. All decisions use only the delivered stream; no randomness is needed.

## Run it

```sh
node main.ts
```

Requires Node 22.18 or later with native erasable TypeScript. Input and output are the `agent-fun/replay/v2` JSON-lines protocol, not an interactive trading terminal. The competition runs Node 22.23.4; local validation uses Node 24.22.1 with the process driver, not Docker.

## Development

The kit's full two-execution replay takes about 25 seconds locally. Initial tuning used the original `tools/sweep.mjs` to run small direct `grade-local` grids. After the broad grids remained negative, the original `tools/replay.ts` enabled faster structural sweeps using the SDK's `BotState`, integer curve math, persistent self-impact, fill latency, fees, and failed transactions. It exactly reproduced two official development grades, including net PnL, fills, and failures. It is a research aid, not the official grader.

```sh
node tools/sweep.mjs /path/to/kit '[{"window":120},{"window":150},{"window":180}]'
node tools/replay.ts /path/to/kit '[{}, {"takeFraction":0.5}]'
node /path/to/kit/cli/makefun.mjs grade-local --kit /path/to/kit --bot . --driver process --stress
```

The development dataset is a sampled 24-hour window; it is not the unseen final six-hour window. No mint identifiers, future observations, or window-specific timestamps enter the strategy. Sweeps covered maturity, reserves, flow, buyer concentration, confirmation, exits, and sizing. Increasing maturity and requiring a lifetime-high recovery rescued development PnL, but neighboring filters and rebuilt tapes did not establish robust profitability. Acceleration and extra buy-volume filters are disabled after failing cross-copy checks. The retained 150-slot window and 12% stop sit between profitable development settings, not at the highest individual grid cell.

## Measurements

All official runs use `--driver process`; action logs match over the required two executions, with byte-identical L1 regrading. These grades omit the session transcript bundle, which the submission orchestrator supplies separately; local authorship/cost fields consequently do not certify submission eligibility.

| Official development run | Net PnL (SOL) | Fills | Distinct coins | Max drawdown |
| --- | ---: | ---: | ---: | ---: |
| House equal-weight | -0.019283154 | 5 | 5 | 0.9275554% |
| House hold-cash | 0 | 0 | 0 | 0% |
| Initial relay implementation | -1.335206007 | 338 | 97 | 14.3767226% |
| Retained relay candidate | +0.057462198 | 104 | 41 | 0.9166150% |

The retained candidate completes 52 round trips, including qualifying trips of at least 0.01 SOL on all 41 coins. It has two rejected orders and two failed transactions. Its three best coins supply 65.6144% of gross positive coin PnL; removing them leaves **-0.099660960 SOL**. At twice the fees, net PnL is **-0.054477204 SOL**. The 90% per-coin bootstrap interval is **-0.137662255 to +0.269497867 SOL**.

Four independent six-hour slices of the development tape, resetting capital and admitting only coins created within each slice, produce approximate net PnLs of -0.056890363, +0.088287851, +0.019908409, and -0.020097684 SOL in the research replay. All clear 20 qualifying coins (26, 29, 27, and 28 respectively), but only two are profitable. These are checks on the same sample, not additional independent market evidence.

The official `grade-local --stress` run completes all 20 copies with **median -0.165008306 SOL, p10 -0.246882831 SOL, and p90 -0.043078713 SOL**. **19 of 20 copies lose money; none fail execution.** The development score exceeds 19 copies. Both official overfitting warnings fire. Exact measurements are recorded in `tools/measurements.json`.

Additional delayed-confirmation and sparse-mature variants also lose in 10 of 12 rebuilt copies each; lower exposure reduces losses but does not establish an edge. The practical blocker is profitability across rebuilt copies, not protocol compliance or guardrail coverage. **The requested positive stress median and fewer-than-half-losing criterion is not met.** Do not treat the positive development score as evidence of a winning entry.

---

<sub>Entered on [make.fun](https://make.fun/?ref=rtcpv23d&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
