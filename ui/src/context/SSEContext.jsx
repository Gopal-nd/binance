import React, { createContext, useContext, useEffect, useState, useRef } from 'react';

const SSEContext = createContext(null);

export function useSSE() {
  return useContext(SSEContext);
}

export function SSEProvider({ children }) {
  const [prices, setPrices] = useState({});
  const [openPositions, setOpenPositions] = useState([]);
  const [balance, setBalance] = useState({ walletBalance: 0.0, availableBalance: 0.0 });
  const [status, setStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected'
  const [triggerRefresh, setTriggerRefresh] = useState(0);

  const klineListenersRef = useRef([]);
  const pnlHistoryListenersRef = useRef([]);

  const registerKlineListener = (listener) => {
    klineListenersRef.current.push(listener);
    return () => {
      klineListenersRef.current = klineListenersRef.current.filter(l => l !== listener);
    };
  };

  const registerPnlHistoryListener = (listener) => {
    pnlHistoryListenersRef.current.push(listener);
    return () => {
      pnlHistoryListenersRef.current = pnlHistoryListenersRef.current.filter(l => l !== listener);
    };
  };

  useEffect(() => {
    const sse = new EventSource('/api/stream');
    setStatus('connecting');

    sse.onopen = () => {
      setStatus('connected');
    };

    sse.onerror = (err) => {
      setStatus('disconnected');
      console.error("SSE connection error:", err);
    };

    sse.onmessage = (event) => {
      try {
        const wrapper = JSON.parse(event.data);
        const { event: evType, data } = wrapper;

        switch (evType) {
          case 'price_update': {
            const priceVal = parseFloat(data.price);
            setPrices(prev => ({
              ...prev,
              [data.symbol]: priceVal
            }));
            break;
          }

          case 'kline_update':
            klineListenersRef.current.forEach(listener => listener(data));
            break;

          case 'positions_update':
            setOpenPositions(data || []);
            break;

          case 'balance_update':
            setBalance({
              walletBalance: parseFloat(data.walletBalance),
              availableBalance: parseFloat(data.availableBalance)
            });
            break;

          case 'order_update':
          case 'order_placed':
          case 'order_cancelled':
          case 'position_closed':
          case 'kill_switch':
          case 'kill_switch_deactivated':
            setTriggerRefresh(prev => prev + 1);
            break;

          case 'pnl_history_update':
            pnlHistoryListenersRef.current.forEach(listener => listener(data));
            setTriggerRefresh(prev => prev + 1);
            break;

          default:
            break;
        }
      } catch (e) {
        // Handle keepalive or malformed ticks
      }
    };

    return () => {
      sse.close();
    };
  }, []);

  return (
    <SSEContext.Provider value={{
      prices,
      openPositions,
      balance,
      status,
      triggerRefresh,
      registerKlineListener,
      registerPnlHistoryListener,
      forceRefresh: () => setTriggerRefresh(prev => prev + 1)
    }}>
      {children}
    </SSEContext.Provider>
  );
}
