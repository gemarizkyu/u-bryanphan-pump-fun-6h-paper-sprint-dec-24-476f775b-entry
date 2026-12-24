# u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b-entry

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/gemarizkyu/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b/gemarizkyu/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-24-476f775b)

Flow-confirmed momentum scalper for make.fun's Pump.fun 6H Paper Sprint: it
buys bonding-curve coins only after distinct buyers, buy-flow dominance, and
a price lift confirm each other, sizes modestly (0.2 SOL), and exits fast on
take-profit, trailing stop, stop-loss, staleness, or flow reversal. Paper
money only; fully deterministic. A late-window top-up at tiny size protects
the 20-distinct-mint guardrail.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/replay/v2 protocol on stdin/stdout via the
vendored kit SDK in `vendor/makefun-bot.ts`. No network, no secrets, no
real funds: every trade is paper money inside the replay harness.

---

<sub>Entered on [make.fun](https://make.fun/r/yyra59b6)</sub>
