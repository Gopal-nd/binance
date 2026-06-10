"""Order manager — high-level trading operations.

Provides simple methods to open/close positions with automatic:
- Quantity calculation from USDT amount
- Precision handling (symbol-specific)
- Risk checks before every order
- Stop-loss and take-profit attachment
"""

from __future__ import annotations

import logging
from typing import Any

from exchange.client import BinanceClient
from trading.risk_manager import RiskManager
from trading.position_tracker import PositionTracker

logger = logging.getLogger("bot.orders")


class OrderManager:
    """High-level order operations for futures trading."""

    def __init__(
        self,
        client: BinanceClient,
        risk_manager: RiskManager,
        position_tracker: PositionTracker,
    ) -> None:
        self.client = client
        self.risk = risk_manager
        self.positions = position_tracker

    async def get_available_balance(self) -> float:
        """Get available USDT balance for trading."""
        try:
            balances = await self.client.get_balance()
            for b in balances:
                if b["asset"] == "USDT":
                    return float(b.get("availableBalance", 0))
        except Exception:
            logger.exception("Failed to get balance")
        return 0.0

    async def calculate_quantity(
        self, symbol: str, usdt_amount: float
    ) -> float:
        """Calculate order quantity from USDT amount and current price."""
        ticker = await self.client.get_ticker_price(symbol)
        price = float(ticker["price"])
        if price <= 0:
            raise ValueError(f"Invalid price for {symbol}: {price}")

        quantity = usdt_amount / price
        precision = self.client.get_quantity_precision(symbol)
        quantity = round(quantity, precision)
        return quantity

    async def open_long(
        self,
        symbol: str,
        usdt_amount: float | None = None,
        quantity: float | None = None,
        order_type: str = "MARKET",
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        new_client_order_id: str | None = None,
    ) -> dict[str, Any]:
        """Open a LONG position (BUY)."""
        return await self._open_position(
            symbol=symbol,
            side="BUY",
            usdt_amount=usdt_amount,
            quantity=quantity,
            order_type=order_type,
            price=price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            new_client_order_id=new_client_order_id,
        )

    async def open_short(
        self,
        symbol: str,
        usdt_amount: float | None = None,
        quantity: float | None = None,
        order_type: str = "MARKET",
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        new_client_order_id: str | None = None,
    ) -> dict[str, Any]:
        """Open a SHORT position (SELL)."""
        return await self._open_position(
            symbol=symbol,
            side="SELL",
            usdt_amount=usdt_amount,
            quantity=quantity,
            order_type=order_type,
            price=price,
            stop_loss=stop_loss,
            take_profit=take_profit,
            new_client_order_id=new_client_order_id,
        )

    async def _open_position(
        self,
        symbol: str,
        side: str,
        usdt_amount: float | None = None,
        quantity: float | None = None,
        order_type: str = "MARKET",
        price: float | None = None,
        stop_loss: float | None = None,
        take_profit: float | None = None,
        new_client_order_id: str | None = None,
    ) -> dict[str, Any]:
        """Internal: open a position with risk checks."""
        # Fetch current price for quantity/risk/SL/TP calculations
        ticker = await self.client.get_ticker_price(symbol)
        entry_price = float(ticker["price"])

        # Calculate quantity if USDT amount provided
        if quantity is None:
            if usdt_amount is None:
                raise ValueError("Must provide either usdt_amount or quantity")
            quantity = usdt_amount / entry_price
            precision = self.client.get_quantity_precision(symbol)
            quantity = round(quantity, precision)
        else:
            # Calculate usdt_amount from quantity for risk checks
            usdt_amount = quantity * entry_price

        # Convert relative SL/TP to absolute trigger prices if needed
        def convert_sl_tp(val: float, is_sl: bool) -> float:
            if not val or val <= 0:
                return 0.0
            
            # Check if it satisfies the direction, is within the 50% absolute price band,
            # and is at least 20% of the entry price (otherwise treat as relative offset)
            is_absolute = False
            if (entry_price * 0.5 <= val <= entry_price * 1.5) and (val >= entry_price * 0.2):
                if side == "BUY":
                    if is_sl and val < entry_price:
                        is_absolute = True
                    elif not is_sl and val > entry_price:
                        is_absolute = True
                else:  # SELL
                    if is_sl and val > entry_price:
                        is_absolute = True
                    elif not is_sl and val < entry_price:
                        is_absolute = True

            if is_absolute:
                return val

            # Otherwise, treat it as a direct relative dollar (USDT) price offset
            if side == "BUY":
                if is_sl:
                    return max(0.0001, entry_price - val)
                else:
                    return max(0.0001, entry_price + val)
            else:  # SELL
                if is_sl:
                    return max(0.0001, entry_price + val)
                else:
                    return max(0.0001, entry_price - val)

        if stop_loss:
            stop_loss = convert_sl_tp(stop_loss, is_sl=True)
            price_precision = self.client.get_price_precision(symbol)
            stop_loss = round(stop_loss, price_precision)

        if take_profit:
            take_profit = convert_sl_tp(take_profit, is_sl=False)
            price_precision = self.client.get_price_precision(symbol)
            take_profit = round(take_profit, price_precision)

        # Enforce 1:2 risk-to-reward ratio if stop-loss is set
        if stop_loss:
            sl_dist = abs(entry_price - stop_loss)
            if side == "BUY":
                take_profit = entry_price + (2.0 * sl_dist)
            else:
                take_profit = entry_price - (2.0 * sl_dist)
            price_precision = self.client.get_price_precision(symbol)
            take_profit = round(take_profit, price_precision)
            logger.info(f"Enforced 1:2 Risk to Reward: SL={stop_loss}, adjusted TP={take_profit} (SL distance={sl_dist})")

        # Risk checks
        balance = await self.get_available_balance()
        allowed, reason = self.risk.check_order(
            position_usdt=usdt_amount,
            current_open_positions=self.positions.open_count,
            available_balance=balance,
        )
        if not allowed:
            logger.warning(f"Order blocked by risk manager: {reason}")
            return {"error": True, "msg": reason}

        # Pre-register pending SL/TP so they are picked up when position is created via WS
        if stop_loss:
            self.positions.set_pending_sl_tp(symbol, stop_loss or 0.0, take_profit or 0.0)

        # Place the main order
        time_in_force = "GTC" if order_type == "LIMIT" else None
        result = await self.client.place_order(
            symbol=symbol,
            side=side,
            order_type=order_type,
            quantity=quantity,
            price=price,
            time_in_force=time_in_force,
            new_client_order_id=new_client_order_id,
        )
        logger.info(f"Order placed: {result}")

        # Place stop-loss if provided
        if stop_loss:
            try:
                sl_side = "SELL" if side == "BUY" else "BUY"
                sl_result = await self.client.place_order(
                    symbol=symbol,
                    side=sl_side,
                    order_type="STOP_MARKET",
                    stop_price=stop_loss,
                    close_position=True,
                )
                logger.info(f"✅ Stop-loss placed at {stop_loss} for {symbol}: {sl_result}")
            except Exception as e:
                err_msg = str(e)
                if "-4509" in err_msg or "GTE" in err_msg or "position" in err_msg.lower():
                    logger.info(f"Stop-loss placement skipped for {symbol} because position is already closed: {e}")
                else:
                    logger.error(f"❌ CRITICAL: Failed to place stop-loss at {stop_loss} for {symbol}: {e}")

        # Place take-profit if provided
        if take_profit:
            try:
                tp_side = "SELL" if side == "BUY" else "BUY"
                tp_result = await self.client.place_order(
                    symbol=symbol,
                    side=tp_side,
                    order_type="TAKE_PROFIT_MARKET",
                    stop_price=take_profit,
                    close_position=True,
                )
                logger.info(f"✅ Take-profit placed at {take_profit} for {symbol}: {tp_result}")
            except Exception as e:
                err_msg = str(e)
                if "-4509" in err_msg or "GTE" in err_msg or "position" in err_msg.lower():
                    logger.info(f"Take-profit placement skipped for {symbol} because position is already closed: {e}")
                else:
                    logger.error(f"❌ CRITICAL: Failed to place take-profit at {take_profit} for {symbol}: {e}")

        # Update position tracker fields if the position object already exists
        pos = self.positions.get_position(symbol)
        if pos and pos.is_open:
            if stop_loss:
                pos.stop_loss = stop_loss
            if take_profit:
                pos.take_profit = take_profit

        return result

    async def close_position(self, symbol: str) -> dict[str, Any]:
        """Close an existing position for a symbol."""
        pos = self.positions.get_position(symbol)
        if not pos or not pos.is_open:
            return {"error": True, "msg": f"No open position for {symbol}"}

        # Clear pending/active SL/TP tracking immediately to prevent duplicate triggers
        self.positions._pending_sl_tp.pop(symbol, None)
        pos.exit_in_progress = True

        # To close: opposite side, same quantity, reduce-only
        side = "SELL" if pos.side == "LONG" else "BUY"
        result = await self.client.place_order(
            symbol=symbol,
            side=side,
            order_type="MARKET",
            quantity=pos.quantity,
            reduce_only=True,
        )
        logger.info(f"Position closed for {symbol}: {result}")

        # Cancel all open standard and algo orders for this symbol immediately
        try:
            await self.client.cancel_all_orders(symbol)
            logger.info(f"Cancelled all open orders for {symbol} after close_position.")
        except Exception as e:
            logger.warning(f"Failed to cancel open orders for {symbol} after close_position: {e}")

        return result

    async def close_all_positions(self) -> list[dict]:
        """Close all open positions (kill switch)."""
        results = []
        for pos in self.positions.get_open_positions():
            try:
                r = await self.close_position(pos.symbol)
                results.append(r)
            except Exception as e:
                logger.error(f"Failed to close {pos.symbol}: {e}")
                results.append({"error": True, "symbol": pos.symbol, "msg": str(e)})
        return results

    async def cancel_all_orders(self) -> list[dict]:
        """Cancel all open orders for all trading pairs."""
        from config import settings

        results = []
        for symbol in settings.pairs_list:
            try:
                r = await self.client.cancel_all_orders(symbol)
                results.append({"symbol": symbol, **r})
            except Exception as e:
                logger.error(f"Failed to cancel orders for {symbol}: {e}")
        return results

    async def execute_kill_switch(self) -> dict:
        """Emergency: close all positions + cancel all orders."""
        self.risk.activate_kill_switch()
        logger.critical("🚨 EXECUTING KILL SWITCH")

        cancel_results = await self.cancel_all_orders()
        close_results = await self.close_all_positions()

        return {
            "kill_switch": True,
            "cancelled_orders": cancel_results,
            "closed_positions": close_results,
        }
