<?php

namespace Tests\Feature;

use Tests\TestCase;

class SessionStorageTest extends TestCase
{
    public function test_file_sessions_store_json_and_restore_the_counter(): void
    {
        $directory = storage_path('framework/testing/sessions-'.bin2hex(random_bytes(8)));
        $files = $this->app['files'];
        $files->makeDirectory($directory, 0755, true);
        config(['session.files' => $directory]);

        try {
            $session = $this->app['session']->driver('file');
            $session->start();
            $session->put('counter', 3);
            $session->save();

            $stored = json_decode($files->get($directory.'/'.$session->getId()), true, flags: JSON_THROW_ON_ERROR);
            $this->assertSame(3, $stored['counter']);

            $this->app['session']->forgetDrivers();
            $restored = $this->app['session']->driver('file');
            $restored->setId($session->getId());
            $restored->start();
            $this->assertSame(3, $restored->get('counter'));
        } finally {
            $files->deleteDirectory($directory);
        }
    }
}
