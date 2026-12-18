FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    binutils \
    bison \
    build-essential \
    bzip2 \
    ca-certificates \
    clang \
    cpio \
    curl \
    diffutils \
    file \
    findutils \
    flex \
    g++ \
    gawk \
    gcc \
    gettext \
    git \
    gzip \
    jq \
    libelf-dev \
    libncurses-dev \
    libssl-dev \
    make \
    patch \
    perl \
    python3 \
    python3-distutils-extra \
    python3-setuptools \
    qemu-utils \
    rsync \
    sudo \
    swig \
    tar \
    time \
    unzip \
    util-linux \
    wget \
    xsltproc \
    xz-utils \
    zlib1g-dev \
    zstd \
    && if [ "$(uname -m)" = "x86_64" ]; then \
         apt-get install -y --no-install-recommends gcc-multilib g++-multilib; \
       fi \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -s /bin/bash builder \
    && mkdir -p /build \
    && chown -R builder:builder /build

USER builder
WORKDIR /build
