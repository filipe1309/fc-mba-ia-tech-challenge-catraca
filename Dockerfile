FROM mcr.microsoft.com/playwright:v1.65.1-noble AS test-base

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM test-base AS dependencies
COPY tsconfig.json ./
COPY eslint.config.mjs ./
COPY src ./src
COPY tests ./tests
COPY scripts ./scripts
RUN npm run build

FROM dependencies AS test
CMD ["npm", "run", "gates:container"]

FROM node:24-bookworm-slim AS app
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=dependencies /app/dist ./dist
COPY --from=dependencies /app/src/db/migrations ./src/db/migrations
CMD ["node", "dist/src/server.js"]