// Sharpest Trader entrypoint: hand the strategy to the vendored replay shim.
import { runBot } from './vendor/makefun-bot.ts';
import { createBot } from './strategy.ts';

await runBot(createBot());
