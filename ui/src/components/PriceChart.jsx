import React, { useEffect, useRef } from 'react';
import { createChart, CandlestickSeries } from 'lightweight-charts';
import { useSSE } from '../context/SSEContext';

export default function PriceChart({ symbol, interval }) {
  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const { registerKlineListener } = useSSE();

  // Create chart and set up resize observer
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      layout: {
        background: { type: 'solid', color: '#1E2329' },
        textColor: '#848E9C',
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.04)' },
      },
      crosshair: {
        mode: 0, // Normal crosshair mode
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#0ECB81',
      downColor: '#F6465D',
      borderUpColor: '#0ECB81',
      borderDownColor: '#F6465D',
      wickUpColor: '#0ECB81',
      wickDownColor: '#F6465D',
    });

    chartRef.current = chart;
    seriesRef.current = candleSeries;

    // Resize handling
    const resizeObserver = new ResizeObserver((entries) => {
      if (entries.length === 0) return;
      const { width, height } = entries[0].contentRect;
      chart.resize(width, height);
    });
    resizeObserver.observe(chartContainerRef.current);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // Fetch and set historical data on symbol or interval change
  useEffect(() => {
    if (!chartRef.current || !seriesRef.current || !symbol) return;

    let active = true;

    async function loadHistory() {
      try {
        const res = await fetch(`/api/klines/${symbol}?interval=${interval}&limit=100`);
        const data = await res.json();
        if (active && data.klines && data.klines.length > 0) {
          seriesRef.current.setData(data.klines);
          chartRef.current.timeScale().fitContent();
        }
      } catch (err) {
        console.error("Failed to load chart history:", err);
      }
    }

    loadHistory();

    return () => {
      active = false;
    };
  }, [symbol, interval]);

  // Subscribe to real-time kline updates via SSE Context
  useEffect(() => {
    if (!seriesRef.current || !symbol) return;

    const unsubscribe = registerKlineListener((kline) => {
      if (kline.symbol === symbol && kline.interval === interval) {
        seriesRef.current.update({
          time: kline.time,
          open: kline.open,
          high: kline.high,
          low: kline.low,
          close: kline.close,
        });
      }
    });

    return () => {
      unsubscribe();
    };
  }, [symbol, interval, registerKlineListener]);

  return (
    <div className="relative w-full h-full min-h-[300px] md:min-h-[400px]">
      <div ref={chartContainerRef} className="w-full h-full" />
    </div>
  );
}
