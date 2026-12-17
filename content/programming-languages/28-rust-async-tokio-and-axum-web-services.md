---
title: "Rust Async with Tokio and Web Services with Axum"
summary: "Understand futures and the Tokio runtime, spawn tasks, use select, timeouts, channels and async-aware locks, then build a real Axum + SQLx + serde REST API with shared state, extractors, errors, middleware and graceful shutdown."
level: Advanced
tags: [languages, rust, async, tokio, axum, sqlx, serde, rest-api]
---

## The big idea

An async function in Rust returns a **future**: a value that describes work that will finish later. Futures are **lazy** (nothing runs until polled), and they compile into **state machines** with no hidden allocation. An **executor** (the **Tokio** runtime) runs thousands of them on a handful of threads.

```mermaid
flowchart LR
    F["async fn → Future<br/>(state machine, does nothing yet)"] -->|".await or spawn"| T["Tokio executor<br/>work-stealing thread pool"]
    T -->|"task waits on I/O"| P["parked: thread runs other tasks"]
    P -->|"I/O ready: waker fires"| T
```

> Rust has **no built-in runtime**: you choose one. **Tokio** is the de-facto standard for servers.

## Tokio basics

```toml
[dependencies]
tokio = { version = "1", features = ["full"] }
```

```rust
use std::time::Duration;
use tokio::time::sleep;

async fn fetch(name: &str, ms: u64) -> String {
    sleep(Duration::from_millis(ms)).await;            // yields to the runtime instead of blocking a thread
    format!("{name} done")
}

#[tokio::main]
async fn main() {
    // sequential: 300 ms
    let a = fetch("a", 100).await;
    let b = fetch("b", 200).await;

    // concurrent: ~200 ms (slowest wins)
    let (a, b) = tokio::join!(fetch("a", 100), fetch("b", 200));
    println!("{a}, {b}");
}
```

`.await` is where a task can pause. **Calling an async fn without `.await` does nothing.**

### Tasks: `tokio::spawn`

```rust
let handle = tokio::spawn(async move {              // runs independently; must be 'static + Send
    heavy_io().await
});
let result = handle.await.unwrap();                  // JoinHandle: Err if the task panicked

// Many tasks, collect results
let mut set = tokio::task::JoinSet::new();
for url in urls { set.spawn(download(url)); }
while let Some(res) = set.join_next().await { println!("{:?}", res); }
```

### Timeouts, select and cancellation

```rust
use tokio::time::{timeout, Duration};

match timeout(Duration::from_secs(2), call_api()).await {
    Ok(Ok(data)) => data,
    Ok(Err(e)) => return Err(e.into()),               // the call failed
    Err(_) => return Err(anyhow::anyhow!("timed out")),// the deadline passed
};

tokio::select! {                                      // first branch to finish wins; others are DROPPED (cancelled)
    res = work() => println!("finished {res:?}"),
    _ = tokio::signal::ctrl_c() => println!("shutting down"),
}
```

**Cancellation in Rust = dropping the future.** Any state held across an `.await` is dropped, so make cleanup safe (RAII/`Drop`) and operations idempotent.

### Channels and shared state in async code

```rust
use tokio::sync::{mpsc, oneshot, Mutex, RwLock, Semaphore, broadcast, watch};

let (tx, mut rx) = mpsc::channel::<Job>(100);        // bounded: gives backpressure
tokio::spawn(async move { while let Some(job) = rx.recv().await { process(job).await; } });
tx.send(job).await?;                                  // waits if the queue is full

let (reply_tx, reply_rx) = oneshot::channel();        // single request → single reply
let sem = Arc::new(Semaphore::new(10));               // limit concurrency to 10
let _permit = sem.acquire().await?;
```

| Primitive | Use |
| --- | --- |
| `mpsc` | Many producers → one consumer work queue |
| `oneshot` | Reply to a single request |
| `broadcast` | Fan-out events to many subscribers |
| `watch` | Latest-value config / shutdown flag |
| `Semaphore` | Limit concurrent operations |
| `tokio::sync::Mutex` | Lock that can be held across `.await` |

> ⚠️ **Never block the runtime.** `std::thread::sleep`, heavy CPU loops and blocking file/DB drivers stall other tasks. Use `tokio::time::sleep`, `tokio::task::spawn_blocking(|| cpu_work())`, or async libraries.

## Building a REST API with Axum

**Axum** (from the Tokio team) is built on Tower and Hyper. Handlers are plain async functions; **extractors** pull data out of the request via their argument types.

```toml
[dependencies]
axum = "0.8"
tokio = { version = "1", features = ["full"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sqlx = { version = "0.8", features = ["runtime-tokio", "postgres", "macros", "uuid", "chrono"] }
thiserror = "2"
tower-http = { version = "0.6", features = ["trace", "cors", "timeout"] }
tracing = "0.1"
tracing-subscriber = "0.3"
```

### Project layout

```text
src/
├── main.rs        # wiring, server start
├── routes.rs      # Router
├── handlers.rs    # request handlers
├── models.rs      # DTOs and DB rows
├── error.rs       # AppError → HTTP response
└── state.rs       # shared AppState
migrations/        # sqlx migrations
```

### State, models and errors

```rust
// state.rs
use sqlx::PgPool;
#[derive(Clone)]                       // cloned per request: PgPool is already an Arc inside
pub struct AppState { pub db: PgPool }

// models.rs
use serde::{Deserialize, Serialize};

#[derive(Serialize, sqlx::FromRow)]
pub struct Task { pub id: i64, pub title: String, pub done: bool }

#[derive(Deserialize)]
pub struct NewTask { pub title: String }

#[derive(Deserialize)]
pub struct ListParams { pub done: Option<bool>, #[serde(default = "default_limit")] pub limit: i64 }
fn default_limit() -> i64 { 20 }

// error.rs
use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("task {0} not found")] NotFound(i64),
    #[error("invalid input: {0}")] BadRequest(String),
    #[error(transparent)] Db(#[from] sqlx::Error),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, msg) = match &self {
            AppError::NotFound(_) => (StatusCode::NOT_FOUND, self.to_string()),
            AppError::BadRequest(_) => (StatusCode::BAD_REQUEST, self.to_string()),
            AppError::Db(e) => { tracing::error!(error = ?e, "db error"); (StatusCode::INTERNAL_SERVER_ERROR, "internal error".into()) }
        };
        (status, Json(serde_json::json!({ "error": msg }))).into_response()   // never leak DB details
    }
}
```

### Handlers with extractors

```rust
// handlers.rs
use axum::{extract::{Path, Query, State}, http::StatusCode, Json};
use crate::{error::AppError, models::*, state::AppState};

pub async fn list(State(s): State<AppState>, Query(p): Query<ListParams>) -> Result<Json<Vec<Task>>, AppError> {
    let tasks = sqlx::query_as::<_, Task>(
        "SELECT id, title, done FROM tasks WHERE ($1::bool IS NULL OR done = $1) ORDER BY id LIMIT $2",
    )
    .bind(p.done)
    .bind(p.limit.clamp(1, 100))
    .fetch_all(&s.db)
    .await?;                                              // sqlx::Error → AppError via #[from]
    Ok(Json(tasks))
}

pub async fn get(State(s): State<AppState>, Path(id): Path<i64>) -> Result<Json<Task>, AppError> {
    sqlx::query_as::<_, Task>("SELECT id, title, done FROM tasks WHERE id = $1")
        .bind(id)
        .fetch_optional(&s.db)
        .await?
        .map(Json)
        .ok_or(AppError::NotFound(id))
}

pub async fn create(State(s): State<AppState>, Json(body): Json<NewTask>) -> Result<(StatusCode, Json<Task>), AppError> {
    let title = body.title.trim();
    if title.is_empty() || title.len() > 200 {
        return Err(AppError::BadRequest("title must be 1-200 characters".into()));
    }
    let task = sqlx::query_as::<_, Task>("INSERT INTO tasks (title) VALUES ($1) RETURNING id, title, done")
        .bind(title)
        .fetch_one(&s.db)
        .await?;
    Ok((StatusCode::CREATED, Json(task)))
}

pub async fn delete(State(s): State<AppState>, Path(id): Path<i64>) -> Result<StatusCode, AppError> {
    let res = sqlx::query("DELETE FROM tasks WHERE id = $1").bind(id).execute(&s.db).await?;
    if res.rows_affected() == 0 { return Err(AppError::NotFound(id)); }
    Ok(StatusCode::NO_CONTENT)
}
```

> The **body extractor (`Json`) must be the last argument**, because it consumes the request body.

### Router, middleware and graceful shutdown

```rust
// main.rs
use axum::{routing::{get}, Router};
use std::time::Duration;
use tower_http::{timeout::TimeoutLayer, trace::TraceLayer, cors::CorsLayer};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();

    let db = sqlx::postgres::PgPoolOptions::new()
        .max_connections(10)
        .connect(&std::env::var("DATABASE_URL")?).await?;
    sqlx::migrate!().run(&db).await?;                      // apply ./migrations at startup

    let app = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/tasks", get(handlers::list).post(handlers::create))
        .route("/tasks/{id}", get(handlers::get).delete(handlers::delete))
        .with_state(state::AppState { db })
        .layer(TraceLayer::new_for_http())                  // request logging
        .layer(TimeoutLayer::new(Duration::from_secs(10)))
        .layer(CorsLayer::permissive());                    // tighten in production

    let listener = tokio::net::TcpListener::bind("0.0.0.0:3000").await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(async { tokio::signal::ctrl_c().await.ok(); })   // finish in-flight requests
        .await?;
    Ok(())
}
```

```bash
curl -X POST localhost:3000/tasks -H 'content-type: application/json' -d '{"title":"Write Rust"}'
curl 'localhost:3000/tasks?done=false&limit=5'
```

### Custom middleware and auth extractor

```rust
use axum::{extract::{FromRequestParts, Request}, http::{header, request::Parts}, middleware::Next, response::Response};

pub struct AuthUser { pub id: i64 }

impl<S: Send + Sync> FromRequestParts<S> for AuthUser {         // any handler that lists AuthUser requires a valid token
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, _s: &S) -> Result<Self, Self::Rejection> {
        let token = parts.headers.get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(AppError::BadRequest("missing bearer token".into()))?;
        verify_jwt(token).map(|id| AuthUser { id }).map_err(|_| AppError::BadRequest("invalid token".into()))
    }
}

async fn log_requests(req: Request, next: Next) -> Response {   // route_layer(middleware::from_fn(log_requests))
    let path = req.uri().path().to_owned();
    let res = next.run(req).await;
    tracing::info!(%path, status = %res.status());
    res
}
```

### Testing a handler without a network

```rust
#[tokio::test]
async fn health_is_ok() {
    use tower::ServiceExt;                          // oneshot
    use axum::{body::Body, http::Request};
    let app = Router::new().route("/health", get(|| async { "ok" }));
    let res = app.oneshot(Request::builder().uri("/health").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(res.status(), 200);
}
// DB tests: #[sqlx::test] gives each test its own throwaway database with migrations applied.
```

## Choosing a Rust web framework

| Framework | Style | Notes |
| --- | --- | --- |
| **Axum** | Tower-based, extractors, macro-light | Most popular; Tokio-team backed |
| **Actix Web** | Actor heritage, very fast | Mature, slightly more macro-heavy |
| **Rocket** | Batteries-included, macros | Ergonomic |
| **Poem / Salvo** | Lightweight alternatives | Smaller communities |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Blocking calls in async handlers | `spawn_blocking` or async libraries |
| Holding `std::sync::Mutex` across `.await` | `tokio::sync::Mutex` or restructure |
| Unbounded channels or `spawn` per request without limits | Bounded `mpsc`, `Semaphore` |
| Returning raw DB errors to clients | Map to `AppError`, log details server-side |
| `Json` extractor not last | Body extractors go last |
| Forgetting `.await` | The compiler warns about unused futures: don't ignore it |
| No timeouts on outbound calls | `timeout()` or reqwest timeouts |

## Key takeaways

- **Futures are lazy state machines**; **Tokio** runs them; `.await` is the pause point.
- Use `join!`, `spawn`/`JoinSet`, `select!` and `timeout`; cancellation means **dropping** the future.
- Pick the right async primitive: `mpsc`, `oneshot`, `broadcast`, `watch`, `Semaphore`.
- **Axum**: handlers with extractors, shared `State`, `IntoResponse` errors, Tower layers, graceful shutdown.
- **Never block the executor**; offload CPU and blocking work.
