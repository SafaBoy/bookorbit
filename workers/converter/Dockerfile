ARG NODE_IMAGE=node:26-trixie-slim

FROM ${NODE_IMAGE} AS builder
WORKDIR /app
RUN npm install -g pnpm@12.30.1

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY patches/ ./patches/
COPY packages/types/package.json ./packages/types/
COPY workers/converter/package.json ./workers/converter/
RUN --mount=type=cache,id=pnpm-converter,target=/root/.local/share/pnpm/store \
    pnpm install --filter @bookorbit/converter-worker... --frozen-lockfile

COPY packages/types/ ./packages/types/
COPY workers/converter/ ./workers/converter/
RUN pnpm --config.verify-deps-before-run=false --filter @bookorbit/types build && \
    pnpm --config.verify-deps-before-run=false --filter @bookorbit/converter-worker build && \
    pnpm --config.allow-unused-patches=true --filter @bookorbit/converter-worker deploy --prod --legacy /deploy && \
    rm -rf /deploy/dist && \
    cp -r /app/workers/converter/dist /deploy/ && \
    types_dir="$(dirname "$(cd /deploy && node -p 'require.resolve("@bookorbit/types/package.json")')")" && \
    rm -rf "$types_dir/dist" && cp -r /app/packages/types/dist "$types_dir/dist"

FROM ${NODE_IMAGE} AS runtime
ARG TARGETARCH
WORKDIR /app
# Calibre carries ebook-convert; kepubify is the committed Go binary from the repo.
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates calibre && \
    rm -rf /var/lib/apt/lists/* && \
    mkdir -p /data/conversions && \
    chown -R node:node /data

COPY --from=builder --chown=node:node /deploy ./
COPY --chown=node:node server/bin/kepubify /opt/kepubify
RUN case "$TARGETARCH" in \
      amd64) bin=kepubify-linux-64bit ;; \
      arm64) bin=kepubify-linux-arm64 ;; \
      arm) bin=kepubify-linux-arm ;; \
      386) bin=kepubify-linux-32bit ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac && \
    chmod +x "/opt/kepubify/$bin" && \
    ln -s "/opt/kepubify/$bin" /usr/local/bin/kepubify

ENV NODE_ENV=production
ENV PORT=8788
ENV CONVERTER_BOOKS_ROOT=/books
ENV CONVERTER_OUTPUT_ROOT=/data/conversions

USER node
EXPOSE 8788
ENTRYPOINT ["node", "dist/main.js"]

LABEL org.opencontainers.image.title="BookOrbit Converter Worker" \
      org.opencontainers.image.description="On-demand ebook format conversion worker for BookOrbit" \
      org.opencontainers.image.url="https://bookorbit.app" \
      org.opencontainers.image.source="https://github.com/bookorbit/bookorbit" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
