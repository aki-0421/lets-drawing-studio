# Cross-compiles the Windows installer. NSIS has to be recent enough for Tauri's template.
FROM debian:trixie-slim

ENV DEBIAN_FRONTEND=noninteractive RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo \
    PATH=/opt/cargo/bin:/opt/node/bin:/usr/lib/llvm-19/bin:/usr/local/bin:/usr/bin:/bin

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates clang-19 cmake curl gcc libc6-dev lld-19 llvm-19 make nsis xz-utils \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable \
      --target x86_64-pc-windows-msvc

ARG NODE=22.21.1
ARG TAURI=2.13.1
RUN arch="$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')" \
 && mkdir -p /opt/node \
 && curl -fsSL "https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-${arch}.tar.xz" | tar -xJ -C /opt/node --strip-components=1 \
 && npm install -g "@tauri-apps/cli@${TAURI}"

RUN cargo install --locked cargo-xwin && rm -rf /opt/cargo/registry

WORKDIR /work
