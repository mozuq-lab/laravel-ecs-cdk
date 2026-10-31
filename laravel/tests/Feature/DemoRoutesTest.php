<?php

namespace Tests\Feature;

use App\Models\Todo;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class DemoRoutesTest extends TestCase
{
    use RefreshDatabase;

    public function test_health_check_reports_a_healthy_application(): void
    {
        $this->get('/up')->assertOk();
    }

    public function test_todo_can_be_created_toggled_and_deleted(): void
    {
        $this->post('/todos', ['title' => 'Upgrade Laravel'])
            ->assertRedirect(route('todos.index'));

        $todo = Todo::sole();
        $this->assertSame('Upgrade Laravel', $todo->title);
        $this->assertFalse($todo->completed);
        $this->get('/todos')->assertOk()->assertSee('Upgrade Laravel');

        $this->patch("/todos/{$todo->id}/toggle")->assertRedirect(route('todos.index'));
        $this->assertTrue($todo->fresh()->completed);

        $this->delete("/todos/{$todo->id}")->assertRedirect(route('todos.index'));
        $this->assertDatabaseCount('todos', 0);
    }

    public function test_todo_requires_a_title_with_at_most_255_characters(): void
    {
        $this->post('/todos', ['title' => ''])->assertSessionHasErrors('title');
        $this->post('/todos', ['title' => str_repeat('a', 256)])->assertSessionHasErrors('title');
        $this->assertDatabaseCount('todos', 0);
    }

    public function test_todo_rejects_array_titles_without_creating_a_row(): void
    {
        $this->postJson('/todos', ['title' => ['Malformed title']])
            ->assertUnprocessable()->assertJsonValidationErrors('title');

        $this->assertDatabaseCount('todos', 0);
    }

    public function test_todo_rejects_numeric_titles_without_creating_a_row(): void
    {
        $this->postJson('/todos', ['title' => 123])
            ->assertUnprocessable()->assertJsonValidationErrors('title');

        $this->assertDatabaseCount('todos', 0);
    }

    public function test_todo_accepts_a_title_of_exactly_255_characters(): void
    {
        $title = str_repeat('a', 255);

        $this->postJson('/todos', ['title' => $title])
            ->assertRedirect(route('todos.index'));

        $this->assertDatabaseCount('todos', 1);
        $this->assertDatabaseHas('todos', ['title' => $title]);
    }

    public function test_missing_todo_returns_not_found(): void
    {
        $this->patch('/todos/999/toggle')->assertNotFound();
        $this->delete('/todos/999')->assertNotFound();
    }

    public function test_status_api_reports_todo_counts(): void
    {
        Todo::create(['title' => 'Pending']);
        Todo::create(['title' => 'Done', 'completed' => true]);

        $this->getJson('/api/status')->assertOk()
            ->assertJsonPath('status', 'ok')
            ->assertJsonPath('stats.todos_count', 2)
            ->assertJsonPath('stats.completed_todos', 1);
    }

    public function test_counter_preserves_the_value_between_requests(): void
    {
        $this->withSession(['counter' => 2])
            ->post('/counter/increment')->assertRedirect(route('counter'))
            ->assertSessionHas('counter', 3);

        $this->get('/counter')->assertOk()->assertViewHas('count', 3);
        $this->post('/counter/decrement')->assertSessionHas('counter', 2);
    }

    public function test_counter_cannot_be_decremented_below_zero(): void
    {
        $this->post('/counter/decrement')->assertSessionHas('counter', 0);
    }

    public function test_counter_can_be_reset(): void
    {
        $this->withSession(['counter' => 5])->post('/counter/reset')
            ->assertRedirect(route('counter'))->assertSessionMissing('counter');

        $this->get('/counter')->assertViewHas('count', 0);
    }
}
