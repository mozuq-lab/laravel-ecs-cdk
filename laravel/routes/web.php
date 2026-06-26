<?php

use App\Http\Controllers\Api\StatusController;
use App\Http\Controllers\CounterController;
use App\Http\Controllers\InfoController;
use App\Http\Controllers\TodoController;
use Illuminate\Support\Facades\Route;

// Home（route:cache 可能なよう view ルートを使用）
Route::view('/', 'welcome');

// Health Check は Laravel 標準の /up を使用（ALB/CloudFront のヘルスチェック対象）

// Server Info（Basic 認証で保護）
Route::get('/info', [InfoController::class, 'index'])->middleware('basic.auth');

// Todo List
Route::get('/todos', [TodoController::class, 'index'])->name('todos.index');
Route::post('/todos', [TodoController::class, 'store'])->name('todos.store');
Route::patch('/todos/{todo}/toggle', [TodoController::class, 'toggle'])->name('todos.toggle');
Route::delete('/todos/{todo}', [TodoController::class, 'destroy'])->name('todos.destroy');

// Counter
Route::get('/counter', [CounterController::class, 'index'])->name('counter');
Route::post('/counter/increment', [CounterController::class, 'increment'])->name('counter.increment');
Route::post('/counter/decrement', [CounterController::class, 'decrement'])->name('counter.decrement');
Route::post('/counter/reset', [CounterController::class, 'reset'])->name('counter.reset');

// API
Route::get('/api/status', [StatusController::class, 'index']);
