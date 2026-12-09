FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data NODE_OPTIONS=--max-old-space-size=128 UV_THREADPOOL_SIZE=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends gosu ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
COPY docker/entrypoint.sh /usr/local/bin/autoshortsync-entrypoint
RUN chmod 755 /usr/local/bin/autoshortsync-entrypoint && mkdir /data && chown node:node /data
EXPOSE 3000
ENTRYPOINT ["autoshortsync-entrypoint"]
CMD ["node", "src/server.js"]
