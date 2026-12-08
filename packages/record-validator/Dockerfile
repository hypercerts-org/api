# Build from the repository root so the pnpm workspace and lockfile are available:
#   docker build -f packages/record-validator/Dockerfile .
FROM node:24-slim AS build
RUN npm install --global --ignore-scripts pnpm@12.15.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY docs/package.json docs/
COPY happyview-modules/package.json happyview-modules/
COPY packages/api/package.json packages/api/
COPY packages/record-validator/package.json packages/record-validator/
# --ignore-scripts skips the root `prepare` script (lefthook, which needs git).
RUN pnpm install --frozen-lockfile --ignore-scripts --filter @hypercerts-org/record-validator...
COPY tsconfig.base.json ./
COPY packages/record-validator packages/record-validator
RUN pnpm --filter @hypercerts-org/record-validator run build

FROM node:24-slim
RUN npm install --global --ignore-scripts pnpm@12.15.0
ENV NODE_ENV=production
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY docs/package.json docs/
COPY happyview-modules/package.json happyview-modules/
COPY packages/api/package.json packages/api/
COPY packages/record-validator/package.json packages/record-validator/
RUN pnpm install --frozen-lockfile --ignore-scripts --prod --filter @hypercerts-org/record-validator...
COPY --from=build /app/packages/record-validator/dist packages/record-validator/dist
COPY packages/record-validator/migrations packages/record-validator/migrations
COPY packages/record-validator/sql packages/record-validator/sql
WORKDIR /app/packages/record-validator
USER node
CMD ["node", "dist/main.js"]
