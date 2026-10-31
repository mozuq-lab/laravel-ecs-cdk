#!/bin/bash
#
# CodePipeline用のソースZipを作成するスクリプト
# 使用方法: ./scripts/create-source-zip.sh
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
LARAVEL_DIR="$PROJECT_ROOT/laravel"
OUTPUT_FILE="$PROJECT_ROOT/source.zip"

# 色付き出力
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${YELLOW}=== CodePipeline用ソースZip作成 ===${NC}"

# 完成した ZIP を同一 filesystem 内で原子的に置き換える。
# 途中で失敗しても、既存の完成済み source.zip は維持する。
WORK_DIR="$(mktemp -d "$PROJECT_ROOT/.source-zip.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
STAGING_DIR="$WORK_DIR/source"
mkdir -p "$STAGING_DIR"

cd "$LARAVEL_DIR"

# public/storage や Laravel 外へのリンクを含め、symlink は辿らない。
# ローカル依存と端末固有ディレクトリは深さを問わず除外する。
# NUL 区切りで空白や shell 特殊文字を含むファイル名も扱う。
find -P . \
  \( \( -type d \( \
    -name vendor -o -name node_modules -o -name .git -o -name .svn -o -name .hg -o \
    -name .aws -o -name .ssh -o -name .gnupg -o -name .idea -o -name .vscode -o \
    -name .fleet -o -name .nova -o -name .zed -o -name .phpunit.cache -o \
    -name .env -o -name '.env.*' \
  \) \) -o \
    -path './tests' -o -path './public/build' -o -path './public/hot' -o \
    -path './public/storage' -o -path './storage/pail' \
  \) -prune -o \( -type f -o -type d \) -print0 > "$WORK_DIR/files"

while IFS= read -r -d '' path; do
  relative="${path#./}"
  [ "$relative" != . ] || continue

  # 認証情報、ローカル DB とその sidecar、生成済み成果物は配布しない。
  case "${relative##*/}" in
    .env.example) ;;
    .env|.env.*|auth.json|.npmrc|.netrc|.pypirc|.pgpass|.my.cnf|.htpasswd|\
    *.key|*.pem|*.p12|*.pfx|id_rsa*|id_ed25519*|id_ecdsa*|id_dsa*|\
    *.sqlite*|*.db|*.db-journal|*.db-wal|*.db-shm|\
    .git|.svn|.hg|.phpunit.result.cache|.phpactor.json|.DS_Store|Thumbs.db|Homestead.json|Homestead.yaml|\
    *.log|source.zip|imagedefinitions.json)
      continue ;;
  esac

  # writable directory の placeholder を維持しつつ、ローカルの session、
  # config/view cache、ログ、アップロード済みファイルを除外する。
  case "$relative" in
    bootstrap/cache/.gitignore|storage/logs/.gitignore|\
    storage/framework/cache/.gitignore|storage/framework/cache/data|storage/framework/cache/data/.gitignore|\
    storage/framework/sessions/.gitignore|storage/framework/views/.gitignore|storage/framework/testing/.gitignore|\
    storage/app/.gitignore|storage/app/private|storage/app/private/.gitignore|storage/app/public|storage/app/public/.gitignore)
      ;;
    bootstrap/cache/*|storage/logs/*|storage/framework/cache/*|\
    storage/framework/sessions/*|storage/framework/views/*|storage/framework/testing/*|storage/app/*)
      continue ;;
  esac

  if [ -d "$path" ]; then
    mkdir -p "$STAGING_DIR/$relative"
  else
    mkdir -p "$(dirname "$STAGING_DIR/$relative")"
    cp -p "$path" "$STAGING_DIR/$relative"
  fi
done < "$WORK_DIR/files"

cd "$STAGING_DIR"
zip -qr "$WORK_DIR/source.zip" .
if [ -d "$OUTPUT_FILE" ]; then
  echo "出力先がディレクトリです: $OUTPUT_FILE" >&2
  exit 1
fi
mv -f "$WORK_DIR/source.zip" "$OUTPUT_FILE"

# ファイルサイズを表示
SIZE=$(du -h "$OUTPUT_FILE" | cut -f1)

echo ""
echo -e "${GREEN}作成完了!${NC}"
echo "ファイル: $OUTPUT_FILE"
echo "サイズ: $SIZE"
echo ""
echo "S3へのアップロード:"
echo "  aws s3 cp $OUTPUT_FILE s3://<SourceBucketName>/source.zip"
