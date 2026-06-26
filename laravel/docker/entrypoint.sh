#!/bin/sh
#
# コンテナ起動時のエントリポイント。
# 環境変数（ECS から注入）が確定した状態で設定キャッシュを生成してから
# supervisord を起動する。マイグレーションはパイプラインの Migrate ステージで実行する。
#
set -e

cd /var/www/html

# 設定・ルート・ビューのキャッシュ（env 確定後に実行）
php artisan config:cache
php artisan route:cache
php artisan view:cache

# 生成したキャッシュをアプリ実行ユーザーが扱えるようにする
chown -R www-data:www-data storage bootstrap/cache

exec /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf
