#!/usr/bin/env bash
set -euo pipefail

repository="${FUX_RUNTIME_REPOSITORY:-wosledon/fux}"
version="latest"
install_dir="${FUX_RUNTIME_INSTALL_DIR:-$HOME/.local/bin}"
dry_run=0

usage() {
  cat <<'EOF'
用法：curl -fsSL https://raw.githubusercontent.com/wosledon/fux/main/scripts/install-runtime.sh | bash

选项：
  --version <版本>    安装指定版本，例如 0.1.0 或 v0.1.0（默认 latest）
  --install-dir <目录> 安装目录（默认 ~/.local/bin）
  --dry-run           只显示下载地址和安装目录
  -h, --help          显示帮助
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      version="${2:?缺少版本号}"
      shift 2
      ;;
    --install-dir)
      install_dir="${2:?缺少安装目录}"
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$(uname -s)" in
  Darwin) os="macos" ;;
  Linux) os="linux" ;;
  *)
    echo "不支持的操作系统：$(uname -s)" >&2
    exit 1
    ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch="x86_64" ;;
  arm64|aarch64) arch="aarch64" ;;
  *)
    echo "不支持的 CPU 架构：$(uname -m)" >&2
    exit 1
    ;;
esac

api="https://api.github.com/repos/$repository/releases"
if [[ "$version" == "latest" ]]; then
  release_json="$(curl -fsSL -H 'User-Agent: fux-runtime-installer' "$api/latest")"
else
  tag="$version"
  [[ "$tag" == v* ]] || tag="v$tag"
  release_json="$(curl -fsSL -H 'User-Agent: fux-runtime-installer' "$api/tags/$tag")"
fi

tag="$(printf '%s' "$release_json" | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n1 | cut -d '"' -f4)"
asset_url="$(printf '%s' "$release_json" | grep -o '"browser_download_url"[[:space:]]*:[[:space:]]*"[^"]*"' | cut -d '"' -f4 | grep -E "/fux-runtime-.*-${os}-${arch}\.tar\.gz$" | head -n1 || true)"
if [[ -z "$asset_url" ]]; then
  echo "当前 Release 没有 ${os}-${arch} 的 fux-runtime 安装包。" >&2
  exit 1
fi
checksum_url="https://github.com/$repository/releases/download/$tag/SHA256SUMS"

if [[ "$dry_run" == "1" ]]; then
  echo "下载地址：$asset_url"
  echo "安装目录：$install_dir"
  exit 0
fi

temp_dir="$(mktemp -d)"
trap 'rm -r "$temp_dir"' EXIT
archive="$temp_dir/$(basename "$asset_url")"
checksums="$temp_dir/SHA256SUMS"
curl -fsSL -H 'User-Agent: fux-runtime-installer' "$asset_url" -o "$archive"
curl -fsSL -H 'User-Agent: fux-runtime-installer' "$checksum_url" -o "$checksums"

expected="$(awk -v name="$(basename "$asset_url")" '$2 == name { print $1 }' "$checksums")"
if [[ -z "$expected" ]]; then
  echo "SHA256SUMS 中找不到 $(basename "$asset_url")。" >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$archive" | awk '{ print $1 }')"
else
  actual="$(shasum -a 256 "$archive" | awk '{ print $1 }')"
fi
if [[ "$actual" != "$expected" ]]; then
  echo "SHA256 校验失败，安装已中止。" >&2
  exit 1
fi

tar -xzf "$archive" -C "$temp_dir"
source_bin="$temp_dir/fux-runtime"
"$source_bin" --version
mkdir -p "$install_dir"
install -m 755 "$source_bin" "$install_dir/fux-runtime"

echo "安装完成：$install_dir/fux-runtime"
echo "下一步：fux-runtime join http://<控制面>:8080 --code <配对码>"
case ":$PATH:" in
  *":$install_dir:"*) ;;
  *) echo "请将 $install_dir 加入 PATH，或使用绝对路径运行。" ;;
esac
