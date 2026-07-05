#!/bin/sh
#
# コンテナ起動時のエントリポイント。
# 環境変数（ECS から注入）が確定した状態で設定キャッシュを生成してから
# supervisord を起動する。マイグレーションはパイプラインの Migrate ステージで実行する。
#
set -e

cd /var/www/html

# 引数付きで起動された場合はそのコマンドを実行する。
# パイプラインの Migrate ステージが `docker run ... <image> php artisan migrate --force`
# のように CMD を上書きして呼び出すため、その引数を握りつぶさず exec する。
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

# --- 以下は引数なし（通常のコンテナ起動）のみ ---

# 設定・ルート・ビューのキャッシュ（env 確定後に実行）
php artisan config:cache
php artisan route:cache
php artisan view:cache

# 生成したキャッシュをアプリ実行ユーザーが扱えるようにする
chown -R www-data:www-data storage bootstrap/cache

exec /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf
