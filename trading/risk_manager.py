"""Risk manager — enforces trading limits and provides emergency controls.

Pre-trade checks:
- Max position size
- Max open positions count
- Available balance verification
- Daily loss limit

Emergency controls:
- Kill switch (close all positions + cancel all orders)
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

from config import settings

logger = logging.getLogger("bot.risk")


class RiskManager:
    """Enforces risk management rules before each trade."""

    def __init__(self) -> None:
        self.max_position_usdt = settings.max_position_usdt
        self.max_open_positions = settings.max_open_positions
        self.daily_loss_limit = settings.daily_loss_limit_usdt
        self._daily_pnl: float = 0.0
        self._last_pnl_reset: str = ""
        self._kill_switch_active = False

    def _reset_daily_if_needed(self) -> None:
        """Reset daily PnL tracker at midnight UTC."""
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        if today != self._last_pnl_reset:
            self._daily_pnl = 0.0
            self._last_pnl_reset = today
            logger.info("Daily PnL counter reset")

    def record_pnl(self, pnl: float) -> None:
        """Record realized PnL from a closed trade."""
        self._reset_daily_if_needed()
        self._daily_pnl += pnl
        logger.info(f"Daily PnL: {self._daily_pnl:.2f} USDT")

    @property
    def daily_pnl(self) -> float:
        self._reset_daily_if_needed()
        return self._daily_pnl

    @property
    def kill_switch_active(self) -> bool:
        return self._kill_switch_active

    def activate_kill_switch(self) -> None:
        """Activate the kill switch — blocks all new trades."""
        self._kill_switch_active = True
        logger.critical("🚨 KILL SWITCH ACTIVATED — All new trades blocked!")

    def deactivate_kill_switch(self) -> None:
        """Deactivate the kill switch — allows trading again."""
        self._kill_switch_active = False
        logger.info("✅ Kill switch deactivated — trading resumed")

    def check_order(
        self,
        position_usdt: float,
        current_open_positions: int,
        available_balance: float,
    ) -> tuple[bool, str]:
        """Run all pre-trade risk checks.

        Returns:
            (allowed, reason): Whether the trade is allowed, and why not if blocked.
        """
        # Kill switch
        if self._kill_switch_active:
            return False, "Kill switch is active — all trading blocked"

        # Daily loss limit
        self._reset_daily_if_needed()
        if self._daily_pnl <= -self.daily_loss_limit:
            return False, (
                f"Daily loss limit reached: {self._daily_pnl:.2f} USDT "
                f"(limit: -{self.daily_loss_limit:.2f} USDT)"
            )

        # Max position size
        if position_usdt > self.max_position_usdt:
            return False, (
                f"Position size {position_usdt:.2f} USDT exceeds max "
                f"{self.max_position_usdt:.2f} USDT"
            )

        # Max open positions
        if current_open_positions >= self.max_open_positions:
            return False, (
                f"Max open positions reached: {current_open_positions} "
                f"(limit: {self.max_open_positions})"
            )

        # Available balance (required margin with leverage)
        required_margin = position_usdt / settings.default_leverage
        if required_margin > available_balance:
            return False, (
                f"Insufficient balance: need {required_margin:.2f} USDT margin "
                f"but only {available_balance:.2f} USDT available"
            )

        return True, "OK"

    def get_status(self) -> dict:
        """Return current risk status."""
        self._reset_daily_if_needed()
        return {
            "kill_switch_active": self._kill_switch_active,
            "daily_pnl": round(self._daily_pnl, 2),
            "daily_loss_limit": self.daily_loss_limit,
            "max_position_usdt": self.max_position_usdt,
            "max_open_positions": self.max_open_positions,
        }
