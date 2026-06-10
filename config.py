"""Bot configuration loaded from .env file."""

from __future__ import annotations

import os
from pathlib import Path
from pydantic_settings import BaseSettings
from pydantic import Field


class Settings(BaseSettings):
    """Application settings loaded from environment variables / .env file."""

    # --- Binance API ---
    binance_api_key: str = Field(default="", description="Binance API key")
    binance_api_secret: str = Field(default="", description="Binance API secret")

    # --- Trading Mode ---
    trading_mode: str = Field(default="testnet", description="testnet or live")

    # --- Trading Pairs ---
    trading_pairs: str = Field(
        default="SOLUSDT,BNBUSDT,BTCUSDT,ETHUSDT",
        description="Comma-separated trading pairs",
    )

    # --- Risk Settings ---
    default_leverage: int = Field(default=20, ge=1, le=125)
    max_position_usdt: float = Field(default=100.0, ge=1)
    max_open_positions: int = Field(default=25, ge=1)
    daily_loss_limit_usdt: float = Field(default=200.0, ge=1)

    # --- Strategy Settings ---
    auto_trading_enabled: bool = Field(default=False, description="Enable default automated strategy on startup")
    timeframe: str = Field(default="1m", description="Candle timeframe for trading bots")

    # --- Server ---
    host: str = Field(default="0.0.0.0")
    port: int = Field(default=9005)

    # --- Derived ---
    @property
    def pairs_list(self) -> list[str]:
        """Return trading pairs as a list."""
        return [p.strip().upper() for p in self.trading_pairs.split(",") if p.strip()]

    @property
    def is_testnet(self) -> bool:
        return self.trading_mode.lower() == "testnet"

    @property
    def base_url(self) -> str:
        if self.is_testnet:
            return "https://testnet.binancefuture.com"
        return "https://fapi.binance.com"

    @property
    def ws_base_url(self) -> str:
        if self.is_testnet:
            return "wss://fstream.binancefuture.com"
        return "wss://fstream.binance.com"

    @property
    def db_path(self) -> Path:
        return Path(__file__).parent / "data" / "bot.db"

    model_config = {
        "env_file": os.path.join(os.path.dirname(__file__), ".env"),
        "env_file_encoding": "utf-8",
        "extra": "ignore",
    }


# Singleton
settings = Settings()

#Note: Supported Binance timeframes include 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d.