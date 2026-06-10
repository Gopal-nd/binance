/* ═══════════════════════════════════════════════════════════════════════════
   Binance Futures Bot — Frontend Application Logic
   ═══════════════════════════════════════════════════════════════════════════ */

// --- State Variables ---
let config = {};
let prices = {};
let openPositions = [];
let tradeSide = 'BUY'; // 'BUY' or 'SELL'
let orderType = 'MARKET'; // 'MARKET' or 'LIMIT'
let currentSymbol = '';
let currentInterval = '1h';
let chart, candleSeries;
let sseSource = null;

// --- Initialize App ---
document.addEventListener('DOMContentLoaded', async () => {
    await loadConfig();
    initChart();
    await loadInitialData();
    await updateRiskStatus();
    initSSE();
    setupEventListeners();
});

// --- Fetch Configuration ---
async function loadConfig() {
    try {
        const response = await fetch('/api/config');
        config = await response.json();
        
        // Update mode badge
        const modeBadge = document.getElementById('mode-badge');
        if (config.tradingMode === 'live') {
            modeBadge.innerText = 'LIVE';
            modeBadge.className = 'badge badge-live';
        } else {
            modeBadge.innerText = 'TESTNET';
            modeBadge.className = 'badge badge-testnet';
        }

        // Update default leverage display
        document.getElementById('stat-leverage').innerText = `${config.leverage}x`;

        // Populate symbol selectors
        const chartSelect = document.getElementById('chart-symbol');
        const tradeSelect = document.getElementById('trade-symbol');
        
        chartSelect.innerHTML = '';
        tradeSelect.innerHTML = '';
        
        config.pairs.forEach(symbol => {
            const opt1 = document.createElement('option');
            opt1.value = symbol;
            opt1.innerText = symbol;
            chartSelect.appendChild(opt1);

            const opt2 = document.createElement('option');
            opt2.value = symbol;
            opt2.innerText = symbol;
            tradeSelect.appendChild(opt2);
        });

        // Set default symbol
        if (config.pairs.length > 0) {
            currentSymbol = config.pairs[0];
            chartSelect.value = currentSymbol;
            tradeSelect.value = currentSymbol;
        }
    } catch (error) {
        showToast('Failed to load configuration', 'error');
        console.error(error);
    }
}

// --- Initialize Lightweight Chart ---
function initChart() {
    const chartContainer = document.getElementById('chart-container');
    if (!chartContainer) return;

    chart = LightweightCharts.createChart(chartContainer, {
        layout: {
            background: { type: 'solid', color: '#1E2329' },
            textColor: '#848E9C',
        },
        grid: {
            vertLines: { color: 'rgba(255, 255, 255, 0.04)' },
            horzLines: { color: 'rgba(255, 255, 255, 0.04)' },
        },
        crosshair: {
            mode: LightweightCharts.CrosshairMode.Normal,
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

    candleSeries = chart.addCandlestickSeries({
        upColor: '#0ECB81',
        downColor: '#F6465D',
        borderUpColor: '#0ECB81',
        borderDownColor: '#F6465D',
        wickUpColor: '#0ECB81',
        wickDownColor: '#F6465D',
    });

    // Resize handling
    const resizeObserver = new ResizeObserver(entries => {
        if (entries.length === 0) return;
        const { width, height } = entries[0].contentRect;
        chart.resize(width, height);
    });
    resizeObserver.observe(chartContainer);
}

// --- Load Initial Data ---
async function loadInitialData() {
    if (!currentSymbol) return;
    await updatePrices();
    await updateAccount();
    await loadKlines();
    await refreshPositions();
    await refreshOrders();
    await refreshTrades();
    await refreshPnl();
    await updateRiskStatus();
}

// --- Event Listeners Setup ---
function setupEventListeners() {
    // Chart symbol change
    document.getElementById('chart-symbol').addEventListener('change', (e) => {
        currentSymbol = e.target.value;
        document.getElementById('trade-symbol').value = currentSymbol;
        loadKlines();
        updatePriceTickerDisplay();
    });

    // Trade symbol change
    document.getElementById('trade-symbol').addEventListener('change', (e) => {
        currentSymbol = e.target.value;
        document.getElementById('chart-symbol').value = currentSymbol;
        loadKlines();
        updatePriceTickerDisplay();
    });

    // Interval tabs change
    document.querySelectorAll('.interval-tabs .tab').forEach(tab => {
        tab.addEventListener('click', (e) => {
            document.querySelectorAll('.interval-tabs .tab').forEach(t => t.classList.remove('active'));
            e.target.classList.add('active');
            currentInterval = e.target.dataset.interval;
            loadKlines();
        });
    });
}

// --- Load Klines ---
async function loadKlines() {
    if (!currentSymbol) return;
    try {
        const response = await fetch(`/api/klines/${currentSymbol}?interval=${currentInterval}&limit=100`);
        const data = await response.json();
        if (data.klines && data.klines.length > 0) {
            candleSeries.setData(data.klines);
            chart.timeScale().fitContent();
        }
    } catch (error) {
        console.error('Failed to load klines', error);
    }
}

// --- Fetch Price Map ---
async function updatePrices() {
    try {
        const response = await fetch('/api/prices');
        const data = await response.json();
        prices = data.prices || {};
        updatePriceTickerDisplay();
    } catch (error) {
        console.error('Failed to update prices', error);
    }
}

// --- Update Price Ticker display ---
function updatePriceTickerDisplay() {
    if (!currentSymbol || !prices[currentSymbol]) return;
    const price = prices[currentSymbol];
    document.getElementById('current-price').innerText = formatCurrency(price);
    
    // Also update order panel limit price placeholder
    document.getElementById('trade-price').placeholder = price;
}

// --- Update Account Details ---
async function updateAccount() {
    try {
        const response = await fetch('/api/account');
        const data = await response.json();
        
        document.getElementById('header-balance').innerText = formatCurrency(data.totalMarginBalance);
        document.getElementById('stat-wallet').innerText = formatCurrency(data.totalWalletBalance);
        
        // Unrealized P&L
        const upnl = parseFloat(data.totalUnrealizedProfit);
        const headerPnl = document.getElementById('header-pnl');
        headerPnl.innerText = (upnl >= 0 ? '+' : '') + formatCurrency(upnl);
        headerPnl.className = `balance-value ${upnl > 0 ? 'pnl-positive' : (upnl < 0 ? 'pnl-negative' : 'pnl-neutral')}`;
    } catch (error) {
        console.error('Failed to fetch account info', error);
    }
}

// --- Refresh Open Positions ---
async function refreshPositions() {
    try {
        const response = await fetch('/api/positions');
        const data = await response.json();
        openPositions = data.positions || [];
        document.getElementById('stat-positions').innerText = openPositions.length;
        renderPositionsTable();
    } catch (error) {
        console.error('Failed to fetch positions', error);
    }
}

// --- Refresh Open Orders ---
async function refreshOrders() {
    try {
        const response = await fetch('/api/orders');
        const data = await response.json();
        renderOrdersTable(data.orders || []);
    } catch (error) {
        console.error('Failed to fetch orders', error);
    }
}

// --- Refresh Trade History ---
async function refreshTrades() {
    try {
        const response = await fetch('/api/trades');
        const data = await response.json();
        renderTradesTable(data.trades || []);
    } catch (error) {
        console.error('Failed to fetch trade history', error);
    }
}

// --- Refresh PnL Stats ---
async function refreshPnl() {
    try {
        const response = await fetch('/api/pnl');
        const data = await response.json();
        
        const dailyPnl = parseFloat(data.total?.total_pnl || data.daily?.[0]?.realized_pnl || 0);
        const dailyPnlElem = document.getElementById('stat-daily-pnl');
        dailyPnlElem.innerText = (dailyPnl >= 0 ? '+' : '') + formatCurrency(dailyPnl);
        dailyPnlElem.className = `stat-value ${dailyPnl > 0 ? 'pnl-positive' : (dailyPnl < 0 ? 'pnl-negative' : 'pnl-neutral')}`;
    } catch (error) {
        console.error('Failed to fetch PnL stats', error);
    }
}

// --- Render Positions Table ---
function renderPositionsTable() {
    const tbody = document.getElementById('positions-body');
    if (openPositions.length === 0) {
        tbody.innerHTML = `
            <tr class="empty-row">
                <td colspan="9">No open positions</td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = '';
    openPositions.forEach(pos => {
        const row = document.createElement('tr');
        const pnlClass = pos.unrealizedPnl > 0 ? 'pnl-positive' : (pos.unrealizedPnl < 0 ? 'pnl-negative' : 'pnl-neutral');
        
        row.innerHTML = `
            <td><strong>${pos.symbol}</strong></td>
            <td><span class="${pos.side === 'LONG' ? 'side-long' : 'side-short'}">${pos.side}</span></td>
            <td>${pos.quantity}</td>
            <td>${formatCurrency(pos.entryPrice)}</td>
            <td id="mark-price-${pos.symbol}">${formatCurrency(pos.markPrice)}</td>
            <td id="pnl-${pos.symbol}" class="${pnlClass}">${pos.unrealizedPnl >= 0 ? '+' : ''}${formatCurrency(pos.unrealizedPnl)}</td>
            <td id="pnl-pct-${pos.symbol}" class="${pnlClass}">${pos.pnlPercent >= 0 ? '+' : ''}${pos.pnlPercent}%</td>
            <td>${pos.liquidationPrice > 0 ? formatCurrency(pos.liquidationPrice) : '--'}</td>
            <td>
                <button class="btn-close-pos" onclick="closePosition('${pos.symbol}')">Market Close</button>
            </td>
        `;
        tbody.appendChild(row);
    });
}

// --- Render Orders Table ---
function renderOrdersTable(orders) {
    const tbody = document.getElementById('orders-body');
    if (orders.length === 0) {
        tbody.innerHTML = `
            <tr class="empty-row">
                <td colspan="8">No open orders</td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = '';
    orders.forEach(order => {
        const row = document.createElement('tr');
        row.innerHTML = `
            <td><strong>${order.symbol}</strong></td>
            <td><span class="${order.side === 'BUY' ? 'side-long' : 'side-short'}">${order.side === 'BUY' ? 'LONG' : 'SHORT'}</span></td>
            <td>${order.type}</td>
            <td>${order.origQty}</td>
            <td>${order.price > 0 ? formatCurrency(order.price) : '--'}</td>
            <td>${order.stopPrice > 0 ? formatCurrency(order.stopPrice) : '--'}</td>
            <td><span class="badge" style="background: rgba(255,255,255,0.05); color: #fff;">${order.status}</span></td>
            <td>
                <button class="btn-cancel-order" onclick="cancelOrder('${order.symbol}', ${order.orderId}, ${order.isAlgo})">Cancel</button>
            </td>
        `;
        tbody.appendChild(row);
    });
}

// --- Render Trades Table ---
function renderTradesTable(trades) {
    const tbody = document.getElementById('history-body');
    if (trades.length === 0) {
        tbody.innerHTML = `
            <tr class="empty-row">
                <td colspan="7">No trades yet</td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = '';
    trades.forEach(trade => {
        const row = document.createElement('tr');
        const timestamp = new Date(trade.timestamp).toLocaleTimeString();
        const pnl = parseFloat(trade.realized_pnl || 0);
        const pnlClass = pnl > 0 ? 'pnl-positive' : (pnl < 0 ? 'pnl-negative' : 'pnl-neutral');
        const pnlText = pnl !== 0 ? (pnl >= 0 ? '+' : '') + formatCurrency(pnl) : '--';
        
        row.innerHTML = `
            <td>${timestamp}</td>
            <td><strong>${trade.symbol}</strong></td>
            <td><span class="${trade.side === 'BUY' ? 'side-long' : 'side-short'}">${trade.side === 'BUY' ? 'BUY' : 'SELL'}</span></td>
            <td>${trade.order_type}</td>
            <td>${trade.quantity}</td>
            <td>${formatCurrency(trade.price)}</td>
            <td class="${pnlClass}">${pnlText}</td>
        `;
        tbody.appendChild(row);
    });
}

// --- Manual Actions from UI ---

function setTradeSide(side) {
    tradeSide = side;
    
    const buyBtn = document.getElementById('btn-buy');
    const sellBtn = document.getElementById('btn-sell');
    const placeBtn = document.getElementById('btn-place-order');
    
    if (side === 'BUY') {
        buyBtn.classList.add('active');
        sellBtn.classList.remove('active');
        placeBtn.className = 'btn-trade btn-buy';
        placeBtn.innerHTML = '<span class="btn-text">Open Long</span>';
    } else {
        buyBtn.classList.remove('active');
        sellBtn.classList.add('active');
        placeBtn.className = 'btn-trade btn-sell';
        placeBtn.innerHTML = '<span class="btn-text">Open Short</span>';
    }
}

function setOrderType(type) {
    orderType = type;
    
    const typeButtons = document.querySelectorAll('.type-btn');
    typeButtons.forEach(btn => {
        if (btn.dataset.type === type) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    const priceGroup = document.getElementById('limit-price-group');
    if (type === 'LIMIT') {
        priceGroup.classList.remove('hidden');
    } else {
        priceGroup.classList.add('hidden');
    }
}

function setAmount(amount) {
    document.getElementById('trade-amount').value = amount;
}

async function placeOrder() {
    const symbol = document.getElementById('trade-symbol').value;
    const usdtAmount = parseFloat(document.getElementById('trade-amount').value);
    const price = orderType === 'LIMIT' ? parseFloat(document.getElementById('trade-price').value) : null;
    const stopLoss = parseFloat(document.getElementById('trade-sl').value) || null;
    const takeProfit = parseFloat(document.getElementById('trade-tp').value) || null;
    
    const resultBox = document.getElementById('trade-result');
    resultBox.classList.add('hidden');
    
    if (isNaN(usdtAmount) || usdtAmount <= 0) {
        showToast('Please enter a valid amount', 'error');
        return;
    }

    if (orderType === 'LIMIT' && (isNaN(price) || price <= 0)) {
        showToast('Please enter a valid limit price', 'error');
        return;
    }

    const payload = {
        symbol,
        side: tradeSide,
        order_type: orderType,
        usdt_amount: usdtAmount,
        price,
        stop_loss: stopLoss,
        take_profit: takeProfit
    };

    try {
        document.getElementById('btn-place-order').disabled = true;
        const response = await fetch('/api/order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        
        const result = await response.json();
        if (!response.ok) {
            const errorMsg = result.detail || 'Order placement failed';
            resultBox.innerText = `Error: ${errorMsg}`;
            resultBox.className = 'trade-result error';
            resultBox.classList.remove('hidden');
            showToast(errorMsg, 'error');
        } else if (result.error) {
            resultBox.innerText = `Error: ${result.msg}`;
            resultBox.className = 'trade-result error';
            resultBox.classList.remove('hidden');
            showToast(result.msg, 'error');
        } else {
            resultBox.innerText = `Success: Order ID ${result.orderId}`;
            resultBox.className = 'trade-result success';
            resultBox.classList.remove('hidden');
            showToast('Order placed successfully!', 'success');
            
            // Clear conditional inputs
            document.getElementById('trade-sl').value = '';
            document.getElementById('trade-tp').value = '';
            if (orderType === 'LIMIT') document.getElementById('trade-price').value = '';
            
            // Fast update
            setTimeout(() => {
                refreshOrders();
                refreshPositions();
            }, 500);
        }
    } catch (error) {
        showToast('Network error placing order', 'error');
        console.error(error);
    } finally {
        document.getElementById('btn-place-order').disabled = false;
    }
}

async function closePosition(symbol) {
    try {
        showToast(`Closing position for ${symbol}...`, 'info');
        const response = await fetch('/api/close-position', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbol })
        });
        const result = await response.json();
        if (!response.ok) {
            showToast(result.detail || 'Failed to close position', 'error');
        } else if (result.error) {
            showToast(result.msg, 'error');
        } else {
            showToast(`Position closed successfully!`, 'success');
            refreshPositions();
        }
    } catch (error) {
        showToast('Error closing position', 'error');
        console.error(error);
    }
}

async function cancelOrder(symbol, orderId, isAlgo = false) {
    try {
        showToast(`Cancelling order...`, 'info');
        const response = await fetch(`/api/order/${symbol}/${orderId}?is_algo=${isAlgo}`, {
            method: 'DELETE'
        });
        const result = await response.json();
        if (!response.ok) {
            showToast(result.detail || 'Failed to cancel order', 'error');
        } else if (result.error) {
            showToast(result.msg, 'error');
        } else {
            showToast(`Order cancelled`, 'success');
            refreshOrders();
        }
    } catch (error) {
        showToast('Error cancelling order', 'error');
        console.error(error);
    }
}

async function killSwitch() {
    if (!confirm('WARNING: This will instantly close all open positions and cancel all open orders. Proceed?')) {
        return;
    }
    
    try {
        showToast('Triggering Emergency Kill Switch!', 'error');
        const response = await fetch('/api/kill-switch', { method: 'POST' });
        const result = await response.json();
        if (!response.ok) {
            showToast(result.detail || 'Failed to execute kill switch', 'error');
        } else {
            showToast('Kill Switch Executed. All positions closed and orders cancelled.', 'success');
            console.log('Kill switch results:', result);
            await loadInitialData();
        }
    } catch (error) {
        showToast('Error executing kill switch', 'error');
        console.error(error);
    }
}

async function deactivateKillSwitch() {
    try {
        showToast('Deactivating Kill Switch...', 'info');
        const response = await fetch('/api/kill-switch/deactivate', { method: 'POST' });
        const result = await response.json();
        if (!response.ok) {
            showToast(result.detail || 'Failed to deactivate kill switch', 'error');
        } else {
            showToast('Kill Switch Deactivated. Trading resumed.', 'success');
            await updateRiskStatus();
        }
    } catch (error) {
        showToast('Error deactivating kill switch', 'error');
        console.error(error);
    }
}

async function updateRiskStatus() {
    try {
        const response = await fetch('/api/risk');
        const data = await response.json();
        const banner = document.getElementById('kill-switch-banner');
        if (banner) {
            if (data.kill_switch_active) {
                banner.classList.remove('hidden');
                const btnKill = document.getElementById('btn-kill-switch');
                if (btnKill) {
                    btnKill.classList.add('active');
                    btnKill.innerHTML = `
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>
                        Kill Switch Active
                    `;
                }
            } else {
                banner.classList.add('hidden');
                const btnKill = document.getElementById('btn-kill-switch');
                if (btnKill) {
                    btnKill.classList.remove('active');
                    btnKill.innerHTML = `
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>
                        Emergency Close All
                    `;
                }
            }
        }
    } catch (error) {
        console.error('Failed to update risk status:', error);
    }
}

// --- Bind globally to avoid scoping issues with inline onclick attributes ---
window.closePosition = closePosition;
window.cancelOrder = cancelOrder;
window.setTradeSide = setTradeSide;
window.setOrderType = setOrderType;
window.setAmount = setAmount;
window.placeOrder = placeOrder;
window.killSwitch = killSwitch;
window.deactivateKillSwitch = deactivateKillSwitch;
window.refreshPositions = refreshPositions;
window.refreshOrders = refreshOrders;


// --- Server-Sent Events Realtime Hub ---
function initSSE() {
    if (sseSource) {
        sseSource.close();
    }

    const statusDot = document.getElementById('connection-status');
    statusDot.className = 'status-dot disconnected';
    statusDot.querySelector('.status-text').innerText = 'Connecting...';

    sseSource = new EventSource('/api/stream');

    sseSource.onopen = () => {
        statusDot.className = 'status-dot connected';
        statusDot.querySelector('.status-text').innerText = 'Live Feed';
    };

    sseSource.onerror = (err) => {
        statusDot.className = 'status-dot disconnected';
        statusDot.querySelector('.status-text').innerText = 'Reconnecting...';
        console.error('SSE Error:', err);
    };

    sseSource.onmessage = (event) => {
        try {
            const wrapper = JSON.parse(event.data);
            handleSSEEvent(wrapper.event, wrapper.data);
        } catch (e) {
            // Keepalive or parsing noise
        }
    };
}

function handleSSEEvent(event, data) {
    switch(event) {
        case 'connected':
            console.log('SSE Realtime Hub connected');
            break;
            
        case 'price_update':
            const { symbol, price, pnl } = data;
            prices[symbol] = price;
            
            if (symbol === currentSymbol) {
                updatePriceTickerDisplay();
            }
            
            // Ticking UI positions real-time PnL
            const pos = openPositions.find(p => p.symbol === symbol);
            if (pos) {
                pos.markPrice = price;
                
                let diff = 0;
                if (pos.side === 'LONG') {
                    diff = price - pos.entryPrice;
                } else if (pos.side === 'SHORT') {
                    diff = pos.entryPrice - price;
                }
                pos.unrealizedPnl = diff * pos.quantity;
                pos.pnlPercent = (diff / pos.entryPrice) * 100 * pos.leverage; // simple leverage PnL
                
                // Update table elements on-the-fly
                const markElem = document.getElementById(`mark-price-${symbol}`);
                const pnlElem = document.getElementById(`pnl-${symbol}`);
                const pnlPctElem = document.getElementById(`pnl-pct-${symbol}`);
                
                if (markElem) markElem.innerText = formatCurrency(price);
                if (pnlElem) {
                    pnlElem.innerText = (pos.unrealizedPnl >= 0 ? '+' : '') + formatCurrency(pos.unrealizedPnl);
                    pnlElem.className = pos.unrealizedPnl >= 0 ? 'pnl-positive pnl-flash' : 'pnl-negative pnl-flash';
                }
                if (pnlPctElem) {
                    pnlPctElem.innerText = (pos.pnlPercent >= 0 ? '+' : '') + pos.pnlPercent.toFixed(2) + '%';
                    pnlPctElem.className = pos.pnlPercent >= 0 ? 'pnl-positive' : 'pnl-negative';
                }
            }
            
            // Ticking total header PnL
            let totalUnrealized = 0;
            openPositions.forEach(p => {
                totalUnrealized += p.unrealizedPnl;
            });
            const headerPnl = document.getElementById('header-pnl');
            headerPnl.innerText = (totalUnrealized >= 0 ? '+' : '') + formatCurrency(totalUnrealized);
            headerPnl.className = `balance-value ${totalUnrealized > 0 ? 'pnl-positive' : (totalUnrealized < 0 ? 'pnl-negative' : 'pnl-neutral')}`;
            break;
            
        case 'kline_update':
            if (data.symbol === currentSymbol && data.interval === currentInterval) {
                candleSeries.update({
                    time: data.time,
                    open: data.open,
                    high: data.high,
                    low: data.low,
                    close: data.close
                });
            }
            break;
            
        case 'positions_update':
            openPositions = data || [];
            document.getElementById('stat-positions').innerText = openPositions.length;
            renderPositionsTable();
            break;
            
        case 'order_update':
            showToast(`Order Status Update: ${data.status} for ${data.symbol}`, 'info');
            refreshOrders();
            refreshPositions();
            refreshTrades();
            refreshPnl();
            updateAccount();
            break;
            
        case 'balance_update':
            document.getElementById('stat-wallet').innerText = formatCurrency(data.walletBalance);
            document.getElementById('header-balance').innerText = formatCurrency(data.availableBalance);
            break;
            
        case 'order_placed':
            showToast(`Order Placed: ${data.side} ${data.origQty} ${data.symbol}`, 'success');
            refreshOrders();
            break;

        case 'order_cancelled':
            showToast('Order Cancelled', 'info');
            refreshOrders();
            break;

        case 'position_closed':
            showToast('Position Closed', 'success');
            refreshPositions();
            updateAccount();
            refreshTrades();
            refreshPnl();
            break;

        case 'kill_switch':
            showToast('EMERGENCY KILL SWITCH EXECUTED!', 'error');
            refreshOrders();
            refreshPositions();
            updateAccount();
            refreshTrades();
            refreshPnl();
            updateRiskStatus();
            break;

        case 'kill_switch_deactivated':
            showToast('Kill Switch Deactivated. Trading resumed.', 'success');
            updateRiskStatus();
            break;
            
        default:
            console.log('Unhandled SSE event:', event, data);
    }
}

// --- Utilities ---
function formatCurrency(value) {
    const val = parseFloat(value);
    if (isNaN(val)) return '$0.00';
    return '$' + val.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4
    });
}

function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.innerText = message;
    container.appendChild(toast);
    
    // Auto-remove after 4 seconds
    setTimeout(() => {
        toast.style.animation = 'fadeOut 0.3s ease forwards';
        setTimeout(() => {
            toast.remove();
        }, 300);
    }, 3700);
}

window.showToast = showToast;

