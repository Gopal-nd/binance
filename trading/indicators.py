"""Technical analysis indicators in pure Python.

Contains high-performance mathematical implementations of:
- EMA (Exponential Moving Average)
- RSI (Relative Strength Index)
- MACD (Moving Average Convergence Divergence)
- Bollinger Bands
- Supertrend (Average True Range based)
"""

from __future__ import annotations

import math


def ema(values: list[float], period: int) -> list[float]:
    """Calculate Exponential Moving Average (EMA)."""
    if len(values) < period:
        return [0.0] * len(values)

    alpha = 2.0 / (period + 1)
    res = [0.0] * len(values)

    # First value is Simple Moving Average (SMA)
    sma = sum(values[:period]) / period
    res[period - 1] = sma

    for i in range(period, len(values)):
        res[i] = values[i] * alpha + res[i - 1] * (1 - alpha)

    return res


def rsi(values: list[float], period: int = 14) -> list[float]:
    """Calculate Relative Strength Index (RSI) using Wilder's smoothing."""
    if len(values) <= period:
        return [50.0] * len(values)

    res = [50.0] * len(values)

    gains = []
    losses = []
    for i in range(1, len(values)):
        diff = values[i] - values[i - 1]
        if diff > 0:
            gains.append(diff)
            losses.append(0.0)
        else:
            gains.append(0.0)
            losses.append(abs(diff))

    # First Average Gain / Loss (SMA)
    avg_gain = sum(gains[:period]) / period
    avg_loss = sum(losses[:period]) / period

    if avg_loss == 0:
        res[period] = 100.0
    else:
        rs = avg_gain / avg_loss
        res[period] = 100.0 - (100.0 / (1.0 + rs))

    for i in range(period + 1, len(values)):
        gain = gains[i - 1]
        loss = losses[i - 1]

        # Wilder's smoothing formula
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period

        if avg_loss == 0:
            res[i] = 100.0
        else:
            rs = avg_gain / avg_loss
            res[i] = 100.0 - (100.0 / (1.0 + rs))

    return res


def macd(
    values: list[float],
    fast_period: int = 12,
    slow_period: int = 26,
    signal_period: int = 9,
) -> tuple[list[float], list[float], list[float]]:
    """Calculate MACD (Line, Signal Line, Histogram)."""
    fast_ema = ema(values, fast_period)
    slow_ema = ema(values, slow_period)

    macd_line = []
    for f, s in zip(fast_ema, slow_ema):
        macd_line.append(f - s)

    signal_line = ema(macd_line, signal_period)
    histogram = [m - s for m, s in zip(macd_line, signal_line)]

    return macd_line, signal_line, histogram


def bollinger_bands(
    values: list[float],
    period: int = 20,
    num_std: float = 2.0,
) -> tuple[list[float], list[float], list[float]]:
    """Calculate Bollinger Bands (Basis/Middle, Upper Band, Lower Band)."""
    if len(values) < period:
        return [0.0] * len(values), [0.0] * len(values), [0.0] * len(values)

    basis = [0.0] * len(values)
    upper = [0.0] * len(values)
    lower = [0.0] * len(values)

    for i in range(period - 1, len(values)):
        window = values[i - period + 1 : i + 1]
        mean = sum(window) / period
        basis[i] = mean

        variance = sum((x - mean) ** 2 for x in window) / period
        std_dev = math.sqrt(variance)

        upper[i] = mean + (num_std * std_dev)
        lower[i] = mean - (num_std * std_dev)

    return basis, upper, lower


def supertrend(
    highs: list[float],
    lows: list[float],
    closes: list[float],
    period: int = 10,
    multiplier: float = 3.0,
) -> tuple[list[float], list[int]]:
    """Calculate Supertrend indicator.

    Returns:
        (supertrend_line, direction): direction is 1 for LONG, -1 for SHORT.
    """
    n = len(closes)
    if n < period + 1:
        return [0.0] * n, [1] * n

    # Calculate True Range (TR)
    tr = [0.0] * n
    for i in range(1, n):
        high_val = highs[i]
        low_val = lows[i]
        pc = closes[i - 1]
        tr[i] = max(high_val - low_val, abs(high_val - pc), abs(low_val - pc))
    tr[0] = highs[0] - lows[0]

    # Calculate ATR (Wilder's average)
    atr = [0.0] * n
    atr[period - 1] = sum(tr[:period]) / period
    for i in range(period, n):
        atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period

    # Calculate Basic Upper & Lower Bands
    basic_ub = [0.0] * n
    basic_lb = [0.0] * n
    for i in range(n):
        hl2 = (highs[i] + lows[i]) / 2
        basic_ub[i] = hl2 + (multiplier * atr[i])
        basic_lb[i] = hl2 - (multiplier * atr[i])

    # Calculate Final Bands & Supertrend Line
    final_ub = [0.0] * n
    final_lb = [0.0] * n
    st = [0.0] * n
    direction = [1] * n

    # Initialize first valid values at period-1
    final_ub[period - 1] = basic_ub[period - 1]
    final_lb[period - 1] = basic_lb[period - 1]
    st[period - 1] = basic_ub[period - 1]

    for i in range(period, n):
        # Final Upper Band
        if basic_ub[i] < final_ub[i - 1] or closes[i - 1] > final_ub[i - 1]:
            final_ub[i] = basic_ub[i]
        else:
            final_ub[i] = final_ub[i - 1]

        # Final Lower Band
        if basic_lb[i] > final_lb[i - 1] or closes[i - 1] < final_lb[i - 1]:
            final_lb[i] = basic_lb[i]
        else:
            final_lb[i] = final_lb[i - 1]

        # Supertrend Line and Direction logic
        if st[i - 1] == final_ub[i - 1]:
            if closes[i] > final_ub[i]:
                direction[i] = 1
                st[i] = final_lb[i]
            else:
                direction[i] = -1
                st[i] = final_ub[i]
        else:
            if closes[i] < final_lb[i]:
                direction[i] = -1
                st[i] = final_ub[i]
            else:
                direction[i] = 1
                st[i] = final_lb[i]

    return st, direction
