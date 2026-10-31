<?php

namespace Tests\Feature;

use ErrorException;
use Tests\TestCase;

class DatabaseConfigurationTest extends TestCase
{
    public function test_mysql_configuration_loads_without_deprecated_pdo_constants(): void
    {
        if (! extension_loaded('pdo_mysql')) {
            $this->markTestSkipped('The pdo_mysql extension is required for this regression test.');
        }

        set_error_handler(function (int $severity, string $message, string $file, int $line): never {
            throw new ErrorException($message, 0, $severity, $file, $line);
        }, E_DEPRECATED);

        try {
            $configuration = require base_path('config/database.php');
        } finally {
            restore_error_handler();
        }

        $this->assertSame('mysql', $configuration['connections']['mysql']['driver']);
        $this->assertSame('mariadb', $configuration['connections']['mariadb']['driver']);
    }
}
