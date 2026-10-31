<?php

namespace Tests\Feature;

use Tests\TestCase;

class CacheStorageTest extends TestCase
{
    public function test_file_cache_restores_arrays_without_instantiating_cached_php_objects(): void
    {
        $directory = storage_path('framework/testing/cache-'.bin2hex(random_bytes(8)));
        $files = $this->app['files'];
        config(['cache.stores.file.path' => $directory]);

        try {
            $cache = $this->app['cache']->store('file');
            $cache->put('counter', ['value' => 3], 60);
            $cache->put('object', (object) ['value' => 3], 60);

            $this->assertSame(['value' => 3], $cache->get('counter'));
            $this->assertInstanceOf(\__PHP_Incomplete_Class::class, $cache->get('object'));
        } finally {
            $files->deleteDirectory($directory);
        }
    }
}
