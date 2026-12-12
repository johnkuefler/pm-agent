FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation fonts-noto-core gosu tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-fund --no-audit
COPY *.js ./
ENV NORA_HOSTED_BROWSER=1 HOME=/home/node
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["sh","-ec","test -d /data && install -d -o node -g node -m 700 /data/nora && exec gosu node node worker.js"]
