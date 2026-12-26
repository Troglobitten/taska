# syntax=docker/dockerfile:1

# Everything is built once, on the machine that builds. The result is plain JavaScript and TypeScript, so the
# same files work on a PC and on a Raspberry Pi.
FROM --platform=$BUILDPLATFORM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npx vite build --logLevel warn \
  && npm prune --omit=dev --ignore-scripts \
  && mkdir /data \
  && printf '#!/bin/sh\nexec node /app/server/main.ts "$@"\n' > /taska

FROM node:26-slim
ENV NODE_ENV=production TASKA_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/package.json /app/LICENSE ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build --chown=node:node /data /data
COPY --from=build --chmod=755 /taska /usr/local/bin/taska
USER node
VOLUME /data
EXPOSE 8275
HEALTHCHECK --interval=1m --timeout=5s --start-period=20s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8275}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["taska"]
