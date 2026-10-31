<?php

namespace Tests\Feature;

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Foundation\Application;
use Illuminate\Foundation\Bootstrap\BootProviders;
use Tests\TestCase;

class ProductionMiddlewareTest extends TestCase
{
    public function createApplication()
    {
        $app = require dirname(__DIR__, 2).'/bootstrap/app.php';
        $this->traitsUsedByTest = class_uses_recursive(static::class);

        $app->beforeBootstrapping(BootProviders::class, function (Application $app): void {
            $app['env'] = 'production';
            $app['config']->set('app.env', 'production');
        });
        $app->make(Kernel::class)->bootstrap();

        return $app;
    }

    public function test_mutations_require_a_csrf_token_in_production(): void
    {
        $this->withSession(['counter' => 2])->post('/counter/increment')
            ->assertStatus(419)->assertSessionHas('counter', 2);
    }

    public function test_mutations_reject_an_incorrect_csrf_token_in_production(): void
    {
        $this->withSession(['counter' => 2, '_token' => 'test-csrf-token'])
            ->post('/counter/increment', ['_token' => 'incorrect-token'])
            ->assertStatus(419)->assertSessionHas('counter', 2);
    }

    public function test_mutations_accept_a_valid_csrf_token_and_redirect_to_https_in_production(): void
    {
        $this->withSession(['_token' => 'test-csrf-token'])
            ->withHeader('X-Forwarded-Proto', 'http')
            ->post('/counter/increment', ['_token' => 'test-csrf-token'])
            ->assertRedirect('https://localhost/counter')->assertSessionHas('counter', 1);
    }

    public function test_forms_generate_https_actions_behind_the_http_origin_in_production(): void
    {
        $this->withHeader('X-Forwarded-Proto', 'http')->get('/counter')
            ->assertOk()->assertSee('action="https://localhost/counter/increment"', false);
    }
}
