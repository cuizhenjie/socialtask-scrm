FROM node:22-bookworm-slim
WORKDIR /worker
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node index.mjs bridge.mjs inbound-media.mjs transport.mjs worker.mjs ./
USER node
CMD ["node", "index.mjs"]
