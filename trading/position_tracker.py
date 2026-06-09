"""Position tracker — maintains real-time position state.

Tracks all open positions with entry price, quantity, PnL, and margin.
Updated via WebSocket user data events and REST polling.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger("bot.positions")


@dataclass
class Position:
    """Represents an open futures position."""

    symbol: str
    side: str = ""  # "LONG", "SHORT", or ""
    quantity: float = 0.0
    entry_price: float = 0.0
    mark_price: float = 0.0
    unrealized_pnl: float = 0.0
    leverage: int = 20
    margin_type: str = "cross"
    isolated_margin: float = 0.0
    liquidation_price: float = 0.0
    notional: float = 0.0
    strategy: str = "manual"  # Track which strategy owns this position
    stop_loss: float = 0.0
    take_profit: float = 0.0

    @property
    def is_open(self) -> bool:
        return abs(self.quantity) > 0.0001

    @property
    def pnl_percent(self) -> float:
        if self.entry_price == 0 or self.quantity == 0:
            return 0.0
        if self.side == "LONG":
            return ((self.mark_price - self.entry_price) / self.entry_price) * 100
        elif self.side == "SHORT":
            return ((self.entry_price - self.mark_price) / self.entry_price) * 100
        return 0.0

    def to_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "side": self.side,
            "quantity": self.quantity,
            "entryPrice": self.entry_price,
            "markPrice": self.mark_price,
            "unrealizedPnl": round(self.unrealized_pnl, 4),
            "pnlPercent": round(self.pnl_percent, 2),
            "leverage": self.leverage,
            "marginType": self.margin_type,
            "isolatedMargin": self.isolated_margin,
            "liquidationPrice": self.liquidation_price,
            "notional": round(self.notional, 2),
            "isOpen": self.is_open,
            "strategy": self.strategy,
            "stopLoss": self.stop_loss,
            "takeProfit": self.take_profit,
        }


class PositionTracker:
    """Tracks all positions in real-time."""

    def __init__(self) -> None:
        self._positions: dict[str, Position] = {}
        # Pending SL/TP values set before Binance confirms the position
        self._pending_sl_tp: dict[str, tuple[float, float]] = {}  # symbol -> (sl, tp)

    def set_pending_sl_tp(self, symbol: str, stop_loss: float, take_profit: float) -> None:
        """Store pending SL/TP for a symbol before the position is confirmed."""
        self._pending_sl_tp[symbol] = (stop_loss, take_profit)

    def update_from_rest(self, position_data: list[dict]) -> None:
        """Update positions from REST API response (positionRisk)."""
        for p in position_data:
            symbol = p["symbol"]
            qty = float(p.get("positionAmt", 0))
            # Preserve strategy, stop_loss and take_profit if position is still open
            existing = self._positions.get(symbol)
            strategy = existing.strategy if (existing and existing.is_open and qty != 0) else "manual"
            stop_loss = existing.stop_loss if (existing and existing.is_open and qty != 0) else 0.0
            take_profit = existing.take_profit if (existing and existing.is_open and qty != 0) else 0.0

            # Apply pending SL/TP if available (set right after placing an order)
            if qty != 0 and symbol in self._pending_sl_tp:
                pending_sl, pending_tp = self._pending_sl_tp.pop(symbol)
                if stop_loss == 0.0:
                    stop_loss = pending_sl
                if take_profit == 0.0:
                    take_profit = pending_tp

            pos = Position(
                symbol=symbol,
                side="LONG" if qty > 0 else ("SHORT" if qty < 0 else ""),
                quantity=abs(qty),
                entry_price=float(p.get("entryPrice", 0)),
                mark_price=float(p.get("markPrice", 0)),
                unrealized_pnl=float(p.get("unRealizedProfit", 0)),
                leverage=int(p.get("leverage", 20)),
                margin_type=p.get("marginType", "cross"),
                isolated_margin=float(p.get("isolatedMargin", 0)),
                liquidation_price=float(p.get("liquidationPrice", 0)),
                notional=float(p.get("notional", 0)),
                strategy=strategy,
                stop_loss=stop_loss,
                take_profit=take_profit,
            )
            self._positions[symbol] = pos

    def update_from_ws(self, account_update: dict) -> None:
        """Update positions from WebSocket ACCOUNT_UPDATE event."""
        positions = account_update.get("a", {}).get("P", [])
        for p in positions:
            symbol = p["s"]
            qty = float(p.get("pa", 0))
            pos = self._positions.get(symbol, Position(symbol=symbol))
            pos.quantity = abs(qty)
            pos.side = "LONG" if qty > 0 else ("SHORT" if qty < 0 else "")
            pos.entry_price = float(p.get("ep", pos.entry_price))
            pos.unrealized_pnl = float(p.get("up", 0))
            if pos.is_open:
                # Apply pending SL/TP if no values assigned yet
                if symbol in self._pending_sl_tp:
                    pending_sl, pending_tp = self._pending_sl_tp.pop(symbol)
                    if pos.stop_loss == 0.0:
                        pos.stop_loss = pending_sl
                    if pos.take_profit == 0.0:
                        pos.take_profit = pending_tp
            else:
                pos.strategy = "manual"  # Reset strategy when position is closed
                pos.stop_loss = 0.0
                pos.take_profit = 0.0
                self._pending_sl_tp.pop(symbol, None)  # Clear pending if position closed
            self._positions[symbol] = pos

    def update_mark_price(self, symbol: str, mark_price: float) -> None:
        """Update mark price for a position (from markPrice stream)."""
        if symbol in self._positions:
            pos = self._positions[symbol]
            pos.mark_price = mark_price
            # Recalculate unrealized PnL
            if pos.is_open:
                if pos.side == "LONG":
                    pos.unrealized_pnl = (mark_price - pos.entry_price) * pos.quantity
                elif pos.side == "SHORT":
                    pos.unrealized_pnl = (pos.entry_price - mark_price) * pos.quantity
                pos.notional = mark_price * pos.quantity

    def get_position(self, symbol: str) -> Position | None:
        return self._positions.get(symbol)

    def get_open_positions(self) -> list[Position]:
        """Return all positions with non-zero quantity."""
        return [p for p in self._positions.values() if p.is_open]

    def get_all_positions(self) -> list[Position]:
        """Return all tracked positions."""
        return list(self._positions.values())

    @property
    def open_count(self) -> int:
        return len(self.get_open_positions())

    @property
    def total_unrealized_pnl(self) -> float:
        return sum(p.unrealized_pnl for p in self.get_open_positions())

    def to_dict_list(self) -> list[dict]:
        """All positions as dict list (for API responses)."""
        return [p.to_dict() for p in self._positions.values()]
