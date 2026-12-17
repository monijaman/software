---
title: "Design Snake Game (Low-Level Design)"
summary: "Model a grid game cleanly: a deque plus a hash set for O(1) moves and collision checks, a fixed-step tick loop, buffered input that can never reverse the snake into itself, deterministic food for tests, and the classic move(direction) API."
level: Intermediate
tags: [low-level-design, oop, game-loop, deque, hash-set, typescript, interview]
---

## The problem in context

"Design Snake" shows up in two forms in interviews:

1. **The API version** (a well-known coding problem): implement `SnakeGame(width, height, food)` and `move(direction)` that returns the score, or `-1` when the game is over. The focus is the data structure.
2. **The low-level design version:** design the classes for a playable game: board, snake, food, input, game loop, scoring, game-over and win states, and how you would test it.

We will design our own small grid game where a snake moves one cell per tick, grows when it eats food, and dies when it hits a wall or itself. The point is clean responsibilities, correct edge cases and constant-time moves.

## What must be true

- Each move costs O(1) time regardless of snake length.
- Collision rules are exact: hitting a wall or the body ends the game; moving into the cell the tail is leaving in the same move is **allowed** (unless the snake grows on that move).
- The snake can never reverse into itself because of fast key presses.
- Food never spawns on the snake; when no free cell remains, the player wins.
- Game logic is pure and deterministic given a seed, so it can be unit-tested without a screen or timers.

## Practical response

1. **Encode cells as integers** `row * width + col` so they are cheap to hash and compare.
2. **Store the body in a deque** (head at the front, tail at the back): a move pushes a new head and pops the tail, both O(1).
3. **Mirror the body in a hash set** for O(1) "is this cell part of the snake?" checks.
4. **Order the move steps correctly:** compute the new head → check walls → decide if it eats food → remove the tail if not eating → check self-collision → push the head.
5. **Buffer input in a small queue**, validating each turn against the last *queued* direction, and apply one turn per tick.
6. **Run logic on a fixed time step**, separate from rendering.
7. **Inject randomness** (food spawner / RNG) so tests can control where food appears.

### Walk through a failure and recovery

The first version stored a single `direction` and changed it immediately on key press, rejecting only a direct opposite:

```ts
onKey(d) { if (d !== OPPOSITE[this.direction]) this.direction = d; }
```

The snake moves right. Within one 120 ms tick the player presses **Up** then **Left**. Up is accepted (not the opposite of Right), so `direction = Up`. Left is then checked against *Up*, not against the direction the snake actually last moved — accepted. On the next tick the snake moves Left, straight back into its own neck. Game over, and the player is sure they did nothing wrong.

**Fix:** keep the last *applied* direction separately, queue pending turns (max 2), validate each new turn against the last queued one (or the applied one if the queue is empty), and apply exactly one turn per tick. Now Up then Left becomes two moves on two ticks — a tight U-turn, which is what the player meant.

## How to prove it worked

- Replay the known example below and assert the exact sequence of returned scores.
- Test "chase your own tail": a snake filling a 2×2 loop can keep moving forever.
- Test that growing into the tail cell *is* a collision (the tail does not move on that tick).
- Test the input buffer: queue Up, Left while moving Right; after two ticks the head is one row up and one column left of where it started, and the game is still running.
- Fill a tiny board (2×2) and assert the status becomes `won` when no free cell remains.
- Property test: after any random sequence of moves, `set.size === deque.length` and the set holds exactly the deque's cells.

### Check your understanding

Why must the tail be removed **before** the self-collision check when the snake is not eating? Give a 4-cell example where checking in the opposite order wrongly ends the game.

---

## Concepts and implementation details

## Requirements

**Functional**

- Rectangular board `width × height`; snake starts with length 1 (API version) or 3 (game version).
- Directions: up, down, left, right. One cell per tick.
- Food appears on a free cell; eating it adds 1 to the score and length.
- Game ends on wall or self collision; win when the snake fills the board.
- Pause/resume, restart, configurable speed (speed can increase with score).

**Non-functional**

- O(1) per move; O(cells) memory at most.
- Rendering independent of logic (canvas, DOM, terminal or a server).
- Deterministic and testable.

## Class design

```mermaid
classDiagram
  class Game {
    -board: Board
    -snake: Snake
    -food: number
    -direction: Direction
    -inputQueue: Direction[]
    -status: GameStatus
    -score: number
    +queueTurn(d: Direction)
    +tick()
    +pause()
    +resume()
    +snapshot() GameSnapshot
  }
  class Board {
    +width: number
    +height: number
    +cells: number
    +inBounds(row, col) boolean
    +toCell(row, col) number
    +toRowCol(cell) [number, number]
  }
  class Snake {
    -body: IntDeque
    -occupied: Set~number~
    +head() number
    +length: number
    +occupies(cell) boolean
    +advance(next, grow) boolean
  }
  class IntDeque {
    +pushFront(v)
    +popBack() number
    +peekFront() number
    +length: number
  }
  class FoodSpawner {
    <<interface>>
    +spawn(board, snake) number
  }
  class RandomFoodSpawner
  class FixedFoodSpawner
  Game *-- Board
  Game *-- Snake
  Game --> FoodSpawner
  Snake *-- IntDeque
  FoodSpawner <|.. RandomFoodSpawner
  FoodSpawner <|.. FixedFoodSpawner
```

Responsibilities: `Board` knows geometry; `Snake` knows its cells and nothing about walls or food; `FoodSpawner` decides where food goes; `Game` applies the rules and owns state transitions. Rendering reads `snapshot()` and never mutates the game.

## Core data structure: a ring-buffer deque

JavaScript arrays have O(n) `shift`/`unshift`, so use a fixed-capacity ring buffer. The snake can never be longer than the number of cells, so capacity is known up front.

```ts
export class IntDeque {
  private readonly buf: Int32Array;
  private start = 0;   // index of the front element
  private size = 0;

  constructor(private readonly capacity: number) {
    this.buf = new Int32Array(capacity);
  }
  get length() { return this.size; }

  pushFront(value: number) {
    if (this.size === this.capacity) throw new Error("deque full");
    this.start = (this.start - 1 + this.capacity) % this.capacity;
    this.buf[this.start] = value;
    this.size++;
  }
  popBack(): number {
    if (this.size === 0) throw new Error("deque empty");
    const idx = (this.start + this.size - 1) % this.capacity;
    this.size--;
    return this.buf[idx];
  }
  peekFront(): number {
    if (this.size === 0) throw new Error("deque empty");
    return this.buf[this.start];
  }
  *values(): IterableIterator<number> {          // head to tail, for rendering
    for (let i = 0; i < this.size; i++) yield this.buf[(this.start + i) % this.capacity];
  }
}
```

## The API version: `move(direction)`

```ts
type Direction = "U" | "D" | "L" | "R";
const DELTA: Record<Direction, readonly [number, number]> = {
  U: [-1, 0], D: [1, 0], L: [0, -1], R: [0, 1],
};

export class SnakeGame {
  private readonly body: IntDeque;
  private readonly occupied = new Set<number>();
  private foodIndex = 0;
  private score = 0;
  private over = false;

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly food: number[][],   // [row, col] in the order it appears
  ) {
    this.body = new IntDeque(width * height);
    this.body.pushFront(0);              // start at (0, 0)
    this.occupied.add(0);
  }

  move(direction: string): number {
    if (this.over) return -1;
    const delta = DELTA[direction as Direction];
    if (!delta) throw new Error(`Unknown direction ${direction}`);

    const head = this.body.peekFront();
    const row = Math.floor(head / this.width) + delta[0];
    const col = (head % this.width) + delta[1];

    // 1. Walls
    if (row < 0 || row >= this.height || col < 0 || col >= this.width) {
      this.over = true;
      return -1;
    }
    const next = row * this.width + col;

    // 2. Food decides whether the tail moves
    const f = this.food[this.foodIndex];
    const eating = f !== undefined && f[0] === row && f[1] === col;

    // 3. Tail leaves first (so the head may enter the tail's old cell)
    if (!eating) this.occupied.delete(this.body.popBack());

    // 4. Self collision
    if (this.occupied.has(next)) {
      this.over = true;
      return -1;
    }

    // 5. Advance
    this.body.pushFront(next);
    this.occupied.add(next);
    if (eating) {
      this.foodIndex++;
      this.score++;
    }
    return this.score;
  }
}
```

Trace with `width = 3`, `height = 2`, `food = [[1,2],[0,1]]`:

| Move | Head | Eats? | Body (head first) | Returns |
| --- | --- | --- | --- | --- |
| R | (0,1) | no | (0,1) | 0 |
| D | (1,1) | no | (1,1) | 0 |
| R | (1,2) | yes | (1,2) (1,1) | 1 |
| U | (0,2) | no | (0,2) (1,2) | 1 |
| L | (0,1) | yes | (0,1) (0,2) (1,2) | 2 |
| U | (-1,1) | wall | — | -1 |

**Complexity:** every `move` is O(1) — a constant number of deque and set operations. Memory is O(snake length + food count), bounded by O(width × height + food).

## The game version

### Board and snake

```ts
export class Board {
  constructor(public readonly width: number, public readonly height: number) {}
  get cells() { return this.width * this.height; }
  inBounds(row: number, col: number) {
    return row >= 0 && row < this.height && col >= 0 && col < this.width;
  }
  toCell(row: number, col: number) { return row * this.width + col; }
  toRowCol(cell: number): [number, number] { return [Math.floor(cell / this.width), cell % this.width]; }
}

export class Snake {
  private readonly body: IntDeque;
  private readonly occupied = new Set<number>();

  constructor(capacity: number, initialTailToHead: number[]) {
    this.body = new IntDeque(capacity);
    for (const cell of initialTailToHead) {   // push tail first so the head ends at the front
      this.body.pushFront(cell);
      this.occupied.add(cell);
    }
  }
  get length() { return this.body.length; }
  head() { return this.body.peekFront(); }
  occupies(cell: number) { return this.occupied.has(cell); }
  cells() { return this.body.values(); }

  /** Returns false on self-collision. The game is over then, so partial state does not matter. */
  advance(next: number, grow: boolean): boolean {
    if (!grow) this.occupied.delete(this.body.popBack());
    if (this.occupied.has(next)) return false;
    this.body.pushFront(next);
    this.occupied.add(next);
    return true;
  }
}
```

### Food spawning

```ts
export interface FoodSpawner {
  /** Returns a free cell, or null when the board is full. */
  spawn(board: Board, snake: Snake): number | null;
}

export class RandomFoodSpawner implements FoodSpawner {
  constructor(private readonly rng: () => number = Math.random) {}
  spawn(board: Board, snake: Snake): number | null {
    const free = board.cells - snake.length;
    if (free <= 0) return null;
    let k = Math.floor(this.rng() * free);     // pick the k-th free cell: uniform, no retries
    for (let cell = 0; cell < board.cells; cell++) {
      if (snake.occupies(cell)) continue;
      if (k-- === 0) return cell;
    }
    return null;
  }
}

/** For tests: food appears at these cells in order (skipping occupied ones). */
export class FixedFoodSpawner implements FoodSpawner {
  private i = 0;
  constructor(private readonly cells: number[]) {}
  spawn(_board: Board, snake: Snake): number | null {
    while (this.i < this.cells.length) {
      const c = this.cells[this.i++];
      if (!snake.occupies(c)) return c;
    }
    return null;
  }
}
```

The random spawner is O(cells) per spawn, which only happens when food is eaten. Rejection sampling (pick random cells until one is free) is faster early but degrades badly when the board is nearly full; the scan has predictable cost.

### Game rules, input buffer and states

```ts
export type Dir = "up" | "down" | "left" | "right";
export type GameStatus = "ready" | "running" | "paused" | "won" | "lost";

const STEP: Record<Dir, readonly [number, number]> = {
  up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1],
};
const OPPOSITE: Record<Dir, Dir> = { up: "down", down: "up", left: "right", right: "left" };
const MAX_BUFFERED_TURNS = 2;

export class Game {
  private snake: Snake;
  private food: number | null;
  private direction: Dir = "right";       // last direction actually applied
  private readonly inputQueue: Dir[] = [];
  status: GameStatus = "ready";
  score = 0;

  constructor(private readonly board: Board, private readonly spawner: FoodSpawner) {
    const row = Math.floor(board.height / 2);
    const col = Math.max(2, Math.floor(board.width / 2));
    this.snake = new Snake(board.cells, [
      board.toCell(row, col - 2), board.toCell(row, col - 1), board.toCell(row, col),
    ]);
    this.food = spawner.spawn(board, this.snake);
  }

  start() { if (this.status === "ready") this.status = "running"; }
  pause() { if (this.status === "running") this.status = "paused"; }
  resume() { if (this.status === "paused") this.status = "running"; }

  queueTurn(d: Dir) {
    if (this.status !== "running") return;
    const last = this.inputQueue.at(-1) ?? this.direction;
    if (d === last || d === OPPOSITE[last]) return;          // no-op or 180° reversal
    if (this.inputQueue.length >= MAX_BUFFERED_TURNS) return; // ignore key mashing
    this.inputQueue.push(d);
  }

  tick() {
    if (this.status !== "running") return;
    const turn = this.inputQueue.shift();
    if (turn) this.direction = turn;

    const [row, col] = this.board.toRowCol(this.snake.head());
    const [dr, dc] = STEP[this.direction];
    const nr = row + dr, nc = col + dc;
    if (!this.board.inBounds(nr, nc)) { this.status = "lost"; return; }

    const next = this.board.toCell(nr, nc);
    const eating = next === this.food;
    if (!this.snake.advance(next, eating)) { this.status = "lost"; return; }

    if (eating) {
      this.score++;
      this.food = this.spawner.spawn(this.board, this.snake);
      if (this.food === null) this.status = "won";
    }
  }

  snapshot() {
    return {
      status: this.status,
      score: this.score,
      food: this.food,
      snake: [...this.snake.cells()],   // head first
      width: this.board.width,
      height: this.board.height,
    };
  }
}
```

Status transitions are small enough for a `switch`-free guard in each method: `ready → running ⇄ paused`, `running → won | lost`. Restart creates a new `Game`, which is simpler and safer than resetting every field.

### The tick loop (browser)

Logic runs at a fixed step; rendering runs at the display rate. The accumulator keeps game speed identical on 60 Hz and 144 Hz screens, and the clamp stops a "spiral of death" after the tab was in the background.

```ts
const game = new Game(new Board(20, 15), new RandomFoodSpawner());
const STEP_MS = 120;
let acc = 0;
let last = performance.now();

const keys: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
addEventListener("keydown", (e) => {
  const d = keys[e.key];
  if (d) { e.preventDefault(); game.start(); game.queueTurn(d); }
  if (e.key === " ") game.status === "paused" ? game.resume() : game.pause();
});

function frame(now: number) {
  acc += Math.min(now - last, 250);
  last = now;
  while (acc >= STEP_MS) { game.tick(); acc -= STEP_MS; }
  render(game.snapshot());               // draw only; never mutate state here
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

To speed up as the score grows, compute `STEP_MS` from the score each tick (e.g. `max(60, 120 - score * 2)`).

## Testing with deterministic food

```ts
import { describe, expect, it } from "vitest";

describe("SnakeGame API", () => {
  it("matches the worked example", () => {
    const g = new SnakeGame(3, 2, [[1, 2], [0, 1]]);
    expect(["R", "D", "R", "U", "L", "U"].map((d) => g.move(d))).toEqual([0, 0, 1, 1, 2, -1]);
  });

  it("may move into the cell the tail is leaving", () => {
    // 2x2 board; eat 3 foods to reach length 4, then circle forever.
    const g = new SnakeGame(2, 2, [[0, 1], [1, 1], [1, 0]]);
    expect(["R", "D", "L"].map((d) => g.move(d))).toEqual([1, 2, 3]);
    // Board is full; moving U enters the tail's cell, which is vacated this move.
    expect(g.move("U")).toBe(3);
    expect(g.move("R")).toBe(3);
  });
});

describe("Game", () => {
  it("never reverses on two quick turns", () => {
    const board = new Board(10, 10);
    const g = new Game(board, new FixedFoodSpawner([board.toCell(0, 0)]));
    g.start();
    const [r, c] = board.toRowCol(g.snapshot().snake[0]);
    g.queueTurn("up");
    g.queueTurn("left");
    g.tick(); g.tick();
    expect(g.status).toBe("running");
    expect(board.toRowCol(g.snapshot().snake[0])).toEqual([r - 1, c - 1]);
  });

  it("rejects a direct reversal", () => {
    const g = new Game(new Board(10, 10), new FixedFoodSpawner([0]));
    g.start();
    g.queueTurn("left");     // moving right: ignored
    g.tick();
    expect(g.status).toBe("running");
  });
});
```

For the random spawner, inject a seeded RNG (for example a small `mulberry32(seed)` function) so a failing run can be replayed exactly.

## Edge cases

| Situation | Correct behavior |
| --- | --- |
| Head moves into the tail cell while not eating | Allowed — the tail leaves on the same move |
| Head moves into the tail cell while eating | Collision — the tail stays |
| Two turns pressed in one tick | Both queued and applied on consecutive ticks |
| Opposite direction pressed | Ignored (relative to the last queued direction) |
| Board completely filled | `won`; spawner returns `null` |
| Food list exhausted (API version) | Snake keeps moving without growing |
| Tab hidden for 10 s | Accumulator clamped; game does not jump 80 ticks at once (or auto-pause on `visibilitychange`) |
| `move` after game over | Returns `-1` every time |

## Trade-offs

| Choice | Benefit | Cost |
| --- | --- | --- |
| Deque + hash set | O(1) move and collision | Two structures to keep in sync |
| 2D boolean grid instead of a set | Also O(1), cache-friendly | O(cells) memory even for a short snake |
| Integer cell ids | Fast hashing, compact | Conversions to row/col for rendering |
| Fixed time step | Same speed on every device, deterministic | Slightly more loop code |
| New `Game` on restart | No stale-state bugs | Allocation (negligible) |
| Scan-based food spawn | Predictable, uniform | O(cells) per food |

## Extensions

**Wrap-around walls:** replace the bounds check with `nr = (nr + height) % height` and `nc = (nc + width) % width`.

**Obstacles:** keep a `blocked` set in `Board`; treat it like the body in collision checks and exclude it in the spawner.

**Multiplayer (server-authoritative):** the server owns the only real `Game`, ticks at a fixed rate (e.g. 10 Hz) and broadcasts state or deltas over WebSockets. Clients send `{ seq, direction }` inputs; the server applies at most one per player per tick using the same buffer rules. All heads move simultaneously, then collisions are resolved: head-to-head means both lose, and a head entering any snake's body is checked against the positions after every tail has moved. Clients render with interpolation and show their own turn immediately (client prediction), correcting from the server's state.

**Leaderboard and anti-cheat:** a client could just send "score = 9999". Because the game is deterministic, have the client submit `seed + input log (tick numbers and turns)` and replay it on the server; only the replayed score is stored. Store scores in a sorted set (`ZADD leaderboard GT score userId`) for O(log n) rank queries, and a database for history.

## Common interview follow-ups

**Why not just use an array for the body?** `unshift`/`shift` on an array is O(n), so long snakes slow every move. A linked list would work too, but a ring buffer is faster and allocation-free.

**Do you need the hash set if you have a grid?** No — a `Uint8Array(width * height)` with occupancy flags gives the same O(1) checks. Choose the set when the board is huge and the snake is small.

**How would you support undo or replays?** Record inputs per tick; with a seeded RNG the whole game can be re-simulated. Snapshots every N ticks make seeking fast.

**What would you change for a very large board (10⁶ × 10⁶)?** Avoid O(cells) structures: keep only the set and deque, and spawn food by rejection sampling (almost always free on a sparse board).
