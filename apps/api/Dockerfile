# Build from the repository root:
# docker build -f apps/api/Dockerfile -t auray-api:local .
FROM node:24.22.3-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
ENV COREPACK_HOME=/pnpm/corepack
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate
RUN chown -R node:node /pnpm

FROM base AS dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/storefront/package.json apps/web/storefront/package.json
COPY apps/web/admin/package.json apps/web/admin/package.json
COPY apps/api/package.json apps/api/package.json
COPY packages/brand/package.json packages/brand/package.json
COPY packages/checkout-client-ip/package.json packages/checkout-client-ip/package.json
COPY packages/geography/package.json packages/geography/package.json
COPY packages/phone-number/package.json packages/phone-number/package.json
RUN pnpm install --frozen-lockfile

FROM dependencies AS build
COPY . .
RUN pnpm --filter @auray/api build
RUN pnpm --filter @auray/api deploy --prod --legacy /prod/api
RUN cp -R apps/api/dist /prod/api/dist && cp -R apps/api/drizzle /prod/api/drizzle

# This target is for a deliberately invoked, one-off migration job. It is not
# used by the API service and is never started automatically with the stack.
FROM dependencies AS migrations
COPY . .
USER node
CMD ["pnpm", "--filter", "@auray/api", "db:migrate"]

FROM node:24.22.3-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PORT=4000
WORKDIR /app
COPY --from=build --chown=node:node /prod/api/ ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:4000/ready').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "dist/main.js"]
