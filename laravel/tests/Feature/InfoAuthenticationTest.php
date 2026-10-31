<?php

namespace Tests\Feature;

use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

class InfoAuthenticationTest extends TestCase
{
    #[DataProvider('incompleteCredentials')]
    public function test_server_information_is_unavailable_without_configured_credentials(?string $user, ?string $password): void
    {
        config(['services.info_auth' => ['user' => $user, 'password' => $password]]);

        $this->get('/info')->assertStatus(503)->assertDontSee(PHP_VERSION);
    }

    public static function incompleteCredentials(): array
    {
        return [
            'both missing' => [null, null],
            'password missing' => ['viewer', null],
            'user missing' => [null, 'test-password'],
        ];
    }

    public function test_server_information_requires_basic_authentication(): void
    {
        config(['services.info_auth' => ['user' => 'viewer', 'password' => 'test-password']]);

        $this->get('/info')->assertUnauthorized()
            ->assertHeader('WWW-Authenticate', 'Basic realm="Restricted"')
            ->assertDontSee(PHP_VERSION);
    }

    #[DataProvider('invalidCredentials')]
    public function test_server_information_rejects_incorrect_credentials(string $user, string $password): void
    {
        config(['services.info_auth' => ['user' => 'viewer', 'password' => 'test-password']]);

        $this->withBasicAuth($user, $password)->get('/info')
            ->assertUnauthorized()->assertDontSee(PHP_VERSION);
    }

    public static function invalidCredentials(): array
    {
        return [
            'incorrect user' => ['incorrect', 'test-password'],
            'incorrect password' => ['viewer', 'incorrect'],
        ];
    }

    public function test_authenticated_server_information_displays_the_running_php_version(): void
    {
        config(['services.info_auth' => ['user' => 'viewer', 'password' => 'test-password']]);

        $this->withBasicAuth('viewer', 'test-password')->get('/info')
            ->assertOk()->assertSee(PHP_VERSION);
    }
}
