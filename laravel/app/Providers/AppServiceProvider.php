<?php

namespace App\Providers;

use Illuminate\Support\Facades\URL;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register any application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap any application services.
     */
    public function boot(): void
    {
        // CloudFront(HTTPS) → ALB(HTTP) 構成では ALB が X-Forwarded-Proto=http を付与するため、
        // 本番では URL 生成を常に https に固定する（フォーム action 等の混在コンテンツ/リダイレクト崩れを防止）。
        if ($this->app->environment('production')) {
            URL::forceScheme('https');
        }
    }
}
