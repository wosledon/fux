#!/usr/bin/env bash
set -euo pipefail

runtime="${1:-auto}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
version="${FUX_RUNTIME_VERSION:-}"
if [[ -z "$version" ]]; then
  version="$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$root/Cargo.toml" | head -n1)"
fi
if [[ -z "$version" ]]; then
  echo "无法从 Cargo.toml 读取版本号。" >&2
  exit 1
fi
version="${version#v}"
tag="v$version"

if [[ "$runtime" == "auto" ]]; then
  case "$(uname -s)" in
    Darwin) os="macos" ;;
    Linux) os="linux" ;;
    *) echo "不支持的操作系统：$(uname -s)" >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch="x86_64" ;;
    arm64|aarch64) arch="aarch64" ;;
    *) echo "不支持的 CPU 架构：$(uname -m)" >&2; exit 1 ;;
  esac
  runtime="$os-$arch"
fi

case "$runtime" in
  windows-x86_64) target="x86_64-pc-windows-msvc"; binary="fux-runtime.exe" ;;
  linux-x86_64) target="x86_64-unknown-linux-gnu"; binary="fux-runtime" ;;
  linux-aarch64) target="aarch64-unknown-linux-gnu"; binary="fux-runtime" ;;
  macos-x86_64) target="x86_64-apple-darwin"; binary="fux-runtime" ;;
  macos-aarch64) target="aarch64-apple-darwin"; binary="fux-runtime" ;;
  *) echo "不支持的 runtime：$runtime" >&2; exit 1 ;;
esac

cd "$root"
cargo build --release --locked --bin fux-runtime --target "$target"

dist="$root/dist"
mkdir -p "$dist"
stage="$(mktemp -d "$dist/.stage-${tag}-${runtime}.XXXXXX")"
trap 'rm -r "$stage"' EXIT
cp "$root/target/$target/release/$binary" "$stage/$binary"
cp "$root/docs/RUNTIME.md" "$stage/README.md"

archive_name="fux-runtime-$tag-$runtime.tar.gz"
archive="$dist/$archive_name"
tar -czf "$archive" -C "$stage" .
if command -v sha256sum >/dev/null 2>&1; then
  hash="$(sha256sum "$archive" | awk '{ print $1 }')"
else
  hash="$(shasum -a 256 "$archive" | awk '{ print $1 }')"
fi
echo "已生成：$archive"
echo "SHA256：$hash"
