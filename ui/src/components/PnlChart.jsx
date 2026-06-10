import React, { useEffect, useRef } from 'react';
import { createChart, AreaSeries } from 'lightweight-charts';
import { useSSE } from '../context/SSEContext';

export default function PnlChart() {
  const chartContainerRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const { registerPnlHistoryListener } = useSSE();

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
        mode: 0, // Normal crosshair
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        alignLabels: true,
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: true,
        secondsVisible: false,
      },
    });

    // Sleek golden area series matching Binance aesthetics
    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor: '#F0B90B',
      topColor: 'rgba(240, 185, 11, 0.25)',
      bottomColor: 'rgba(240, 185, 11, 0.0)',
      lineWidth: 2,
      priceFormat: {
        type: 'price',
        precision: 4,
        minMove: 0.0001,
      },
    });

    chartRef.current = chart;
    seriesRef.current = areaSeries;

    // Resize handling
    const resizeObserver = new ResizeObserver((entries) => {
      if (entries.length === 0 || !chartRef.current) return;
      const { width, height } = entries[0].contentRect;
      chartRef.current.applyOptions({ width, height });
    });
    resizeObserver.observe(chartContainerRef.current);

    // Initial fetch of historical PnL
    async function loadInitialPnlHistory() {
      try {
        const res = await fetch('/api/pnl/history');
        if (res.ok) {
          const data = await res.json();
          if (data.history && data.history.length > 0) {
            // filter duplicates just in case
            const uniqueHistory = [];
            const seen = new Set();
            for (const item of data.history) {
              if (!seen.has(item.time)) {
                seen.add(item.time);
                uniqueHistory.push(item);
              }
            }
            areaSeries.setData(uniqueHistory);
            chart.timeScale().fitContent();
          }
        }
      } catch (err) {
        console.error("Failed to load historical PnL points:", err);
      }
    }
    loadInitialPnlHistory();

    // Listen to real-time PnL history updates via SSE
    const unsubscribe = registerPnlHistoryListener((data) => {
      if (data.history && data.history.length > 0 && seriesRef.current) {
        const uniqueHistory = [];
        const seen = new Set();
        for (const item of data.history) {
          if (!seen.has(item.time)) {
            seen.add(item.time);
            uniqueHistory.push(item);
          }
        }
        seriesRef.current.setData(uniqueHistory);
      }
    });

    return () => {
      unsubscribe();
      resizeObserver.disconnect();
      chart.remove();
    };
  }, []);

  return (
    <div className="w-full h-full min-h-[200px] md:min-h-[260px] rounded-lg overflow-hidden border border-borderLight/40 bg-bgPrimary/20 p-2">
      <div ref={chartContainerRef} className="w-full h-full min-h-[180px] md:min-h-[240px]" />
    </div>
  );
}
