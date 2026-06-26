<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        commands: __DIR__.'/../routes/console.php',
        health: '/up',
    )
    ->withMiddleware(function (Middleware $middleware): void {
        // CloudFront → ALB の背後で動作するため、転送ヘッダ(X-Forwarded-*)を信頼する。
        // オリジンは CloudFront からのみ到達可能（カスタムヘッダで制限）なので全プロキシを信頼する。
        $middleware->trustProxies(at: '*');

        // ルート用ミドルウェアのエイリアス
        $middleware->alias([
            'basic.auth' => \App\Http\Middleware\EnsureBasicAuth::class,
        ]);
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        //
    })->create();
