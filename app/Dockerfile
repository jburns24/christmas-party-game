# Build stage: compile TypeScript server + Vite client bundle
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

ARG APP_VERSION=dev
ARG VITE_APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
ENV VITE_APP_VERSION=$VITE_APP_VERSION

COPY tsconfig.json tsconfig.client.json vite.config.ts ./
COPY src ./src
COPY questions.sample.json ./

RUN npm run build

# Runtime stage: lean production-only Node container (~128-256Mi memory target)
FROM node:22-alpine AS runtime
WORKDIR /app

ARG APP_VERSION=dev
ENV NODE_ENV=production
ENV PORT=3000
ENV APP_VERSION=$APP_VERSION

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY questions.sample.json ./questions.sample.json

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1

CMD ["node", "dist/server/index.js"]
