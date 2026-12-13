# dbml.db on c0mpute Apps. State (accounts, balances, Ask history) is one
# SQLite file in /data, which c0mpute snapshots and restores. No HEALTHCHECK (the c0mpute
# worker probes /health itself; a Docker HEALTHCHECK fights its snapshot pause).
# Stage 1: build the playground (fork of Holistics' DBML Playground, Apache-2.0).
FROM node:24-alpine AS playground
WORKDIR /pg
COPY playground/package.json playground/package-lock.json ./
RUN npm ci --no-audit --no-fund --loglevel=error
COPY playground/ ./
RUN npx vite build && node scripts/compress.mjs

FROM node:24-alpine
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --prod --frozen-lockfile && pnpm store prune
COPY --chown=node:node src ./src
COPY --chown=node:node playground/src/services/space-pan.js ./playground/src/services/
COPY --from=playground --chown=node:node /pg/dist ./playground/dist
COPY --chown=node:node playground/LICENSE playground/NOTICE ./playground/
RUN chmod -R a+rX /app && install -d -o node -g node -m 750 /data
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DB_PATH=/data/dbml.db NODE_NO_WARNINGS=1
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
