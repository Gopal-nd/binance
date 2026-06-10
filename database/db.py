"""Database manager — SQLite for trade logging and PnL tracking.

Uses aiosqlite for async operations. Auto-creates tables on startup.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone

import aiosqlite

from config import settings

logger = logging.getLogger("bot.db")


class Database:
    """Async SQLite database for trade persistence."""

    def __init__(self) -> None:
        self.db_path = settings.db_path
        self._db: aiosqlite.Connection | None = None

    async def initialize(self) -> None:
        """Create database and tables if they don't exist."""
        # Ensure data directory exists
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

        self._db = await aiosqlite.connect(str(self.db_path))
        self._db.row_factory = aiosqlite.Row

        await self._db.executescript("""
            CREATE TABLE IF NOT EXISTS trades (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL,
                order_type TEXT NOT NULL,
                quantity REAL NOT NULL,
                price REAL NOT NULL,
                realized_pnl REAL DEFAULT 0,
                commission REAL DEFAULT 0,
                order_id INTEGER,
                client_order_id TEXT,
                status TEXT DEFAULT 'FILLED',
                strategy TEXT DEFAULT 'manual',
                stop_loss REAL DEFAULT 0.0,
                take_profit REAL DEFAULT 0.0
            );

            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL,
                order_type TEXT NOT NULL,
                quantity REAL,
                price REAL,
                stop_price REAL,
                status TEXT NOT NULL,
                order_id INTEGER UNIQUE,
                client_order_id TEXT,
                strategy TEXT DEFAULT 'manual'
            );

            CREATE TABLE IF NOT EXISTS daily_pnl (
                date TEXT PRIMARY KEY,
                realized_pnl REAL DEFAULT 0,
                commission REAL DEFAULT 0,
                trade_count INTEGER DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_trades_symbol ON trades(symbol);
            CREATE INDEX IF NOT EXISTS idx_trades_timestamp ON trades(timestamp);
            CREATE INDEX IF NOT EXISTS idx_orders_symbol ON orders(symbol);
            
            CREATE TABLE IF NOT EXISTS strategy_config (
                strategy TEXT PRIMARY KEY,
                allocation REAL DEFAULT 10.0,
                enabled INTEGER DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS pnl_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                realized_pnl REAL NOT NULL,
                unrealized_pnl REAL NOT NULL,
                total_pnl REAL NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_pnl_history_timestamp ON pnl_history(timestamp);
            CREATE INDEX IF NOT EXISTS idx_trades_strategy ON trades(strategy);
        """)
        await self._db.commit()

        # Database schema migrations
        try:
            await self._db.execute("ALTER TABLE trades ADD COLUMN strategy TEXT DEFAULT 'manual'")
            await self._db.commit()
        except Exception:
            pass

        try:
            await self._db.execute("ALTER TABLE trades ADD COLUMN stop_loss REAL DEFAULT 0.0")
            await self._db.commit()
        except Exception:
            pass

        try:
            await self._db.execute("ALTER TABLE trades ADD COLUMN take_profit REAL DEFAULT 0.0")
            await self._db.commit()
        except Exception:
            pass

        try:
            await self._db.execute("ALTER TABLE orders ADD COLUMN strategy TEXT DEFAULT 'manual'")
            await self._db.commit()
        except Exception:
            pass

        # Populate default strategy configs
        try:
            for strat in ["EMA_RSI_TREND", "BB_RSI_REVERSION", "SUPERTREND_MACD"]:
                is_enabled = 1 if (strat == "EMA_RSI_TREND" and settings.auto_trading_enabled) else 0
                await self._db.execute(
                    "INSERT OR IGNORE INTO strategy_config (strategy, allocation, enabled) VALUES (?, 10.0, ?)",
                    (strat, is_enabled),
                )
            await self._db.commit()
        except Exception as e:
            logger.error(f"Failed to populate default strategy configs: {e}")

        logger.info(f"Database initialized at {self.db_path}")

    async def get_strategy_configs(self) -> dict[str, dict]:
        """Fetch configurations for all strategies."""
        if not self._db:
            return {}
        cursor = await self._db.execute("SELECT * FROM strategy_config")
        rows = await cursor.fetchall()
        return {row["strategy"]: {"allocation": row["allocation"], "enabled": bool(row["enabled"])} for row in rows}

    async def save_strategy_config(self, strategy: str, allocation: float, enabled: bool) -> None:
        """Save configuration details for a strategy."""
        if not self._db:
            return
        await self._db.execute(
            """INSERT INTO strategy_config (strategy, allocation, enabled)
               VALUES (?, ?, ?)
               ON CONFLICT(strategy) DO UPDATE SET allocation = ?, enabled = ?""",
            (strategy, allocation, 1 if enabled else 0, allocation, 1 if enabled else 0),
        )
        await self._db.commit()

    async def close(self) -> None:
        """Close database connection."""
        if self._db:
            await self._db.close()
            self._db = None

    # ─── Trade Logging ───────────────────────────────────────────────────

    async def log_trade(
        self,
        symbol: str,
        side: str,
        order_type: str,
        quantity: float,
        price: float,
        realized_pnl: float = 0,
        commission: float = 0,
        order_id: int | None = None,
        client_order_id: str | None = None,
        strategy: str = 'manual',
        stop_loss: float = 0.0,
        take_profit: float = 0.0,
    ) -> None:
        """Log a filled trade."""
        now = datetime.now(timezone.utc).isoformat()
        await self._db.execute(
            """INSERT INTO trades
               (timestamp, symbol, side, order_type, quantity, price,
                realized_pnl, commission, order_id, client_order_id, strategy, stop_loss, take_profit)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (now, symbol, side, order_type, quantity, price,
             realized_pnl, commission, order_id, client_order_id, strategy, stop_loss, take_profit),
        )
        await self._db.commit()

        # Update daily PnL
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        await self._db.execute(
            """INSERT INTO daily_pnl (date, realized_pnl, commission, trade_count)
               VALUES (?, ?, ?, 1)
               ON CONFLICT(date) DO UPDATE SET
                 realized_pnl = realized_pnl + ?,
                 commission = commission + ?,
                 trade_count = trade_count + 1""",
            (today, realized_pnl, commission, realized_pnl, commission),
        )
        await self._db.commit()

    async def log_order(
        self,
        symbol: str,
        side: str,
        order_type: str,
        status: str,
        quantity: float | None = None,
        price: float | None = None,
        stop_price: float | None = None,
        order_id: int | None = None,
        client_order_id: str | None = None,
        strategy: str = 'manual',
    ) -> None:
        """Log or update an order."""
        now = datetime.now(timezone.utc).isoformat()
        await self._db.execute(
            """INSERT INTO orders
               (timestamp, symbol, side, order_type, quantity, price,
                stop_price, status, order_id, client_order_id, strategy)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(order_id) DO UPDATE SET status = ?, strategy = ?""",
            (now, symbol, side, order_type, quantity, price,
             stop_price, status, order_id, client_order_id, strategy, status, strategy),
        )
        await self._db.commit()

    # ─── Queries ─────────────────────────────────────────────────────────

    async def get_recent_trades(self, limit: int = 50) -> list[dict]:
        """Get recent trades."""
        cursor = await self._db.execute(
            "SELECT * FROM trades ORDER BY id DESC LIMIT ?", (limit,)
        )
        rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def get_paginated_trades(
        self,
        strategy: str | None = None,
        symbol: str | None = None,
        page: int = 1,
        limit: int = 50
    ) -> tuple[list[dict], int]:
        """Get paginated trades filtered by strategy and/or symbol."""
        if not self._db:
            return [], 0
            
        offset = (page - 1) * limit
        
        # Build query dynamically based on filters
        conditions = []
        params = []
        
        if strategy and strategy.upper() != "ALL":
            conditions.append("strategy = ?")
            params.append(strategy)
            
        if symbol and symbol.upper() != "ALL":
            conditions.append("symbol = ?")
            params.append(symbol)
            
        where_clause = " WHERE " + " AND ".join(conditions) if conditions else ""
        
        # Get total count matching conditions
        count_query = f"SELECT COUNT(*) as count FROM trades{where_clause}"
        count_cursor = await self._db.execute(count_query, params)
        count_row = await count_cursor.fetchone()
        total_count = count_row["count"] if count_row else 0
        
        # Get rows
        rows_query = f"SELECT * FROM trades{where_clause} ORDER BY id DESC LIMIT ? OFFSET ?"
        rows_cursor = await self._db.execute(rows_query, params + [limit, offset])
        rows = await rows_cursor.fetchall()
        
        return [dict(row) for row in rows], total_count

    async def log_pnl_snapshot(self, realized_pnl: float, unrealized_pnl: float, total_pnl: float) -> None:
        """Log a P&L snapshot for charts."""
        if not self._db:
            return
        now = datetime.now(timezone.utc).isoformat()
        await self._db.execute(
            """INSERT INTO pnl_history (timestamp, realized_pnl, unrealized_pnl, total_pnl)
               VALUES (?, ?, ?, ?)""",
            (now, realized_pnl, unrealized_pnl, total_pnl)
        )
        await self._db.commit()

    async def get_pnl_history(self) -> list[dict]:
        """Get P&L history snapshots, formatted with Unix timestamp seconds."""
        if not self._db:
            return []
        cursor = await self._db.execute(
            "SELECT timestamp, realized_pnl, unrealized_pnl, total_pnl FROM pnl_history ORDER BY id ASC"
        )
        rows = await cursor.fetchall()
        result = []
        for row in rows:
            try:
                dt = datetime.fromisoformat(row["timestamp"])
                time_secs = int(dt.timestamp())
            except Exception:
                time_secs = 0
            result.append({
                "time": time_secs,
                "realized_pnl": row["realized_pnl"],
                "unrealized_pnl": row["unrealized_pnl"],
                "total_pnl": row["total_pnl"],
                "value": row["total_pnl"]  # Direct lightweight-charts binding value
            })
        return result

    async def bootstrap_pnl_history_if_empty(self) -> None:
        """Pre-populate pnl_history from trades if it's empty."""
        if not self._db:
            return
        
        # Check if pnl_history is empty
        cursor = await self._db.execute("SELECT COUNT(*) as count FROM pnl_history")
        row = await cursor.fetchone()
        if row and row["count"] > 0:
            return # already has history
            
        # Get all trades sorted by id ASC
        trades_cursor = await self._db.execute(
            "SELECT timestamp, realized_pnl, commission FROM trades ORDER BY id ASC"
        )
        trades = await trades_cursor.fetchall()
        if not trades:
            # If no trades, insert a starting 0.0 point
            now = datetime.now(timezone.utc).isoformat()
            await self._db.execute(
                "INSERT INTO pnl_history (timestamp, realized_pnl, unrealized_pnl, total_pnl) VALUES (?, 0.0, 0.0, 0.0)",
                (now,)
            )
            await self._db.commit()
            return
            
        cumulative_pnl = 0.0
        snapshots = []
        for t in trades:
            pnl = t["realized_pnl"] or 0.0
            comm = t["commission"] or 0.0
            cumulative_pnl += (pnl - comm)
            snapshots.append((t["timestamp"], cumulative_pnl, 0.0, cumulative_pnl))
            
        # Insert them
        await self._db.executemany(
            "INSERT INTO pnl_history (timestamp, realized_pnl, unrealized_pnl, total_pnl) VALUES (?, ?, ?, ?)",
            snapshots
        )
        await self._db.commit()
        logger.info(f"Bootstrapped {len(snapshots)} PnL history points from trades database.")

    async def get_daily_pnl(self, days: int = 30) -> list[dict]:
        """Get daily PnL for the last N days."""
        cursor = await self._db.execute(
            "SELECT * FROM daily_pnl ORDER BY date DESC LIMIT ?", (days,)
        )
        rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def get_total_pnl(self) -> dict:
        """Get all-time PnL summary."""
        cursor = await self._db.execute(
            """SELECT
                 COALESCE(SUM(realized_pnl), 0) as total_pnl,
                 COALESCE(SUM(commission), 0) as total_commission,
                 COALESCE(SUM(trade_count), 0) as total_trades
               FROM daily_pnl"""
        )
        row = await cursor.fetchone()
        return dict(row) if row else {
            "total_pnl": 0, "total_commission": 0, "total_trades": 0
        }

    async def get_trades_by_symbol(
        self, symbol: str, limit: int = 50
    ) -> list[dict]:
        """Get trades for a specific symbol."""
        cursor = await self._db.execute(
            "SELECT * FROM trades WHERE symbol = ? ORDER BY id DESC LIMIT ?",
            (symbol, limit),
        )
        rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def get_trades_by_strategy(
        self, strategy: str, limit: int = 50
    ) -> list[dict]:
        """Get trades for a specific strategy."""
        if strategy.upper() == "ALL":
            cursor = await self._db.execute(
                "SELECT * FROM trades ORDER BY id DESC LIMIT ?",
                (limit,),
            )
        else:
            cursor = await self._db.execute(
                "SELECT * FROM trades WHERE strategy = ? ORDER BY id DESC LIMIT ?",
                (strategy, limit),
            )
        rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def get_strategy_performance(self, strategy: str) -> dict:
        """Get performance statistics for a specific strategy.
        
        Counts only closed (exit) trades that have realized PnL.
        Entry trades (realized_pnl=0) are excluded from win/loss counts.
        """
        cursor = await self._db.execute(
            """SELECT 
                 COALESCE(SUM(realized_pnl), 0) as total_pnl,
                 COALESCE(SUM(commission), 0) as total_commission,
                 COUNT(*) as closed_trades,
                 SUM(CASE WHEN realized_pnl > 0 THEN 1 ELSE 0 END) as win_count,
                 SUM(CASE WHEN realized_pnl < 0 THEN 1 ELSE 0 END) as loss_count
               FROM trades 
               WHERE strategy = ? AND realized_pnl != 0""",
            (strategy,),
        )
        row = await cursor.fetchone()
        if not row or row["closed_trades"] == 0:
            return {
                "total_pnl": 0.0,
                "total_commission": 0.0,
                "total_trades": 0,
                "win_count": 0,
                "loss_count": 0,
                "win_rate": 0.0,
            }
        
        closed_trades = row["closed_trades"]
        win_count = row["win_count"] or 0
        loss_count = row["loss_count"] or 0
        win_rate = (win_count / closed_trades) * 100 if closed_trades > 0 else 0.0
        
        return {
            "total_pnl": round(row["total_pnl"], 4),
            "total_commission": round(row["total_commission"], 4),
            "total_trades": closed_trades,
            "win_count": win_count,
            "loss_count": loss_count,
            "win_rate": round(win_rate, 2),
        }

    async def reset_database(self) -> None:
        """Clear all trades, orders, daily P&L, pnl_history and strategy config tables."""
        if not self._db:
            return
        await self._db.execute("DELETE FROM trades")
        await self._db.execute("DELETE FROM orders")
        await self._db.execute("DELETE FROM daily_pnl")
        await self._db.execute("DELETE FROM pnl_history")
        await self._db.execute("DELETE FROM strategy_config")
        await self._db.commit()

        # Re-populate default strategy configs
        for strat in ["EMA_RSI_TREND", "BB_RSI_REVERSION", "SUPERTREND_MACD"]:
            await self._db.execute(
                "INSERT OR IGNORE INTO strategy_config (strategy, allocation, enabled) VALUES (?, 10.0, 0)",
                (strat,),
            )
        await self._db.commit()
