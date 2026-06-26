<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * HTTP Basic 認証で保護するミドルウェア。
 * 資格情報は config/services.php（INFO_AUTH_USER/PASSWORD）から取得する。
 */
class EnsureBasicAuth
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = (string) config('services.info_auth.user');
        $password = (string) config('services.info_auth.password');

        // 資格情報が未設定の場合は、誤って無認証で公開しないよう拒否する
        if ($user === '' || $password === '') {
            abort(503, 'Authentication is not configured.');
        }

        $providedUser = (string) $request->getUser();
        $providedPassword = (string) $request->getPassword();

        if (! hash_equals($user, $providedUser) || ! hash_equals($password, $providedPassword)) {
            return response('Unauthorized', Response::HTTP_UNAUTHORIZED, [
                'WWW-Authenticate' => 'Basic realm="Restricted"',
            ]);
        }

        return $next($request);
    }
}
