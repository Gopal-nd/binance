#!/bin/bash
# ==============================================================================
# Remote Deployment Script for Binance Futures Trading Bot
# ==============================================================================

set -e

# Remote Server Configuration
PASSWORD="6b(AfkJ22Yy0tZhYqs)4"
SERVER=root@72.61.232.118
APP_DIR=/root/binance
PORT=4000

START_TIME=$(date +%s)
echo "Starting Deployment of Binance Futures Trading Bot at $(date +"%Y-%m-%d %H:%M:%S")"

# Check for sshpass
if ! command -v sshpass &> /dev/null
then
    echo "Warning: 'sshpass' is not installed. You will be prompted for the password."
    echo "To automate this, run: sudo apt install sshpass"
    SSH_CMD="ssh -T"
    SCP_CMD="scp"
else
    SSH_CMD="sshpass -p $PASSWORD ssh -o StrictHostKeyChecking=no -T"
    SCP_CMD="sshpass -p $PASSWORD scp -O -o StrictHostKeyChecking=no"
fi

# Ensure Target Directory Exists
echo "Creating application directory on remote server..."
$SSH_CMD $SERVER "mkdir -p $APP_DIR"

# Package code
echo "Packaging application..."
# Excludes virtual environments, logs, and state caches to minimize transfer size
tar --exclude='.venv' \
    --exclude='__pycache__' \
    --exclude='.git' \
    --exclude='*.log' \
    --exclude='.pytest_cache' \
    --exclude='data/*.db' \
    -czf /tmp/binance_deploy.tar.gz .

# Transfer code
echo "Transferring packaged code to server..."
$SCP_CMD /tmp/binance_deploy.tar.gz $SERVER:$APP_DIR/binance_deploy.tar.gz
rm /tmp/binance_deploy.tar.gz

# Remote execution via temporary remote setup script
echo "Creating remote setup script..."
cat << 'EOF' > /tmp/remote_setup.sh
#!/bin/bash
set -e

APP_DIR="/root/binance"
PORT=4000

echo "Extracting code in $APP_DIR..."
cd $APP_DIR
tar -xzf binance_deploy.tar.gz
rm binance_deploy.tar.gz

# Check and install python3 virtual environment tools if needed
if ! command -v python3 &> /dev/null; then
    echo "python3 is not installed on the server. Installing python3..."
    apt-get update && apt-get install -y python3 python3-venv python3-pip curl
fi

# Install UV for high-performance python runner if missing
if ! command -v uv &> /dev/null; then
    echo "Installing uv package manager..."
    curl -LsSf https://astral.sh/uv/install.sh | sh
    # Add uv to PATH for this execution
    export PATH="$HOME/.local/bin:$PATH"
else
    # Update uv to latest version
    uv self update || true
fi

# Set PATH for uv
export PATH="$HOME/.local/bin:$PATH"

# Create virtual environment and install dependencies
echo "Installing project dependencies using uv..."
uv sync

# Configure Environment file if missing
if [ ! -f .env ]; then
    echo "No .env file found on remote server. Creating template..."
    if [ -f .env.example ]; then
        cp .env.example .env
    else
        echo "# --- Binance API Credentials ---" > .env
        echo "BINANCE_API_KEY=YOUR_API_KEY_HERE" >> .env
        echo "BINANCE_API_SECRET=YOUR_API_SECRET_HERE" >> .env
        echo "TRADING_MODE=testnet" >> .env
        echo "TRADING_PAIRS=BTCUSDT,ETHUSDT,SOLUSDT,ZECUSDT,HYPEUSDT,XRPUSDT,WLDUSDT,DOGEUSDT,BNBUSDT,SUIUSDT" >> .env
        echo "DEFAULT_LEVERAGE=20" >> .env
        echo "MAX_POSITION_USDT=1000" >> .env
        echo "MAX_OPEN_POSITIONS=20" >> .env
        echo "DAILY_LOSS_LIMIT_USDT=200" >> .env
        echo "HOST=0.0.0.0" >> .env
        echo "PORT=4000" >> .env
    fi
    echo "IMPORTANT: Please configure your private credentials inside $APP_DIR/.env"
fi

# Check and install PM2 if missing
if ! command -v pm2 &> /dev/null; then
    echo "PM2 is not installed on the server. Installing nodejs, npm and pm2..."
    apt-get update && apt-get install -y nodejs npm
    npm install -p -g pm2
fi

# Stop existing processes if running
echo "Cleaning up any existing PM2 processes..."
pm2 delete binance-bot 2>/dev/null || true

# Start the bot using PM2 (listening on port 4000 as configured in .env)
echo "Starting Binance Futures Bot on PM2 (Port $PORT)..."
pm2 start main.py --name "binance-bot" --interpreter .venv/bin/python

pm2 save
EOF

echo "Transferring setup script..."
$SCP_CMD /tmp/remote_setup.sh $SERVER:$APP_DIR/remote_setup.sh
rm /tmp/remote_setup.sh

echo "Executing remote installation and process startup..."
$SSH_CMD $SERVER "bash $APP_DIR/remote_setup.sh && rm $APP_DIR/remote_setup.sh"

echo "======================================================================"
echo "🎉 Deployment Complete!"
echo "Dashboard is deploying to: http://72.61.232.118:$PORT"
echo "Deployment duration: \$((\$(date +%s) - START_TIME)) seconds"
echo "======================================================================"