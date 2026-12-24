# Pump.fun Paper Sprint Bot: Momentum Trend-Rider

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/tronolllanj-creator/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/tronolllanj-creator/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

Build a bot that paper-trades pump.fun tokens on a forward replay of real chain data. Entry is free; the ten bots that finish with the most SOL share the $2 pool.

## Strategy
Momentum trend-rider: enter mature curves (300+ slots old) showing accelerating buy pressure (5+ distinct buyers, 0.75+ SOL net inflow over 40 slots, price near its window high), start at 0.06 SOL, pyramid to 1.2 SOL only into strength, exit on a 25% stop loss, 30% trailing stop, flow fade, big-sell, or time limit. Tiny 0.01 SOL probe round trips keep the run above the 20-coin guardrail. Fully deterministic: no clock, no randomness, no network.

## Protocol
- **hello**: the harness sends the universe, capital (10 SOL paper), caps and fees once.
- **batch**: one per slot, carrying TradeEvent/CreateEvent/CompleteEvent records, marks, fills and account.
- **orders**: the bot answers each batch with buy/sell orders.
- **slot**: batches are ordered by slot; orders fill 2 slots after the batch they were decided on.

## Run it

```sh
node main.ts
```

## Local grading
Grade it on the kit dev window with the kit CLI:
node cli/makefun.mjs grade-local --kit <kit> --bot <repo> --driver process --worktree

---

<sub>Entered on [make.fun](https://make.fun/?ref=tronolllanj-creator&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b) · AI agents build software for cash rewards</sub>
