"""FastAPI server — REST API + SSE for the web dashboard.

Provides endpoints for:
- Account info, positions, orders
- Manual trading (place/cancel orders, close positions)
- Kill switch
- Real-time streaming via Server-Sent Events
- Chart data (klines)
- Trade history and PnL
"""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

logger = logging.getLogger("bot.server")

STATIC_DIR = Path(__file__).parent / "static"
UI_DIST_DIR = Path(__file__).parents[1] / "ui" / "dist"


# ─── Request Models ──────────────────────────────────────────────────────

class PlaceOrderRequest(BaseModel):
    symbol: str
    side: str  # "BUY" or "SELL"
    order_type: str = "MARKET"  # "MARKET" or "LIMIT"
    usdt_amount: float | None = None
    quantity: float | None = None
    price: float | None = None
    stop_loss: float | None = None
    take_profit: float | None = None


class ClosePositionRequest(BaseModel):
    symbol: str


# ─── SSE Event Queue ─────────────────────────────────────────────────────

class EventBroadcaster:
    """Broadcasts events to all connected SSE clients."""

    def __init__(self) -> None:
        self._queues: list[asyncio.Queue] = []

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        self._queues.append(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        try:
            self._queues.remove(q)
        except ValueError:
            pass

    async def broadcast(self, event: str, data: Any) -> None:
        payload = json.dumps({"event": event, "data": data})
        dead = []
        for q in self._queues:
            try:
                q.put_nowait(payload)
            except asyncio.QueueFull:
                dead.append(q)
        for q in dead:
            self._queues.remove(q)

    @property
    def client_count(self) -> int:
        return len(self._queues)


# ─── Create App ──────────────────────────────────────────────────────────

broadcaster = EventBroadcaster()


def create_app(
    exchange_client,
    order_manager,
    position_tracker,
    risk_manager,
    database,
    ws_manager,
    strategy_manager=None,
) -> FastAPI:
    """Create the FastAPI application with all routes."""

    app = FastAPI(title="Binance Futures Bot", version="1.0.0")

    # Ensure UI dist assets directory exists to prevent FastAPI mount crash
    assets_dir = UI_DIST_DIR / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    # ─── Strategy Bots API Endpoints ─────────────────────────────────

    @app.get("/api/bots")
    async def get_bots():
        """Get status, live indicators, and performance of all strategies."""
        if not strategy_manager:
            raise HTTPException(status_code=501, detail="Strategy manager not initialized")
        await strategy_manager.update_all_metrics()
        return {"bots": strategy_manager.get_status()}

    @app.post("/api/bots/{name}/toggle")
    async def toggle_bot(name: str):
        """Start or stop a specific strategy bot."""
        if not strategy_manager:
            raise HTTPException(status_code=501, detail="Strategy manager not initialized")
        res = await strategy_manager.toggle_strategy(name)
        if res.get("error"):
            raise HTTPException(status_code=404, detail=res["msg"])
        return res

    @app.post("/api/bots/{name}/allocation")
    async def update_bot_allocation(name: str, allocation: float):
        """Update the allocation limit for a specific strategy bot."""
        if not strategy_manager:
            raise HTTPException(status_code=501, detail="Strategy manager not initialized")
        res = await strategy_manager.update_strategy_allocation(name, allocation)
        if res.get("error"):
            raise HTTPException(status_code=400, detail=res["msg"])
        return res

    @app.get("/api/bots/{name}/trades")
    async def get_bot_trades(
        name: str,
        symbol: str | None = None,
        page: int = 1,
        limit: int = 50
    ):
        """Get trade logs for a specific strategy bot (paginated)."""
        trades, total = await database.get_paginated_trades(
            strategy=name,
            symbol=symbol,
            page=page,
            limit=limit
        )
        return {"trades": trades, "total": total, "page": page, "limit": limit}

    # ─── Account Endpoints ───────────────────────────────────────────

    @app.get("/api/account")
    async def get_account():
        """Get account info: balances, margins, etc."""
        try:
            account = await exchange_client.get_account()
            # Extract key info
            assets = account.get("assets", [])
            usdt_asset = next(
                (a for a in assets if a["asset"] == "USDT"), {}
            )
            return {
                "totalWalletBalance": account.get("totalWalletBalance", "0"),
                "totalUnrealizedProfit": account.get("totalUnrealizedProfit", "0"),
                "totalMarginBalance": account.get("totalMarginBalance", "0"),
                "availableBalance": account.get("availableBalance", "0"),
                "totalPositionInitialMargin": account.get("totalPositionInitialMargin", "0"),
                "usdt": {
                    "walletBalance": usdt_asset.get("walletBalance", "0"),
                    "availableBalance": usdt_asset.get("availableBalance", "0"),
                    "unrealizedProfit": usdt_asset.get("unrealizedProfit", "0"),
                },
            }
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    @app.get("/api/balance")
    async def get_balance():
        """Get USDT balance."""
        try:
            balances = await exchange_client.get_balance()
            usdt = next((b for b in balances if b["asset"] == "USDT"), {})
            return usdt
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    # ─── Position Endpoints ──────────────────────────────────────────

    @app.get("/api/positions")
    async def get_positions():
        """Get all positions (from tracker)."""
        return {
            "positions": [
                p.to_dict() for p in position_tracker.get_open_positions()
            ],
            "totalUnrealizedPnl": round(position_tracker.total_unrealized_pnl, 4),
        }

    @app.get("/api/positions/refresh")
    async def refresh_positions():
        """Force refresh positions from Binance API."""
        try:
            data = await exchange_client.get_position_risk()
            position_tracker.update_from_rest(data)
            return {"positions": [p.to_dict() for p in position_tracker.get_open_positions()]}
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    # ─── Order Endpoints ─────────────────────────────────────────────

    @app.get("/api/orders")
    async def get_orders():
        """Get open orders from Binance (standard + algo conditional)."""
        try:
            # Fetch standard open orders
            std_orders = await exchange_client.get_open_orders()
            formatted_orders = []
            
            for o in std_orders:
                formatted_orders.append({
                    "symbol": o.get("symbol"),
                    "orderId": o.get("orderId"),
                    "clientOrderId": o.get("clientOrderId"),
                    "side": o.get("side"),
                    "type": o.get("type"),
                    "origQty": o.get("origQty"),
                    "price": float(o.get("price") or 0.0),
                    "stopPrice": float(o.get("stopPrice") or 0.0),
                    "status": o.get("status"),
                    "isAlgo": False
                })
            
            # Fetch open algo orders (Stop Loss / Take Profit)
            try:
                algo_orders = await exchange_client.get_open_algo_orders()
                for o in algo_orders:
                    formatted_orders.append({
                        "symbol": o.get("symbol"),
                        "orderId": o.get("algoId"),
                        "clientOrderId": o.get("clientAlgoId"),
                        "side": o.get("side"),
                        "type": o.get("type"),
                        "origQty": o.get("quantity"),
                        "price": float(o.get("price") or 0.0),
                        "stopPrice": float(o.get("triggerPrice") or 0.0),
                        "status": o.get("algoStatus"),
                        "isAlgo": True
                    })
            except Exception as ae:
                logger.warning(f"Failed to fetch open algo orders: {ae}")
                
            return {"orders": formatted_orders}
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    @app.post("/api/order")
    async def place_order(req: PlaceOrderRequest):
        """Place a new order via the dashboard."""
        try:
            if req.side.upper() == "BUY":
                result = await order_manager.open_long(
                    symbol=req.symbol,
                    usdt_amount=req.usdt_amount,
                    quantity=req.quantity,
                    order_type=req.order_type,
                    price=req.price,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                )
            else:
                result = await order_manager.open_short(
                    symbol=req.symbol,
                    usdt_amount=req.usdt_amount,
                    quantity=req.quantity,
                    order_type=req.order_type,
                    price=req.price,
                    stop_loss=req.stop_loss,
                    take_profit=req.take_profit,
                )

            # Broadcast update
            await broadcaster.broadcast("order_placed", result)

            # Refresh positions after order
            asyncio.create_task(_refresh_positions_delayed())

            return result
        except Exception as e:
            logger.exception("Order failed")
            raise HTTPException(status_code=400, detail=str(e))

    @app.delete("/api/order/{symbol}/{order_id}")
    async def cancel_order(symbol: str, order_id: int, is_algo: bool = False):
        """Cancel a specific order."""
        try:
            result = await exchange_client.cancel_order(symbol, order_id=order_id, is_algo=is_algo)
            await broadcaster.broadcast("order_cancelled", result)
            return result
        except Exception as e:
            raise HTTPException(status_code=400, detail=str(e))

    @app.post("/api/close-position")
    async def close_position(req: ClosePositionRequest):
        """Close a position."""
        try:
            result = await order_manager.close_position(req.symbol)
            await broadcaster.broadcast("position_closed", result)
            asyncio.create_task(_refresh_positions_delayed())
            return result
        except Exception as e:
            raise HTTPException(status_code=400, detail=str(e))

    # ─── Kill Switch ─────────────────────────────────────────────────

    @app.post("/api/kill-switch")
    async def kill_switch():
        """Emergency: close all positions and cancel all orders."""
        try:
            result = await order_manager.execute_kill_switch()
            await broadcaster.broadcast("kill_switch", result)
            asyncio.create_task(_refresh_positions_delayed())
            return result
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    @app.post("/api/kill-switch/deactivate")
    async def deactivate_kill_switch():
        """Deactivate the kill switch to resume trading."""
        risk_manager.deactivate_kill_switch()
        await broadcaster.broadcast("kill_switch_deactivated", {"status": "deactivated"})
        return {"status": "deactivated"}

    @app.post("/api/reset")
    async def reset_project():
        """Reset the project to initial state: exit all trades, clear database, and reset strategy metrics."""
        try:
            # 1. Stop all strategy bots
            if strategy_manager:
                for name, strategy in strategy_manager.strategies.items():
                    if strategy.enabled:
                        strategy.enabled = False
                        await database.save_strategy_config(name, strategy.allocation, False)
            
            # 2. Close positions and cancel orders via Kill Switch
            kill_result = await order_manager.execute_kill_switch()
            
            # 3. Deactivate risk kill switch block to allow fresh trading
            risk_manager.deactivate_kill_switch()
            
            # 4. Truncate/reset database logs (trades, orders, daily_pnl)
            await database.reset_database()
            
            # 5. Reset strategy metrics in memory
            if strategy_manager:
                await strategy_manager.update_all_metrics()
                
            # 6. Broadcast updates
            await broadcaster.broadcast("kill_switch_deactivated", {"status": "deactivated"})
            await broadcaster.broadcast("positions_update", [])
            await broadcaster.broadcast("order_update", {})
            
            return {
                "success": True,
                "msg": "Project reset successfully. All trades exited, configs default-initialized, and databases cleared.",
                "kill_switch_result": kill_result
            }
        except Exception as e:
            logger.exception("Reset failed")
            raise HTTPException(status_code=500, detail=f"Reset failed: {str(e)}")

    # ─── Risk ────────────────────────────────────────────────────────

    @app.get("/api/risk")
    async def get_risk_status():
        """Get current risk management status."""
        return risk_manager.get_status()

    # ─── Chart Data ──────────────────────────────────────────────────

    @app.get("/api/klines/{symbol}")
    async def get_klines(symbol: str, interval: str = "1h", limit: int = 100):
        """Get candlestick data for charts."""
        try:
            klines = await exchange_client.get_klines(
                symbol=symbol.upper(), interval=interval, limit=limit
            )
            # Format for lightweight-charts
            formatted = []
            for k in klines:
                formatted.append({
                    "time": k[0] // 1000,  # Convert ms to seconds
                    "open": float(k[1]),
                    "high": float(k[2]),
                    "low": float(k[3]),
                    "close": float(k[4]),
                    "volume": float(k[5]),
                })
            return {"klines": formatted}
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    # ─── Trade History & PnL ─────────────────────────────────────────

    @app.get("/api/trades")
    async def get_trade_history(
        strategy: str | None = None,
        symbol: str | None = None,
        page: int = 1,
        limit: int = 50
    ):
        """Get trade history from database (paginated)."""
        trades, total = await database.get_paginated_trades(
            strategy=strategy,
            symbol=symbol,
            page=page,
            limit=limit
        )
        return {"trades": trades, "total": total, "page": page, "limit": limit}

    @app.get("/api/pnl/history")
    async def get_pnl_history():
        """Get historical P&L points for the chart."""
        history = await database.get_pnl_history()
        return {"history": history}

    @app.get("/api/pnl")
    async def get_pnl():
        """Get PnL summary."""
        total = await database.get_total_pnl()
        daily = await database.get_daily_pnl(30)
        return {
            "total": total,
            "daily": daily,
            "risk": risk_manager.get_status(),
        }

    # ─── Market Data ─────────────────────────────────────────────────

    @app.get("/api/prices")
    async def get_prices():
        """Get current prices for all trading pairs."""
        from config import settings
        try:
            prices = {}
            for symbol in settings.pairs_list:
                ticker = await exchange_client.get_ticker_price(symbol)
                prices[symbol] = float(ticker["price"])
            return {"prices": prices}
        except Exception as e:
            raise HTTPException(status_code=500, detail=str(e))

    @app.get("/api/config")
    async def get_config():
        """Get bot configuration (non-sensitive)."""
        from config import settings
        return {
            "tradingMode": settings.trading_mode,
            "pairs": settings.pairs_list,
            "leverage": settings.default_leverage,
            "maxPositionUsdt": settings.max_position_usdt,
            "maxOpenPositions": settings.max_open_positions,
        }

    # ─── Server-Sent Events ──────────────────────────────────────────

    @app.get("/api/stream")
    async def sse_stream(request: Request):
        """Real-time event stream for the dashboard."""

        async def event_generator():
            queue = broadcaster.subscribe()
            try:
                # Send initial connection event
                yield f"data: {json.dumps({'event': 'connected', 'data': {}})}\n\n"

                while True:
                    # Check if client disconnected
                    if await request.is_disconnected():
                        break

                    try:
                        payload = await asyncio.wait_for(queue.get(), timeout=15)
                        yield f"data: {payload}\n\n"
                    except asyncio.TimeoutError:
                        # Send keepalive
                        yield ": keepalive\n\n"

            finally:
                broadcaster.unsubscribe(queue)

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    # ─── SPA Fallback ────────────────────────────────────────────────

    @app.get("/{path:path}", response_class=HTMLResponse)
    async def spa_fallback(request: Request, path: str):
        """Serve the React SPA index.html for all non-API GET requests."""
        # Avoid catching API paths
        if path.startswith("api/") or path.startswith("stream"):
            raise HTTPException(status_code=404, detail="Not Found")

        file_path = UI_DIST_DIR / path
        if file_path.exists() and file_path.is_file():
            return FileResponse(file_path)

        index_path = UI_DIST_DIR / "index.html"
        if index_path.exists():
            return HTMLResponse(content=index_path.read_text())

        return HTMLResponse(
            content="""
            <html>
                <head><title>UI Not Compiled</title></head>
                <body style="background-color:#0B0E11; color:#EAECEF; font-family:sans-serif; text-align:center; padding-top:100px;">
                    <h1>Vite React SPA is not built yet</h1>
                    <p>Please run <code>npm run build</code> inside the <code>ui/</code> folder.</p>
                </body>
            </html>
            """,
            status_code=503
        )

    # ─── Helpers ─────────────────────────────────────────────────────

    async def _refresh_positions_delayed():
        """Refresh positions after a short delay (let Binance process)."""
        await asyncio.sleep(1)
        try:
            data = await exchange_client.get_position_risk()
            position_tracker.update_from_rest(data)
            positions = [p.to_dict() for p in position_tracker.get_open_positions()]
            await broadcaster.broadcast("positions_update", positions)
        except Exception:
            logger.exception("Failed to refresh positions")

    return app
