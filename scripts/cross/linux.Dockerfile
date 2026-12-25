# Builds the Linux packages. An older system keeps them usable on more distributions.
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo \
    PATH=/opt/cargo/bin:/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl file libayatana-appindicator3-dev librsvg2-dev libssl-dev \
      libwebkit2gtk-4.1-dev libxdo-dev patchelf pkg-config wget xdg-utils xz-utils \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable

ARG NODE=22.21.1
ARG TAURI=2.13.1
RUN arch="$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')" \
 && mkdir -p /opt/node \
 && curl -fsSL "https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-${arch}.tar.xz" | tar -xJ -C /opt/node --strip-components=1 \
 && npm install -g "@tauri-apps/cli@${TAURI}"

WORKDIR /work
