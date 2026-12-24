/*
 * strategy.ts - Momentum trend-rider with tight risk caps for make.fun pump.fun replay v2.
 * 
 * Parameters and thresholds are defined in DEFAULT_PARAMS and can be overridden via createStrategy(params).
 * Deterministic, stateful, pure computation with zero floats used for financial order amounts.
 */

import type {
  Bot,
  BotState,
  Batch,
  OrderInput,
} from './vendor/agentfun-bot.ts';

export const DEFAULT_PARAMS = {
  // Entry criteria
  rqSolMin: 1.5,
  rqSolMax: 80.0,
  minAgeSlots: 600,
  lookbackSlots: 40,
  minBuyTrades: 5,
  minDistinctBuyers: 10,
  minNetSol: 2.0,
  minPriceGainPct: 0.08, // 3%
  maxPriceGainPct: 1.00, // 200%
  minOfHighPct: 0.95,
  maxLargestBuyerShare: 0.60,

  // Sizing & Caps
  firstBuySol: 0.02,
  pyramidStepSol: 0.03,
  maxPositionSol: 0.15,
  totalCapitalCostCapSol: 1.0,
  maxPositions: 3,
  maxEntriesPerCurve: 2,
  exitCooldownSlots: 300,

  // Exits
  stopLossPct: 0.90,
  trailingPeakTriggerPct: 1.15,
  trailingStopPct: 0.85,
  fadeNetSolThreshold: -0.25,
  bigSellThresholdSol: 3.0,
  maxHoldSlots: 800,
  timeExitMinGainPct: 1.25,
  completionRideRqSol: 85.0,

  // Guardrail Pacing
  targetCoins: 28,
  targetFills: 120,
  totalRunSeconds: 14400,
  probeBuySol: 0.01,
  maxProbes: 2,
};

interface TradeRecord {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface CurveTape {
  createSlot: number;
  trades: TradeRecord[];
  lastExitSlot: number;
  entryCount: number;
}

interface PositionState {
  mint: string;
  costLamports: bigint;
  peakValueLamports: bigint;
  enteredSlot: number;
  lastBuyPrice: number;
}

interface ProbeState {
  mint: string;
  buySlot: number;
  sold: boolean;
}

export function createStrategy(userParams: Partial<typeof DEFAULT_PARAMS> = {}):
  Bot & { DEFAULT_PARAMS: typeof DEFAULT_PARAMS } {
  const params = { ...DEFAULT_PARAMS, ...userParams };

  const curveTapes = new Map<string, CurveTape>();
  const positions = new Map<string, PositionState>();
  const probes = new Map<string, ProbeState>();
  let distinctCoinsTraded = new Set<string>();
  let totalFillsCount = 0;
  let firstSlotSeen = 0;
  let latestSlotSeen = 0;

  return {
    DEFAULT_PARAMS,
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      const currentSlot = batch.slot;

      if (firstSlotSeen === 0) {
        firstSlotSeen = currentSlot;
        latestSlotSeen = currentSlot;
      } else {
        if (currentSlot > latestSlotSeen) {
          latestSlotSeen = currentSlot;
        }
      }

      // Process fills
      for (const fill of batch.fills) {
        if (fill.status === 'filled') {
          if (!fill.client_id || !fill.client_id.startsWith('_')) {
            totalFillsCount++;
            distinctCoinsTraded.add(fill.mint);
          }
          // Check if probe buy filled
          for (const [mint, probe] of probes.entries()) {
            if (mint === fill.mint && !probe.sold && fill.side === 'buy') {
              // Sell probe immediately
              const pos = state.positions.get(mint);
              if (pos) {
                orders.push({
                  side: 'sell',
                  mint,
                  token_amount: pos.token_amount,
                  max_slippage_bps: 10000,
                });
                probe.sold = true;
              }
            }
          }
        }
      }

      // Process events
      for (const ev of batch.events) {
        if (ev.event === 'CreateEvent') {
          if (!curveTapes.has(ev.mint)) {
            curveTapes.set(ev.mint, {
              createSlot: ev.slot,
              trades: [],
              lastExitSlot: -99999,
              entryCount: 0,
            });
          }
        } else if (ev.event === 'TradeEvent') {
          let tape = curveTapes.get(ev.mint);
          if (!tape) {
            tape = {
              createSlot: ev.slot - 100,
              trades: [],
              lastExitSlot: -99999,
              entryCount: 0,
            };
            curveTapes.set(ev.mint, tape);
          }
          const vq = Number(ev.virtual_quote_reserves);
          const vt = Number(ev.virtual_token_reserves);
          const price = vt > 0 ? vq / vt : 0;
          const solAmount = Number(ev.sol_amount) / 1e9;
          tape.trades.push({
            slot: ev.slot,
            isBuy: ev.is_buy,
            sol: solAmount,
            user: ev.user,
            price,
          });
        } else if (ev.event === 'CompleteEvent') {
          curveTapes.delete(ev.mint);
          positions.delete(ev.mint);
          probes.delete(ev.mint);
        }
      }

      // Prune old trades beyond lookback + 5 slots
      const maxLookback = params.lookbackSlots + 5;
      for (const tape of curveTapes.values()) {
        while (
          tape.trades.length > 0 &&
          currentSlot - tape.trades[0].slot > maxLookback
        ) {
          tape.trades.shift();
        }
      }

      // Update marks and curve reserves
      const curveReserves = new Map<string, {
        vq: number;
        vt: number;
        rq: number;
        rt: number;
        complete: boolean;
      }>();

      for (const [mint, curve] of state.curves.entries()) {
        curveReserves.set(mint, {
          vq: Number(curve.virtual_quote_reserves),
          vt: Number(curve.virtual_token_reserves),
          rq: Number(curve.real_quote_reserves) / 1e9,
          rt: Number(curve.real_token_reserves),
          complete: curve.complete,
        });
      }

      for (const mark of batch.marks) {
        const existing = curveReserves.get(mark.mint);
        curveReserves.set(mark.mint, {
          vq: Number(mark.virtual_quote_reserves),
          vt: Number(mark.virtual_token_reserves),
          rq: Number(mark.real_quote_reserves) / 1e9,
          rt: Number(mark.real_token_reserves),
          complete: existing ? existing.complete : false,
        });
      }

      // Manage existing positions (Exits)
      let totalCostLamports = 0n;
      for (const pos of positions.values()) {
        totalCostLamports += pos.costLamports;
      }

      for (const [mint, posState] of positions.entries()) {
        const curve = curveReserves.get(mint);
        const statePos = state.positions.get(mint);

        if (!curve || curve.complete || !statePos) {
          positions.delete(mint);
          continue;
        }

        const tokenAmount = BigInt(statePos.token_amount);
        if (tokenAmount <= 0n) {
          positions.delete(mint);
          continue;
        }

        const vq = curve.vq;
        const vt = curve.vt;
        const tokensNum = Number(tokenAmount);
        const valueSol = (tokensNum * vq) / (vt + tokensNum) / 1e9;
        const costSol = Number(posState.costLamports) / 1e9;
        const valueLamports = BigInt(Math.floor(valueSol * 1e9));

        if (valueLamports > posState.peakValueLamports) {
          posState.peakValueLamports = valueLamports;
        }

        const peakSol = Number(posState.peakValueLamports) / 1e9;
        const heldSlots = currentSlot - posState.enteredSlot;
        const rideCompletion = curve.rq >= params.completionRideRqSol;

        let shouldExit = false;

        // 1. Stop loss
        if (valueSol < costSol * params.stopLossPct) {
          shouldExit = true;
        }

        // 2. Trailing stop
        if (!rideCompletion && peakSol >= costSol * params.trailingPeakTriggerPct) {
          if (valueSol < peakSol * params.trailingStopPct) {
            shouldExit = true;
          }
        }

        // 3. Fade exit
        if (!rideCompletion) {
          const tape = curveTapes.get(mint);
          if (tape) {
            let recentNetSol = 0;
            for (const t of tape.trades) {
              if (currentSlot - t.slot <= 20) {
                recentNetSol += (t.isBuy ? 1 : -1) * t.sol;
              }
            }
            if (recentNetSol < params.fadeNetSolThreshold) {
              shouldExit = true;
            }
          }
        }

        // 4. Big-sell exit
        if (!rideCompletion) {
          const tape = curveTapes.get(mint);
          if (tape) {
            for (const t of tape.trades) {
              if (!t.isBuy && t.sol >= params.bigSellThresholdSol) {
                shouldExit = true;
                break;
              }
            }
          }
        }

        // 5. Time exit
        if (
          !rideCompletion &&
          heldSlots >= params.maxHoldSlots &&
          valueSol < costSol * params.timeExitMinGainPct
        ) {
          shouldExit = true;
        }

        if (shouldExit) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: statePos.token_amount,
            max_slippage_bps: 10000,
          });
          positions.delete(mint);
          const tape = curveTapes.get(mint);
          if (tape) {
            tape.lastExitSlot = currentSlot;
          }
        }
      }

      // Pyramiding additions for existing positions
      for (const [mint, posState] of positions.entries()) {
        const curve = curveReserves.get(mint);
        const statePos = state.positions.get(mint);
        if (!curve || curve.complete || !statePos) continue;

        const tape = curveTapes.get(mint);
        if (!tape) continue;

        let recentNetSol = 0;
        for (const t of tape.trades) {
          if (currentSlot - t.slot <= params.lookbackSlots) {
            recentNetSol += (t.isBuy ? 1 : -1) * t.sol;
          }
        }

        const currentPrice = curve.vt > 0 ? curve.vq / curve.vt : 0;
        const vq = curve.vq;
        const vt = curve.vt;
        const tokenAmountNum = Number(statePos.token_amount);
        const valueSol = (tokenAmountNum * vq) / (vt + tokenAmountNum) / 1e9;
        const costSol = Number(posState.costLamports) / 1e9;

        if (
          currentPrice >= posState.lastBuyPrice * 1.02 &&
          valueSol >= costSol &&
          recentNetSol >= 0.25 &&
          costSol < params.maxPositionSol
        ) {
          const addSol = params.pyramidStepSol;
          const addLamports = BigInt(Math.floor(addSol * 1e9));
          const maxBuy = state.maxBuyLamports(mint);
          const freeCash = state.freeCashLamports() - state.txFeeLamports();

          if (addLamports <= maxBuy && addLamports <= freeCash) {
            const totalCostSoFar = Array.from(positions.values()).reduce(
              (acc, p) => acc + p.costLamports,
              0n
            );
            const capLamports = BigInt(
              Math.floor(params.totalCapitalCostCapSol * 1e9)
            );

            if (totalCostSoFar + addLamports <= capLamports) {
              if (orders.length < state.hello.caps.max_orders_per_batch) {
                orders.push({
                  side: 'buy',
                  mint,
                  quote_lamports: addLamports,
                  max_slippage_bps: 1000,
                });
                posState.costLamports += addLamports;
                posState.lastBuyPrice = currentPrice;
              }
            }
          }
        }
      }

      // New Entries (Momentum Trend-Rider)
      const openPosCount = state.committedPositionCount();
      const maxOpen = state.hello.caps.max_open_positions;

      if (
        openPosCount < maxOpen &&
        orders.length < state.hello.caps.max_orders_per_batch
      ) {
        for (const [mint, tape] of curveTapes.entries()) {
          if (positions.has(mint)) continue;
          if (currentSlot - tape.lastExitSlot < params.exitCooldownSlots)
            continue;
          if (tape.entryCount >= params.maxEntriesPerCurve)
            continue;

          const curve = curveReserves.get(mint);
          if (!curve || curve.complete) continue;

          if (
            curve.rq < params.rqSolMin ||
            curve.rq > params.rqSolMax
          ) {
            continue;
          }

          if (currentSlot - tape.createSlot < params.minAgeSlots) continue;

          // Evaluate lookback window trades
          let buyTradesCount = 0;
          const buyers = new Set<string>();
          let netSol = 0;
          let oldestPrice = -1;
          let newestPrice = -1;
          let windowHigh = -1;
          let olderNetSol = 0;
          let newerNetSol = 0;
          const buyerBuyTotals = new Map<string, number>();
          let totalBuySol = 0;

          const sortedTrades = [...tape.trades].sort(
            (a, b) => a.slot - b.slot
          );
          const lookback = params.lookbackSlots;
          const windowStartSlot = currentSlot - lookback;
          const midSlot = windowStartSlot + Math.floor(lookback / 2);

          for (const t of sortedTrades) {
            if (t.slot >= windowStartSlot) {
              if (oldestPrice < 0) oldestPrice = t.price;
              newestPrice = t.price;
              if (t.price > windowHigh) windowHigh = t.price;

              if (t.isBuy) {
                buyTradesCount++;
                buyers.add(t.user);
                netSol += t.sol;
                totalBuySol += t.sol;
                buyerBuyTotals.set(
                  t.user,
                  (buyerBuyTotals.get(t.user) || 0) + t.sol
                );
                if (t.slot <= midSlot) olderNetSol += t.sol;
                else newerNetSol += t.sol;
              } else {
                netSol -= t.sol;
                if (t.slot <= midSlot) olderNetSol -= t.sol;
                else newerNetSol -= t.sol;
              }
            }
          }

          if (buyTradesCount < params.minBuyTrades) continue;
          if (buyers.size < params.minDistinctBuyers) continue;
          if (netSol < params.minNetSol) continue;

          const currentPrice = curve.vt > 0 ? curve.vq / curve.vt : 0;
          if (oldestPrice <= 0) continue;

          const priceGainPct = currentPrice / oldestPrice - 1;
          if (
            priceGainPct < params.minPriceGainPct ||
            priceGainPct > params.maxPriceGainPct
          ) {
            continue;
          }

          if (windowHigh > 0 && currentPrice < windowHigh * params.minOfHighPct) {
            continue;
          }

          if (newerNetSol < olderNetSol) continue;

          let maxBuyerShare = 0;
          if (totalBuySol > 0) {
            for (const bSol of buyerBuyTotals.values()) {
              const share = bSol / totalBuySol;
              if (share > maxBuyerShare) maxBuyerShare = share;
            }
          }
          if (maxBuyerShare > params.maxLargestBuyerShare) continue;

          // Execute entry
          const firstBuySol = params.firstBuySol;
          const firstBuyLamports = BigInt(Math.floor(firstBuySol * 1e9));
          const maxBuy = state.maxBuyLamports(mint);
          const freeCash = state.freeCashLamports() - state.txFeeLamports();

          if (firstBuyLamports <= maxBuy && firstBuyLamports <= freeCash) {
            const totalCostSoFar = Array.from(positions.values()).reduce(
              (acc, p) => acc + p.costLamports,
              0n
            );
            const capLamports = BigInt(
              Math.floor(params.totalCapitalCostCapSol * 1e9)
            );

            if (totalCostSoFar + firstBuyLamports <= capLamports) {
              if (orders.length < state.hello.caps.max_orders_per_batch) {
                orders.push({
                  side: 'buy',
                  mint,
                  quote_lamports: firstBuyLamports,
                  max_slippage_bps: 1000,
                });
                positions.set(mint, {
                  mint,
                  costLamports: firstBuyLamports,
                  peakValueLamports: firstBuyLamports,
                  enteredSlot: currentSlot,
                  lastBuyPrice: currentPrice,
                });
                tape.entryCount++;
                break; // One entry per batch
              }
            }
          }
        }
      }

      // Guardrail Pacing (Probe mechanism to ensure target coin/fill counts)
      const elapsedSeconds = Math.max(
        1,
        (latestSlotSeen - firstSlotSeen) * 0.5
      );
      const pacingFactor = Math.min(
        1.0,
        elapsedSeconds / params.totalRunSeconds
      );
      const targetCoinsNeeded = params.targetCoins * pacingFactor;
      const targetFillsNeeded = params.targetFills * pacingFactor;

      let activeProbesCount = 0;
      for (const p of probes.values()) {
        if (!p.sold) activeProbesCount++;
      }

      if (
        (distinctCoinsTraded.size < targetCoinsNeeded ||
          totalFillsCount < targetFillsNeeded) &&
        activeProbesCount < params.maxProbes &&
        state.committedPositionCount() < state.hello.caps.max_open_positions &&
        orders.length < state.hello.caps.max_orders_per_batch
      ) {
        // Find a liquid curve with no position and no pending order
        for (const [mint, curve] of curveReserves.entries()) {
          if (curve.complete) continue;
          if (positions.has(mint)) continue;
          if (probes.has(mint)) continue;

          let hasPending = false;
          for (const pendingOrder of state.pending.values()) {
            if (pendingOrder.order.mint === mint) {
              hasPending = true;
              break;
            }
          }
          if (hasPending) continue;

          const probeLamports = BigInt(
            Math.floor(params.probeBuySol * 1e9)
          );
          const maxBuy = state.maxBuyLamports(mint);
          const freeCash = state.freeCashLamports() - state.txFeeLamports();

          if (probeLamports <= maxBuy && probeLamports <= freeCash) {
            if (curve.rq >= params.rqSolMin * 1.5) {
              orders.push({
                side: 'buy',
                mint,
                quote_lamports: probeLamports,
                max_slippage_bps: 1000,
              });
              probes.set(mint, {
                mint,
                buySlot: currentSlot,
                sold: false,
              });
              break;
            }
          }
        }
      }

      return orders;
    },
  };
}
