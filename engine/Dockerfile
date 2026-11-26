FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-liberation ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY shared ./shared
COPY engine ./engine

ENV NODE_ENV=production
ENV ENGINE_PORT=8080
ENV RTMP_PORT=1935
ENV ENGINE_DATA_DIR=/app/data/engine
ENV HLS_OUTPUT_DIR=/app/data/hls
ENV ALLOW_FILE_UPLOADS=true

RUN mkdir -p /app/data/engine /app/data/hls

EXPOSE 8080 1935

CMD ["node", "engine/src/index.ts"]
