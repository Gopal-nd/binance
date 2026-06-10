import React, { useState, useEffect } from 'react';
import { useSSE } from '../context/SSEContext';

const ASSET_SPECIFICATIONS = {
  'SOL': { defaultPrice: 65.0, mmr: 0.01 },
  'BTC': { defaultPrice: 65000.0, mmr: 0.004 },
  'ETH': { defaultPrice: 3400.0, mmr: 0.004 },
  'BNB': { defaultPrice: 580.0, mmr: 0.01 },
  'CUSTOM': { defaultPrice: 100.0, mmr: 0.01 }
};

export default function Calculator() {
  const { prices } = useSSE();
  
  // State
  const [config, setConfig] = useState(null);
  const [assetConfig, setAssetConfig] = useState(ASSET_SPECIFICATIONS);
  const [calcSide, setCalcSide] = useState('LONG'); // 'LONG' or 'SHORT'
  const [selectedAsset, setSelectedAsset] = useState('SOL');
  const [entryPrice, setEntryPrice] = useState('65.0');
  const [exitPrice, setExitPrice] = useState('70.0');
  const [leverage, setLeverage] = useState(20);
  const [sizeMode, setSizeMode] = useState('USDT'); // 'USDT' or 'QTY'
  const [sizeUSDT, setSizeUSDT] = useState('1000');
  const [sizeQty, setSizeQty] = useState('15.3846');
  const [feeType, setFeeType] = useState('taker'); // 'taker' or 'maker'
  const [useBNB, setUseBNB] = useState(false);

  // Fetch config to build asset options
  useEffect(() => {
    fetch('/api/config')
      .then(res => res.json())
      .then(data => {
        setConfig(data);
        // Add dynamic asset configurations
        const updatedConfig = { ...ASSET_SPECIFICATIONS };
        data.pairs.forEach(symbol => {
          const shortName = symbol.replace('USDT', '');
          if (!updatedConfig[shortName]) {
            const mmr = (shortName === 'BTC' || shortName === 'ETH') ? 0.004 : 0.01;
            updatedConfig[shortName] = { defaultPrice: 1.0, mmr };
          }
        });
        setAssetConfig(updatedConfig);
        // Default to first config pair if available
        if (data.pairs.length > 0) {
          setSelectedAsset(data.pairs[0].replace('USDT', ''));
        }
      })
      .catch(err => console.error("Error fetching config in Calculator:", err));
  }, []);

  // Sync size inputs based on sizeMode and entryPrice changes
  useEffect(() => {
    const entry = parseFloat(entryPrice) || 0.0;
    if (entry <= 0) return;

    if (sizeMode === 'USDT') {
      const usdtVal = parseFloat(sizeUSDT) || 0.0;
      const calculatedQty = usdtVal / entry;
      setSizeQty(calculatedQty.toFixed(4));
    } else {
      const qtyVal = parseFloat(sizeQty) || 0.0;
      const calculatedUSDT = qtyVal * entry;
      setSizeUSDT(calculatedUSDT.toFixed(2));
    }
  }, [entryPrice, sizeMode]);

  // Asset change handler
  const handleAssetChange = (asset) => {
    setSelectedAsset(asset);
    
    // Determine entry price (live price first, then fallback config price)
    const spec = assetConfig[asset] || { defaultPrice: 100.0, mmr: 0.01 };
    let initEntry = spec.defaultPrice;
    
    const tickerKey = asset === 'CUSTOM' ? '' : (prices[asset + 'USDT'] ? asset + 'USDT' : (prices[asset] ? asset : ''));
    if (tickerKey && prices[tickerKey]) {
      initEntry = prices[tickerKey];
    }
    
    setEntryPrice(String(initEntry));
    
    // Target exit price (approx +5% for LONG, -5% for SHORT)
    const targetDiff = initEntry * 0.05;
    const initExit = calcSide === 'LONG' ? (initEntry + targetDiff) : (initEntry - targetDiff);
    setExitPrice(initExit.toFixed(4));
  };

  // Sync entry price with live ticker if user hasn't modified it manually or wants to reset
  const handleResetToLivePrice = () => {
    const tickerKey = selectedAsset === 'CUSTOM' ? '' : (prices[selectedAsset + 'USDT'] ? selectedAsset + 'USDT' : (prices[selectedAsset] ? selectedAsset : ''));
    if (tickerKey && prices[tickerKey]) {
      const liveVal = prices[tickerKey];
      setEntryPrice(String(liveVal));
      const targetDiff = liveVal * 0.05;
      const initExit = calcSide === 'LONG' ? (liveVal + targetDiff) : (liveVal - targetDiff);
      setExitPrice(initExit.toFixed(4));
      showToast('Reset entry price to live ticker', 'success');
    } else {
      showToast('Live ticker price not available yet', 'warning');
    }
  };

  const handleCalcSideChange = (side) => {
    setCalcSide(side);
    const entry = parseFloat(entryPrice) || 0.0;
    const targetDiff = entry * 0.05;
    const nextExit = side === 'LONG' ? (entry + targetDiff) : (entry - targetDiff);
    setExitPrice(nextExit.toFixed(4));
  };

  const handleLeverageSlider = (value) => {
    setLeverage(parseInt(value) || 1);
  };

  const handleLeverageNum = (value) => {
    let val = parseInt(value);
    if (isNaN(val) || val < 1) val = 1;
    if (val > 125) val = 125;
    setLeverage(val);
  };

  const handleSizeUSDTInput = (value) => {
    setSizeUSDT(value);
    const entry = parseFloat(entryPrice) || 1.0;
    const calculatedQty = (parseFloat(value) || 0) / entry;
    setSizeQty(calculatedQty.toFixed(4));
  };

  const handleSizeQtyInput = (value) => {
    setSizeQty(value);
    const entry = parseFloat(entryPrice) || 1.0;
    const calculatedUSDT = (parseFloat(value) || 0) * entry;
    setSizeUSDT(calculatedUSDT.toFixed(2));
  };

  // Math variables
  const entry = parseFloat(entryPrice) || 0.0;
  const exit = parseFloat(exitPrice) || 0.0;
  const mmr = assetConfig[selectedAsset]?.mmr || 0.01;
  const notionalUSDT = sizeMode === 'USDT' ? (parseFloat(sizeUSDT) || 0.0) : ((parseFloat(sizeQty) || 0.0) * entry);
  const qty = sizeMode === 'USDT' ? (entry > 0 ? (notionalUSDT / entry) : 0.0) : (parseFloat(sizeQty) || 0.0);

  // 1. Margin
  const initialMargin = notionalUSDT / leverage;

  // 2. Fees
  const feeRate = feeType === 'maker' ? 0.0002 : 0.0005; // 0.02% maker, 0.05% taker
  const bnbDiscount = useBNB ? 0.90 : 1.0;
  const effectiveFeeRate = feeRate * bnbDiscount;
  const entryFee = notionalUSDT * effectiveFeeRate;
  const exitFee = (qty * exit) * effectiveFeeRate;
  const totalFees = entryFee + exitFee;

  // 3. Gross PnL
  const grossPnl = calcSide === 'LONG' ? (qty * (exit - entry)) : (qty * (entry - exit));

  // 4. Net PnL and ROE
  const netPnl = grossPnl - totalFees;
  const netRoe = initialMargin > 0 ? (netPnl / initialMargin) * 100 : 0.0;

  // 5. Liquidation Price
  let liqPrice = 0.0;
  if (calcSide === 'LONG') {
    liqPrice = entry * (1 - (1 / leverage) + mmr);
  } else {
    liqPrice = entry * (1 + (1 / leverage) - mmr);
  }
  if (liqPrice < 0) liqPrice = 0.0;

  // Safety gauge
  let pctToLiq = 0.0;
  if (calcSide === 'LONG') {
    if (exit <= liqPrice) pctToLiq = 100;
    else pctToLiq = Math.max(0, Math.min(100, ((entry - exit) / (entry - liqPrice)) * 100));
  } else {
    if (exit >= liqPrice) pctToLiq = 100;
    else pctToLiq = Math.max(0, Math.min(100, ((exit - entry) / (liqPrice - entry)) * 100));
  }

  const safetyFill = 100 - pctToLiq;
  let safetyState = 'Safe';
  let barColor = 'bg-binanceGreen';
  let badgeStyle = 'bg-binanceGreen/10 text-binanceGreen border-binanceGreen/30';

  if (safetyFill < 20) {
    safetyState = 'LIQUIDATION RISK';
    barColor = 'bg-binanceRed';
    badgeStyle = 'bg-binanceRed/10 text-binanceRed border-binanceRed/30';
  } else if (safetyFill < 50) {
    safetyState = 'Warning / High Leverage';
    barColor = 'bg-yellow-500';
    badgeStyle = 'bg-yellow-500/10 text-yellow-500 border-yellow-500/30';
  }

  // Live Price ticker display
  const livePriceVal = prices[selectedAsset + 'USDT'] || prices[selectedAsset] || 0.0;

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

  // Generate deltas list for sensitivity simulation
  let deltas = [];
  if (selectedAsset === 'BTC') {
    deltas = [
      { label: '-10% Move', pct: -10 },
      { label: '-5% Move', pct: -5 },
      { label: '-1% Move', pct: -1 },
      { label: '-$100 Drop', value: -100 },
      { label: '-$10 Drop', value: -10 },
      { label: 'Entry Price', value: 0 },
      { label: '+$10 Rise', value: 10 },
      { label: '+$100 Rise', value: 100 },
      { label: '+1% Move', pct: 1 },
      { label: '+5% Move', pct: 5 },
      { label: '+10% Move', pct: 10 },
    ];
  } else if (selectedAsset === 'ETH' || selectedAsset === 'BNB') {
    deltas = [
      { label: '-10% Move', pct: -10 },
      { label: '-5% Move', pct: -5 },
      { label: '-1% Move', pct: -1 },
      { label: '-$10 Drop', value: -10 },
      { label: '-$1 Drop', value: -1 },
      { label: 'Entry Price', value: 0 },
      { label: '+$1 Rise', value: 1 },
      { label: '+$10 Rise', value: 10 },
      { label: '+1% Move', pct: 1 },
      { label: '+5% Move', pct: 5 },
      { label: '+10% Move', pct: 10 },
    ];
  } else { // SOL or CUSTOM
    deltas = [
      { label: '-10% Move', pct: -10 },
      { label: '-5% Move', pct: -5 },
      { label: '-1% Move', pct: -1 },
      { label: '-10 Cents Drop', value: -0.1 },
      { label: '-1 Cent Drop', value: -0.01 },
      { label: 'Entry Price', value: 0 },
      { label: '+1 Cent Rise', value: 0.01 },
      { label: '+10 Cents Rise', value: 0.1 },
      { label: '+1% Move', pct: 1 },
      { label: '+5% Move', pct: 5 },
      { label: '+10% Move', pct: 10 },
    ];
  }

  return (
    <div className="flex flex-col md:flex-row gap-6 mt-2 select-none">
      
      {/* Left Panel: Inputs */}
      <div className="w-full md:w-[420px] bg-bgSecondary/85 border border-borderLight rounded-xl p-5 backdrop-blur-md flex flex-col gap-4 flex-shrink-0">
        <h2 className="text-white font-semibold text-base border-b border-borderLight pb-2">Calculator Settings</h2>
        
        {/* Long / Short Toggle */}
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-2">Position Direction</label>
          <div className="grid grid-cols-2 gap-2 bg-bgTertiary p-1 rounded-lg">
            <button 
              type="button" 
              onClick={() => handleCalcSideChange('LONG')}
              className={`py-2 text-xs font-semibold rounded-md transition-all ${
                calcSide === 'LONG' 
                  ? 'text-white bg-binanceGreen shadow-lg' 
                  : 'text-gray-400 hover:text-white bg-transparent'
              }`}
            >
              LONG
            </button>
            <button 
              type="button" 
              onClick={() => handleCalcSideChange('SHORT')}
              className={`py-2 text-xs font-semibold rounded-md transition-all ${
                calcSide === 'SHORT' 
                  ? 'text-white bg-binanceRed shadow-lg' 
                  : 'text-gray-400 hover:text-white bg-transparent'
              }`}
            >
              SHORT
            </button>
          </div>
        </div>

        {/* Asset Selector & Live Price */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">Asset</label>
            <select 
              value={selectedAsset} 
              onChange={(e) => handleAssetChange(e.target.value)}
              className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-xs outline-none focus:border-accentGold transition-colors"
            >
              {config?.pairs.map(symbol => {
                const short = symbol.replace('USDT', '');
                return <option key={short} value={short}>{short}</option>;
              })}
              <option value="CUSTOM">Custom</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">Live Price (USDT)</label>
            <button
              onClick={handleResetToLivePrice}
              className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-gray-300 font-mono text-xs flex items-center justify-between hover:border-accentGold transition-colors"
              title="Click to load as Entry Price"
            >
              <span>{livePriceVal > 0 ? formatCurrency(livePriceVal) : '--'}</span>
              {livePriceVal > 0 && <span className="w-1.5 h-1.5 bg-binanceGreen rounded-full inline-block animate-pulse" />}
            </button>
          </div>
        </div>

        {/* Entry Price */}
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">Entry Price (USDT)</label>
          <input 
            type="number"
            step="any"
            value={entryPrice}
            onChange={(e) => setEntryPrice(e.target.value)}
            className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-xs outline-none focus:border-accentGold transition-colors"
          />
        </div>

        {/* Exit Price */}
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">Exit Price (USDT)</label>
          <input 
            type="number"
            step="any"
            value={exitPrice}
            onChange={(e) => setExitPrice(e.target.value)}
            className="w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-xs outline-none focus:border-accentGold transition-colors"
          />
        </div>

        {/* Leverage slider */}
        <div>
          <div className="flex justify-between text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">
            <span>Leverage</span>
            <span className="text-accentGold font-bold font-mono">{leverage}x</span>
          </div>
          <div className="flex items-center gap-3">
            <input 
              type="range"
              min="1"
              max="125"
              value={leverage}
              onChange={(e) => handleLeverageSlider(e.target.value)}
              className="w-full accent-accentGold"
            />
            <input 
              type="number"
              min="1"
              max="125"
              value={leverage}
              onChange={(e) => handleLeverageNum(e.target.value)}
              className="w-16 px-2 py-1 bg-bgTertiary border border-borderLight rounded text-center text-white font-mono text-xs outline-none focus:border-accentGold"
            />
          </div>
        </div>

        {/* Position Size Choice */}
        <div>
          <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1.5">Position Size Mode</label>
          <div className="grid grid-cols-2 gap-2 bg-bgTertiary p-1 rounded-lg text-[10px] font-bold mb-2">
            <button 
              type="button"
              onClick={() => setSizeMode('USDT')}
              className={`py-1 rounded-md transition-all ${
                sizeMode === 'USDT' ? 'text-white bg-bgSecondary shadow' : 'text-gray-400 hover:text-white bg-transparent'
              }`}
            >
              USDT Notional
            </button>
            <button 
              type="button"
              onClick={() => setSizeMode('QTY')}
              className={`py-1 rounded-md transition-all ${
                sizeMode === 'QTY' ? 'text-white bg-bgSecondary shadow' : 'text-gray-400 hover:text-white bg-transparent'
              }`}
            >
              Coin Qty
            </button>
          </div>
        </div>

        {/* Sizing inputs */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-1">USDT Size</label>
            <input 
              type="number"
              step="any"
              value={sizeUSDT}
              onChange={(e) => handleSizeUSDTInput(e.target.value)}
              disabled={sizeMode === 'QTY'}
              className={`w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-xs outline-none focus:border-accentGold transition-colors ${
                sizeMode === 'QTY' ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold text-gray-400 mb-1">Coin Qty</label>
            <input 
              type="number"
              step="any"
              value={sizeQty}
              onChange={(e) => handleSizeQtyInput(e.target.value)}
              disabled={sizeMode === 'USDT'}
              className={`w-full px-3 py-2 bg-bgTertiary border border-borderLight rounded-md text-white font-mono text-xs outline-none focus:border-accentGold transition-colors ${
                sizeMode === 'USDT' ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
          </div>
        </div>

        {/* Fees configurations */}
        <div className="border-t border-borderLight pt-3 flex flex-col gap-2 font-medium">
          <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400">Fees Configuration</label>
          <div className="flex gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input 
                type="radio" 
                name="calc-fee"
                value="taker"
                checked={feeType === 'taker'}
                onChange={() => setFeeType('taker')}
                className="accent-accentGold"
              />
              <span>Taker (0.05%)</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input 
                type="radio" 
                name="calc-fee"
                value="maker"
                checked={feeType === 'maker'}
                onChange={() => setFeeType('maker')}
                className="accent-accentGold"
              />
              <span>Maker (0.02%)</span>
            </label>
          </div>
          <label className="flex items-center gap-1.5 cursor-pointer select-none text-xs mt-1">
            <input 
              type="checkbox" 
              checked={useBNB}
              onChange={(e) => setUseBNB(e.target.checked)}
              className="rounded accent-accentGold"
            />
            <span className="text-[10px] text-gray-300">Use BNB for Fees (10% Discount)</span>
          </label>
        </div>
      </div>

      {/* Right Panel: Results & Simulation Grid */}
      <div className="flex-1 flex flex-col gap-6">
        
        {/* Summary metrics blocks */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-4 flex flex-col">
            <span className="text-[10px] text-gray-400 font-semibold uppercase tracking-wider">Required Margin</span>
            <span className="text-lg font-bold font-mono text-white mt-1">{formatCurrency(initialMargin)}</span>
            <span className="text-[9px] text-gray-500 mt-0.5">Initial margin for position</span>
          </div>

          <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-4 flex flex-col">
            <span className="text-[10px] text-gray-400 font-semibold uppercase tracking-wider">Gross Profit/Loss</span>
            <span className={`text-lg font-bold font-mono mt-1 ${grossPnl >= 0 ? 'text-binanceGreen' : 'text-binanceRed'}`}>
              {grossPnl >= 0 ? '+' : ''}{formatCurrency(grossPnl)}
            </span>
            <span className="text-[9px] text-gray-500 mt-0.5">Before execution fees</span>
          </div>

          <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-4 flex flex-col">
            <span className="text-[10px] text-gray-400 font-semibold uppercase tracking-wider">Estimated Fees</span>
            <span className="text-lg font-bold font-mono text-white mt-1">{formatCurrency(totalFees)}</span>
            <span className="text-[9px] text-gray-500 mt-0.5">Entry + Exit transactions</span>
          </div>

          <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-4 flex flex-col">
            <span className="text-[10px] text-gray-400 font-semibold uppercase tracking-wider">ROE (Net)</span>
            <span className={`text-lg font-bold font-mono mt-1 ${netRoe >= 0 ? 'text-binanceGreen' : 'text-binanceRed'}`}>
              {netRoe >= 0 ? '+' : ''}{netRoe.toFixed(2)}%
            </span>
            <span className="text-[9px] text-gray-500 mt-0.5">Return on Margin</span>
          </div>
        </div>

        {/* Liquidation and Safety Gauge */}
        <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex flex-col gap-1">
            <span className="text-[10px] text-gray-400 font-semibold uppercase tracking-wider">Estimated Liquidation Price</span>
            <span className="text-2xl font-black font-mono text-binanceRed mt-0.5">{formatCurrency(liqPrice)}</span>
            <p className="text-[10px] text-gray-500 leading-normal max-w-sm mt-0.5">
              Warning: If market price touches this level, your position will be liquidated. MMR used: <span className="font-mono text-accentGold font-bold">{mmr * 100}%</span>.
            </p>
          </div>

          <div className="flex-1 flex flex-col gap-2 max-w-md">
            <div className="flex justify-between items-center text-xs font-bold">
              <span className="text-gray-400">Position Safety Distance</span>
              <span className={badgeStyle}>{safetyState}</span>
            </div>
            {/* Gauge bar */}
            <div className="h-2 w-full bg-bgPrimary rounded-full overflow-hidden border border-borderLight">
              <div 
                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                style={{ width: `${safetyFill}%` }}
              />
            </div>
            <div className="flex justify-between text-[9px] text-gray-500 font-semibold">
              <span>Liquidation point ({formatCurrency(liqPrice)})</span>
              <span>Entry price ({formatCurrency(entry)})</span>
            </div>
          </div>
        </div>

        {/* Details Summary Card */}
        <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-5 flex flex-col gap-3 text-xs leading-normal select-none">
          <h3 className="text-white font-bold border-b border-borderLight pb-2">Calculation Breakdowns</h3>
          
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 font-mono text-gray-300">
            <div className="flex justify-between md:flex-col md:gap-1">
              <span className="text-gray-500 font-sans font-semibold uppercase text-[10px]">Position Notional</span>
              <span className="font-bold">{formatCurrency(notionalUSDT)}</span>
            </div>
            <div className="flex justify-between md:flex-col md:gap-1">
              <span className="text-gray-500 font-sans font-semibold uppercase text-[10px]">Coin Quantity</span>
              <span className="font-bold">{qty.toFixed(4)} {selectedAsset}</span>
            </div>
            <div className="flex justify-between md:flex-col md:gap-1">
              <span className="text-gray-500 font-sans font-semibold uppercase text-[10px]">Fees (Entry / Exit)</span>
              <span className="font-bold">{formatCurrency(entryFee)} / {formatCurrency(exitFee)}</span>
            </div>
          </div>

          <div className="border-t border-borderLight pt-2 mt-2 flex justify-between items-center text-sm font-semibold">
            <span className="text-gray-400">Net Profit / Loss (Fees Deducted)</span>
            <span className={`font-mono font-bold text-base ${netPnl >= 0 ? 'text-binanceGreen' : 'text-binanceRed'}`}>
              {netPnl >= 0 ? '+' : ''}{formatCurrency(netPnl)}
            </span>
          </div>
        </div>

        {/* PnL Sensitivity Simulator Grid */}
        <div className="bg-bgSecondary/85 border border-borderLight rounded-xl p-5">
          <h3 className="text-white font-bold border-b border-borderLight pb-3 mb-3">
            PnL Sensitivity Simulator Grid ({selectedAsset})
          </h3>
          
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="text-gray-500 border-b border-borderLight/40 font-semibold">
                  <th className="py-2">Price Movement</th>
                  <th className="py-2 font-mono">Target Price</th>
                  <th className="py-2 font-mono text-right">Gross Profit</th>
                  <th className="py-2 font-mono text-right text-accentGold">Net Profit</th>
                  <th className="py-2 font-mono text-right text-accentGold">ROE %</th>
                </tr>
              </thead>
              <tbody>
                {deltas.map((delta, idx) => {
                  let targetPrice = entry;
                  if (delta.value !== undefined) {
                    targetPrice = entry + delta.value;
                  } else if (delta.pct !== undefined) {
                    targetPrice = entry * (1 + (delta.pct / 100));
                  }
                  if (targetPrice < 0) targetPrice = 0.0;

                  // Gross Profit
                  let gross = calcSide === 'LONG' ? (qty * (targetPrice - entry)) : (qty * (entry - targetPrice));

                  // Fees
                  const feeIn = (qty * entry) * effectiveFeeRate;
                  const feeOut = (qty * targetPrice) * effectiveFeeRate;
                  const fees = feeIn + feeOut;

                  // Net Profit and ROE
                  const net = gross - fees;
                  const roe = initialMargin > 0 ? (net / initialMargin) * 100 : 0.0;

                  const isZero = delta.value === 0;
                  const grossColor = gross > 0 ? 'text-binanceGreen' : (gross < 0 ? 'text-binanceRed' : 'text-gray-300');
                  const netColor = net > 0 ? 'text-binanceGreen' : (net < 0 ? 'text-binanceRed' : 'text-gray-300');

                  return (
                    <tr 
                      key={idx} 
                      className={`border-b border-borderLight/20 hover:bg-bgTertiary/30 transition-colors ${
                        isZero ? 'bg-accentGoldDim/15 font-bold text-accentGold' : ''
                      }`}
                    >
                      <td className="py-2.5">{delta.label}</td>
                      <td className="py-2.5 font-mono">{formatCurrency(targetPrice)}</td>
                      <td className={`py-2.5 text-right font-mono ${grossColor}`}>
                        {gross !== 0 ? (gross >= 0 ? '+' : '') + formatCurrency(gross) : '$0.00'}
                      </td>
                      <td className={`py-2.5 text-right font-mono ${netColor}`}>
                        {net !== 0 ? (net >= 0 ? '+' : '') + formatCurrency(net) : '$0.00'}
                      </td>
                      <td className={`py-2.5 text-right font-mono ${netColor}`}>
                        {roe !== 0 ? (roe >= 0 ? '+' : '') + roe.toFixed(2) + '%' : '0.00%'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

      </div>

    </div>
  );
}
