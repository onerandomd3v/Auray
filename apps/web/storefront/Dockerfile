# Build from the repository root:
# docker build -f apps/web/storefront/Dockerfile -t auray-storefront:local .
FROM node:24.22.3-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.20.0 --activate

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
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_API_ORIGIN
ARG AURAY_MEDIA_ORIGIN
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL}
ENV NEXT_PUBLIC_API_ORIGIN=${NEXT_PUBLIC_API_ORIGIN}
ENV AURAY_MEDIA_ORIGIN=${AURAY_MEDIA_ORIGIN}
COPY . .
RUN pnpm --filter @auray/storefront build

FROM node:24.22.3-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /workspace/apps/web/storefront/.next/standalone/ ./
COPY --from=build --chown=node:node /workspace/apps/web/storefront/.next/static/ ./apps/web/storefront/.next/static/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3000/').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "apps/web/storefront/server.js"]
