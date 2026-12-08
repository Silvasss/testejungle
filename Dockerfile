FROM oven/bun:1.4-alpine AS base
WORKDIR /app

# Install wget for container healthcheck
RUN apk add --no-cache wget

# Install dependencies
FROM base AS deps
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile || bun install

# Build application
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN bun run build

# Production image
FROM base AS runner
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/src/infrastructure/database ./src/infrastructure/database

EXPOSE 3000

CMD ["bun", "run", "start:prod"]
