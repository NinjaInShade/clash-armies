# Build: builds distribution code.
FROM node:26.15.0-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@12.14.0
# Copy lockfile first so this layer caches when only source changes
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY src ./src
COPY static ./static
COPY vite.config.ts tsconfig.json CHANGELOG.md ./
RUN pnpm run build

# Prod deps: a *separate* node_modules with only runtime deps.
# Done in its own stage so dev deps never reach the final image.
FROM node:26.15.0-alpine AS prod-deps
WORKDIR /app
RUN npm install -g pnpm@12.14.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# Runtime: minimal image, non-root, only what's needed to run.
FROM node:26.15.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build     /app/dist         ./dist
COPY package.json game-data.json5 ./
USER node
EXPOSE 3000
# The server only starts listening once migrations finish, so the start period has to allow for slow ones.
# It doesn't delay detecting a healthy start, as that's checked every `start-interval`.
HEALTHCHECK \
    --interval=30s \
    --timeout=5s \
    --start-period=5m \
    --start-interval=1s \
    --retries=3 \
    CMD wget -q --spider http://127.0.0.1:$PORT/healthcheck || exit 1
CMD ["node", "dist/index.js"]
