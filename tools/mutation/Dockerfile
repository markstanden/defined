FROM node:26-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends git procps \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /work
RUN chown node:node /work
USER node
