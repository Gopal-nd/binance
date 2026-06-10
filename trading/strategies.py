"""Trading strategies implementation for the Binance Futures Bot."""

from __future__ import annotations

import logging
import time
from typing import Any
from config import settings
from database.db import Database
from exchange.client import BinanceClient
from trading.order_manager import OrderManager
from trading.position_tracker import PositionTracker
from trading.indicators import ema, rsi, bollinger_bands, supertrend, macd
from server.app import broadcaster

logger = logging.getLogger("bot.strategies")


class BaseStrategy:
    """Abstract base class for all algorithmic trading strategies."""

    def __init__(
        self,
        name: str,
        display_name: str,
        order_manager: OrderManager,
        client: BinanceClient,
        position_tracker: PositionTracker,
        db: Database,
    ) -> None:
        self.name = name
        self.display_name = display_name
        self.enabled = False
        self.allocation = 10.0  # Default per-strategy USD/USDT size
        self.order_manager = order_manager
        self.client = client
        self.positions = position_tracker
        self.db = db

        # Strategy metrics (updated from DB queries)
        self.total_pnl = 0.0
        self.total_commission = 0.0
        self.win_rate = 0.0
        self.total_trades = 0
        self.win_count = 0
        self.loss_count = 0

    async def update_performance_metrics(self) -> None:
        """Fetch and update performance statistics from the database."""
        try:
            stats = await self.db.get_strategy_performance(self.name)
            self.total_pnl = stats["total_pnl"]
            self.total_commission = stats["total_commission"]
            self.win_rate = stats["win_rate"]
            self.total_trades = stats["total_trades"]
            self.win_count = stats["win_count"]
            self.loss_count = stats["loss_count"]
        except Exception as e:
            logger.error(f"Failed to update metrics for {self.name}: {e}")

    async def on_candle_close(self, symbol: str, candles: list[dict]) -> None:
        """Called when a candlestick closes. Override in subclasses."""
        raise NotImplementedError

    def get_indicators_status(self, symbol: str, candles: list[dict]) -> dict:
        """Calculate and return current indicator values. Override in subclasses."""
        return {}

    def get_status(self, symbols: list[str], current_candles: dict[str, list[dict]]) -> dict:
        """Return a non-sensitive dictionary status representation."""
        indicator_data = {}
        for sym in symbols:
            sym_candles = current_candles.get(sym, [])
            indicator_data[sym] = self.get_indicators_status(sym, sym_candles)

        # Find active positions for this strategy
        active_positions = []
        for pos in self.positions.get_open_positions():
            if pos.strategy == self.name:
                active_positions.append(pos.to_dict())

        return {
            "name": self.name,
            "display_name": self.display_name,
            "enabled": self.enabled,
            "allocation": self.allocation,
            "performance": {
                "total_pnl": self.total_pnl,
                "total_commission": self.total_commission,
                "win_rate": self.win_rate,
                "total_trades": self.total_trades,
                "win_count": self.win_count,
                "loss_count": self.loss_count,
            },
            "indicators": indicator_data,
            "active_positions": active_positions,
        }

    # ─── Help Methods ────────────────────────────────────────────────────────

    def _get_swing_prices(self, candles: list[dict], period: int = 5) -> tuple[float, float]:
        """Find the highest high and lowest low over the last N candles."""
        sub = candles[-period:]
        highs = [float(c["high"]) for c in sub]
        lows = [float(c["low"]) for c in sub]
        return max(highs), min(lows)

    async def _place_trade(
        self,
        symbol: str,
        side: str,
        entry_price: float,
        stop_loss: float,
        take_profit: float,
    ) -> None:
        """Check position limits and submit a bracket entry order."""
        if not self.enabled:
            return

        # Check if we already have an active position for this symbol
        pos = self.positions.get_position(symbol)
        if pos and pos.is_open:
            logger.info(f"[{self.display_name}] Position already open for {symbol}. Skipping signal.")
            return

        # Generate custom client order ID (EMA_xxxx, BB_xxxx, etc.)
        strategy_prefix = self.name[:3].lower()
        client_order_id = f"{strategy_prefix}_{int(time.time())}"

        usdt_amount = self.allocation * settings.default_leverage

        logger.info(
            f"[{self.display_name}] SIGNAL TRIGGERED: {side} {symbol} "
            f"entry={entry_price:.4f} SL={stop_loss:.4f} TP={take_profit:.4f}"
        )

        try:
            if side == "BUY":
                result = await self.order_manager.open_long(
                    symbol=symbol,
                    usdt_amount=usdt_amount,
                    order_type="MARKET",
                    stop_loss=stop_loss,
                    take_profit=take_profit,
                    new_client_order_id=client_order_id,
                )
            else:
                result = await self.order_manager.open_short(
                    symbol=symbol,
                    usdt_amount=usdt_amount,
                    order_type="MARKET",
                    stop_loss=stop_loss,
                    take_profit=take_profit,
                    new_client_order_id=client_order_id,
                )

            if result.get("error"):
                logger.error(f"[{self.display_name}] Order failed: {result.get('msg')}")
            else:
                logger.info(f"[{self.display_name}] Automated order placed successfully: {result.get('orderId')}")
        except Exception as e:
            logger.exception(f"[{self.display_name}] Failed to place automated trade")


# ─── Strategy 1: EMA Crossover + RSI ─────────────────────────────────────────

class EmaRsiStrategy(BaseStrategy):
    """Trend following strategy using EMA(9) / EMA(21) crossover with RSI filter."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__("EMA_RSI_TREND", "EMA Crossover + RSI", *args, **kwargs)

    def get_indicators_status(self, symbol: str, candles: list[dict]) -> dict:
        if len(candles) < 22:
            return {"ema9": 0.0, "ema21": 0.0, "rsi14": 50.0}

        closes = [float(c["close"]) for c in candles]
        ema9 = ema(closes, 9)
        ema21 = ema(closes, 21)
        rsi14 = rsi(closes, 14)

        return {
            "ema9": round(ema9[-1], 4),
            "ema21": round(ema21[-1], 4),
            "rsi14": round(rsi14[-1], 2),
        }

    async def on_candle_close(self, symbol: str, candles: list[dict]) -> None:
        if len(candles) < 25:
            return

        closes = [float(c["close"]) for c in candles]
        ema9 = ema(closes, 9)
        ema21 = ema(closes, 21)
        rsi14 = rsi(closes, 14)

        # Crossover checks:
        # Fast EMA (9) crossover above/below Slow EMA (21)
        prev_fast, prev_slow = ema9[-2], ema21[-2]
        curr_fast, curr_slow = ema9[-1], ema21[-1]
        curr_rsi = rsi14[-1]
        curr_close = closes[-1]

        # 1. Bullish Crossover (LONG)
        if prev_fast <= prev_slow and curr_fast > curr_slow:
            if curr_rsi > 50:
                # Calculate SL/TP
                _, swing_low = self._get_swing_prices(candles, period=5)
                # Ensure SL is bounded: min 0.5%, max 3%
                sl_dist = curr_close - swing_low
                min_sl = curr_close * 0.005
                max_sl = curr_close * 0.03

                if sl_dist < min_sl:
                    sl_dist = min_sl
                elif sl_dist > max_sl:
                    sl_dist = max_sl

                sl = curr_close - sl_dist
                tp = curr_close + (2 * sl_dist) # 1:2 Risk to Reward

                await self._place_trade(symbol, "BUY", curr_close, sl, tp)

        # 2. Bearish Crossover (SHORT)
        elif prev_fast >= prev_slow and curr_fast < curr_slow:
            if curr_rsi < 50:
                swing_high, _ = self._get_swing_prices(candles, period=5)
                sl_dist = swing_high - curr_close
                min_sl = curr_close * 0.005
                max_sl = curr_close * 0.03

                if sl_dist < min_sl:
                    sl_dist = min_sl
                elif sl_dist > max_sl:
                    sl_dist = max_sl

                sl = curr_close + sl_dist
                tp = curr_close - (2 * sl_dist) # 1:2 Risk to Reward

                await self._place_trade(symbol, "SELL", curr_close, sl, tp)


# ─── Strategy 2: Bollinger Bands + RSI ───────────────────────────────────────

class BbRsiStrategy(BaseStrategy):
    """Mean reversion strategy using Bollinger Bands outer channels and RSI."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__("BB_RSI_REVERSION", "Bollinger Bands + RSI", *args, **kwargs)

    def get_indicators_status(self, symbol: str, candles: list[dict]) -> dict:
        if len(candles) < 21:
            return {"basis": 0.0, "upper": 0.0, "lower": 0.0, "rsi14": 50.0}

        closes = [float(c["close"]) for c in candles]
        basis, upper, lower = bollinger_bands(closes, 20, 2.0)
        rsi14 = rsi(closes, 14)

        return {
            "basis": round(basis[-1], 4),
            "upper": round(upper[-1], 4),
            "lower": round(lower[-1], 4),
            "rsi14": round(rsi14[-1], 2),
        }

    async def on_candle_close(self, symbol: str, candles: list[dict]) -> None:
        if len(candles) < 22:
            return

        closes = [float(c["close"]) for c in candles]
        lows = [float(c["low"]) for c in candles]
        highs = [float(c["high"]) for c in candles]
        basis, upper, lower = bollinger_bands(closes, 20, 2.0)
        rsi14 = rsi(closes, 14)

        curr_close = closes[-1]
        curr_low = lows[-1]
        curr_high = highs[-1]
        curr_rsi = rsi14[-1]

        # 1. Reversion LONG
        # Price pierced lower band and RSI oversold (< 30)
        if curr_low <= lower[-1] and curr_rsi < 35:
            sl_dist = curr_close * 0.015 # Fixed 1.5% stop-loss
            sl = curr_close - sl_dist
            tp = curr_close + (2 * sl_dist) # 1:2 Risk to Reward (3.0%)

            await self._place_trade(symbol, "BUY", curr_close, sl, tp)

        # 2. Reversion SHORT
        # Price pierced upper band and RSI overbought (> 70)
        elif curr_high >= upper[-1] and curr_rsi > 65:
            sl_dist = curr_close * 0.015 # Fixed 1.5% stop-loss
            sl = curr_close + sl_dist
            tp = curr_close - (2 * sl_dist) # 1:2 Risk to Reward (3.0%)

            await self._place_trade(symbol, "SELL", curr_close, sl, tp)


# ─── Strategy 3: Supertrend + MACD Confluence ───────────────────────────────

class SupertrendMacdStrategy(BaseStrategy):
    """Trend-following confluence strategy combining Supertrend and MACD signals."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__("SUPERTREND_MACD", "Supertrend + MACD", *args, **kwargs)

    def get_indicators_status(self, symbol: str, candles: list[dict]) -> dict:
        if len(candles) < 35:
            return {"supertrend": 0.0, "direction": 1, "macd_hist": 0.0}

        highs = [float(c["high"]) for c in candles]
        lows = [float(c["low"]) for c in candles]
        closes = [float(c["close"]) for c in candles]

        st, direction = supertrend(highs, lows, closes, 10, 3.0)
        _, _, hist = macd(closes, 12, 26, 9)

        return {
            "supertrend": round(st[-1], 4),
            "direction": direction[-1],
            "macd_hist": round(hist[-1], 4),
        }

    async def on_candle_close(self, symbol: str, candles: list[dict]) -> None:
        if len(candles) < 35:
            return

        highs = [float(c["high"]) for c in candles]
        lows = [float(c["low"]) for c in candles]
        closes = [float(c["close"]) for c in candles]

        st, direction = supertrend(highs, lows, closes, 10, 3.0)
        macd_line, signal_line, _ = macd(closes, 12, 26, 9)

        prev_dir, curr_dir = direction[-2], direction[-1]
        curr_close = closes[-1]

        # 1. Confluence LONG
        # Supertrend flipped to long, AND MACD line is above signal line
        if prev_dir == -1 and curr_dir == 1:
            if macd_line[-1] > signal_line[-1]:
                sl = st[-1] # Stop loss directly on the supertrend line
                sl_dist = curr_close - sl
                
                # Bounds check
                min_sl = curr_close * 0.005
                max_sl = curr_close * 0.03
                if sl_dist < min_sl:
                    sl_dist = min_sl
                    sl = curr_close - sl_dist
                elif sl_dist > max_sl:
                    sl_dist = max_sl
                    sl = curr_close - sl_dist

                tp = curr_close + (2 * sl_dist)
                await self._place_trade(symbol, "BUY", curr_close, sl, tp)

        # 2. Confluence SHORT
        # Supertrend flipped to short, AND MACD line is below signal line
        elif prev_dir == 1 and curr_dir == -1:
            if macd_line[-1] < signal_line[-1]:
                sl = st[-1]
                sl_dist = sl - curr_close
                
                # Bounds check
                min_sl = curr_close * 0.005
                max_sl = curr_close * 0.03
                if sl_dist < min_sl:
                    sl_dist = min_sl
                    sl = curr_close + sl_dist
                elif sl_dist > max_sl:
                    sl_dist = max_sl
                    sl = curr_close + sl_dist

                tp = curr_close - (2 * sl_dist)
                await self._place_trade(symbol, "SELL", curr_close, sl, tp)
