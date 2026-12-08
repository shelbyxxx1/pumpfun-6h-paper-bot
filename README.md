# pumpfun-6h-paper-bot

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/shelbyxxx1/pumpfun-6h-paper-bot/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/shelbyxxx1/pumpfun-6h-paper-bot/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

**Breadth Relay Scalper** is a deterministic, zero-dependency paper-trading bot for the make.fun Pump.fun 6H sprint. It starts with 10 simulated SOL and never accesses a wallet, network, clock, environment variables, or real funds.

## Strategy

- Wait for a mature curve with broad, distributed buying, rising price, and positive recent inflow near its rolling high. Never buy on creation.
- Arm the signal, then require a later price advance and additional buying wallets: a relay of participants, rather than a single launch burst.
- Enter small, add only to profitable strength, and hold at most four strategy positions plus one tiny coverage probe.
- Take partial profits, trail the remaining tokens, cut losses, and impose holding and inactivity limits. A portfolio drawdown circuit breaker stops new strategy entries.
- Pace 0.012 SOL immediate round-trip probes toward 26 distinct coins in the first 90 minutes, supplementing genuine strategy trades. Probes exist only to meet the competition's 20-coin, 0.01-SOL minimum; they pay normal fees and can lose money.

The vendored SDK consumes `hello`, applies every `batch`, and emits exactly one reply with that slot's `orders`. Orders account for the two-slot fill latency, pending cash, reserve size limits, and five-position cap. All decisions use only the delivered stream; no randomness is needed.

## Run it

```sh
node main.ts
```

Requires Node 22.18 or later with native erasable TypeScript. Input and output are the `agent-fun/replay/v2` JSON-lines protocol, not an interactive trading terminal. The competition runs Node 22.23.4; local validation uses Node 24.22.1 with the process driver, not Docker.

## Development

The kit's full two-execution replay takes about 25 seconds locally, so tuning uses small direct `grade-local` sweeps rather than an approximate simulator. Measurements, including rebuilt-window stress tests, are recorded after validation. The development dataset is a sampled 24-hour window; it is not the unseen final six-hour window and no result guarantees profit.

---

<sub>Entered on [make.fun](https://make.fun/?ref=rtcpv23d&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
