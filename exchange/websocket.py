"""WebSocket manager for Binance Futures real-time data streams.

Handles:
- Market data streams (mark price, klines, tickers)
- User data streams (order updates, position changes, account updates)
- Auto-reconnection with exponential backoff
- Listen key keepalive (every 30 minutes)
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Callable, Coroutine

import websockets
from websockets.asyncio.client import ClientConnection

from config import settings

logger = logging.getLogger("bot.websocket")

# Type for async callback functions
Callback = Callable[[dict[str, Any]], Coroutine[Any, Any, None]]


class WebSocketManager:
    """Manages WebSocket connections to Binance Futures streams."""

    def __init__(self) -> None:
        self.ws_base_url = settings.ws_base_url
        self._connections: dict[str, ClientConnection] = {}
        self._tasks: list[asyncio.Task] = []
        self._running = False
        self._callbacks: dict[str, list[Callback]] = {}
        self._reconnect_delay = 1  # seconds, will increase on failures

    # ─── Event System ────────────────────────────────────────────────────

    def on(self, event: str, callback: Callback) -> None:
        """Register a callback for a specific event type.

        Events:
          - "markPrice"     — mark price updates
          - "kline"         — candlestick updates
          - "ticker"        — 24hr ticker
          - "ORDER_TRADE_UPDATE" — order fills/updates
          - "ACCOUNT_UPDATE"     — position/balance changes
          - "connected"     — websocket connected
          - "disconnected"  — websocket disconnected
        """
        if event not in self._callbacks:
            self._callbacks[event] = []
        self._callbacks[event].append(callback)

    async def _emit(self, event: str, data: dict[str, Any]) -> None:
        """Emit an event to all registered callbacks."""
        for cb in self._callbacks.get(event, []):
            try:
                await cb(data)
            except Exception:
                logger.exception(f"Error in callback for event {event}")

    # ─── Market Streams ──────────────────────────────────────────────────

    async def subscribe_market_streams(self, symbols: list[str]) -> None:
        """Subscribe to market data streams for given symbols."""
        streams = []
        for sym in symbols:
            s = sym.lower()
            streams.append(f"{s}@markPrice@1s")
            streams.append(f"{s}@kline_1m")
            streams.append(f"{s}@ticker")

        stream_path = "/".join(streams)
        url = f"{self.ws_base_url}/stream?streams={stream_path}"

        self._tasks.append(
            asyncio.create_task(
                self._connect_loop("market", url),
                name="ws-market",
            )
        )
        logger.info(f"Subscribing to market streams for {len(symbols)} symbols")

    # ─── User Data Stream ────────────────────────────────────────────────

    async def subscribe_user_data(self, listen_key: str) -> None:
        """Subscribe to user data stream (orders, positions, account)."""
        url = f"{self.ws_base_url}/ws/{listen_key}"
        self._tasks.append(
            asyncio.create_task(
                self._connect_loop("user_data", url),
                name="ws-user-data",
            )
        )
        logger.info("Subscribing to user data stream")

    # ─── Connection Loop ─────────────────────────────────────────────────

    async def _connect_loop(self, name: str, url: str) -> None:
        """Persistent connection loop with auto-reconnect."""
        self._running = True
        delay = 1

        while self._running:
            try:
                logger.info(f"[{name}] Connecting to {url[:80]}...")
                async with websockets.connect(
                    url,
                    ping_interval=20,
                    ping_timeout=10,
                    close_timeout=5,
                ) as ws:
                    self._connections[name] = ws
                    delay = 1  # Reset delay on successful connection
                    logger.info(f"[{name}] Connected!")
                    await self._emit("connected", {"stream": name})

                    async for message in ws:
                        try:
                            data = json.loads(message)
                            await self._handle_message(name, data)
                        except json.JSONDecodeError:
                            logger.warning(f"[{name}] Invalid JSON: {message[:100]}")

            except websockets.ConnectionClosed as e:
                logger.warning(f"[{name}] Connection closed: {e}")
            except (OSError, asyncio.TimeoutError) as e:
                logger.warning(f"[{name}] Connection error: {e}")
            except Exception:
                logger.exception(f"[{name}] Unexpected error")
            finally:
                self._connections.pop(name, None)
                await self._emit("disconnected", {"stream": name})

            if self._running:
                logger.info(f"[{name}] Reconnecting in {delay}s...")
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30)  # Exponential backoff, max 30s

    async def _handle_message(self, stream_name: str, data: dict) -> None:
        """Route incoming messages to appropriate callbacks."""
        if stream_name.startswith("market"):
            # Combined stream format: {"stream": "...", "data": {...}}
            stream = data.get("stream", "")
            payload = data.get("data", data)

            if "@markPrice" in stream:
                await self._emit("markPrice", payload)
            elif "@kline" in stream:
                await self._emit("kline", payload)
            elif "@ticker" in stream:
                await self._emit("ticker", payload)

        elif stream_name == "user_data":
            event_type = data.get("e", "")
            if event_type == "ORDER_TRADE_UPDATE":
                await self._emit("ORDER_TRADE_UPDATE", data)
            elif event_type == "ALGO_UPDATE":
                await self._emit("ALGO_UPDATE", data)
            elif event_type == "ACCOUNT_UPDATE":
                await self._emit("ACCOUNT_UPDATE", data)
            elif event_type == "listenKeyExpired":
                logger.warning("Listen key expired! Will need to recreate.")
                await self._emit("listenKeyExpired", data)
            else:
                logger.debug(f"User data event: {event_type}")

    # ─── Lifecycle ───────────────────────────────────────────────────────

    async def stop(self) -> None:
        """Stop all WebSocket connections."""
        self._running = False

        # Close all connections
        for name, ws in list(self._connections.items()):
            try:
                await ws.close()
            except Exception:
                pass
        self._connections.clear()

        # Cancel all tasks
        for task in self._tasks:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._tasks.clear()

        logger.info("All WebSocket connections stopped")

    @property
    def is_connected(self) -> bool:
        """Check if any WebSocket is connected."""
        return bool(self._connections)
