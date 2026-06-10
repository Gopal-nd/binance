import React, { useState, useEffect } from 'react';
import { useSSE } from '../context/SSEContext';
import { showToast } from '../utils/toast';

const MIN_QTYS = {
  'SOLUSDT': 0.1,
  'BTCUSDT': 0.001,
  'BNBUSDT': 0.01,
  'ETHUSDT': 0.001,
  'ZECUSDT': 0.01,
  'HYPEUSDT': 0.1,
  'XRPUSDT': 1.0,
  'WLDUSDT': 0.1,
  'DOGEUSDT': 1.0,
  'SUIUSDT': 0.1
};

const STRATEGY_DETAILS = {
  'EMA_RSI_TREND': {
    title: 'EMA Cross + RSI',
    desc: 'Trend Following strategy that enters long trades when a short-term trend crosses above a long-term trend, and short trades when it crosses below, confirmed by momentum.',
    analogy: 'Think of the 9 EMA as a fast speedometer (representing speed over the last 9 minutes) and the 21 EMA as a slow speedometer (representing speed over 21 minutes). When the fast speed crosses above the slow speed, the market is accelerating upward. RSI confirms that there is still plenty of fuel in the gas tank to sustain the upward movement.',
    example: 'If SOL is trading at $140, and the 9 EMA crosses above the 21 EMA with RSI at 58, the bot triggers a LONG entry. Stop-Loss is set at the recent swing low (e.g. $138) and Take-Profit is set at $144 (1:2 risk-to-reward ratio).',
    triggers: [
      'LONG entry: 9 EMA crosses above 21 EMA AND RSI is above 50.',
      'SHORT entry: 9 EMA crosses below 21 EMA AND RSI is below 50.',
      'Exit: Bracket order triggers Stop-Loss (recent swing low/high) or Take-Profit (2x risk).'
    ]
  },
  'BB_RSI_REVERSION': {
    title: 'Bollinger Bands + RSI',
    desc: 'Mean Reversion strategy that trades against extreme price moves, expecting the price to bounce back to its average.',
    analogy: 'Price travels inside rubber bands. When price stretches and pierces the outer band, it\'s ready to snap back to the middle. RSI measures if the asset is overbought (too expensive, >65) or oversold (bargain deal, <35).',
    example: 'If SOL drops sharply and pierces the lower Bollinger Band at $135, and RSI falls to 28, the bot assumes it\'s oversold and will snap back. It enters a LONG trade expecting a bounce.',
    triggers: [
      'LONG entry: Price low touches or falls below the Lower Bollinger Band AND RSI is below 35.',
      'SHORT entry: Price high touches or rises above the Upper Bollinger Band AND RSI is above 65.',
      'Exit: Fixed 1.5% Stop-Loss and 3.0% Take-Profit bracket order.'
    ]
  },
  'SUPERTREND_MACD': {
    title: 'Supertrend + MACD',
    desc: 'Confluence Trend strategy that uses Supertrend line crossovers confirmed by MACD momentum shifts.',
    analogy: 'Supertrend draws a "ceiling" or "floor" line around the price. If price breaks the ceiling, it becomes a floor, indicating a new uptrend. MACD measures the strength of the trend so we don\'t enter a weak signal.',
    example: 'If BTC price breaks above the Supertrend ceiling, flipping it to green (Bullish), and MACD is showing rising green bars (positive momentum), the bot triggers a LONG trade.',
    triggers: [
      'LONG entry: Supertrend flips to BUY (green) AND MACD line is above MACD signal line.',
      'SHORT entry: Supertrend flips to SELL (red) AND MACD line is below MACD signal line.',
      'Exit: Stop-Loss set directly at the Supertrend line, Take-Profit set at 2x the distance.'
    ]
  }
};

export default function BotsPage() {
  const { prices, triggerRefresh, forceRefresh } = useSSE();
  
  // Configurations
  const [config, setConfig] = useState(null);
  const [botsState, setBotsState] = useState([]);
  const [selectedStrategy, setSelectedStrategy] = useState('EMA_RSI_TREND');
  const [selectedAsset, setSelectedAsset] = useState('ALL');
  
  // Trades list
  const [loadedTrades, setLoadedTrades] = useState([]);
  const [currentTradesTab, setCurrentTradesTab] = useState('active');
  const [allocationInput, setAllocationInput] = useState('');
  const [isSavingAllocation, setIsSavingAllocation] = useState(false);
  const [paginatedTrades, setPaginatedTrades] = useState([]);
  const [tradePage, setTradePage] = useState(1);
  const [tradePageSize, setTradePageSize] = useState(10);
  const [totalTrades, setTotalTrades] = useState(0);

  // Fetch initial config
  useEffect(() => {
    fetch('/api/config')
      .then(res => res.json())
      .then(data => setConfig(data))
      .catch(err => console.error("Error fetching config in BotsPage:", err));
  }, []);

  // Fetch bots list on mount and triggerRefresh
  useEffect(() => {
    async function loadBots() {
      try {
        const res = await fetch('/api/bots');
        if (res.ok) {
          const data = await res.json();
          setBotsState(data.bots || []);
        }
      } catch (err) {
        console.error("Failed to load strategy bots status:", err);
      }
    }
    loadBots();
  }, [triggerRefresh]);

  // Fetch bot trade logs whenever activeAsset or triggerRefresh changes
  useEffect(() => {
    async function loadBotTrades() {
      try {
        const res = await fetch(`/api/bots/ALL/trades?symbol=${selectedAsset}`);
        if (res.ok) {
          const data = await res.json();
          setLoadedTrades(data.trades || []);
        }
      } catch (err) {
        console.error("Failed to load bot trades:", err);
      }
    }
    loadBotTrades();
  }, [selectedAsset, triggerRefresh]);

  // Fetch paginated bot trades
  useEffect(() => {
    async function loadPaginatedBotTrades() {
      try {
        const res = await fetch(`/api/bots/ALL/trades?symbol=${selectedAsset}&page=${tradePage}&limit=${tradePageSize}`);
        if (res.ok) {
          const data = await res.json();
          setPaginatedTrades(data.trades || []);
          setTotalTrades(data.total || 0);
        }
      } catch (err) {
        console.error("Failed to load paginated bot trades:", err);
      }
    }
    loadPaginatedBotTrades();
  }, [selectedAsset, tradePage, tradePageSize, triggerRefresh]);

  // Sync allocation input with selected bot allocation
  useEffect(() => {
    const activeBot = botsState.find(b => b.name === selectedStrategy);
    if (activeBot) {
      setAllocationInput(String(activeBot.allocation));
    }
  }, [selectedStrategy, botsState]);

  const toggleStrategy = async (e, name) => {
    e.stopPropagation(); // Avoid choosing the strategy card
    try {
      showToast(`Requesting status toggle...`, 'info');
      const res = await fetch(`/api/bots/${name}/toggle`, { method: 'POST' });
      const result = await res.json();
      if (res.ok && result.success) {
        showToast(`Bot ${name} status toggled!`, 'success');
        forceRefresh();
      } else {
        showToast(result.msg || 'Toggle failed', 'error');
      }
    } catch (err) {
      showToast('Error toggling bot status', 'error');
      console.error(err);
    }
  };

  const handleUpdateAllocation = async () => {
    const inputVal = parseFloat(allocationInput);
    if (isNaN(inputVal) || inputVal <= 0) {
      showToast('Please enter a valid positive allocation amount', 'error');
      return;
    }
    try {
      setIsSavingAllocation(true);
      showToast('Saving allocation setting...', 'info');
      const res = await fetch(`/api/bots/${selectedStrategy}/allocation?allocation=${inputVal}`, {
        method: 'POST'
      });
      const result = await res.json();
      if (res.ok && result.success) {
        showToast('Allocation updated successfully!', 'success');
        forceRefresh();
      } else {
        showToast(result.msg || 'Update failed', 'error');
      }
    } catch (err) {
      showToast('Error updating allocation', 'error');
      console.error(err);
    } finally {
      setIsSavingAllocation(false);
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

  // Helper to retrieve open position for a symbol
  const getOpenPositionForSymbol = (symbol) => {
    for (const bot of botsState) {
      const positions = bot.active_positions || [];
      const openPos = positions.find(p => p.isOpen && p.symbol === symbol);
      if (openPos) return openPos;
    }
    return null;
  };

  // Calculate Active Positions across bots
  const activePositions = [];
  botsState.forEach(bot => {
    const positions = bot.active_positions || [];
    positions.forEach(pos => {
      if (pos.isOpen) {
        // Find corresponding entry trade
        const entryTrade = loadedTrades.find(
          t => t.symbol === pos.symbol && t.strategy === bot.name && parseFloat(t.realized_pnl || 0) === 0
        );
        activePositions.push({
          timestamp: entryTrade ? entryTrade.timestamp : null,
          strategy: bot.name,
          symbol: pos.symbol,
          side: pos.side === 'LONG' ? 'BUY' : 'SELL',
          order_type: entryTrade ? entryTrade.order_type : 'MARKET',
          quantity: pos.quantity,
          price: pos.entryPrice,
          stop_loss: pos.stopLoss,
          take_profit: pos.takeProfit,
          unrealized_pnl: pos.unrealizedPnl,
          pnl_percent: pos.pnlPercent,
          isPosition: true
        });
      }
    });
  });

  // Filter displaying list of trades
  let displayTrades = [];
  if (currentTradesTab === 'active') {
    displayTrades = activePositions;
    // Filter by selected asset if not ALL
    if (selectedAsset !== 'ALL') {
      displayTrades = displayTrades.filter(t => t.symbol === selectedAsset);
    }
  } else {
    // For historical trades, we use paginatedTrades directly since the backend already did the symbol filtering!
    displayTrades = paginatedTrades.filter(trade => {
      const openPos = getOpenPositionForSymbol(trade.symbol);
      const isTradeActive = openPos !== null && openPos.strategy === trade.strategy && parseFloat(trade.realized_pnl || 0) === 0;
      return !isTradeActive;
    });
  }

  const activeBotDetails = botsState.find(b => b.name === selectedStrategy);
  const pnlVal = activeBotDetails ? parseFloat(activeBotDetails.performance.total_pnl) : 0.0;
  const strategyExplanation = STRATEGY_DETAILS[selectedStrategy];

  // Helper to render live indicator details for cards
  const renderIndicatorLabel = (bot) => {
    if (selectedAsset === 'ALL') {
      return (
        <span className="text-gray-500 italic">Select Asset to View</span>
      );
    }
    const symData = bot.indicators?.[selectedAsset] || {};
    if (bot.name === 'EMA_RSI_TREND') {
      return (
        <div className="flex flex-col gap-1 w-full text-white">
          <div className="flex justify-between">
            <span>EMA(9)/EMA(21):</span>
            <span className="font-bold">{symData.ema9 ? `${symData.ema9.toFixed(2)} / ${symData.ema21.toFixed(2)}` : '-- / --'}</span>
          </div>
          <div className="flex justify-between">
            <span>RSI(14):</span>
            <span className="font-bold">{symData.rsi14 ? symData.rsi14.toFixed(1) : '--'}</span>
          </div>
        </div>
      );
    } else if (bot.name === 'BB_RSI_REVERSION') {
      return (
        <div className="flex flex-col gap-1 w-full text-white">
          <div className="flex justify-between">
            <span>BB Bands:</span>
            <span className="font-bold">{symData.upper ? `${symData.upper.toFixed(2)} / ${symData.lower.toFixed(2)}` : '-- / --'}</span>
          </div>
          <div className="flex justify-between">
            <span>RSI(14):</span>
            <span className="font-bold">{symData.rsi14 ? symData.rsi14.toFixed(1) : '--'}</span>
          </div>
        </div>
      );
    } else if (bot.name === 'SUPERTREND_MACD') {
      return (
        <div className="flex flex-col gap-1 w-full text-white">
          <div className="flex justify-between">
            <span>Supertrend:</span>
            <span className="font-bold">{symData.supertrend ? `${symData.supertrend.toFixed(2)} (${symData.direction === 1 ? 'Bull' : 'Bear'})` : '--'}</span>
          </div>
          <div className="flex justify-between">
            <span>MACD Hist:</span>
            <span className="font-bold">{symData.macd_hist ? symData.macd_hist.toFixed(4) : '--'}</span>
          </div>
        </div>
      );
    }
    return null;
  };

  // Min entry calculation based on selected asset price
  const activePrice = prices[selectedAsset] || 0.0;
  const minQty = MIN_QTYS[selectedAsset] || 0.0;
  const minNotional = activePrice * minQty;
  const minMargin = minNotional / 20.0;

  const strategyDisplayNameMap = {
    'EMA_RSI_TREND': 'EMA Cross + RSI',
    'BB_RSI_REVERSION': 'Bollinger + RSI',
    'SUPERTREND_MACD': 'Supertrend + MACD',
    'manual': 'Manual'
  };

  return (
    <div className="flex flex-col gap-6 select-none">
      
      {/* Active Asset Selection Row */}
      <div className="flex flex-col md:flex-row items-stretch md:items-center gap-4 bg-bgSecondary border border-borderLight rounded-xl p-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Select Active Crypto Asset</label>
          <div className="flex items-center gap-3">
            <select 
              value={selectedAsset} 
              onChange={(e) => setSelectedAsset(e.target.value)}
              className="px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
            >
              <option value="ALL">ALL Assets</option>
              {config?.pairs.map(symbol => (
                <option key={symbol} value={symbol}>{symbol.replace('USDT', '')} / USDT</option>
              ))}
            </select>
            
            {selectedAsset !== 'ALL' && (
              <div className="text-sm font-mono text-gray-400 bg-bgPrimary px-3 py-2 rounded-md border border-borderLight flex items-center gap-2">
                <span className="text-gray-500">Live Price:</span>
                <span className="text-accentGold font-bold">
                  {activePrice > 0 ? formatCurrency(activePrice) : 'Loading...'}
                </span>
                <span className="w-2 h-2 bg-binanceGreen rounded-full inline-block animate-pulse"></span>
              </div>
            )}
          </div>
        </div>
        <div className="md:ml-auto text-[11px] text-gray-400 max-w-lg bg-bgPrimary/30 p-3 rounded-lg border border-borderLight/40 leading-relaxed">
          <span className="font-bold text-gray-300 block mb-0.5">💡 Strategy Details & Parameters Ticker</span>
          Switching the active crypto asset changes the live indicators, trades, and calculated minimum order sizes for that specific pair on all strategy cards.
        </div>
      </div>

      {/* Strategy Cards Header */}
      <div className="flex items-center justify-between border-b border-borderLight pb-2">
        <h2 className="text-white font-bold text-base">Select Strategy Bot</h2>
        <span className="text-[11px] text-gray-400">Click a card to view its performance details & trade logs.</span>
      </div>

      {/* Strategy Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {botsState.map(bot => {
          const isSelected = selectedStrategy === bot.name;
          const pnlVal = parseFloat(bot.performance.total_pnl);
          const cardPnlClass = pnlVal >= 0 ? 'text-binanceGreen' : 'text-binanceRed';
          return (
            <div 
              key={bot.name}
              onClick={() => setSelectedStrategy(bot.name)}
              className={`bg-bgSecondary border rounded-xl p-5 cursor-pointer hover:border-gray-500 transition-all flex flex-col justify-between relative ${
                isSelected ? 'border-accentGold bg-accentGoldDim/5' : 'border-borderLight'
              }`}
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-white font-bold text-sm">{bot.display_name}</h3>
                <div className="flex items-center gap-2">
                  <span className="text-[9px] text-accentGold bg-accentGoldDim px-1.5 py-0.5 rounded font-mono font-bold">
                    {selectedAsset === 'ALL' ? 'ALL' : selectedAsset.replace('USDT', '')}
                  </span>
                  <span className={`px-2 py-0.5 text-[9px] font-bold rounded uppercase border ${
                    bot.enabled 
                      ? 'bg-binanceGreen/10 text-binanceGreen border-binanceGreen/30' 
                      : 'bg-binanceRed/10 text-binanceRed border-binanceRed/30'
                  }`}>
                    {bot.enabled ? 'Active' : 'Stopped'}
                  </span>
                </div>
              </div>

              {/* Mini Stats */}
              <div className="grid grid-cols-2 gap-4 border-b border-borderLight/40 pb-4 mb-4 text-xs">
                <div>
                  <span className="text-gray-400 block mb-0.5">Total PnL</span>
                  <span className={`font-mono font-bold ${cardPnlClass}`}>{formatCurrency(pnlVal)}</span>
                </div>
                <div>
                  <span className="text-gray-400 block mb-0.5">Win Rate</span>
                  <span className="font-mono font-bold text-gray-300">{(bot.performance.win_rate || 0).toFixed(2)}%</span>
                </div>
              </div>

              {/* Live indicators label on card */}
              <div className="flex flex-col gap-1.5 text-xs text-gray-400 font-mono mb-6 w-full">
                {renderIndicatorLabel(bot)}

                {/* SL/TP info block */}
                <div className="border-t border-borderLight/40 pt-2.5 mt-2 flex flex-col gap-1 text-[10px]">
                  <div className="flex justify-between">
                    <span className="text-gray-400">Stop-Loss (SL):</span>
                    <span className="text-accentGold font-bold">
                      {bot.name === 'BB_RSI_REVERSION' ? 'Fixed 1.5% (-30% ROE)' : 'Swing Level (0.5% - 3%)'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">Target (TP):</span>
                    <span className="text-binanceGreen font-bold">
                      {bot.name === 'BB_RSI_REVERSION' ? 'Fixed 3.0% (+60% ROE)' : '2x SL Distance (1:2 R:R)'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Control Toggle */}
              <button 
                onClick={(e) => toggleStrategy(e, bot.name)}
                className={`w-full py-2.5 font-semibold rounded-lg text-xs transition-all text-white shadow-lg ${
                  bot.enabled 
                    ? 'bg-binanceRed hover:bg-rose-600' 
                    : 'bg-binanceGreen hover:bg-emerald-600'
                }`}
              >
                {bot.enabled ? 'Stop Bot' : 'Start Bot'}
              </button>
            </div>
          );
        })}
      </div>

      {/* Selected Strategy Performance details */}
      {activeBotDetails && strategyExplanation && (
        <div className="bg-bgSecondary/95 border border-borderLight rounded-xl p-5 flex flex-col gap-4 mt-2">
          <div className="flex justify-between items-center border-b border-borderLight pb-2">
            <h3 className="text-white font-bold text-sm">
              {activeBotDetails.display_name} Details & Configuration
            </h3>
            <span className={`px-2 py-0.5 text-[9px] font-bold rounded uppercase border ${
              activeBotDetails.enabled 
                ? 'bg-binanceGreen/10 text-binanceGreen border-binanceGreen/30' 
                : 'bg-binanceRed/10 text-binanceRed border-binanceRed/30'
            }`}>
              {activeBotDetails.enabled ? 'Active' : 'Stopped'}
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mt-2">
            
            {/* Strategy Logic descriptions */}
            <div className="lg:col-span-2 bg-bgPrimary/40 border border-borderLight/60 rounded-xl p-5 flex flex-col gap-4">
              <div>
                <h4 className="text-accentGold font-bold text-xs uppercase tracking-wider">How This Strategy Works</h4>
                <p className="text-xs text-gray-300 mt-1.5 leading-relaxed">{strategyExplanation.desc}</p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                <div className="bg-bgSecondary/40 border border-borderLight/40 rounded-lg p-3.5">
                  <span className="text-[10px] font-semibold text-gray-300 block uppercase">For the Common Man</span>
                  <p className="text-[11px] text-gray-400 mt-1 leading-normal">{strategyExplanation.analogy}</p>
                </div>
                <div className="bg-bgSecondary/40 border border-borderLight/40 rounded-lg p-3.5">
                  <span className="text-[10px] font-semibold text-gray-300 block uppercase">Real-World Example</span>
                  <p className="text-[11px] text-gray-400 mt-1 leading-normal">{strategyExplanation.example}</p>
                </div>
              </div>
              <div className="border-t border-borderLight/40 pt-3 flex flex-col gap-1.5">
                <span className="text-[10px] font-semibold text-gray-300 uppercase">Exact Execution Triggers:</span>
                <ul className="list-disc list-inside text-[11px] text-gray-400 flex flex-col gap-1">
                  {strategyExplanation.triggers.map((trig, index) => (
                    <li key={index}>{trig}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Strategy Settings & Stats */}
            <div className="flex flex-col gap-4">
              
              {/* Allocation panel */}
              <div className="bg-bgPrimary/40 border border-borderLight/60 rounded-xl p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-bold uppercase tracking-wider text-gray-400">Position Allocation (USDT)</label>
                  <span className="text-[9px] bg-accentGoldDim text-accentGold border border-accentGold/20 px-2 py-0.5 rounded font-mono font-bold">
                    {selectedAsset !== 'ALL' && activePrice > 0 
                      ? `Min Entry: $${minNotional.toFixed(2)} ($${minMargin.toFixed(2)} margin)` 
                      : 'Min Entry: --'}
                  </span>
                </div>
                <div className="flex gap-2">
                  <input 
                    type="number"
                    min="1"
                    step="any"
                    value={allocationInput}
                    onChange={(e) => setAllocationInput(e.target.value)}
                    className="flex-1 px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-sm outline-none focus:border-accentGold transition-colors"
                    placeholder="e.g. 10.0"
                  />
                  <button 
                    onClick={handleUpdateAllocation}
                    disabled={isSavingAllocation}
                    className="px-4 py-2 bg-accentGold hover:bg-yellow-500 active:scale-95 text-bgPrimary font-bold rounded-md text-xs transition-all shadow-md"
                  >
                    Save
                  </button>
                </div>
                <p className="text-[10px] text-gray-400 leading-normal">
                  Set how much USDT this strategy bot is allowed to use per trade. Note: Leverage is 20x, so a $10 allocation uses a $200 position size.
                </p>
              </div>

              {/* Bot stats dashboard */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-bgPrimary/60 border border-borderLight/60 rounded-lg p-3.5">
                  <span className="text-[9px] text-gray-400 font-semibold uppercase tracking-wider block">Net PnL</span>
                  <span className={`text-sm font-bold font-mono mt-0.5 block ${
                    pnlVal >= 0 ? 'text-binanceGreen' : 'text-binanceRed'
                  }`}>
                    {formatCurrency(pnlVal)}
                  </span>
                </div>
                <div className="bg-bgPrimary/60 border border-borderLight/60 rounded-lg p-3.5">
                  <span className="text-[9px] text-gray-400 font-semibold uppercase tracking-wider block">Win Rate</span>
                  <span className={`text-sm font-bold font-mono mt-0.5 block ${
                    (activeBotDetails.performance.win_rate || 0) >= 50 ? 'text-binanceGreen' : 'text-binanceRed'
                  }`}>
                    {(activeBotDetails.performance.win_rate || 0).toFixed(2)}%
                  </span>
                </div>
                <div className="bg-bgPrimary/60 border border-borderLight/60 rounded-lg p-3.5">
                  <span className="text-[9px] text-gray-400 font-semibold uppercase tracking-wider block">Closed Trades</span>
                  <div className="flex items-center gap-1.5 mt-0.5 text-xs font-bold text-gray-300">
                    <span className="font-mono">{activeBotDetails.performance.total_trades}</span>
                    <span className="flex items-center gap-0.5 text-[9px]">
                      <span className="text-binanceGreen">{activeBotDetails.performance.win_count || 0}W</span>
                      <span className="text-gray-500">/</span>
                      <span className="text-binanceRed">{activeBotDetails.performance.loss_count || 0}L</span>
                    </span>
                  </div>
                </div>
                <div className="bg-bgPrimary/60 border border-borderLight/60 rounded-lg p-3.5">
                  <span className="text-[9px] text-gray-400 font-semibold uppercase tracking-wider block">Est. Fees</span>
                  <span className="text-sm font-bold font-mono mt-0.5 block text-gray-300">
                    {formatCurrency(activeBotDetails.performance.total_commission || 0.0)}
                  </span>
                </div>
              </div>

            </div>

          </div>
        </div>
      )}

      {/* Strategy trades table */}
      <div className="bg-bgSecondary border border-borderLight rounded-xl p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-borderLight pb-3 mb-4 gap-3">
          <div className="flex items-center gap-4">
            <h3 className="text-white font-semibold text-sm">
              All Strategy Trade Logs ({selectedAsset})
            </h3>
            
            <div className="flex bg-bgPrimary p-0.5 rounded-lg border border-borderLight/40">
              <button
                onClick={() => setCurrentTradesTab('active')}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${
                  currentTradesTab === 'active' 
                    ? 'bg-accentGold text-bgPrimary font-bold shadow-sm' 
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                Active Trades
              </button>
              <button
                onClick={() => setCurrentTradesTab('old')}
                className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${
                  currentTradesTab === 'old' 
                    ? 'bg-accentGold text-bgPrimary font-bold shadow-sm' 
                    : 'text-gray-400 hover:text-white'
                }`}
              >
                Old Trades
              </button>
            </div>
          </div>
          
          <button 
            onClick={() => forceRefresh()}
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-accentGold font-medium bg-transparent border border-borderLight px-2.5 py-1.5 rounded self-end sm:self-auto transition-colors"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            Refresh Logs
          </button>
        </div>

        <div className="overflow-x-auto min-h-[150px]">
          <table className="w-full text-xs text-left border-collapse min-w-[800px]">
            <thead>
              <tr className="text-gray-500 border-b border-borderLight/40 font-semibold">
                <th className="py-2.5">Time</th>
                <th className="py-2.5">Bot</th>
                <th className="py-2.5">Symbol</th>
                <th className="py-2.5">Type</th>
                <th className="py-2.5">Side</th>
                <th className="py-2.5">Order</th>
                <th className="py-2.5 font-mono">Quantity</th>
                <th className="py-2.5 font-mono">Exec Price</th>
                <th className="py-2.5 font-mono text-accentGold">Stop-Loss</th>
                <th className="py-2.5 font-mono text-binanceGreen">Target (TP)</th>
                <th className="py-2.5 font-mono text-accentGold">Live Price</th>
                <th className="py-2.5 font-mono text-right">
                  {currentTradesTab === 'active' ? 'Unrealized PnL' : 'Realized PnL'}
                </th>
              </tr>
            </thead>
            <tbody>
              {displayTrades.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-8 text-center text-gray-500 italic">
                    No {currentTradesTab} trades registered on {selectedAsset} yet.
                  </td>
                </tr>
              ) : (
                displayTrades.map((trade, idx) => {
                  const pnlVal = parseFloat(trade.unrealized_pnl !== undefined ? trade.unrealized_pnl : (trade.realized_pnl || 0));
                  const isExit = trade.isPosition ? false : (pnlVal !== 0);
                  const isWin = trade.isPosition ? (pnlVal > 0) : (pnlVal > 0 && isExit);
                  const isLoss = trade.isPosition ? (pnlVal < 0) : (pnlVal < 0 && isExit);

                  let rowBgClass = 'border-b border-borderLight/20 hover:bg-bgTertiary/10 ';
                  if (trade.isPosition) {
                    rowBgClass += 'bg-bgSecondary/20';
                  } else if (isExit && isWin) {
                    rowBgClass += 'bg-binanceGreen/5';
                  } else if (isExit && isLoss) {
                    rowBgClass += 'bg-binanceRed/5';
                  } else {
                    rowBgClass += 'opacity-60'; // Entry orders greyed out
                  }

                  const timestampStr = trade.timestamp 
                    ? new Date(trade.timestamp).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                    : 'LIVE';

                  const botName = strategyDisplayNameMap[trade.strategy] || trade.strategy || 'Unknown';
                  const isPosOpen = trade.isPosition || (getOpenPositionForSymbol(trade.symbol) !== null);
                  const livePrice = prices[trade.symbol] || 0;
                  const livePriceText = isPosOpen && livePrice > 0 ? formatCurrency(livePrice) : '--';

                  let pnlColor = 'text-gray-500';
                  let pnlText = '--';
                  if (trade.isPosition) {
                    pnlColor = pnlVal >= 0 ? 'text-binanceGreen font-bold' : 'text-binanceRed font-bold';
                    pnlText = `${pnlVal >= 0 ? '+' : ''}${formatCurrency(pnlVal)} (${pnlVal >= 0 ? '+' : ''}${trade.pnl_percent || '0.00'}%)`;
                  } else if (isExit) {
                    pnlColor = isWin ? 'text-binanceGreen font-bold' : (isLoss ? 'text-binanceRed font-bold' : 'text-gray-500');
                    pnlText = `${pnlVal >= 0 ? '+' : ''}${formatCurrency(pnlVal)}`;
                  }

                  return (
                    <tr key={trade.id || idx} className={`${rowBgClass} transition-colors`}>
                      <td className="py-2.5 font-mono text-gray-400 text-[10px]">{timestampStr}</td>
                      <td className="py-2.5 text-gray-300">{botName}</td>
                      <td className="py-2.5 font-bold text-white">{trade.symbol}</td>
                      <td className="py-2.5">
                        {trade.isPosition ? (
                          <span className="px-1.5 py-0.5 text-[8px] font-bold rounded bg-accentGoldDim text-accentGold border border-accentGold/20 uppercase font-mono">ACTIVE</span>
                        ) : isExit ? (
                          <span className={`px-1.5 py-0.5 text-[8px] font-bold rounded ${
                            isWin ? 'bg-binanceGreen/20 text-binanceGreen' : 'bg-binanceRed/20 text-binanceRed'
                          } uppercase`}>{isWin ? 'WIN' : 'LOSS'}</span>
                        ) : (
                          <span className="px-1.5 py-0.5 text-[8px] font-bold rounded bg-blue-500/20 text-blue-400 uppercase">ENTRY</span>
                        )}
                      </td>
                      <td className="py-2.5">
                        <span className={`font-semibold ${trade.side === 'BUY' ? 'text-binanceGreen' : 'text-binanceRed'}`}>
                          {trade.side}
                        </span>
                      </td>
                      <td className="py-2.5 text-gray-400 font-mono text-[10px]">{trade.order_type || 'MARKET'}</td>
                      <td className="py-2.5 font-mono text-gray-300">{trade.quantity}</td>
                      <td className="py-2.5 font-mono text-gray-300">{formatCurrency(trade.price)}</td>
                      <td className="py-2.5 font-mono text-accentGold">
                        {trade.stop_loss > 0 ? formatCurrency(trade.stop_loss) : '--'}
                      </td>
                      <td className="py-2.5 font-mono text-binanceGreen">
                        {trade.take_profit > 0 ? formatCurrency(trade.take_profit) : '--'}
                      </td>
                      <td className="py-2.5 font-mono text-accentGold">{livePriceText}</td>
                      <td className={`py-2.5 text-right font-mono ${pnlColor}`}>{pnlText}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination controls */}
        {currentTradesTab === 'old' && totalTrades > 0 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-borderLight/30 pt-4 text-xs text-gray-400 select-none">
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
    </div>
  );
}
