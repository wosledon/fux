#!/usr/bin/env bash
set -euo pipefail

repository="${FUX_RUNTIME_REPOSITORY:-wosledon/fux}"
version="latest"
base_url="${FUX_RUNTIME_BASE_URL:-}"
install_dir="${FUX_RUNTIME_INSTALL_DIR:-$HOME/.local/bin}"
join=0
control_url=""
node_name="fux-node"
dry_run=0

usage() {
  cat <<'EOF'
用法：curl -fsSL https://raw.githubusercontent.com/wosledon/fux/main/scripts/install-runtime.sh | bash

选项：
  --version <版本>    安装指定版本，例如 0.1.0 或 v0.1.0（默认 latest）
  --base-url <地址>   从静态站点下载 runtime，例如 https://fux.example.com/runtime
  --join             安装后自动打开浏览器授权页
  --control-url <地址> 授权所用控制面 Web 地址（默认从 --base-url 推导）
  --name <名称>       节点名称（默认 fux-node）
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
    --base-url)
      base_url="${2:?缺少静态基址}"
      shift 2
      ;;
    --join)
      join=1
      shift
      ;;
    --control-url)
      control_url="${2:?缺少控制面地址}"
      shift 2
      ;;
    --name)
      node_name="${2:?缺少节点名称}"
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

if [[ -n "$base_url" ]]; then
  base_url="${base_url%/}"
  asset_name="${os}-${arch}/fux-runtime"
  asset_url="$base_url/$asset_name"
  checksum_url="$base_url/SHA256SUMS"
else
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
  asset_name="$(basename "$asset_url")"
  checksum_url="https://github.com/$repository/releases/download/$tag/SHA256SUMS"
fi

if [[ "$dry_run" == "1" ]]; then
  echo "下载地址：$asset_url"
  echo "安装目录：$install_dir"
  exit 0
fi

temp_dir="$(mktemp -d)"
trap 'rm -r "$temp_dir"' EXIT
checksums="$temp_dir/SHA256SUMS"
source_bin="$temp_dir/fux-runtime"
if [[ -n "$base_url" ]]; then
  curl -fsSL -H 'User-Agent: fux-runtime-installer' "$asset_url" -o "$source_bin"
  verify_path="$source_bin"
else
  archive="$temp_dir/$asset_name"
  curl -fsSL -H 'User-Agent: fux-runtime-installer' "$asset_url" -o "$archive"
  verify_path="$archive"
  tar -xzf "$archive" -C "$temp_dir"
fi
curl -fsSL -H 'User-Agent: fux-runtime-installer' "$checksum_url" -o "$checksums"

expected="$(awk -v name="$asset_name" '$2 == name { print $1 }' "$checksums")"
if [[ -z "$expected" ]]; then
  echo "SHA256SUMS 中找不到 $asset_name。" >&2
  exit 1
fi
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$verify_path" | awk '{ print $1 }')"
else
  actual="$(shasum -a 256 "$verify_path" | awk '{ print $1 }')"
fi
if [[ "$actual" != "$expected" ]]; then
  echo "SHA256 校验失败，安装已中止。" >&2
  exit 1
fi

chmod +x "$source_bin"
"$source_bin" --version
mkdir -p "$install_dir"
install -m 755 "$source_bin" "$install_dir/fux-runtime"

echo "安装完成：$install_dir/fux-runtime"
if [[ "$join" == "1" ]]; then
  if [[ -z "$control_url" ]]; then
    control_url="${base_url%/runtime}"
  fi
  if [[ -z "$control_url" ]]; then
    echo "自动授权需要 --base-url 或 --control-url。" >&2
    exit 1
  fi
  echo "正在打开浏览器授权页…"
  exec "$install_dir/fux-runtime" join --base-url "$control_url" --name "$node_name"
fi
echo "下一步：fux-runtime join --base-url http://<控制面Web地址>（配对后默认后台运行）"
case ":$PATH:" in
  *":$install_dir:"*) ;;
  *) echo "请将 $install_dir 加入 PATH，或使用绝对路径运行。" ;;
esac
