# syntax=docker/dockerfile:1

# =========================================================================
# Frontend stage: lockfile から Vite アセットを生成する
# =========================================================================
FROM node:24-bookworm-slim AS frontend

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY vite.config.ts ./
COPY resources ./resources
RUN npm run build

# =========================================================================
# Build stage: PHP 依存関係(composer)を解決する
# =========================================================================
FROM php:8.5-fpm-trixie AS vendor

RUN apt-get update && apt-get install -y --no-install-recommends \
        git unzip \
    && rm -rf /var/lib/apt/lists/*

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /var/www/html

# 依存定義のみ先にコピーしてレイヤキャッシュを効かせる
COPY composer.json composer.lock ./
RUN composer install --no-dev --prefer-dist --no-interaction --no-scripts --no-autoloader

# アプリ本体をコピーして最適化オートローダを生成
COPY . .
RUN composer install --no-dev --prefer-dist --no-interaction --no-scripts --optimize-autoloader

# =========================================================================
# Runtime stage: 実行に必要な最小構成
# =========================================================================
FROM php:8.5-fpm-trixie AS runtime

# 実行時ライブラリ・nginx・supervisor（推奨パッケージは入れない）
RUN apt-get update && apt-get install -y --no-install-recommends \
        nginx \
        supervisor \
        libpng16-16t64 \
        libonig5 \
    && rm -rf /var/lib/apt/lists/*

# PHP拡張をインストール（ビルド依存は導入後に削除してイメージを軽量化）
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        $PHPIZE_DEPS libpng-dev libonig-dev; \
    docker-php-ext-install pdo_mysql mbstring exif pcntl bcmath gd; \
    pecl install redis-6.3.0; \
    docker-php-ext-enable redis; \
    apt-get purge -y --auto-remove $PHPIZE_DEPS libpng-dev libonig-dev; \
    rm -rf /var/lib/apt/lists/* /tmp/pear

WORKDIR /var/www/html

# アプリ本体と vendor をコピー（composer は最終イメージに含めない）
COPY . .
COPY --from=vendor /var/www/html/vendor ./vendor
COPY --from=frontend /app/public/build ./public/build

# Zip / Docker context で空ディレクトリが省略されても初回起動を可能にする。
RUN mkdir -p bootstrap/cache storage/framework/cache/data \
    storage/framework/sessions storage/framework/views storage/logs

# storage / bootstrap/cache の所有権は entrypoint.sh が起動毎に付与するため、
# ビルド時の chown は行わない（イメージレイヤー削減）。

# Nginx
COPY nginx/conf.d/app.conf /etc/nginx/conf.d/default.conf
RUN rm -f /etc/nginx/sites-enabled/default

# PHP-FPM: ECS 注入の環境変数をワーカーへ伝播
COPY docker/php-fpm.conf /usr/local/etc/php-fpm.d/zz-clear-env.conf

# Supervisor
COPY docker/supervisord.conf /etc/supervisor/conf.d/supervisord.conf

# Entrypoint: env 確定後に設定キャッシュを生成して supervisord を起動
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 80

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD []
