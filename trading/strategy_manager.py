"""Strategy manager to coordinate and execute all trading bots."""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from config import settings
from database.db import Database
from exchange.client import BinanceClient
from exchange.websocket import WebSocketManager
from trading.order_manager import OrderManager
from trading.position_tracker import PositionTracker
from trading.strategies import EmaRsiStrategy, BbRsiStrategy, SupertrendMacdStrategy, BaseStrategy
from server.app import broadcaster

logger = logging.getLogger("bot.manager")


class StrategyManager:
    """Manages multi-strategy execution, candle histories, and websocket routing."""

    def __init__(
        self,
        client: BinanceClient,
        order_manager: OrderManager,
        position_tracker: PositionTracker,
        database: Database,
        ws_manager: WebSocketManager,
    ) -> None:
        self.client = client
        self.order_manager = order_manager
        self.positions = position_tracker
        self.db = database
        self.ws_manager = ws_manager

        # Timeframe for calculation (e.g., "15m", "1h")
        self.timeframe = settings.timeframe

        # Active trading pairs
        self.symbols = settings.pairs_list

        # Historical candle database cache: {symbol: [candles]}
        self.candles: dict[str, list[dict]] = {sym: [] for sym in self.symbols}

        # Instantiate strategy bots
        self.strategies: dict[str, BaseStrategy] = {
            "EMA_RSI_TREND": EmaRsiStrategy(
                order_manager=order_manager,
                client=client,
                position_tracker=position_tracker,
                db=database,
            ),
            "BB_RSI_REVERSION": BbRsiStrategy(
                order_manager=order_manager,
                client=client,
                position_tracker=position_tracker,
                db=database,
            ),
            "SUPERTREND_MACD": SupertrendMacdStrategy(
                order_manager=order_manager,
                client=client,
                position_tracker=position_tracker,
                db=database,
            ),
        }

        # Enable defaults from settings
        if settings.auto_trading_enabled:
            self.strategies["EMA_RSI_TREND"].enabled = True

    async def initialize(self) -> None:
        """Fetch historical candles via REST API to pre-fill strategy buffers."""
        logger.info(f"Syncing past candle history (Timeframe: {self.timeframe}) for {len(self.symbols)} symbols...")
        for symbol in self.symbols:
            try:
                klines = await self.client.get_klines(symbol, interval=self.timeframe, limit=100)
                formatted_candles = []
                for k in klines:
                    formatted_candles.append({
                        "time": k[0],
                        "open": float(k[1]),
                        "high": float(k[2]),
                        "low": float(k[3]),
                        "close": float(k[4]),
                        "volume": float(k[5]),
                    })
                self.candles[symbol] = formatted_candles
                logger.info(f"Pre-loaded {len(formatted_candles)} candles for {symbol}")
            except Exception as e:
                logger.error(f"Failed to pre-load historical candles for {symbol}: {e}")

        # Load configs (enabled & allocation) from database
        try:
            configs = await self.db.get_strategy_configs()
            for name, config in configs.items():
                if name in self.strategies:
                    self.strategies[name].enabled = config["enabled"]
                    self.strategies[name].allocation = config["allocation"]
            logger.info("Loaded strategy configurations from database")
        except Exception as e:
            logger.error(f"Failed to load strategy configs on startup: {e}")

        # Update initial strategy metrics from db
        for strategy in self.strategies.values():
            await strategy.update_performance_metrics()

    async def handle_websocket_kline(self, event_data: dict) -> None:
        """Route incoming websocket kline updates to correct symbol buffers."""
        symbol = event_data.get("s")
        k = event_data.get("k")
        if not symbol or not k or symbol not in self.symbols:
            return

        # Check if the kline interval matches our strategy timeframe
        if k.get("i") != self.timeframe:
            return

        # Format candle data
        candle = {
            "time": k.get("t"),
            "open": float(k.get("o")),
            "high": float(k.get("h")),
            "low": float(k.get("l")),
            "close": float(k.get("c")),
            "volume": float(k.get("v")),
        }

        closed = k.get("x", False)

        buffer = self.candles.get(symbol, [])
        
        if len(buffer) == 0:
            buffer.append(candle)
        else:
            # If the timestamp matches the last candle, update it in place
            if buffer[-1]["time"] == candle["time"]:
                buffer[-1] = candle
            else:
                # Append new candle
                buffer.append(candle)
                # Keep cache size bounded to 150 items
                if len(buffer) > 150:
                    buffer.pop(0)

        # Trigger strategy checks ONLY when a candle closes to avoid noise
        if closed:
            logger.info(f"Candle closed for {symbol}. Evaluating strategy signals...")
            tasks = []
            for name, strategy in self.strategies.items():
                if strategy.enabled:
                    tasks.append(
                        asyncio.create_task(
                            self._execute_strategy_on_close(strategy, symbol, list(buffer))
                        )
                    )
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)

            # Broadcast updated indicators to the frontend dashboard
            await broadcaster.broadcast("indicators_update", self.get_status())

    async def _execute_strategy_on_close(self, strategy: BaseStrategy, symbol: str, buffer: list[dict]) -> None:
        try:
            await strategy.on_candle_close(symbol, buffer)
        except Exception:
            logger.exception(f"Error executing strategy {strategy.display_name} on {symbol}")

    async def toggle_strategy(self, name: str) -> dict:
        """Start or stop a specific strategy bot."""
        strategy = self.strategies.get(name)
        if not strategy:
            return {"error": True, "msg": f"Strategy {name} not found"}

        strategy.enabled = not strategy.enabled
        await self.db.save_strategy_config(name, strategy.allocation, strategy.enabled)
        logger.info(f"Strategy {strategy.display_name} has been {'STARTED' if strategy.enabled else 'STOPPED'}")

        # Broadcast update to the frontend dashboard
        asyncio.create_task(broadcaster.broadcast("strategy_toggle", {
            "name": name,
            "enabled": strategy.enabled
        }))

        return {
            "success": True,
            "name": name,
            "enabled": strategy.enabled
        }

    async def update_strategy_allocation(self, name: str, allocation: float) -> dict:
        """Update allocation limit for a specific strategy bot."""
        strategy = self.strategies.get(name)
        if not strategy:
            return {"error": True, "msg": f"Strategy {name} not found"}
        
        if allocation <= 0:
            return {"error": True, "msg": "Allocation must be greater than zero"}

        strategy.allocation = allocation
        await self.db.save_strategy_config(name, strategy.allocation, strategy.enabled)
        logger.info(f"Strategy {strategy.display_name} allocation updated to ${strategy.allocation} USDT")
        
        # Broadcast update to the frontend dashboard
        asyncio.create_task(broadcaster.broadcast("strategy_allocation", {
            "name": name,
            "allocation": strategy.allocation
        }))

        return {
            "success": True,
            "name": name,
            "allocation": strategy.allocation
        }

    def get_status(self) -> list[dict]:
        """Return status representation for all trading strategies."""
        return [s.get_status(self.symbols, self.candles) for s in self.strategies.values()]

    async def update_all_metrics(self) -> None:
        """Re-sync strategy performance win rate and PnL."""
        for strategy in self.strategies.values():
            await strategy.update_performance_metrics()
