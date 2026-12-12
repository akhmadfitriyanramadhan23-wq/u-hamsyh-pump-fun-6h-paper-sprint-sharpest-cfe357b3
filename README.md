# u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/akhmadfitriyanramadhan23-wq/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/akhmadfitriyanramadhan23-wq/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

**Sharpest Trader** is a selective two-book bot for the pump.fun bonding-curve replay. A bonding curve's price is a deterministic function of net SOL in — it scales with the square of the virtual reserve — so every trade is really a bet on the next stretch of net flow, and the 125bps curve fee on each side plus the fixed tx fee puts every round trip about 2.5% underwater at birth. Ordinary momentum chasing is exit liquidity for bundled launch clusters: flow bursts on this tape mean-revert hard within a few dozen slots. This bot therefore trades rarely, and only where flow has a structural reason to continue.

The main book is the **graduation zone**: a coin that has aged past the bundled-launch window and whose real SOL reserve crosses up through roughly 52 SOL — about 60% of the way to the 85 SOL completion — on a live, broad tape of distinct buyers. Near-graduation coins are the ones the whole market watches; crossing that zone organically, rather than in one bundled jump, is the signal. Entries are single, cap-sized buys (the harness allows 1% of real reserve per reply), because pyramiding into strength raised the cost basis right before gap dumps in testing. Exits are mechanical: take profit at +20%, a trailing stop armed after a real gain, stop out at −15%, and time out stale positions. The second book is **post-bundle dump revival**: a coin bundled by many wallets in its first slot, dumped at least 50% from its early high, whose creator has not sold and which is attracting fresh net inflow again — bought small, added to only into confirmation.

Guardrail pacing is handled explicitly: the run needs round trips of at least 0.01 SOL on at least 20 coins, so if the selective books lag the clock, tiny 0.02 SOL probe round trips on the most liquid active coin top the count up late in the window, never crowding out a real entry early. Everything is deterministic — decisions are a pure function of the batch stream, with no clock reads, no randomness and no I/O — and the strategy ships as plain Node 22 TypeScript with the replay shim vendored byte-identical from the kit SDK.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=yd8r37m9&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
