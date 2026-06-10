import React, { useState, useEffect } from 'react';
import { Routes, Route, Link, useLocation } from 'react-router-dom';
import { useSSE } from './context/SSEContext';
import { showToast } from './utils/toast';
import Dashboard from './pages/Dashboard';
import BotsPage from './pages/BotsPage';
import Calculator from './pages/Calculator';

export default function App() {
  const { status, balance, triggerRefresh, forceRefresh } = useSSE();
  const location = useLocation();
  const [config, setConfig] = useState(null);
  const [isKillSwitchActive, setIsKillSwitchActive] = useState(false);
  const [accountInfo, setAccountInfo] = useState(null);
  const [toasts, setToasts] = useState([]);

  // Fetch initial config
  useEffect(() => {
    fetch('/api/config')
      .then(res => res.json())
      .then(data => setConfig(data))
      .catch(err => console.error("Error fetching config:", err));
  }, []);

  // Fetch risk & account details on triggerRefresh
  useEffect(() => {
    async function fetchDetails() {
      try {
        const [riskRes, accountRes] = await Promise.all([
          fetch('/api/risk'),
          fetch('/api/account')
        ]);
        if (riskRes.ok) {
          const riskData = await riskRes.json();
          setIsKillSwitchActive(riskData.kill_switch_active);
        }
        if (accountRes.ok) {
          const accountData = await accountRes.json();
          setAccountInfo(accountData);
        }
      } catch (err) {
        console.error("Error fetching risk/account details:", err);
      }
    }
    fetchDetails();
  }, [triggerRefresh]);

  // Toast handler
  useEffect(() => {
    const handleToast = (e) => {
      const { message, type } = e.detail;
      const id = Date.now();
      setToasts(prev => [...prev, { id, message, type }]);
      setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== id));
      }, 4000);
    };
    window.addEventListener('toast', handleToast);
    return () => window.removeEventListener('toast', handleToast);
  }, []);

  const deactivateKillSwitch = async () => {
    try {
      showToast('Deactivating Kill Switch...', 'info');
      const res = await fetch('/api/kill-switch/deactivate', { method: 'POST' });
      if (res.ok) {
        showToast('Kill Switch deactivated. Trading resumed.', 'success');
        setIsKillSwitchActive(false);
        forceRefresh();
      } else {
        const data = await res.json();
        showToast(data.detail || 'Failed to deactivate kill switch', 'error');
      }
    } catch (err) {
      showToast('Error deactivating kill switch', 'error');
      console.error(err);
    }
  };

  const handleSystemReset = async () => {
    const confirmed = confirm("WARNING: This will instantly STOP all strategy bots, close all open positions, cancel all orders, and permanently DELETE all trade histories from the database. Are you sure you want to proceed with a complete system reset?");
    if (!confirmed) return;
    
    try {
      showToast('Initiating complete system reset...', 'warning');
      const res = await fetch('/api/reset', { method: 'POST' });
      const data = res.ok ? await res.json() : null;
      
      if (res.ok && data?.success) {
        showToast('System Reset successful! All data purged.', 'success');
        setIsKillSwitchActive(false);
        forceRefresh();
      } else {
        const errorMsg = data?.detail || 'System Reset failed';
        showToast(errorMsg, 'error');
      }
    } catch (err) {
      showToast('Error during system reset', 'error');
      console.error(err);
    }
  };

  const formatCurrency = (val) => {
    const num = parseFloat(val);
    if (isNaN(num)) return '$0.00';
    return '$' + num.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  };

  // SSE status text and badge styling
  const statusColorMap = {
    connected: 'bg-binanceGreen text-binanceGreen shadow-[0_0_8px_#0ecb81]',
    connecting: 'bg-yellow-500 text-yellow-500 shadow-[0_0_8px_#eab308]',
    disconnected: 'bg-binanceRed text-binanceRed shadow-[0_0_8px_#f6465d]'
  };

  const uPnl = accountInfo ? parseFloat(accountInfo.totalUnrealizedProfit) : 0;
  const pnlClass = uPnl > 0 ? 'text-binanceGreen' : (uPnl < 0 ? 'text-binanceRed' : 'text-gray-400');

  return (
    <div className="min-h-screen bg-bgPrimary text-[#EAECEF] flex flex-col font-sans">
      
      {/* ═══ HEADER ═══ */}
      <header className="h-14 border-b border-borderLight bg-bgPrimary/95 backdrop-blur-md fixed top-0 left-0 right-0 z-50 flex items-center justify-between px-6 select-none">
        <div className="flex items-center gap-3">
          <Link to="/" className="flex items-center gap-2 text-white font-bold hover:opacity-95 transition-opacity">
            <svg width="24" height="24" viewBox="0 0 126 126" fill="none" className="animate-spin-slow">
              <path d="M63 0L78.75 15.75L47.25 47.25L31.5 31.5L63 0Z" fill="#F0B90B"/>
              <path d="M94.5 31.5L110.25 47.25L47.25 110.25L31.5 94.5L94.5 31.5Z" fill="#F0B90B"/>
              <path d="M15.75 47.25L31.5 63L15.75 78.75L0 63L15.75 47.25Z" fill="#F0B90B"/>
              <path d="M110.25 47.25L126 63L63 126L47.25 110.25L110.25 47.25Z" fill="#F0B90B"/>
            </svg>
            <span className="text-base tracking-tight text-white">Futures Bot</span>
          </Link>
          
          {config && (
            <span className={`text-[10px] px-2 py-0.5 border rounded uppercase font-bold tracking-wider ${
              config.tradingMode === 'live'
                ? 'bg-binanceRed/10 border-binanceRed/30 text-binanceRed'
                : 'bg-accentGoldDim border-accentGold/30 text-accentGold'
            }`}>
              {config.tradingMode === 'live' ? 'LIVE' : 'TESTNET'}
            </span>
          )}

          {/* Navigation Links */}
          <div className="flex items-center gap-1.5 ml-6">
            <Link
              to="/"
              className={`flex items-center gap-1.5 px-3 py-1.5 border border-borderLight text-xs font-semibold rounded-md transition-all ${
                location.pathname === '/' 
                  ? 'border-accentGold text-accentGold bg-accentGoldDim/10'
                  : 'hover:border-accentGold hover:text-accentGold bg-transparent text-gray-300'
              }`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
              Dashboard
            </Link>
            <Link
              to="/bots"
              className={`flex items-center gap-1.5 px-3 py-1.5 border border-borderLight text-xs font-semibold rounded-md transition-all ${
                location.pathname === '/bots' 
                  ? 'border-accentGold text-accentGold bg-accentGoldDim/10'
                  : 'hover:border-accentGold hover:text-accentGold bg-transparent text-gray-300'
              }`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/><line x1="12" y1="15" x2="12" y2="15"/></svg>
              Strategy Bots
            </Link>
            <Link
              to="/calculator"
              className={`flex items-center gap-1.5 px-3 py-1.5 border border-borderLight text-xs font-semibold rounded-md transition-all ${
                location.pathname === '/calculator' 
                  ? 'border-accentGold text-accentGold bg-accentGoldDim/10'
                  : 'hover:border-accentGold hover:text-accentGold bg-transparent text-gray-300'
              }`}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="13" x2="15" y2="13"/><line x1="9" y1="17" x2="15" y2="17"/></svg>
              Calculator
            </Link>
            <button
              onClick={handleSystemReset}
              className="flex items-center gap-1.5 px-3 py-1.5 border border-binanceRed/30 hover:bg-binanceRed/20 hover:border-binanceRed hover:text-white text-binanceRed text-xs font-semibold rounded-md transition-all cursor-pointer bg-transparent"
              title="Perform a complete system reset: stop bots, exit all positions/orders, and clear database tables."
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 4v6h-6"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
              System Reset
            </button>
          </div>
        </div>

        {/* Center: SSE Connection status */}
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full inline-block ${statusColorMap[status]} ${status !== 'disconnected' ? 'animate-pulse' : ''}`} />
          <span className="text-[11px] font-semibold text-gray-400 capitalize tracking-wide select-none">
            {status === 'connected' ? 'Live connected' : status === 'connecting' ? 'connecting...' : 'disconnected'}
          </span>
        </div>

        {/* Right Balance and UnPnL info */}
        <div className="flex items-center gap-6">
          <div className="flex flex-col items-end">
            <span className="text-[9px] font-bold text-gray-500 uppercase tracking-widest leading-none">Wallet Balance</span>
            <span className="text-[13px] font-mono font-bold text-white mt-1">
              {formatCurrency(accountInfo?.totalWalletBalance ?? balance.walletBalance)}
            </span>
          </div>
          <div className="flex flex-col items-end border-l border-borderLight pl-6">
            <span className="text-[9px] font-bold text-gray-500 uppercase tracking-widest leading-none">Unrealized P&L</span>
            <span className={`text-[13px] font-mono font-bold mt-1 ${pnlClass}`}>
              {uPnl >= 0 ? '+' : ''}{formatCurrency(uPnl)}
            </span>
          </div>
        </div>
      </header>

      {/* ═══ MAIN WRAPPER ═══ */}
      <main className="mt-14 p-6 max-w-7xl mx-auto w-full flex-1 flex flex-col gap-6">
        
        {/* Kill Switch Banner */}
        {isKillSwitchActive && (
          <div className="bg-gradient-to-r from-binanceRed/10 to-binanceRed/20 border border-binanceRed/40 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 shadow-[0_4px_20px_rgba(246,70,93,0.15)] backdrop-blur-md animate-fade-in-down">
            <div className="flex items-center gap-3">
              <span className="text-xl">🚨</span>
              <div>
                <h4 className="font-bold text-binanceRed text-sm">Emergency Kill Switch Active</h4>
                <p class="text-xs text-gray-400 mt-0.5">All automated strategy logic and manual orders are currently blocked.</p>
              </div>
            </div>
            <button 
              onClick={deactivateKillSwitch} 
              className="px-4 py-2 bg-binanceGreen hover:bg-emerald-600 active:scale-95 text-white text-xs font-semibold rounded-lg shadow-lg shadow-binanceGreen/30 transition-all self-start sm:self-auto"
            >
              Resume Trading
            </button>
          </div>
        )}

        {/* Page Content Routes */}
        <Routes>
          <Route path="/" element={<Dashboard config={config} />} />
          <Route path="/bots" element={<BotsPage />} />
          <Route path="/calculator" element={<Calculator />} />
        </Routes>
      </main>

      {/* Toast notifications container */}
      <div className="fixed bottom-5 right-5 z-[9999] flex flex-col gap-2 max-w-sm pointer-events-none select-none">
        {toasts.map(toast => {
          const colorMap = {
            success: 'bg-binanceGreen/90 border-binanceGreen text-white shadow-binanceGreen/25',
            error: 'bg-binanceRed/90 border-binanceRed text-white shadow-binanceRed/25',
            warning: 'bg-yellow-500/90 border-yellow-500 text-bgPrimary shadow-yellow-500/25',
            info: 'bg-blue-600/90 border-blue-600 text-white shadow-blue-600/25'
          };
          return (
            <div 
              key={toast.id} 
              className={`p-4 border rounded-xl shadow-lg backdrop-blur-md flex items-center gap-2 animate-fade-in-right pointer-events-auto transition-all duration-300 ${colorMap[toast.type] || colorMap.success}`}
            >
              <span className="text-sm font-medium">{toast.message}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
