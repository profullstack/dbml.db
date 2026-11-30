# dbml.db on c0mpute Apps. Stateless: no /data, no HEALTHCHECK (the c0mpute
# worker probes /health itself; a Docker HEALTHCHECK fights its snapshot pause).
FROM node:24-alpine
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --prod --frozen-lockfile && pnpm store prune
COPY --chown=node:node src ./src
RUN chmod -R a+rX /app
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
