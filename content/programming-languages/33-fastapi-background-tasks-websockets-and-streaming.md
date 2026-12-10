---
title: "FastAPI Background Tasks, WebSockets, SSE and Streaming"
summary: "Do work after the response, push real-time data, and stream large results: BackgroundTasks vs Celery/ARQ, WebSockets with connection managers and Redis pub/sub, Server-Sent Events, streaming responses and file uploads, plus middleware and rate limiting."
level: Advanced
tags: [languages, python, fastapi, websockets, sse, streaming, background-tasks, celery, arq, redis]
---

## The big idea

Not everything fits "request in, JSON out". Real apps need **work after the response** (emails, reports), **live updates** (chat, notifications, progress bars) and **big or slow streams** (downloads, AI token streaming). FastAPI covers all three.

```mermaid
flowchart TB
    Q{"What do you need?"} -->|"small job after replying"| BT["BackgroundTasks"]
    Q -->|"durable, retried, scheduled, heavy job"| JQ["Task queue: Celery / ARQ / Dramatiq"]
    Q -->|"bi-directional real time"| WS["WebSockets"]
    Q -->|"server → client updates only"| SSE["Server-Sent Events"]
    Q -->|"large or incremental response"| ST["StreamingResponse"]
```

## BackgroundTasks: after the response

```python
from fastapi import BackgroundTasks

def send_welcome_email(to: str) -> None:        # a plain function (or async def)
    smtp_send(to, "Welcome!")

@app.post("/signup", status_code=201)
async def signup(body: SignupIn, tasks: BackgroundTasks, db: Db):
    user = await create_user(db, body)
    tasks.add_task(send_welcome_email, user.email)    # runs AFTER the 201 is sent
    return {"id": user.id}
```

The client gets its response immediately; the task runs in the same process afterwards.

> ⚠️ **Limits:** if the server restarts, the task is **lost**. There are no retries, no scheduling, and no visibility. Use it for quick, non-critical work such as logging or a best-effort email.

### When you need a real queue

| | `BackgroundTasks` | Task queue (ARQ, Celery, Dramatiq) |
| --- | --- | --- |
| Survives restarts | ❌ | ✅ (job stored in Redis/RabbitMQ) |
| Retries and backoff | ❌ | ✅ |
| Runs on other machines | ❌ | ✅ separate workers |
| Scheduling (cron) | ❌ | ✅ |
| Monitoring | ❌ | ✅ (Flower, dashboards) |
| Complexity | None | Extra infrastructure |

```python
# ARQ: an async-native queue built on Redis
from arq import create_pool
from arq.connections import RedisSettings

async def generate_report(ctx, report_id: int):          # worker function
    data = await build(report_id)
    await save(report_id, data)

class WorkerSettings:
    functions = [generate_report]
    redis_settings = RedisSettings()
    max_tries = 5

# in the API
@app.post("/reports", status_code=202)                    # 202 Accepted: "I'll do it"
async def create_report(body: ReportIn, request: Request):
    report = await repo.create(body)
    await request.app.state.arq.enqueue_job("generate_report", report.id)
    return {"id": report.id, "status": "queued", "status_url": f"/reports/{report.id}"}
```

Run workers with `arq app.worker.WorkerSettings`. The **202 + status URL** pattern lets clients poll (or subscribe) for completion. Enqueue **after** the DB commit, make jobs **idempotent**, and pass IDs, not objects.

## WebSockets

A WebSocket is a **persistent two-way connection**: either side can send at any time.

```python
from fastapi import WebSocket, WebSocketDisconnect, WebSocketException, status

@app.websocket("/ws/echo")
async def echo(ws: WebSocket):
    await ws.accept()
    try:
        while True:
            text = await ws.receive_text()          # or receive_json() / receive_bytes()
            await ws.send_text(f"you said: {text}")
    except WebSocketDisconnect:
        pass                                          # client left
```

### Authenticate before accepting

Browsers can't set an `Authorization` header on a WebSocket. Pass a **short-lived ticket** in the query string, or use a cookie.

```python
@app.websocket("/ws/rooms/{room_id}")
async def room_socket(ws: WebSocket, room_id: str, ticket: str, db: Db):
    user = await verify_ws_ticket(ticket)               # one-time, 30-second token from POST /ws-ticket
    if not user or not await can_join(db, user, room_id):
        raise WebSocketException(code=status.WS_1008_POLICY_VIOLATION)   # close before accept
    await manager.connect(room_id, ws, user)
    ...
```

Never put your long-lived JWT in a URL (it ends up in logs).

### A connection manager (one server)

```python
from collections import defaultdict

class ConnectionManager:
    def __init__(self):
        self.rooms: dict[str, set[WebSocket]] = defaultdict(set)

    async def connect(self, room: str, ws: WebSocket):
        await ws.accept()
        self.rooms[room].add(ws)

    def disconnect(self, room: str, ws: WebSocket):
        self.rooms[room].discard(ws)

    async def broadcast(self, room: str, message: dict):
        dead = []
        for ws in self.rooms[room]:
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)                          # failed send: drop the connection
        for ws in dead:
            self.rooms[room].discard(ws)

manager = ConnectionManager()

@app.websocket("/ws/chat/{room}")
async def chat(ws: WebSocket, room: str):
    await manager.connect(room, ws)
    try:
        while True:
            data = await ws.receive_json()
            await manager.broadcast(room, {"type": "message", "text": data["text"][:500]})
    except WebSocketDisconnect:
        manager.disconnect(room, ws)
```

### Scaling beyond one process: Redis pub/sub

With several Uvicorn workers or servers, a message arriving at server A must reach sockets held by server B. Put **Redis pub/sub** in the middle.

```mermaid
flowchart LR
    C1["👤 Client 1"] <--> S1["API server A"]
    C2["👤 Client 2"] <--> S2["API server B"]
    S1 -->|"PUBLISH room:7"| R[("Redis")]
    R -->|"SUBSCRIBE room:7"| S1
    R -->|"SUBSCRIBE room:7"| S2
```

```python
import redis.asyncio as redis

async def redis_listener(room: str, ws: WebSocket, r: redis.Redis):
    pubsub = r.pubsub()
    await pubsub.subscribe(f"room:{room}")
    async for msg in pubsub.listen():
        if msg["type"] == "message":
            await ws.send_text(msg["data"].decode())

@app.websocket("/ws/chat/{room}")
async def chat(ws: WebSocket, room: str):
    await ws.accept()
    listener = asyncio.create_task(redis_listener(room, ws, app.state.redis))
    try:
        while True:
            data = await ws.receive_text()
            await app.state.redis.publish(f"room:{room}", data)     # fan out to every server
    except WebSocketDisconnect:
        listener.cancel()
```

WebSocket production tips: send **heartbeats** (ping/pong) to detect dead connections, cap **message size and rate**, limit connections per user, and configure the proxy (Nginx needs `proxy_set_header Upgrade` and `Connection "upgrade"`).

## Server-Sent Events (SSE): simpler one-way push

If the client only needs **updates from the server** (notifications, progress, live scores, **LLM token streaming**), SSE is simpler than WebSockets: plain HTTP, auto-reconnect, works through most proxies.

```python
import asyncio, json
from fastapi.responses import StreamingResponse

async def progress_events(job_id: str):
    for pct in range(0, 101, 10):
        yield f"event: progress\ndata: {json.dumps({'job': job_id, 'percent': pct})}\n\n"   # blank line ends the event
        await asyncio.sleep(0.5)
    yield "event: done\ndata: {}\n\n"

@app.get("/jobs/{job_id}/events")
async def job_events(job_id: str):
    return StreamingResponse(progress_events(job_id), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})   # disable Nginx buffering
```

```javascript
const es = new EventSource("/jobs/42/events");
es.addEventListener("progress", (e) => console.log(JSON.parse(e.data).percent));
es.addEventListener("done", () => es.close());
```

| | WebSocket | SSE |
| --- | --- | --- |
| Direction | Both ways | Server → client |
| Protocol | Upgrade to `ws://` | Plain HTTP |
| Reconnect | You implement it | Built into `EventSource` |
| Binary data | ✅ | Text only |
| Best for | Chat, games, collaboration | Notifications, progress, AI streaming |

## Streaming responses

```python
from fastapi.responses import StreamingResponse

# Big CSV export without loading everything into memory
async def csv_rows(db: AsyncSession):
    yield "id,email,created_at\n"
    result = await db.stream(select(User).order_by(User.id))
    async for (user,) in result:
        yield f"{user.id},{user.email},{user.created_at:%Y-%m-%d}\n"

@app.get("/export/users.csv")
async def export_users(db: Db, admin: Annotated[User, Depends(require_roles("admin"))]):
    return StreamingResponse(csv_rows(db), media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="users.csv"'})
```

### Streaming LLM tokens to a browser

```python
async def token_stream(prompt: str):
    async for chunk in llm_client.stream(prompt):          # your model SDK
        yield f"data: {json.dumps({'token': chunk})}\n\n"
    yield "data: [DONE]\n\n"

@app.post("/chat")
async def chat(body: ChatIn, user: CurrentUser):
    return StreamingResponse(token_stream(body.message), media_type="text/event-stream")
```

## File uploads and downloads

```python
from fastapi import UploadFile, File
from fastapi.responses import FileResponse

MAX_BYTES = 5 * 1024 * 1024
ALLOWED = {"image/png", "image/jpeg", "application/pdf"}

@app.post("/files", status_code=201)
async def upload(file: UploadFile = File(...), user: CurrentUser = None):
    if file.content_type not in ALLOWED:
        raise HTTPException(415, "Unsupported file type")
    size = 0
    dest = f"/data/{uuid4().hex}"                           # never trust the client's file name
    async with aiofiles.open(dest, "wb") as out:
        while chunk := await file.read(1024 * 64):          # stream in chunks
            size += len(chunk)
            if size > MAX_BYTES:
                raise HTTPException(413, "File too large")
            await out.write(chunk)
    return {"id": dest.split("/")[-1], "bytes": size}

@app.get("/files/{file_id}")
async def download(file_id: str):
    return FileResponse(f"/data/{file_id}")
```

For big files, don't proxy bytes through your API: return a **pre-signed S3 URL** and let the client upload or download directly.

## Middleware

```python
import time, uuid, logging

@app.middleware("http")
async def request_context(request: Request, call_next):
    request_id = request.headers.get("x-request-id", uuid.uuid4().hex)
    start = time.perf_counter()
    response = await call_next(request)
    response.headers["x-request-id"] = request_id
    logging.info("%s %s %s %.1fms", request.method, request.url.path, response.status_code,
                 (time.perf_counter() - start) * 1000)
    return response
```

`@app.middleware("http")` is easy; for high-performance or streaming-sensitive middleware write a pure **ASGI middleware** instead. Add `GZipMiddleware(minimum_size=1000)` for compression.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `BackgroundTasks` for critical work | A durable queue (ARQ/Celery) |
| Blocking calls in a WebSocket loop | Async libraries or threadpool |
| Keeping connection state only in memory with several workers | Redis pub/sub or a managed realtime service |
| JWT in the WebSocket URL | Short-lived one-time ticket |
| No heartbeat or timeouts | Ping/pong, idle timeouts |
| Nginx buffering SSE | `X-Accel-Buffering: no`, `proxy_buffering off` |
| Reading whole uploads into memory | Chunked reads and size limits |
| Trusting upload content-type or file name | Validate content, generate your own names |

## Key takeaways

- **`BackgroundTasks`** for quick best-effort work; **ARQ/Celery** for durable, retried, scheduled jobs; return **202 + status URL**.
- **WebSockets** for two-way real time: authenticate first, manage connections, scale with **Redis pub/sub**.
- **SSE** is the simplest choice for one-way push and LLM token streaming.
- **StreamingResponse** keeps memory flat for large exports; use **pre-signed URLs** for big files.
- Add request-ID middleware, limits and heartbeats for production.
