"""Main entry point for the Binance Futures Trading Bot.

Initializes the exchange client, websocket manager, database,
risk manager, position tracker, orders manager, and strategy manager,
then starts the FastAPI server.
"""

from __future__ import annotations

import asyncio
import logging
import sys
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI

from config import settings
from database.db import Database
from exchange.client import BinanceClient
from exchange.websocket import WebSocketManager
from trading.position_tracker import PositionTracker
from trading.risk_manager import RiskManager
from trading.order_manager import OrderManager
from trading.strategy_manager import StrategyManager
from server.app import create_app, broadcaster

# ─── Setup Logging ──────────────────────────────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[
        logging.StreamHandler(sys.stdout)
    ]
)
logger = logging.getLogger("bot.main")

# ─── Global Bot Instances ───────────────────────────────────────────────────

client = BinanceClient()
database = Database()
risk_manager = RiskManager()
position_tracker = PositionTracker()
ws_manager = WebSocketManager()
order_manager = OrderManager(
    client=client,
    risk_manager=risk_manager,
    position_tracker=position_tracker
)
strategy_manager = StrategyManager(
    client=client,
    order_manager=order_manager,
    position_tracker=position_tracker,
    database=database,
    ws_manager=ws_manager
)

# ─── WebSocket Callback Handlers ────────────────────────────────────────────

async def on_mark_price(data: dict) -> None:
    """Handle real-time mark price updates from Binance."""
    symbol = data.get("s")
    if not symbol:
        return
    price = float(data.get("p", 0))
    position_tracker.update_mark_price(symbol, price)
    client.set_cached_price(symbol, price)
    
    # Local SL/TP failsafe monitoring: emergency exit if price crossed thresholds
    for pos in list(position_tracker.get_open_positions()):
        if pos.symbol != symbol or pos.exit_in_progress:
            continue
            
        hit_sl = False
        hit_tp = False
        
        if pos.side == "LONG":
            if pos.stop_loss > 0 and price <= pos.stop_loss:
                hit_sl = True
            elif pos.take_profit > 0 and price >= pos.take_profit:
                hit_tp = True
        elif pos.side == "SHORT":
            if pos.stop_loss > 0 and price >= pos.stop_loss:
                hit_sl = True
            elif pos.take_profit > 0 and price <= pos.take_profit:
                hit_tp = True
                
        if hit_sl or hit_tp:
            reason = "Stop Loss" if hit_sl else "Take Profit"
            logger.critical(
                f"🚨 Local monitoring triggered for {pos.symbol}: price={price:.4f} crossed {reason} (SL={pos.stop_loss:.4f}, TP={pos.take_profit:.4f}). Executing emergency exit!"
            )
            # Spawn asynchronous task to close the position immediately
            asyncio.create_task(order_manager.close_position(pos.symbol))
            
    # Broadcast to SSE clients
    await broadcaster.broadcast("price_update", {
        "symbol": symbol,
        "price": price,
        "pnl": round(position_tracker.total_unrealized_pnl, 4)
    })

async def on_kline(data: dict) -> None:
    """Handle candlestick update events."""
    symbol = data.get("s")
    k = data.get("k", {})
    if not symbol or not k:
        return
    
    await broadcaster.broadcast("kline_update", {
        "symbol": symbol,
        "interval": k.get("i"),
        "time": k.get("t", 0) // 1000,
        "open": float(k.get("o", 0)),
        "high": float(k.get("h", 0)),
        "low": float(k.get("l", 0)),
        "close": float(k.get("c", 0)),
        "volume": float(k.get("v", 0)),
        "closed": k.get("x", False)
    })

async def on_order_trade_update(data: dict) -> None:
    """Handle order updates / trade execution updates."""
    o = data.get("o", {})
    symbol = o.get("s")
    if not symbol:
        return
        
    side = o.get("S", "")
    order_type = o.get("o", "")
    status = o.get("X", "")
    qty = float(o.get("q", 0))
    price = float(o.get("p", 0))
    avg_price = float(o.get("ap", 0))
    stop_price = float(o.get("sp", 0))
    order_id = o.get("i")
    client_order_id = o.get("c", "")
    pnl = float(o.get("rp", 0))
    commission = float(o.get("n", 0))

    logger.info(f"WS Order Update: {symbol} {side} {status} qty={qty} avgPrice={avg_price} PnL={pnl}")

    # Look up the current position's strategy and SL/TP prices (before potential close reset)
    pos = position_tracker.get_position(symbol)
    pos_strategy = pos.strategy if pos else "manual"
    pos_sl = pos.stop_loss if pos else 0.0
    pos_tp = pos.take_profit if pos else 0.0

    # Determine which strategy executed the order based on client_order_id prefix
    strategy = 'manual'
    if client_order_id.startswith("ema_"):
        strategy = 'EMA_RSI_TREND'
    elif client_order_id.startswith("bb_"):
        strategy = 'BB_RSI_REVERSION'
    elif client_order_id.startswith("sup_"):
        strategy = 'SUPERTREND_MACD'

    # Determine if it's an exit order (reduce-only flag or non-zero realized pnl)
    is_reduce_only = o.get("R", False)
    is_exit = is_reduce_only or pnl != 0

    # If this order is an exit/manual close/SL/TP but the position belongs to a strategy,
    # attribute the exit order & trade to that strategy
    if is_exit and strategy == 'manual' and pos_strategy != 'manual':
        strategy = pos_strategy

    # If the order successfully filled, bind the strategy to the position (for entry orders)
    if status == "FILLED" and pos and not is_exit:
        pos.strategy = strategy

    # Log order to DB
    await database.log_order(
        symbol=symbol,
        side=side,
        order_type=order_type,
        status=status,
        quantity=qty,
        price=price if price > 0 else avg_price,
        stop_price=stop_price if stop_price > 0 else None,
        order_id=order_id,
        client_order_id=client_order_id,
        strategy=strategy,
    )

    if status == "FILLED":
        # Log trade to DB
        await database.log_trade(
            symbol=symbol,
            side=side,
            order_type=order_type,
            quantity=qty,
            price=avg_price,
            realized_pnl=pnl,
            commission=commission,
            order_id=order_id,
            client_order_id=client_order_id,
            strategy=strategy,
            stop_loss=pos_sl,
            take_profit=pos_tp,
        )
        if pnl != 0:
            risk_manager.record_pnl(pnl)

        # Proactively update strategy performance stats in memory
        try:
            await strategy_manager.update_all_metrics()
            logger.info("Real-time strategy performance metrics updated.")
        except Exception as metric_err:
            logger.error(f"Failed to update strategy metrics: {metric_err}")

        # Take immediate P&L snapshot on trade fill to update chart instantly
        try:
            total_pnl_summary = await database.get_total_pnl()
            realized_pnl = (total_pnl_summary.get("total_pnl") or 0.0) - (total_pnl_summary.get("total_commission") or 0.0)
            unrealized_pnl = position_tracker.total_unrealized_pnl
            total_pnl = realized_pnl + unrealized_pnl
            await database.log_pnl_snapshot(realized_pnl, unrealized_pnl, total_pnl)
            
            # Broadcast update immediately
            pnl_history = await database.get_pnl_history()
            await broadcaster.broadcast("pnl_history_update", {
                "history": pnl_history,
                "current": {
                    "realized": realized_pnl,
                    "unrealized": unrealized_pnl,
                    "total": total_pnl
                }
            })
        except Exception as snap_err:
            logger.error(f"Failed to record immediate trade PnL snapshot: {snap_err}")

        # If the position is now closed, clean up strategy state on position and cancel orders
        if not pos or not pos.is_open:
            if pos:
                pos.strategy = "manual"
                pos.stop_loss = 0.0
                pos.take_profit = 0.0
                pos.exit_in_progress = False
            position_tracker._pending_sl_tp.pop(symbol, None)
            logger.info(f"Position for {symbol} is closed/empty. Cancelling remaining open orders.")
            asyncio.create_task(client.cancel_all_orders(symbol))
        elif pos and not is_exit:
            # Entry order filled – bind the strategy name to the position
            pos.strategy = strategy

    # Broadcast update to web app
    await broadcaster.broadcast("order_update", {
        "symbol": symbol,
        "orderId": order_id,
        "status": status,
        "side": side,
        "qty": qty,
        "price": avg_price if status == "FILLED" else price,
    })

async def on_algo_update(data: dict) -> None:
    """Handle algo order updates from Binance (Stop Loss / Take Profit)."""
    o = data.get("o", {})
    symbol = o.get("s")
    if not symbol:
        return
        
    side = o.get("S", "")
    order_type = o.get("o", "")
    status = o.get("X", "")
    qty = float(o.get("q", 0))
    algo_id = o.get("aid")
    client_algo_id = o.get("caid", "")
    stop_price = float(o.get("tp") or o.get("sp") or 0.0)
    price = float(o.get("p") or 0.0)

    logger.info(f"WS Algo Order Update: {symbol} {side} {status} qty={qty} algoId={algo_id} clientAlgoId={client_algo_id}")

    # Determine strategy name from clientAlgoId prefix or active position
    pos = position_tracker.get_position(symbol)
    pos_strategy = pos.strategy if pos else "manual"

    strategy = 'manual'
    if client_algo_id.startswith("ema_"):
        strategy = 'EMA_RSI_TREND'
    elif client_algo_id.startswith("bb_"):
        strategy = 'BB_RSI_REVERSION'
    elif client_algo_id.startswith("sup_"):
        strategy = 'SUPERTREND_MACD'

    if strategy == 'manual' and pos_strategy != 'manual':
        strategy = pos_strategy

    # Log/update order in DB
    await database.log_order(
        symbol=symbol,
        side=side,
        order_type=order_type,
        status=status,
        quantity=qty,
        price=price if price > 0 else None,
        stop_price=stop_price if stop_price > 0 else None,
        order_id=algo_id,
        client_order_id=client_algo_id,
        strategy=strategy,
    )

    # Broadcast update to web app
    await broadcaster.broadcast("order_update", {
        "symbol": symbol,
        "orderId": algo_id,
        "status": status,
        "side": side,
        "qty": qty,
        "price": 0.0,
    })

async def on_account_update(data: dict) -> None:
    """Handle balance and position margin updates."""
    # Find positions that were open but are now closed, so we can clean up their open orders
    open_before = {p.symbol for p in position_tracker.get_open_positions()}

    position_tracker.update_from_ws(data)
    
    open_after = {p.symbol for p in position_tracker.get_open_positions()}
    closed_symbols = open_before - open_after
    
    for sym in closed_symbols:
        logger.info(f"Position for {sym} closed. Cancelling all remaining open orders for this pair.")
        asyncio.create_task(client.cancel_all_orders(sym))
        position_tracker._pending_sl_tp.pop(sym, None)
    
    # Broadcast positions list
    positions = [p.to_dict() for p in position_tracker.get_open_positions()]
    await broadcaster.broadcast("positions_update", positions)

    # Find USDT balance updates
    balances = data.get("a", {}).get("B", [])
    usdt_bal = next((b for b in balances if b["a"] == "USDT"), None)
    if usdt_bal:
        await broadcaster.broadcast("balance_update", {
            "walletBalance": float(usdt_bal["wb"]),
            "availableBalance": float(usdt_bal["cw"]),
        })

async def on_listen_key_expired(data: dict) -> None:
    """Handle listen key expiration by creating a new key and reconnecting user data stream."""
    logger.warning("Listen key expired! Recreating listen key...")
    try:
        new_key = await client.create_listen_key()
        
        # Cancel the existing user data connection task
        for task in list(ws_manager._tasks):
            if task.get_name() == "ws-user-data":
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
                ws_manager._tasks.remove(task)
                break
        
        # Close the connection
        ws = ws_manager._connections.pop("user_data", None)
        if ws:
            await ws.close()
            
        # Re-subscribe with new key
        await ws_manager.subscribe_user_data(new_key)
        logger.info("Re-subscribed to user data stream with new listen key")
    except Exception as e:
        logger.error(f"Failed to recreate listen key: {e}")

# ─── Lifespan Context Manager ───────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    # --- Startup ---
    logger.info("Initializing DB and loading configurations...")
    await database.initialize()
    await database.bootstrap_pnl_history_if_empty()
    
    # Sync time and get exchange metadata
    await client.get_server_time()
    await client.get_exchange_info()

    # Pre-configure leverage and margin settings on Binance Futures
    for symbol in settings.pairs_list:
        try:
            # Set leverage
            await client.set_leverage(symbol, settings.default_leverage)
            logger.info(f"Set leverage to {settings.default_leverage}x for {symbol}")
            
            # Set margin type
            await client.set_margin_type(symbol, "CROSSED")
            logger.info(f"Set margin type to CROSSED for {symbol}")
        except Exception as e:
            logger.error(f"Could not configure {symbol}: {e}")

    # Fetch and synchronize active positions from Binance REST
    try:
        positions_data = await client.get_position_risk()
        position_tracker.update_from_rest(positions_data)
        
        # Recover strategy names and stop-loss/take-profit from trade history and open algo orders
        for pos in position_tracker.get_open_positions():
            # 1. Recover strategy and SL/TP from recent trades
            recent_trades = await database.get_trades_by_symbol(pos.symbol, 1)
            if recent_trades:
                trade = recent_trades[0]
                pos.strategy = trade.get("strategy", "manual")
                logger.info(f"Recovered strategy '{pos.strategy}' for open position on {pos.symbol}")
                
                # Recover stop_loss and take_profit from trade history if stored
                sl = float(trade.get("stop_loss") or 0.0)
                tp = float(trade.get("take_profit") or 0.0)
                if sl > 0:
                    pos.stop_loss = sl
                    logger.info(f"Recovered stop_loss {sl} for {pos.symbol} from trade history")
                if tp > 0:
                    pos.take_profit = tp
                    logger.info(f"Recovered take_profit {tp} for {pos.symbol} from trade history")
            
            # 2. Recover stop_loss and take_profit from open algo orders
            algo_orders = await client.get_open_algo_orders(pos.symbol)
            for order in algo_orders:
                trig_price = float(order.get("triggerPrice", 0))
                if trig_price > 0:
                    o_type = order.get("type", "")
                    if o_type in ["STOP", "STOP_MARKET"]:
                        pos.stop_loss = trig_price
                        logger.info(f"Recovered stop_loss {trig_price} for {pos.symbol} from open algo order")
                    elif o_type in ["TAKE_PROFIT", "TAKE_PROFIT_MARKET"]:
                        pos.take_profit = trig_price
                        logger.info(f"Recovered take_profit {trig_price} for {pos.symbol} from open algo order")

            # 3. If stop_loss or take_profit still not recovered, recover from standard open orders
            if pos.stop_loss == 0.0 or pos.take_profit == 0.0:
                try:
                    open_orders = await client.get_open_orders(pos.symbol)
                    for order in open_orders:
                        o_type = order.get("type", "")
                        stop_pr = float(order.get("stopPrice", 0))
                        if stop_pr > 0:
                            if o_type in ["STOP", "STOP_MARKET"] and pos.stop_loss == 0.0:
                                pos.stop_loss = stop_pr
                                logger.info(f"Recovered stop_loss {stop_pr} for {pos.symbol} from standard open order")
                            elif o_type in ["TAKE_PROFIT", "TAKE_PROFIT_MARKET"] and pos.take_profit == 0.0:
                                pos.take_profit = stop_pr
                                logger.info(f"Recovered take_profit {stop_pr} for {pos.symbol} from standard open order")
                except Exception as e:
                    logger.warning(f"Failed to fetch standard open orders for recovery of {pos.symbol}: {e}")
                
        logger.info(f"Synchronized positions: {len(position_tracker.get_open_positions())} open")
    except Exception:
        logger.exception("Failed to load initial position state from REST")

    # Initialize Strategy Manager (Fetch past klines for technical indicators)
    await strategy_manager.initialize()

    # Set up WebSocket Listen Key
    listen_key = await client.create_listen_key()
    logger.info("Created user data listen key")

    # Hook up WebSocket callback events
    ws_manager.on("markPrice", on_mark_price)
    ws_manager.on("kline", on_kline)
    ws_manager.on("kline", strategy_manager.handle_websocket_kline) # Hook klines to strategies
    ws_manager.on("ORDER_TRADE_UPDATE", on_order_trade_update)
    ws_manager.on("ALGO_UPDATE", on_algo_update)
    ws_manager.on("ACCOUNT_UPDATE", on_account_update)
    ws_manager.on("listenKeyExpired", on_listen_key_expired)

    # Connect websockets (both default streams + strategy timeframe stream if different)
    streams = list(settings.pairs_list)
    await ws_manager.subscribe_market_streams(streams)
    
    # If strategy timeframe is not "1m" (default in subscribe_market_streams), subscribe to it!
    # Wait, websocket.py subscribes to stream: "{symbol}@kline_1m".
    # Let's check: if settings.timeframe is not "1m", we must subscribe to the timeframe-specific kline!
    # Let's add that subscription logic:
    if settings.timeframe != "1m":
        extra_streams = [f"{s.lower()}@kline_{settings.timeframe}" for s in settings.pairs_list]
        extra_url = f"{settings.ws_base_url}/stream?streams={'/'.join(extra_streams)}"
        ws_manager._tasks.append(
            asyncio.create_task(
                ws_manager._connect_loop(f"market_{settings.timeframe}", extra_url),
                name=f"ws-market-{settings.timeframe}"
            )
        )
        logger.info(f"Subscribed to extra kline streams for timeframe: {settings.timeframe}")

    await ws_manager.subscribe_user_data(listen_key)

    # Start listen key keep-alive loop
    async def keepalive_loop():
        while True:
            try:
                await asyncio.sleep(1800) # every 30 minutes
                await client.keepalive_listen_key()
                logger.info("Listen key keepalive sent")
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Listen key keepalive failed: {e}")

    # Start PnL historical sampling loop (every 5 minutes)
    async def pnl_sampling_loop():
        # Let startup processes stabilize first
        await asyncio.sleep(5)
        while True:
            try:
                total_pnl_summary = await database.get_total_pnl()
                realized_pnl = (total_pnl_summary.get("total_pnl") or 0.0) - (total_pnl_summary.get("total_commission") or 0.0)
                unrealized_pnl = position_tracker.total_unrealized_pnl
                total_pnl = realized_pnl + unrealized_pnl
                await database.log_pnl_snapshot(realized_pnl, unrealized_pnl, total_pnl)
                
                # Broadcast updated P&L history to clients
                pnl_history = await database.get_pnl_history()
                await broadcaster.broadcast("pnl_history_update", {
                    "history": pnl_history,
                    "current": {
                        "realized": realized_pnl,
                        "unrealized": unrealized_pnl,
                        "total": total_pnl
                    }
                })
                logger.info(f"PnL Snapshot recorded: Realized={realized_pnl:.4f}, Unrealized={unrealized_pnl:.4f}, Total={total_pnl:.4f}")
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Error in pnl_sampling_loop: {e}")
            await asyncio.sleep(300) # every 5 minutes

    pnl_sampling_task = asyncio.create_task(pnl_sampling_loop())

    keepalive_task = asyncio.create_task(keepalive_loop())

    yield

    # --- Shutdown ---
    logger.info("Stopping WebSocket connections...")
    keepalive_task.cancel()
    pnl_sampling_task.cancel()
    await ws_manager.stop()
    
    # Release listen key
    try:
        await client.close_listen_key()
        logger.info("Listen key closed")
    except Exception as e:
        logger.error(f"Error closing listen key: {e}")
        
    await client.close()
    await database.close()
    logger.info("Bot components closed successfully")

# ─── App Setup ──────────────────────────────────────────────────────────────

app = create_app(
    exchange_client=client,
    order_manager=order_manager,
    position_tracker=position_tracker,
    risk_manager=risk_manager,
    database=database,
    ws_manager=ws_manager,
    strategy_manager=strategy_manager
)

app.router.lifespan_context = lifespan

# ─── Executable Entry ───────────────────────────────────────────────────────

def main():
    """Start uvicorn server."""
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        log_level="info"
    )

if __name__ == "__main__":
    main()
