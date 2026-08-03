FROM node:20-bookworm-slim

# Install Chromium system dependencies
RUN apt-get update && apt-get install -y \
    libglib2.0-0 \
    libnss3 \
    libnspr4 \
    libdbus-1-3 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxcb1 \
    libxkbcommon0 \
    libx11-6 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libpango-1.0-0 \
    libcairo2 \
    libasound2 \
    libatspi2.0-0 \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install server deps
COPY package*.json ./
RUN npm install --omit=dev

# Install Chromium (no --with-deps, libs already installed above)
RUN npx playwright install chromium

# Copy source
COPY src/ ./src/

# Build frontend
COPY web/ ./web/
RUN npm --prefix web install && npm --prefix web run build

EXPOSE 8080
ENV PORT=8080

CMD ["node", "src/index.js"]
