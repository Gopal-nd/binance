import React, { useState, useEffect } from 'react';
import { useSSE } from '../context/SSEContext';
import { showToast } from '../utils/toast';
import PriceChart from '../components/PriceChart';
import PnlChart from '../components/PnlChart';

export default function Dashboard({ config }) {
  const { prices, openPositions, balance, triggerRefresh, forceRefresh } = useSSE();
  
  // State for active symbol and interval for chart/trading
  const [activeSymbol, setActiveSymbol] = useState('');
  const [activeInterval, setActiveInterval] = useState('1h');
  
  // Trade Form State
  const [tradeSide, setTradeSide] = useState('BUY'); // 'BUY' or 'SELL'
  const [orderType, setOrderType] = useState('MARKET'); // 'MARKET' or 'LIMIT'
  const [tradePrice, setTradePrice] = useState('');
  const [tradeAmount, setTradeAmount] = useState('100');
  const [tradeSL, setTradeSL] = useState('');
  const [tradeTP, setTradeTP] = useState('');
  const [isPlacingOrder, setIsPlacingOrder] = useState(false);
  const [tradeResult, setTradeResult] = useState(null);

  // Lists state
  const [orders, setOrders] = useState([]);
  const [trades, setTrades] = useState([]);
  const [pnlInfo, setPnlInfo] = useState(null);
  const [prevPrices, setPrevPrices] = useState({});
  const [tradePage, setTradePage] = useState(1);
  const [tradePageSize, setTradePageSize] = useState(10);
  const [totalTrades, setTotalTrades] = useState(0);

  // Pairs fallback
  const pairs = config?.pairs || ['BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT'];

  // Initialize active symbol from config
  useEffect(() => {
    if (pairs.length > 0 && !activeSymbol) {
      setActiveSymbol(pairs[0]);
    }
  }, [pairs, activeSymbol]);

  // Track price movement (tick up vs tick down) for aesthetic micro-animations
  useEffect(() => {
    if (Object.keys(prices).length > 0) {
      setPrevPrices(prev => {
        const next = { ...prev };
        Object.keys(prices).forEach(k => {
          if (prices[k] !== prev[k]) {
            next[k] = prices[k];
          }
        });
        return next;
      });
    }
  }, [prices]);

  // Fetch open orders and P&L info on triggerRefresh
  useEffect(() => {
    async function fetchStats() {
      try {
        const [ordersRes, pnlRes] = await Promise.all([
          fetch('/api/orders'),
          fetch('/api/pnl')
        ]);
        
        if (ordersRes.ok) {
          const oData = await ordersRes.json();
          setOrders(oData.orders || []);
        }
        if (pnlRes.ok) {
          const pData = await pnlRes.json();
          setPnlInfo(pData);
        }
      } catch (err) {
        console.error("Failed to load dashboard stats data:", err);
      }
    }
    fetchStats();
  }, [triggerRefresh]);

  // Fetch paginated trade history
  useEffect(() => {
    async function fetchTrades() {
      try {
        const res = await fetch(`/api/trades?page=${tradePage}&limit=${tradePageSize}`);
        if (res.ok) {
          const data = await res.json();
          setTrades(data.trades || []);
          setTotalTrades(data.total || 0);
        }
      } catch (err) {
        console.error("Failed to load paginated trades:", err);
      }
    }
    fetchTrades();
  }, [tradePage, tradePageSize, triggerRefresh]);

  const handlePlaceOrder = async (e) => {
    e.preventDefault();
    setTradeResult(null);

    const amount = parseFloat(tradeAmount);
    if (isNaN(amount) || amount <= 0) {
      showToast('Please enter a valid amount', 'error');
      return;
    }

    const price = orderType === 'LIMIT' ? parseFloat(tradePrice) : null;
    if (orderType === 'LIMIT' && (isNaN(price) || price <= 0)) {
      showToast('Please enter a valid limit price', 'error');
      return;
    }

    const payload = {
      symbol: activeSymbol,
      side: tradeSide,
      order_type: orderType,
      usdt_amount: amount,
      price: price,
      stop_loss: parseFloat(tradeSL) || null,
      take_profit: parseFloat(tradeTP) || null
    };

    try {
      setIsPlacingOrder(true);
      const res = await fetch('/api/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await res.json();
      
      if (!res.ok) {
        const errorMsg = result.detail || 'Order placement failed';
        setTradeResult({ type: 'error', message: errorMsg });
        showToast(errorMsg, 'error');
      } else if (result.error) {
        setTradeResult({ type: 'error', message: result.msg });
        showToast(result.msg, 'error');
      } else {
        setTradeResult({ type: 'success', message: `Order opened: ID ${result.orderId || result.clientOrderId}` });
        showToast('Order placed successfully!', 'success');
        
        // Reset SL/TP inputs
        setTradeSL('');
        setTradeTP('');
        if (orderType === 'LIMIT') setTradePrice('');
        
        forceRefresh();
      }
    } catch (err) {
      setTradeResult({ type: 'error', message: 'Network error placing order' });
      showToast('Network error placing order', 'error');
      console.error(err);
    } finally {
      setIsPlacingOrder(false);
    }
  };

  const handleCancelOrder = async (symbol, orderId, isAlgo = false) => {
    try {
      showToast(`Cancelling order...`, 'info');
      const res = await fetch(`/api/order/${symbol}/${orderId}?is_algo=${isAlgo}`, {
        method: 'DELETE'
      });
      const result = await res.json();
      if (!res.ok) {
        showToast(result.detail || 'Failed to cancel order', 'error');
      } else if (result.error) {
        showToast(result.msg, 'error');
      } else {
        showToast(`Order cancelled`, 'success');
        forceRefresh();
      }
    } catch (err) {
      showToast('Error cancelling order', 'error');
      console.error(err);
    }
  };

  const handleClosePosition = async (symbol) => {
    try {
      showToast(`Closing position for ${symbol}...`, 'info');
      const res = await fetch('/api/close-position', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol })
      });
      const result = await res.json();
      if (!res.ok) {
        showToast(result.detail || 'Failed to close position', 'error');
      } else if (result.error) {
        showToast(result.msg, 'error');
      } else {
        showToast(`Position closed successfully!`, 'success');
        forceRefresh();
      }
    } catch (err) {
      showToast('Error closing position', 'error');
      console.error(err);
    }
  };

  const handleKillSwitch = async () => {
    if (!confirm('WARNING: This will instantly close all open positions and cancel all open orders. Proceed?')) {
      return;
    }
    try {
      showToast('Triggering Emergency Kill Switch!', 'error');
      const res = await fetch('/api/kill-switch', { method: 'POST' });
      const result = await res.json();
      if (!res.ok) {
        showToast(result.detail || 'Failed to execute kill switch', 'error');
      } else {
        showToast('Kill Switch Executed. All positions closed and orders cancelled.', 'success');
        forceRefresh();
      }
    } catch (err) {
      showToast('Error executing kill switch', 'error');
      console.error(err);
    }
  };

  const formatCurrency = (value) => {
    const val = parseFloat(value);
    if (isNaN(val)) return '$0.00';
    let fractionDigits = 2;
    if (val > 0 && val < 1) fractionDigits = 4;
    else if (val >= 1 && val < 10) fractionDigits = 3;
    return '$' + val.toLocaleString('en-US', {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits
    });
  };

  const formatTime = (ts) => {
    if (!ts) return '--';
    const date = new Date(ts);
    return date.toLocaleString();
  };

  // Stats Card data
  const walletBalVal = balance?.walletBalance || 0;
  const dailyPnlVal = parseFloat(pnlInfo?.total?.total_pnl || pnlInfo?.daily?.[0]?.realized_pnl || 0);
  const dailyPnlClass = dailyPnlVal > 0 ? 'text-binanceGreen' : (dailyPnlVal < 0 ? 'text-binanceRed' : 'text-gray-400');
  const openPositionsCount = openPositions.length;
  const leverageText = config ? `${config.leverage}x` : '20x';

  // Live price ticker
  const currentPrice = prices[activeSymbol] || 0;
  const oldPrice = prevPrices[activeSymbol] || currentPrice;
  const priceColor = currentPrice > oldPrice 
    ? 'text-binanceGreen animate-pulse' 
    : currentPrice < oldPrice 
      ? 'text-binanceRed animate-pulse' 
      : 'text-white';

  return (
    <div className="flex flex-col gap-6">
      
      {/* ─── TOP ROW: Stats Cards ─── */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 select-none">
        {/* Wallet Balance */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-4 flex items-center gap-4 hover:border-gray-700 transition-all">
          <div className="p-3 rounded-lg bg-yellow-500/10 text-yellow-500">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
          </div>
          <div className="flex flex-col">
            <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Wallet Balance</span>
            <span className="text-lg font-bold font-mono text-white mt-0.5">{formatCurrency(walletBalVal)}</span>
          </div>
        </div>

        {/* Today's P&L */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-4 flex items-center gap-4 hover:border-gray-700 transition-all">
          <div className="p-3 rounded-lg bg-[#0ECB81]/10 text-binanceGreen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>
          </div>
          <div className="flex flex-col">
            <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Today's P&L</span>
            <span className={`text-lg font-bold font-mono mt-0.5 ${dailyPnlClass}`}>
              {dailyPnlVal >= 0 ? '+' : ''}{formatCurrency(dailyPnlVal)}
            </span>
          </div>
        </div>

        {/* Open Positions */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-4 flex items-center gap-4 hover:border-gray-700 transition-all">
          <div className="p-3 rounded-lg bg-blue-500/10 text-blue-500">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
          </div>
          <div className="flex flex-col">
            <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Open Positions</span>
            <span className="text-lg font-bold font-mono text-white mt-0.5">{openPositionsCount}</span>
          </div>
        </div>

        {/* Leverage */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-4 flex items-center gap-4 hover:border-gray-700 transition-all">
          <div className="p-3 rounded-lg bg-purple-500/10 text-purple-500">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
          </div>
          <div className="flex flex-col">
            <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Leverage</span>
            <span className="text-lg font-bold font-mono text-white mt-0.5">{leverageText}</span>
          </div>
        </div>
      </section>

      {/* ─── MIDDLE ROW: Chart + Trading Panel ─── */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Price Chart Card */}
        <div className="lg:col-span-2 bg-bgSecondary border border-borderLight rounded-xl p-5 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-borderLight pb-3">
            <h2 className="text-white font-bold text-base select-none">Price Chart</h2>
            <div className="flex items-center gap-3">
              <select 
                value={activeSymbol} 
                onChange={(e) => setActiveSymbol(e.target.value)}
                className="px-3 py-1.5 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-xs outline-none focus:border-accentGold transition-colors"
              >
                {pairs.map(p => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
              
              <div className="flex bg-bgPrimary p-0.5 rounded-md border border-borderLight/80">
                {['1m', '5m', '15m', '1h', '4h', '1d'].map(interval => (
                  <button
                    key={interval}
                    onClick={() => setActiveInterval(interval)}
                    className={`px-2 py-1 text-[10px] font-bold rounded-md transition-all ${
                      activeInterval === interval 
                        ? 'bg-accentGold text-bgPrimary' 
                        : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {interval.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="w-full flex-1 min-h-[300px] md:min-h-[400px]">
            {activeSymbol && (
              <PriceChart symbol={activeSymbol} interval={activeInterval} />
            )}
          </div>

          <div className="flex items-center gap-3 bg-bgPrimary/40 p-3 rounded-lg border border-borderLight/40 select-none">
            <span className="text-xs text-gray-500 font-semibold font-mono">Live Ticker:</span>
            <span className={`text-sm font-bold font-mono ${priceColor}`}>
              {currentPrice > 0 ? formatCurrency(currentPrice) : 'Fetching...'}
            </span>
          </div>
        </div>

        {/* Trading Panel Card */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-5 flex flex-col justify-between">
          <div>
            <div className="border-b border-borderLight pb-3 mb-4">
              <h2 className="text-white font-bold text-base">Trade Console</h2>
            </div>
            
            <form onSubmit={handlePlaceOrder} className="flex flex-col gap-4 text-xs font-semibold">
              
              {/* Symbol Select */}
              <div className="flex flex-col gap-1.5">
                <label className="text-gray-400 uppercase tracking-wider text-[10px]">Symbol</label>
                <select 
                  value={activeSymbol} 
                  onChange={(e) => setActiveSymbol(e.target.value)}
                  className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
                >
                  {pairs.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>

              {/* Side toggle BUY/SELL */}
              <div className="grid grid-cols-2 gap-2 bg-bgTertiary p-1 rounded-lg">
                <button
                  type="button"
                  onClick={() => setTradeSide('BUY')}
                  className={`py-2 rounded-md font-bold transition-all ${
                    tradeSide === 'BUY' 
                      ? 'bg-binanceGreen text-white shadow-lg' 
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  Long / Buy
                </button>
                <button
                  type="button"
                  onClick={() => setTradeSide('SELL')}
                  className={`py-2 rounded-md font-bold transition-all ${
                    tradeSide === 'SELL' 
                      ? 'bg-binanceRed text-white shadow-lg' 
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  Short / Sell
                </button>
              </div>

              {/* Order Type Toggle MARKET/LIMIT */}
              <div className="grid grid-cols-2 gap-2 bg-bgTertiary p-0.5 rounded-lg border border-borderLight">
                <button
                  type="button"
                  onClick={() => setOrderType('MARKET')}
                  className={`py-1.5 rounded font-bold transition-all ${
                    orderType === 'MARKET' 
                      ? 'bg-bgSecondary text-white' 
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  Market
                </button>
                <button
                  type="button"
                  onClick={() => setOrderType('LIMIT')}
                  className={`py-1.5 rounded font-bold transition-all ${
                    orderType === 'LIMIT' 
                      ? 'bg-bgSecondary text-white' 
                      : 'text-gray-400 hover:text-white'
                  }`}
                >
                  Limit
                </button>
              </div>

              {/* Limit Price Input */}
              {orderType === 'LIMIT' && (
                <div className="flex flex-col gap-1.5 animate-fade-in-down">
                  <label className="text-gray-400 uppercase tracking-wider text-[10px]">Price (USDT)</label>
                  <input
                    type="number"
                    step="any"
                    value={tradePrice}
                    onChange={(e) => setTradePrice(e.target.value)}
                    placeholder={currentPrice > 0 ? String(currentPrice) : 'Limit Price'}
                    className="w-full px-3 py-2.5 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
                  />
                </div>
              )}

              {/* Amount (USDT) */}
              <div className="flex flex-col gap-1.5">
                <label className="text-gray-400 uppercase tracking-wider text-[10px]">Amount (USDT)</label>
                <input
                  type="number"
                  step="any"
                  value={tradeAmount}
                  onChange={(e) => setTradeAmount(e.target.value)}
                  placeholder="100"
                  className="w-full px-3 py-2.5 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
                />
                
                {/* Shortcuts */}
                <div className="grid grid-cols-4 gap-1.5 mt-1">
                  {[25, 50, 100].map(amt => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setTradeAmount(String(amt))}
                      className="py-1 bg-bgTertiary border border-borderLight rounded hover:border-gray-500 hover:text-white text-gray-400 transition-colors font-mono"
                    >
                      ${amt}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      const maxVal = walletBalVal > 0 ? Math.floor(walletBalVal * 0.95) : 250;
                      setTradeAmount(String(maxVal));
                    }}
                    className="py-1 bg-bgTertiary border border-borderLight rounded hover:border-gray-500 hover:text-white text-gray-400 transition-colors font-mono"
                  >
                    Max
                  </button>
                </div>
              </div>

              {/* Stop Loss / Take Profit */}
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-gray-400 uppercase tracking-wider text-[10px]">Stop Loss</label>
                  <input
                    type="number"
                    step="any"
                    value={tradeSL}
                    onChange={(e) => setTradeSL(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-gray-400 uppercase tracking-wider text-[10px]">Take Profit</label>
                  <input
                    type="number"
                    step="any"
                    value={tradeTP}
                    onChange={(e) => setTradeTP(e.target.value)}
                    placeholder="Optional"
                    className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
                  />
                </div>
              </div>

              {/* Action Button */}
              <button
                type="submit"
                disabled={isPlacingOrder}
                className={`w-full py-3 mt-2 font-bold text-sm rounded-lg shadow-lg active:scale-95 transition-all text-white ${
                  tradeSide === 'BUY' 
                    ? 'bg-binanceGreen hover:bg-emerald-600 shadow-binanceGreen/25' 
                    : 'bg-binanceRed hover:bg-rose-600 shadow-binanceRed/25'
                } disabled:opacity-50`}
              >
                {isPlacingOrder 
                  ? 'Placing Order...' 
                  : tradeSide === 'BUY' ? 'Open Long' : 'Open Short'}
              </button>

            </form>

            {/* Results Console */}
            {tradeResult && (
              <div className={`mt-4 p-3 border rounded-lg text-xs leading-normal select-text ${
                tradeResult.type === 'success' 
                  ? 'bg-binanceGreen/10 border-binanceGreen/30 text-binanceGreen' 
                  : 'bg-binanceRed/10 border-binanceRed/30 text-binanceRed'
              }`}>
                {tradeResult.message}
              </div>
            )}
          </div>

          {/* Kill Switch Button */}
          <div className="border-t border-borderLight pt-4 mt-6">
            <button
              onClick={handleKillSwitch}
              className="w-full py-2.5 bg-binanceRed/10 hover:bg-binanceRed/20 border border-binanceRed/40 text-binanceRed font-bold rounded-lg text-xs flex items-center justify-center gap-1.5 transition-all"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>
              Emergency Close All
            </button>
          </div>
        </div>
      </section>

      {/* ─── BOTTOM ROW: Positions + Orders ─── */}
      <section className="flex flex-col gap-6 select-none">
        
        {/* Open Positions Card */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-borderLight pb-3">
            <h2 className="text-white font-bold text-base">Open Positions</h2>
            <button
              onClick={() => forceRefresh()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 border border-borderLight hover:border-accentGold hover:text-accentGold text-gray-400 text-xs font-semibold rounded-md transition-all bg-transparent"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              Refresh
            </button>
          </div>

          <div className="overflow-x-auto min-h-[150px]">
            <table className="w-full text-xs text-left border-collapse min-w-[500px]">
              <thead>
                <tr className="text-gray-500 border-b border-borderLight/40 font-semibold">
                  <th className="py-2">Symbol</th>
                  <th className="py-2">Side</th>
                  <th className="py-2">Size</th>
                  <th className="py-2">Entry Price</th>
                  <th className="py-2">Mark Price</th>
                  <th className="py-2 text-right">PnL (USDT)</th>
                  <th className="py-2 text-right">PnL %</th>
                  <th className="py-2">Liq. Price</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {openPositions.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-gray-500 italic">No open positions</td>
                  </tr>
                ) : (
                  openPositions.map(pos => {
                    const upnl = parseFloat(pos.unrealizedPnl);
                    const posPnlClass = upnl > 0 ? 'text-binanceGreen' : (upnl < 0 ? 'text-binanceRed' : 'text-gray-300');
                    return (
                      <tr key={pos.symbol} className="border-b border-borderLight/20 hover:bg-bgTertiary/20 transition-colors">
                        <td className="py-3 font-bold text-white">{pos.symbol}</td>
                        <td className="py-3">
                          <span className={`px-1.5 py-0.5 rounded font-bold text-[9px] ${
                            pos.side === 'LONG' 
                              ? 'bg-binanceGreen/10 text-binanceGreen' 
                              : 'bg-binanceRed/10 text-binanceRed'
                          }`}>
                            {pos.side}
                          </span>
                        </td>
                        <td className="py-3 font-mono">{pos.quantity}</td>
                        <td className="py-3 font-mono">{formatCurrency(pos.entryPrice)}</td>
                        <td className="py-3 font-mono text-gray-300">{formatCurrency(pos.markPrice)}</td>
                        <td className={`py-3 text-right font-mono font-semibold ${posPnlClass}`}>
                          {upnl >= 0 ? '+' : ''}{formatCurrency(upnl)}
                        </td>
                        <td className={`py-3 text-right font-mono font-semibold ${posPnlClass}`}>
                          {pos.pnlPercent >= 0 ? '+' : ''}{pos.pnlPercent}%
                        </td>
                        <td className="py-3 font-mono text-gray-400">
                          {pos.liquidationPrice > 0 ? formatCurrency(pos.liquidationPrice) : '--'}
                        </td>
                        <td className="py-3 text-right">
                          <button
                            onClick={() => handleClosePosition(pos.symbol)}
                            className="px-2.5 py-1 bg-binanceRed/10 hover:bg-binanceRed text-binanceRed hover:text-white border border-binanceRed/30 rounded font-bold transition-all text-[10px]"
                          >
                            Market Close
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Open Orders Card */}
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-borderLight pb-3">
            <h2 className="text-white font-bold text-base">Open Orders</h2>
            <button
              onClick={() => forceRefresh()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 border border-borderLight hover:border-accentGold hover:text-accentGold text-gray-400 text-xs font-semibold rounded-md transition-all bg-transparent"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              Refresh
            </button>
          </div>

          <div className="overflow-x-auto min-h-[150px]">
            <table className="w-full text-xs text-left border-collapse min-w-[500px]">
              <thead>
                <tr className="text-gray-500 border-b border-borderLight/40 font-semibold">
                  <th className="py-2">Symbol</th>
                  <th className="py-2">Side</th>
                  <th className="py-2">Type</th>
                  <th className="py-2">Qty</th>
                  <th className="py-2 font-mono">Price</th>
                  <th className="py-2 font-mono">Stop Price</th>
                  <th className="py-2">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {orders.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-gray-500 italic">No open orders</td>
                  </tr>
                ) : (
                  orders.map(order => (
                    <tr key={order.orderId} className="border-b border-borderLight/20 hover:bg-bgTertiary/20 transition-colors">
                      <td className="py-3 font-bold text-white">{order.symbol}</td>
                      <td className="py-3">
                        <span className={`px-1.5 py-0.5 rounded font-bold text-[9px] ${
                          order.side === 'BUY' 
                            ? 'bg-binanceGreen/10 text-binanceGreen' 
                            : 'bg-binanceRed/10 text-binanceRed'
                        }`}>
                          {order.side === 'BUY' ? 'BUY' : 'SELL'}
                        </span>
                      </td>
                      <td className="py-3 text-gray-300 font-mono text-[10px]">
                        {order.type} {order.isAlgo && <span className="text-accentGold font-bold">(ALGO)</span>}
                      </td>
                      <td className="py-3 font-mono">{order.origQty}</td>
                      <td className="py-3 font-mono">
                        {order.price > 0 ? formatCurrency(order.price) : '--'}
                      </td>
                      <td className="py-3 font-mono text-accentGold font-semibold">
                        {order.stopPrice > 0 ? formatCurrency(order.stopPrice) : '--'}
                      </td>
                      <td className="py-3 text-gray-400 font-mono text-[10px]">{order.status}</td>
                      <td className="py-3 text-right">
                        <button
                          onClick={() => handleCancelOrder(order.symbol, order.orderId, order.isAlgo)}
                          className="px-2.5 py-1 bg-transparent border border-borderLight hover:border-binanceRed hover:text-binanceRed rounded text-gray-400 transition-all text-[10px]"
                        >
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* ─── PnL Performance Chart ─── */}
      <section className="select-none">
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-borderLight pb-3">
            <div className="flex flex-col gap-0.5">
              <h2 className="text-white font-bold text-base">PnL Equity Curve (Cumulative Net Profit)</h2>
              <p className="text-[10px] text-gray-400 leading-normal">
                Visual history of net realized P&L plus real-time unrealized positions.
              </p>
            </div>
            {pnlInfo && (
              <div className="text-xs font-mono font-bold flex items-center gap-3">
                <span className="text-gray-500">Total Profit:</span>
                <span className={parseFloat(pnlInfo.total.total_pnl) >= 0 ? 'text-binanceGreen' : 'text-binanceRed'}>
                  {formatCurrency(pnlInfo.total.total_pnl)}
                </span>
              </div>
            )}
          </div>
          <div className="w-full h-[250px] md:h-[300px]">
            <PnlChart />
          </div>
        </div>
      </section>

      {/* ─── TRADE HISTORY ─── */}
      <section className="select-none">
        <div className="bg-bgSecondary border border-borderLight rounded-xl p-5 flex flex-col gap-4">
          <div className="border-b border-borderLight pb-3">
            <h2 className="text-white font-bold text-base">Trade History</h2>
          </div>
          
          <div className="overflow-x-auto min-h-[150px] max-h-[400px] overflow-y-auto pr-1">
            <table className="w-full text-xs text-left border-collapse min-w-[600px]">
              <thead>
                <tr className="text-gray-500 border-b border-borderLight/40 font-semibold sticky top-0 bg-bgSecondary">
                  <th className="py-2">Time</th>
                  <th className="py-2">Symbol</th>
                  <th className="py-2">Side</th>
                  <th className="py-2">Type</th>
                  <th className="py-2">Qty</th>
                  <th className="py-2">Price</th>
                  <th className="py-2 text-right">Realized PnL</th>
                </tr>
              </thead>
              <tbody>
                {trades.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-gray-500 italic">No trade logs available</td>
                  </tr>
                ) : (
                  trades.map((trade, idx) => {
                    const rpnl = parseFloat(trade.realized_pnl || trade.pnl || 0);
                    const rpnlClass = rpnl > 0 ? 'text-binanceGreen' : (rpnl < 0 ? 'text-binanceRed' : 'text-gray-400');
                    return (
                      <tr key={trade.id || idx} className="border-b border-borderLight/20 hover:bg-bgTertiary/20 transition-colors">
                        <td className="py-3 font-mono text-gray-400 text-[10px]">
                          {formatTime(trade.timestamp || trade.time)}
                        </td>
                        <td className="py-3 font-bold text-white">{trade.symbol}</td>
                        <td className="py-3">
                          <span className={`px-1.5 py-0.5 rounded font-bold text-[9px] ${
                            trade.side === 'BUY' || trade.side === 'LONG'
                              ? 'bg-binanceGreen/10 text-binanceGreen' 
                              : 'bg-binanceRed/10 text-binanceRed'
                          }`}>
                            {trade.side}
                          </span>
                        </td>
                        <td className="py-3 text-gray-300 font-mono text-[10px]">{trade.type || 'MARKET'}</td>
                        <td className="py-3 font-mono">{trade.qty || trade.quantity}</td>
                        <td className="py-3 font-mono">{formatCurrency(trade.price)}</td>
                        <td className={`py-3 text-right font-mono font-semibold ${rpnlClass}`}>
                          {rpnl !== 0 ? (rpnl >= 0 ? '+' : '') + formatCurrency(rpnl) : '$0.00'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination controls */}
          {totalTrades > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-borderLight/30 pt-4 text-xs text-gray-400">
              <div className="flex items-center gap-2">
                <span>Show</span>
                <select
                  value={tradePageSize}
                  onChange={(e) => {
                    setTradePageSize(parseInt(e.target.value));
                    setTradePage(1); // Reset to first page
                  }}
                  className="px-2 py-1 bg-bgTertiary border border-borderLight rounded text-white font-mono outline-none"
                >
                  {[10, 20, 50, 100].map(sz => (
                    <option key={sz} value={sz}>{sz}</option>
                  ))}
                </select>
                <span>entries</span>
              </div>
              <div className="flex items-center gap-1.5 font-mono">
                <span>Showing {(tradePage - 1) * tradePageSize + 1} to {Math.min(tradePage * tradePageSize, totalTrades)} of {totalTrades} entries</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setTradePage(prev => Math.max(prev - 1, 1))}
                  disabled={tradePage === 1}
                  className="px-3 py-1.5 bg-bgTertiary hover:bg-borderLight/50 disabled:opacity-40 disabled:hover:bg-bgTertiary text-white border border-borderLight rounded transition-all font-bold"
                >
                  Prev
                </button>
                <span className="px-3 py-1.5 bg-bgPrimary border border-borderLight/60 rounded text-accentGold font-bold">
                  Page {tradePage} / {Math.ceil(totalTrades / tradePageSize) || 1}
                </span>
                <button
                  onClick={() => setTradePage(prev => Math.min(prev + 1, Math.ceil(totalTrades / tradePageSize)))}
                  disabled={tradePage >= Math.ceil(totalTrades / tradePageSize)}
                  className="px-3 py-1.5 bg-bgTertiary hover:bg-borderLight/50 disabled:opacity-40 disabled:hover:bg-bgTertiary text-white border border-borderLight rounded transition-all font-bold"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
