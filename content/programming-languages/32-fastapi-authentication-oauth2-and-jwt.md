---
title: "FastAPI Authentication: Passwords, OAuth2 and JWT"
summary: "Secure a FastAPI app end to end: password hashing with Argon2, the OAuth2 password flow and JWT access tokens, refresh token rotation, role and scope based authorization, ownership checks, API keys, CORS, rate limiting and security headers."
level: Advanced
tags: [languages, python, fastapi, authentication, oauth2, jwt, security, argon2, rbac]
---

## The big idea

Security has two separate questions:

| Question | Name | Example |
| --- | --- | --- |
| **Who are you?** | **Authentication (authn)** | Valid password or token → this is user 42 |
| **What may you do?** | **Authorization (authz)** | User 42 can read order 7 but not order 8 |

```mermaid
sequenceDiagram
    participant C as Client
    participant A as FastAPI
    participant DB as Database
    C->>A: POST /auth/login (email, password)
    A->>DB: Find user, verify password hash
    A-->>C: access token (15 min) + refresh token (7 days)
    C->>A: GET /orders  Authorization: Bearer <access>
    A->>A: Verify signature, expiry, claims
    A->>DB: Load user, check permissions + ownership
    A-->>C: 200 only this user's orders
    C->>A: POST /auth/refresh (refresh token)
    A-->>C: new access token (+ rotated refresh token)
```

```bash
pip install "pwdlib[argon2]" pyjwt python-multipart
```

## 1. Store passwords safely

Never store passwords or fast hashes (MD5, SHA-256). Use a slow, salted, memory-hard algorithm: **Argon2id** (or bcrypt).

```python
# app/security.py
from pwdlib import PasswordHash

password_hash = PasswordHash.recommended()          # Argon2id with safe defaults

def hash_password(plain: str) -> str:
    return password_hash.hash(plain)

def verify_password(plain: str, hashed: str) -> bool:
    return password_hash.verify(plain, hashed)

# Constant-time-ish login: always run a hash check even if the user doesn't exist
DUMMY_HASH = hash_password("not-a-real-password")
```

```python
async def authenticate(db, email: str, password: str) -> User | None:
    user = await db.scalar(select(User).where(User.email == email.lower()))
    if not user:
        verify_password(password, DUMMY_HASH)       # equalise timing: don't reveal whether the email exists
        return None
    return user if verify_password(password, user.password_hash) and user.is_active else None
```

Use the **same** error message for "unknown email" and "wrong password".

## 2. Issue and verify JWTs

A **JWT** is a signed token: `header.payload.signature`. Anyone can **read** the payload (it's only base64), but nobody can **change** it without the secret. Never put secrets in it.

```python
import jwt                                          # PyJWT
from datetime import datetime, timedelta, timezone
from uuid import uuid4

SECRET = settings.jwt_secret                        # long random string from env, rotated periodically
ALGO = "HS256"                                      # or RS256/EdDSA when other services must verify tokens

def create_access_token(user_id: int, role: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),                        # subject
        "role": role,
        "iat": now,
        "exp": now + timedelta(minutes=15),         # SHORT lifetime
        "jti": uuid4().hex,                         # unique ID (for revocation lists)
        "type": "access",
    }
    return jwt.encode(payload, SECRET, algorithm=ALGO)

def decode_token(token: str) -> dict:
    return jwt.decode(token, SECRET, algorithms=[ALGO], options={"require": ["exp", "sub"]})
    # ^ always pass the allowed algorithms explicitly; this blocks "alg: none" attacks
```

| Claim | Meaning |
| --- | --- |
| `sub` | Who the token is about |
| `exp` | Expiry, enforced by the library |
| `iat` | Issued at |
| `jti` | Unique token ID |
| `aud` / `iss` | Intended audience and issuer (important with multiple services) |

## 3. The login endpoint and OAuth2 scheme

FastAPI includes helpers that make Swagger UI's **Authorize** button work.

```python
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm

router = APIRouter(prefix="/auth", tags=["auth"])
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login")

@router.post("/login")
async def login(form: Annotated[OAuth2PasswordRequestForm, Depends()], db: Db):
    user = await authenticate(db, form.username, form.password)      # the form field is called "username"
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect email or password",
                            headers={"WWW-Authenticate": "Bearer"})
    return {
        "access_token": create_access_token(user.id, user.role),
        "refresh_token": await issue_refresh_token(db, user.id),
        "token_type": "bearer",
    }
```

### The current-user dependency

```python
async def get_current_user(token: Annotated[str, Depends(oauth2_scheme)], db: Db) -> User:
    unauthorized = HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token",
                                 headers={"WWW-Authenticate": "Bearer"})
    try:
        payload = decode_token(token)
        if payload.get("type") != "access":
            raise unauthorized
    except jwt.PyJWTError:
        raise unauthorized
    user = await db.get(User, int(payload["sub"]))
    if not user or not user.is_active:
        raise unauthorized
    return user

CurrentUser = Annotated[User, Depends(get_current_user)]

@app.get("/me", response_model=UserOut)
async def me(user: CurrentUser):
    return user
```

## 4. Refresh tokens: short access, long refresh

Short access tokens limit damage if stolen; refresh tokens let users stay signed in.

```python
# Store only a HASH of the refresh token in the DB, so a database leak doesn't expose sessions
class RefreshToken(Base):
    __tablename__ = "refresh_tokens"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    family_id: Mapped[str] = mapped_column(String(32), index=True)   # one login session
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]

@router.post("/refresh")
async def refresh(body: RefreshIn, db: Db):
    row = await find_by_hash(db, sha256(body.refresh_token))
    if not row or row.expires_at < utcnow():
        raise HTTPException(401, "Invalid refresh token")
    if row.revoked_at:                                   # a rotated token was REUSED → likely stolen
        await revoke_family(db, row.family_id)           # kill the whole session
        raise HTTPException(401, "Session revoked")
    row.revoked_at = utcnow()                            # rotation: each refresh token works once
    new_refresh = await issue_refresh_token(db, row.user_id, family_id=row.family_id)
    return {"access_token": create_access_token(row.user_id, ...), "refresh_token": new_refresh, "token_type": "bearer"}
```

**Rotation with reuse detection** turns a stolen refresh token into a detectable event instead of a silent breach. `POST /auth/logout` revokes the family.

### Where should a browser keep tokens?

| Storage | Risk | Advice |
| --- | --- | --- |
| `localStorage` | Any XSS steals tokens | Avoid for long-lived tokens |
| **HttpOnly, Secure, SameSite cookie** | JavaScript can't read it; add CSRF protection | ✅ Preferred for browser apps |
| In memory (access) + HttpOnly cookie (refresh) | Good balance for SPAs | ✅ |
| Mobile secure storage (Keychain/Keystore) | Device-level | ✅ for native apps |

```python
response.set_cookie("refresh_token", token, httponly=True, secure=True, samesite="strict",
                    max_age=7 * 24 * 3600, path="/auth/refresh")
```

## 5. Authorization

### Roles (RBAC)

```python
def require_roles(*roles: str):
    async def checker(user: CurrentUser) -> User:
        if user.role not in roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Not enough permissions")
        return user
    return checker

@router.delete("/users/{user_id}", dependencies=[Depends(require_roles("admin"))])
async def delete_user(user_id: int, db: Db): ...
```

`401` means "I don't know who you are" (log in). `403` means "I know you, and the answer is no."

### Ownership: prevent IDOR (the most common API vulnerability)

```python
@router.get("/orders/{order_id}", response_model=OrderOut)
async def get_order(order_id: int, user: CurrentUser, db: Db):
    stmt = select(Order).where(Order.id == order_id, Order.user_id == user.id)   # scope by owner IN the query
    order = await db.scalar(stmt)
    if not order:
        raise HTTPException(404, "Order not found")        # 404, not 403: don't reveal that it exists
    return order
```

A valid token for user 42 must **never** be enough to read order 7 owned by someone else. Check ownership on **every** object access.

### Scopes (fine-grained permissions)

```python
from fastapi.security import SecurityScopes, OAuth2PasswordBearer

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/auth/login", scopes={"orders:read": "Read orders", "orders:write": "Change orders"})

async def get_user_with_scopes(security_scopes: SecurityScopes, token: Annotated[str, Depends(oauth2_scheme)]):
    payload = decode_token(token)
    granted = set(payload.get("scopes", []))
    if not set(security_scopes.scopes) <= granted:
        raise HTTPException(403, "Missing scope")
    ...

@router.post("/orders", dependencies=[Security(get_user_with_scopes, scopes=["orders:write"])])
```

## API keys for machine clients

```python
from fastapi.security import APIKeyHeader
api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

async def api_key_client(key: Annotated[str | None, Depends(api_key_header)], db: Db) -> Client:
    if not key: raise HTTPException(401, "API key required")
    client = await find_client_by_key_hash(db, sha256(key))      # store hashes, show the key once at creation
    if not client or client.revoked: raise HTTPException(401, "Invalid API key")
    return client
```

## 6. Hardening the app

```python
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware

app.add_middleware(CORSMiddleware,
    allow_origins=["https://app.example.com"],      # explicit list; never "*" with credentials
    allow_credentials=True, allow_methods=["GET", "POST", "PATCH", "DELETE"], allow_headers=["Authorization", "Content-Type"])
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["api.example.com"])

@app.middleware("http")
async def security_headers(request, call_next):
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    resp.headers["Cache-Control"] = "no-store"
    return resp
```

### Rate limiting login (brute-force defence)

```python
# pip install slowapi
from slowapi import Limiter
from slowapi.util import get_remote_address
limiter = Limiter(key_func=get_remote_address, storage_uri="redis://localhost:6379")

@router.post("/login")
@limiter.limit("5/minute")
async def login(request: Request, ...): ...
```

Also add account lockout or exponential delay, alert on repeated failures, and put coarse limits at the proxy or WAF.

## Delegating to an identity provider

Rolling your own auth is **hard to get right forever**. For production consider:

| Option | Use when |
| --- | --- |
| **Auth0, Clerk, Cognito, Firebase Auth** | Hosted: social login, MFA, password reset included |
| **Keycloak / Authentik** | Self-hosted identity provider |
| **`fastapi-users`** | A maintained library for registration, verification, OAuth in FastAPI |
| **OIDC with `authlib`** | Sign in with Google/GitHub/Microsoft |

Your API then just **validates the provider's JWT** (check `iss`, `aud`, signature via the provider's JWKS endpoint).

## Security checklist

| ✅ | Item |
| --- | --- |
| ☐ | Argon2id/bcrypt hashes; same message for bad email and bad password |
| ☐ | Access tokens ≤ 15 min; refresh tokens rotated, hashed at rest |
| ☐ | `algorithms=[...]` passed to `jwt.decode`; `exp` required |
| ☐ | Secrets from environment or a secret manager; HTTPS only |
| ☐ | Ownership check inside every query (no IDOR) |
| ☐ | `response_model` hides `password_hash` and internal fields |
| ☐ | `extra="forbid"` on input models (no mass assignment of `role`) |
| ☐ | CORS allow-list, rate limits on auth endpoints |
| ☐ | Audit log for logins, role changes and deletions |
| ☐ | Dependency scanning (`pip-audit`) |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| Long-lived access tokens | 5 to 15 minutes + refresh rotation |
| Trusting a `user_id` sent in the body | Take it from the token only |
| `jwt.decode(token, options={"verify_signature": False})` | Never in production |
| Storing tokens in `localStorage` for sensitive apps | HttpOnly cookies |
| Checking roles in the client only | Always enforce on the server |
| Returning 403 for other users' objects | 404 to avoid leaking existence |
| Putting PII or permissions that change often into the JWT | Keep claims minimal; look up fresh data |
| Writing your own crypto | Use proven libraries |

## Key takeaways

- **Authn** proves identity; **authz** decides access. You need both on every endpoint.
- Hash passwords with **Argon2id**; issue **short-lived JWT access tokens** and **rotating refresh tokens**.
- FastAPI's **`OAuth2PasswordBearer` + `Depends`** gives a reusable `CurrentUser` and Swagger login.
- Enforce **roles, scopes and ownership** server-side; scope queries by owner to stop IDOR.
- Add **CORS allow-lists, rate limits and security headers**, and consider a hosted identity provider.
