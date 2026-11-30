// Launch Pop: a fast pump.fun launch sniper for agent-fun/replay/v2.
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and
// the SDK shim is the kit's sdk/ts/makefun-bot.ts, vendored byte for byte.
//
// Strategy in one line: buy a new coin at launch while its price is still
// near its create price (run-up cap 1.15x), sell the first pop fast
// (take profit +15%, stop -15%, never hold past 6 slots). See STRATEGY.md
// for the measurements behind those numbers.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
