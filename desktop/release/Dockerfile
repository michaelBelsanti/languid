# The desktop app's release builds for Linux and Windows (scripts/desktop-release.sh runs it).
# Debian 12, so the Linux build runs on glibc 2.36 and newer. Windows is cross-compiled with mingw-w64;
# GPUI's Direct3D shaders are compiled with Microsoft's fxc.exe under Wine (build.sh).
FROM rust:1-bookworm

RUN true \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      pkg-config libasound2-dev libfontconfig-dev libfreetype-dev libwayland-dev libxkbcommon-dev \
      libxkbcommon-x11-dev libxcb1-dev libx11-xcb-dev libvulkan-dev libssl-dev \
      gcc-mingw-w64-x86-64 g++-mingw-w64-x86-64 binutils-mingw-w64-x86-64 \
      wine64 zip unzip curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# The toolchain desktop/rust-toolchain.toml pins, with the Windows target.
COPY rust-toolchain.toml /opt/toolchain/rust-toolchain.toml
RUN cd /opt/toolchain && rustup show active-toolchain >/dev/null 2>&1 || rustup toolchain install "$(sed -n 's/^channel = "\(.*\)"/\1/p' rust-toolchain.toml)" --profile minimal \
 && cd /opt/toolchain && rustup target add x86_64-pc-windows-gnu

ENV CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER=x86_64-w64-mingw32-gcc \
    PATH=/usr/lib/wine:$PATH \
    WINEDEBUG=-all \
    WINEPREFIX=/opt/wine
