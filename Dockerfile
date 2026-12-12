# Railway production image for ICO Host
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PLATFORM_NAME="ICO Host" \
    ADMIN_USERNAME=YOUSEF

# Install runtimes required by hosted customer projects.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      python3 \
      python3-pip \
      php-cli \
      default-jdk-headless \
      unzip \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server.js telegram-bot.js ./
COPY public ./public
RUN mkdir -p /data && chown -R node:node /app /data

USER node
EXPOSE 3000
CMD ["node", "server.js"]
