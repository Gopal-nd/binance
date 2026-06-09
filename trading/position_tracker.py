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
        }


class PositionTracker:
    """Tracks all positions in real-time."""

    def __init__(self) -> None:
        self._positions: dict[str, Position] = {}

    def update_from_rest(self, position_data: list[dict]) -> None:
        """Update positions from REST API response (positionRisk)."""
        for p in position_data:
            symbol = p["symbol"]
            qty = float(p.get("positionAmt", 0))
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
