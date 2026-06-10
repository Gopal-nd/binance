#!/bin/bash
# ==============================================================================
# Binance Futures Trading Bot Deployment & Management Script
# ==============================================================================

set -e

# Configuration
BOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="${BOT_DIR}/bot.pid"
LOG_DIR="${BOT_DIR}/logs"
ENV_FILE="${BOT_DIR}/.env"
ENV_EXAMPLE="${BOT_DIR}/.env.example"

# Colors
GREEN="\033[0;32m"
RED="\033[0;31m"
YELLOW="\033[0;33m"
BLUE="\033[0;34m"
CYAN="\033[0;36m"
NC="\033[0m" # No Color

echo -e "${BLUE}======================================================================${NC}"
echo -e "${BLUE}       Binance Futures Trading Bot Manager${NC}"
echo -e "${BLUE}======================================================================${NC}"

# Check for uv
if ! command -v uv &> /dev/null; then
    echo -e "${YELLOW}[!] 'uv' (Astral project manager) is not installed.${NC}"
    echo -e "${BLUE}[*] Installing 'uv' via curl...${NC}"
    curl -sSf https://astral.sh/uv/install.sh | sh
    # Source bin just in case
    export PATH="$HOME/.local/bin:$PATH"
fi

# Ensure log directory exists
mkdir -p "${LOG_DIR}"

# Helper: Get active port
get_port() {
    local port=9005
    if [ -f "${ENV_FILE}" ]; then
        local env_port=$(grep -i '^PORT=' "${ENV_FILE}" | cut -d'=' -f2 | tr -d '\r\n ')
        if [ ! -z "${env_port}" ]; then
            port="${env_port}"
        fi
    fi
    echo "${port}"
}

# Helper: Show usage
show_usage() {
    echo -e "Usage: $0 {start|stop|restart|status|logs|run|setup-service}"
    echo -e "  ${GREEN}start${NC}          Start the bot in the background"
    echo -e "  ${RED}stop${NC}           Stop the background bot"
    echo -e "  ${BLUE}restart${NC}        Restart the background bot"
    echo -e "  ${CYAN}status${NC}         Check the bot status"
    echo -e "  ${YELLOW}logs${NC}           Tail the bot logs"
    echo -e "  ${GREEN}run${NC}            Run the bot in the foreground"
    echo -e "  ${BLUE}setup-service${NC}  Generate a systemd service file"
}

# Helper: Verify environment
verify_env() {
    if [ ! -f "${ENV_FILE}" ]; then
        echo -e "${RED}[error] .env file not found at ${ENV_FILE}${NC}"
        if [ -f "${ENV_EXAMPLE}" ]; then
            echo -e "${YELLOW}[*] Copying template environment variables from .env.example...${NC}"
            cp "${ENV_EXAMPLE}" "${ENV_FILE}"
        else
            echo -e "${YELLOW}[*] Generating default template .env file...${NC}"
            cat <<EOF > "${ENV_FILE}"
BINANCE_API_KEY=your_api_key_here
BINANCE_API_SECRET=your_api_secret_here
TRADING_MODE=testnet
TRADING_PAIRS=SOLUSDT,BNBUSDT,BTCUSDT,ETHUSDT
DEFAULT_LEVERAGE=20
MAX_POSITION_USDT=100
MAX_OPEN_POSITIONS=5
DAILY_LOSS_LIMIT_USDT=200
HOST=0.0.0.0
PORT=9005
EOF
        fi
        echo -e "${YELLOW}[!] Please configure your API credentials in ${ENV_FILE} before running.${NC}"
    fi

    # Sync dependencies
    echo -e "${CYAN}[*] Synchronizing python project dependencies...${NC}"
    uv sync
}

# Start bot in background
start_bot() {
    verify_env

    if [ -f "${PID_FILE}" ]; then
        PID=$(cat "${PID_FILE}")
        if ps -p $PID > /dev/null; then
            echo -e "${YELLOW}[!] Bot is already running with PID ${PID}${NC}"
            return 0
        else
            rm "${PID_FILE}"
        fi
    fi

    echo -e "${CYAN}[*] Starting bot in the background...${NC}"

    # Run the bot in the background
    "${BOT_DIR}/.venv/bin/python" "${BOT_DIR}/main.py" >> "${LOG_DIR}/stdout.log" 2>&1 &

    PID=$!
    echo $PID > "${PID_FILE}"

    sleep 2
    if ps -p $PID > /dev/null; then
        PORT=$(get_port)
        echo -e "${GREEN}[✔] Bot started successfully! PID: ${PID}${NC}"
        echo -e "${GREEN}[✔] Dashboard is active at: http://localhost:${PORT}${NC}"
    else
        echo -e "${RED}[error] Bot failed to start. Check logs at ${LOG_DIR}/stdout.log${NC}"
        rm -f "${PID_FILE}"
    fi
}

# Stop bot
stop_bot() {
    if [ ! -f "${PID_FILE}" ]; then
        echo -e "${YELLOW}[!] No bot process running (no PID file found).${NC}"
        return 0
    fi

    PID=$(cat "${PID_FILE}")
    echo -e "${CYAN}[*] Stopping bot process (PID: ${PID})...${NC}"

    if kill $PID 2>/dev/null; then
        # Wait up to 10 seconds for graceful shutdown
        for i in {1..10}; do
            if ! ps -p $PID > /dev/null; then
                break
            fi
            sleep 1
        done

        # Force kill if still active
        if ps -p $PID > /dev/null; then
            echo -e "${YELLOW}[!] Graceful shutdown timed out. Force-killing process...${NC}"
            kill -9 $PID 2>/dev/null
        fi

        echo -e "${GREEN}[✔] Bot stopped.${NC}"
    else
        echo -e "${YELLOW}[!] Process ${PID} not found. Cleaning up stale PID file.${NC}"
    fi

    rm -f "${PID_FILE}"
}

# Check status
check_status() {
    if [ -f "${PID_FILE}" ]; then
        PID=$(cat "${PID_FILE}")
        if ps -p $PID > /dev/null; then
            UPTIME=$(ps -o etime= -p $PID | sed -e 's/^[ \t]*//')
            MEM=$(ps -o %mem= -p $PID | sed -e 's/^[ \t]*//')
            CPU=$(ps -o %cpu= -p $PID | sed -e 's/^[ \t]*//')
            PORT=$(get_port)
            echo -e "${GREEN}● Bot Status: RUNNING${NC}"
            echo -e "  PID:        ${PID}"
            echo -e "  Uptime:     ${UPTIME}"
            echo -e "  CPU Usage:  ${CPU}%"
            echo -e "  Memory:     ${MEM}%"
            echo -e "  Dashboard:  http://localhost:${PORT}"
            return 0
        else
            echo -e "${RED}● Bot Status: DEAD (Stale PID file found)${NC}"
            return 1
        fi
    else
        echo -e "${YELLOW}● Bot Status: STOPPED${NC}"
        return 2
    fi
}

# Tail logs
tail_logs() {
    if [ -f "${LOG_DIR}/stdout.log" ]; then
        echo -e "${CYAN}[*] Showing last 30 log lines (Ctrl+C to exit):${NC}"
        tail -n 30 -f "${LOG_DIR}/stdout.log"
    else
        echo -e "${RED}[error] No stdout log file found. Has the bot been started?${NC}"
    fi
}

# Run in foreground
run_foreground() {
    verify_env
    echo -e "${CYAN}[*] Starting bot in the foreground...${NC}"
    "${BOT_DIR}/.venv/bin/python" "${BOT_DIR}/main.py"
}

# Setup systemd service
setup_service() {
    USER_NAME=$(whoami)
    SERVICE_FILE="/etc/systemd/system/binance-bot.service"

    echo -e "${BLUE}======================================================================${NC}"
    echo -e "To configure this bot to run system-wide via systemd (systemctl):"
    echo -e "Copy the template content below and write it to:${NC} ${GREEN}${SERVICE_FILE}${NC}"
    echo -e "${BLUE}======================================================================${NC}"

    cat <<EOF

[Unit]
Description=Binance Futures Trading Bot
After=network.target

[Service]
Type=simple
User=${USER_NAME}
WorkingDirectory=${BOT_DIR}
Environment=PATH=${BOT_DIR}/.venv/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=${BOT_DIR}/.venv/bin/python ${BOT_DIR}/main.py
Restart=always
RestartSec=5
StandardOutput=append:${LOG_DIR}/stdout.log
StandardError=append:${LOG_DIR}/stdout.log

[Install]
WantedBy=multi-user.target

EOF

    echo -e "${BLUE}======================================================================${NC}"
    echo -e "${YELLOW}Commands to enable and start this service:${NC}"
    echo -e "  1. Save the above to ${SERVICE_FILE} (requires sudo)"
    echo -e "  2. Run: ${GREEN}sudo systemctl daemon-reload${NC}"
    echo -e "  3. Run: ${GREEN}sudo systemctl enable binance-bot.service${NC}"
    echo -e "  4. Run: ${GREEN}sudo systemctl start binance-bot.service${NC}"
    echo -e "${BLUE}======================================================================${NC}"
}

# Route action
case "$1" in
    start)
        start_bot
        ;;
    stop)
        stop_bot
        ;;
    restart)
        stop_bot
        start_bot
        ;;
    status)
        check_status
        ;;
    logs)
        tail_logs
        ;;
    run)
        run_foreground
        ;;
    setup-service)
        setup_service
        ;;
    *)
        show_usage
        exit 1
        ;;
esac