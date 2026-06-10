"""Binance USDS-M Futures REST API client.

Handles all authenticated and public requests to the Binance Futures API
including HMAC-SHA256 signature generation, timestamp sync, and rate limiting.
"""

from __future__ import annotations

import hashlib
import hmac
import time
import asyncio
import logging
from typing import Any
from urllib.parse import urlencode

import httpx

from config import settings

logger = logging.getLogger("bot.exchange")


class BinanceClientError(Exception):
    """Raised when Binance returns an error response."""

    def __init__(self, status_code: int, code: int, msg: str):
        self.status_code = status_code
        self.code = code
        self.msg = msg
        super().__init__(f"Binance API error {code}: {msg} (HTTP {status_code})")


class BinanceClient:
    """Async client for Binance USDS-Margined Futures REST API."""

    def __init__(self) -> None:
        self.base_url = settings.base_url
        self.api_key = settings.binance_api_key
        self.api_secret = settings.binance_api_secret
        self._time_offset: int = 0  # ms offset between local and server time
        self._exchange_info: dict[str, Any] | None = None
        self._symbol_info: dict[str, dict] = {}
        self._client: httpx.AsyncClient | None = None
        self._price_cache: dict[str, float] = {}
        # Rate limiting
        self._request_weight_used: int = 0
        self._order_count_10s: int = 0
        self._order_count_1m: int = 0

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                base_url=self.base_url,
                headers={"X-MBX-APIKEY": self.api_key},
                timeout=httpx.Timeout(10.0, connect=5.0),
            )
        return self._client

    async def close(self) -> None:
        """Close the HTTP client."""
        if self._client and not self._client.is_closed:
            await self._client.aclose()

    # ─── Signature ──────────────────────────────────────────────────────

    def _sign(self, params: dict[str, Any]) -> dict[str, Any]:
        """Add timestamp and HMAC-SHA256 signature to request params."""
        params["timestamp"] = int(time.time() * 1000) + self._time_offset
        params["recvWindow"] = 5000
        query_string = urlencode(params)
        signature = hmac.new(
            self.api_secret.encode("utf-8"),
            query_string.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        params["signature"] = signature
        return params

    # ─── HTTP Methods ───────────────────────────────────────────────────

    async def _request(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None = None,
        signed: bool = False,
    ) -> Any:
        """Make an HTTP request to Binance API."""
        client = await self._get_client()
        params = params or {}

        # Remove None values
        params = {k: v for k, v in params.items() if v is not None}

        if signed:
            params = self._sign(params)

        try:
            if method == "GET":
                resp = await client.get(path, params=params)
            elif method == "POST":
                resp = await client.post(path, params=params)
            elif method == "PUT":
                resp = await client.put(path, params=params)
            elif method == "DELETE":
                resp = await client.delete(path, params=params)
            else:
                raise ValueError(f"Unknown method: {method}")

            # Update rate limit tracking from headers
            self._update_rate_limits(resp.headers)

            if resp.status_code == 429:
                logger.warning("Rate limited! Backing off for 10 seconds...")
                await asyncio.sleep(10)
                return await self._request(method, path, params, signed=False)

            if resp.status_code >= 400:
                try:
                    data = resp.json()
                    raise BinanceClientError(
                        resp.status_code,
                        data.get("code", -1),
                        data.get("msg", "Unknown error"),
                    )
                except (ValueError, KeyError):
                    raise BinanceClientError(
                        resp.status_code, -1, resp.text
                    )

            return resp.json()

        except httpx.TimeoutException:
            logger.error(f"Request timeout: {method} {path}")
            raise
        except httpx.ConnectError:
            logger.error(f"Connection error: {method} {path}")
            raise

    def _update_rate_limits(self, headers: httpx.Headers) -> None:
        """Track rate limit usage from response headers."""
        weight = headers.get("x-mbx-used-weight-1m")
        if weight:
            self._request_weight_used = int(weight)
        order_10s = headers.get("x-mbx-order-count-10s")
        if order_10s:
            self._order_count_10s = int(order_10s)
        order_1m = headers.get("x-mbx-order-count-1m")
        if order_1m:
            self._order_count_1m = int(order_1m)

    # ─── Public Endpoints ───────────────────────────────────────────────

    async def ping(self) -> bool:
        """Test connectivity to Binance."""
        await self._request("GET", "/fapi/v1/ping")
        return True

    async def get_server_time(self) -> int:
        """Get Binance server time and compute offset."""
        data = await self._request("GET", "/fapi/v1/time")
        server_time = data["serverTime"]
        local_time = int(time.time() * 1000)
        self._time_offset = server_time - local_time
        logger.info(f"Time offset: {self._time_offset}ms")
        return server_time

    async def get_exchange_info(self) -> dict[str, Any]:
        """Get exchange info including symbol rules."""
        data = await self._request("GET", "/fapi/v1/exchangeInfo")
        self._exchange_info = data
        # Cache symbol info for quick lookup
        for sym in data.get("symbols", []):
            self._symbol_info[sym["symbol"]] = sym
        return data

    def get_symbol_info(self, symbol: str) -> dict[str, Any] | None:
        """Get cached symbol info (call get_exchange_info first)."""
        return self._symbol_info.get(symbol)

    def get_price_precision(self, symbol: str) -> int:
        """Get price precision (decimal places) for a symbol."""
        info = self._symbol_info.get(symbol)
        if not info:
            return 2
        return info.get("pricePrecision", 2)

    def get_quantity_precision(self, symbol: str) -> int:
        """Get quantity precision (decimal places) for a symbol."""
        info = self._symbol_info.get(symbol)
        if not info:
            return 3
        return info.get("quantityPrecision", 3)

    def set_cached_price(self, symbol: str, price: float) -> None:
        """Update the local price cache (e.g. from WebSocket)."""
        self._price_cache[symbol] = price

    async def get_ticker_price(self, symbol: str | None = None) -> Any:
        """Get latest price for a symbol or all symbols."""
        params = {}
        if symbol:
            params["symbol"] = symbol
        
        try:
            res = await self._request("GET", "/fapi/v1/ticker/price", params)
            if symbol and isinstance(res, dict) and "price" in res:
                self._price_cache[symbol] = float(res["price"])
            elif isinstance(res, list):
                for item in res:
                    sym = item.get("symbol")
                    p = item.get("price")
                    if sym and p:
                        self._price_cache[sym] = float(p)
            return res
        except Exception as e:
            if symbol and symbol in self._price_cache:
                logger.warning(f"REST price fetch failed for {symbol}: {e}. Falling back to cached price: {self._price_cache[symbol]}")
                return {"symbol": symbol, "price": str(self._price_cache[symbol])}
            raise

    async def get_mark_price(self, symbol: str | None = None) -> Any:
        """Get mark price and funding rate."""
        params = {}
        if symbol:
            params["symbol"] = symbol
        return await self._request("GET", "/fapi/v1/premiumIndex", params)

    async def get_klines(
        self,
        symbol: str,
        interval: str = "1h",
        limit: int = 100,
    ) -> list:
        """Get candlestick/kline data."""
        params = {"symbol": symbol, "interval": interval, "limit": limit}
        return await self._request("GET", "/fapi/v1/klines", params)

    async def get_ticker_24hr(self, symbol: str | None = None) -> Any:
        """Get 24hr ticker statistics."""
        params = {}
        if symbol:
            params["symbol"] = symbol
        return await self._request("GET", "/fapi/v1/ticker/24hr", params)

    # ─── Account Endpoints (Signed) ─────────────────────────────────────

    async def get_account(self) -> dict[str, Any]:
        """Get current account information (V3)."""
        return await self._request("GET", "/fapi/v3/account", signed=True)

    async def get_balance(self) -> list[dict]:
        """Get futures account balance (V3)."""
        return await self._request("GET", "/fapi/v3/balance", signed=True)

    async def get_position_risk(self, symbol: str | None = None) -> list[dict]:
        """Get current position information."""
        params = {}
        if symbol:
            params["symbol"] = symbol
        return await self._request(
            "GET", "/fapi/v2/positionRisk", params, signed=True
        )

    async def get_income_history(
        self,
        symbol: str | None = None,
        income_type: str | None = None,
        limit: int = 100,
    ) -> list[dict]:
        """Get income history (realized PnL, commission, etc.)."""
        params = {"limit": limit}
        if symbol:
            params["symbol"] = symbol
        if income_type:
            params["incomeType"] = income_type
        return await self._request(
            "GET", "/fapi/v1/income", params, signed=True
        )

    # ─── Trade Endpoints (Signed) ────────────────────────────────────────

    async def place_order(
        self,
        symbol: str,
        side: str,
        order_type: str,
        quantity: float | None = None,
        price: float | None = None,
        stop_price: float | None = None,
        close_position: bool | None = None,
        reduce_only: bool | None = None,
        time_in_force: str | None = None,
        new_client_order_id: str | None = None,
        position_side: str = "BOTH",
    ) -> dict[str, Any]:
        """Place a new order (standard or conditional algo order)."""
        is_algo = order_type in ["STOP_MARKET", "TAKE_PROFIT_MARKET", "STOP", "TAKE_PROFIT", "TRAILING_STOP_MARKET"]
        
        if is_algo:
            # Route to /fapi/v1/algoOrder
            params: dict[str, Any] = {
                "symbol": symbol,
                "side": side,
                "algoType": "CONDITIONAL",
                "type": order_type,
                "positionSide": position_side,
            }
            
            if stop_price is not None:
                price_precision = self.get_price_precision(symbol)
                params["triggerPrice"] = f"{stop_price:.{price_precision}f}"
                
            if quantity is not None and not close_position:
                qty_precision = self.get_quantity_precision(symbol)
                params["quantity"] = f"{quantity:.{qty_precision}f}"
                
            if price is not None:
                price_precision = self.get_price_precision(symbol)
                params["price"] = f"{price:.{price_precision}f}"
                
            if close_position is not None:
                params["closePosition"] = str(close_position).lower()
                
            if reduce_only is not None:
                params["reduceOnly"] = str(reduce_only).lower()
                
            if time_in_force:
                params["timeInForce"] = time_in_force
            else:
                # Required for algo orders
                params["timeInForce"] = "GTE_GTC"

            # Use CONTRACT_PRICE (Last Price) so SL/TP triggers based on actual traded market price (chart price)
            params["workingType"] = "CONTRACT_PRICE"
                
            logger.info(f"Placing algo order: {side} {order_type} {symbol} trigger={stop_price} workingType=CONTRACT_PRICE")
            try:
                result = await self._request("POST", "/fapi/v1/algoOrder", params, signed=True)
                logger.info(f"Algo order placed successfully: algoId={result.get('algoId', result.get('orderId', 'unknown'))}")
                return result
            except BinanceClientError as e:
                logger.error(f"Algo order FAILED for {symbol} {side} {order_type} at trigger={stop_price}: code={e.code} msg={e.msg}")
                raise
            
        else:
            # Route to standard /fapi/v1/order
            params: dict[str, Any] = {
                "symbol": symbol,
                "side": side,
                "type": order_type,
                "positionSide": position_side,
            }

            if quantity is not None:
                qty_precision = self.get_quantity_precision(symbol)
                params["quantity"] = f"{quantity:.{qty_precision}f}"

            if price is not None:
                price_precision = self.get_price_precision(symbol)
                params["price"] = f"{price:.{price_precision}f}"

            if stop_price is not None:
                price_precision = self.get_price_precision(symbol)
                params["stopPrice"] = f"{stop_price:.{price_precision}f}"

            if close_position is not None:
                params["closePosition"] = str(close_position).lower()

            if reduce_only is not None:
                params["reduceOnly"] = str(reduce_only).lower()

            if time_in_force:
                params["timeInForce"] = time_in_force

            if new_client_order_id:
                params["newClientOrderId"] = new_client_order_id

            params["newOrderRespType"] = "RESULT"

            logger.info(f"Placing standard order: {side} {order_type} {symbol} qty={quantity}")
            return await self._request("POST", "/fapi/v1/order", params, signed=True)

    async def cancel_order(
        self, symbol: str, order_id: int | None = None,
        client_order_id: str | None = None,
        is_algo: bool = False,
    ) -> dict[str, Any]:
        """Cancel an open standard or algo order."""
        params: dict[str, Any] = {"symbol": symbol}
        if is_algo:
            if order_id:
                params["algoId"] = order_id
            if client_order_id:
                params["clientAlgoId"] = client_order_id
            return await self._request("DELETE", "/fapi/v1/algoOrder", params, signed=True)
        else:
            if order_id:
                params["orderId"] = order_id
            if client_order_id:
                params["origClientOrderId"] = client_order_id
            return await self._request("DELETE", "/fapi/v1/order", params, signed=True)

    async def cancel_all_orders(self, symbol: str) -> dict[str, Any]:
        """Cancel all open standard and algo orders for a symbol."""
        res = {}
        try:
            res = await self._request(
                "DELETE", "/fapi/v1/allOpenOrders",
                {"symbol": symbol}, signed=True
            )
        except Exception as e:
            logger.warning(f"Failed to cancel standard open orders for {symbol}: {e}")
            
        try:
            algo_res = await self._request(
                "DELETE", "/fapi/v1/algoOpenOrders",
                {"symbol": symbol}, signed=True
            )
            res["algoResult"] = algo_res
        except Exception as e:
            logger.warning(f"Failed to cancel algo open orders for {symbol}: {e}")
            
        return res

    async def get_open_orders(self, symbol: str | None = None) -> list[dict]:
        """Get all open orders."""
        params = {}
        if symbol:
            params["symbol"] = symbol
        return await self._request(
            "GET", "/fapi/v1/openOrders", params, signed=True
        )

    async def get_open_algo_orders(self, symbol: str | None = None) -> list[dict]:
        """Get open algo orders (conditional SL/TP)."""
        params = {}
        if symbol:
            params["symbol"] = symbol
        try:
            res = await self._request(
                "GET", "/fapi/v1/openAlgoOrders", params, signed=True
            )
            if isinstance(res, dict) and "orders" in res:
                return res["orders"]
            return []
        except Exception as e:
            logger.warning(f"Failed to fetch open algo orders: {e}")
            return []

    async def get_all_orders(
        self, symbol: str, limit: int = 50
    ) -> list[dict]:
        """Get all orders (open, filled, cancelled)."""
        return await self._request(
            "GET", "/fapi/v1/allOrders",
            {"symbol": symbol, "limit": limit}, signed=True
        )

    # ─── Account Configuration (Signed) ──────────────────────────────────

    async def set_leverage(self, symbol: str, leverage: int) -> dict:
        """Set leverage for a symbol."""
        return await self._request(
            "POST", "/fapi/v1/leverage",
            {"symbol": symbol, "leverage": leverage}, signed=True
        )

    async def set_margin_type(self, symbol: str, margin_type: str) -> dict:
        """Set margin type: ISOLATED or CROSSED."""
        try:
            return await self._request(
                "POST", "/fapi/v1/marginType",
                {"symbol": symbol, "marginType": margin_type}, signed=True
            )
        except BinanceClientError as e:
            # -4046 means "No need to change margin type" — this is fine
            if e.code == -4046:
                return {"msg": "No change needed"}
            raise

    async def get_position_mode(self) -> dict:
        """Get current position mode (one-way or hedge)."""
        return await self._request(
            "GET", "/fapi/v1/positionSide/dual", signed=True
        )

    async def set_position_mode(self, dual_side: bool) -> dict:
        """Set position mode. dual_side=True for hedge mode."""
        try:
            return await self._request(
                "POST", "/fapi/v1/positionSide/dual",
                {"dualSidePosition": str(dual_side).lower()}, signed=True
            )
        except BinanceClientError as e:
            # -4059 means "No need to change position side" — this is fine
            if e.code == -4059:
                return {"msg": "No change needed"}
            raise

    # ─── User Data Stream ────────────────────────────────────────────────

    async def create_listen_key(self) -> str:
        """Create a listen key for user data stream."""
        data = await self._request("POST", "/fapi/v1/listenKey", signed=True)
        return data["listenKey"]

    async def keepalive_listen_key(self) -> None:
        """Keep-alive the listen key (must be called every 30 min)."""
        await self._request("PUT", "/fapi/v1/listenKey", signed=True)

    async def close_listen_key(self) -> None:
        """Close the listen key."""
        await self._request("DELETE", "/fapi/v1/listenKey", signed=True)
