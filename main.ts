import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// Pump.fun momentum breakout strategy
await runBot(createStrategy(DEFAULT_PARAMS));
