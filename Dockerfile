FROM node:24.23.0-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN test "$(npm --version)" = "11.21.3" \
    && npm ci --omit=dev --ignore-scripts \
    && npm cache clean --force

COPY src/ ./src/
RUN install -d -m 0700 -o node -g node /app/data

ENV NODE_ENV=production
USER node
STOPSIGNAL SIGTERM
ENTRYPOINT ["node", "src/index.js"]
