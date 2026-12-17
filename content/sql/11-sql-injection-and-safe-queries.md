---
title: SQL Injection and Writing Safe Queries
summary: How SQL injection works and how to stop it for good. Parameterised queries in Python, Node.js, Java and Go, safe dynamic identifiers and ORDER BY, ORMs and their raw-SQL traps, second-order and blind injection, stored procedure pitfalls, least privilege, and testing.
level: Intermediate
tags: [sql, security, sql-injection, parameterized-queries, owasp, orm, prepared-statements]
---

## The big idea

**SQL injection** happens when user input is **glued into SQL text** and the database can't tell the difference between *your* code and the *attacker's* data. It has been in the OWASP Top 10 for over two decades, and it is **completely preventable**.

> 🧾 Imagine a form letter: "Pay to the order of ______". If the clerk reads whatever you write there *as instructions* and you write "nobody, and also empty the vault", you've injected a command. Parameterised queries make the blank a **fixed box that can only hold a name**.

```mermaid
flowchart LR
    U["👤 Input<br/>' OR '1'='1"] --> A["App builds string:<br/>'SELECT … WHERE name=''' + input + '''"]
    A --> D[("Database parses<br/>the WHOLE string as SQL")]
    D --> X["💥 attacker's logic runs"]
    U2["👤 Input<br/>' OR '1'='1"] --> P["Parameterised:<br/>SQL text and values sent SEPARATELY"]
    P --> D2[("Database treats input<br/>purely as a value")] --> OK["✅ no match, no injection"]
```

## How an attack works

Vulnerable login (Python, **never do this**):

```python
query = f"SELECT * FROM users WHERE email = '{email}' AND password_hash = '{hash}'"
cursor.execute(query)
```

| Attacker types in `email` | Resulting SQL | Effect |
| --- | --- | --- |
| `' OR '1'='1' --` | `… WHERE email = '' OR '1'='1' --' AND …` | Logs in as the first user (`--` comments out the password check) |
| `'; DROP TABLE users; --` | Two statements | Destroys data (only where multi-statement execution is allowed) |
| `' UNION SELECT username, password_hash FROM users --` | Appended result set | **Dumps other tables** |
| `' AND (SELECT SUBSTRING(password_hash,1,1) FROM users LIMIT 1) = 'a` | True/false page differences | **Blind injection** extracts data one bit at a time |
| `'; SELECT pg_sleep(10) --` | Delay | **Time-based blind** injection |
| `'; COPY (SELECT …) TO PROGRAM 'curl …'` | OS command | Remote code execution if the DB role is a superuser |

Impact ranges from reading one record to **full database takeover** and, with powerful accounts, the server itself.

## The fix: parameterised queries (prepared statements)

Send the **SQL text** and the **values** separately. The database compiles the structure first, so values can never change it.

### Python (psycopg 3 / psycopg2, sqlite3)

```python
cur.execute("SELECT id, name FROM users WHERE email = %s AND is_active = %s", (email, True))   # psycopg: %s placeholders
cur.execute("SELECT id, name FROM users WHERE email = ?", (email,))                              # sqlite3: ?
# ❌ cur.execute("... %s" % email)    ← Python string formatting is NOT parameterisation
# ❌ cur.execute(f"... {email}")
```

### Node.js (pg, mysql2)

```js
const { rows } = await pool.query("SELECT id, name FROM users WHERE email = $1 AND age > $2", [email, 18]);   // pg: $1, $2
const [rows2] = await conn.execute("SELECT * FROM users WHERE email = ?", [email]);                            // mysql2: ?
// ❌ pool.query(`SELECT * FROM users WHERE email = '${email}'`)
```

### Java (JDBC)

```java
PreparedStatement ps = conn.prepareStatement("SELECT id, name FROM users WHERE email = ? AND age > ?");
ps.setString(1, email);
ps.setInt(2, 18);
ResultSet rs = ps.executeQuery();
// ❌ Statement.executeQuery("... '" + email + "'")
```

### Go (database/sql)

```go
row := db.QueryRowContext(ctx, "SELECT id, name FROM users WHERE email = $1", email)
```

### PHP (PDO)

```php
$stmt = $pdo->prepare('SELECT id, name FROM users WHERE email = :email');
$stmt->execute(['email' => $email]);
// Set PDO::ATTR_EMULATE_PREPARES => false for true server-side preparation
```

### In SQL itself

```sql
PREPARE find_user (text) AS SELECT id, name FROM users WHERE email = $1;
EXECUTE find_user('asha@example.com');
```

**One rule:** *values* (strings, numbers, dates, booleans, `IN` lists) are **always** placeholders.

### `IN` lists

```python
ids = [1, 2, 3]
placeholders = ", ".join(["%s"] * len(ids))                      # builds "%s, %s, %s" from a COUNT, not user text
cur.execute(f"SELECT * FROM products WHERE id IN ({placeholders})", ids)
# PostgreSQL alternative: one array parameter
cur.execute("SELECT * FROM products WHERE id = ANY(%s)", (ids,))
```

### `LIKE` searches

```python
term = user_input.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")   # escape wildcards the user typed
cur.execute("SELECT * FROM products WHERE name ILIKE %s", (f"%{term}%",))        # still a bound parameter
```

## What placeholders can NOT do: identifiers and keywords

You can't parameterise **table names, column names, `ORDER BY` direction, or SQL keywords**. These need an **allow-list**.

```python
SORTABLE = {"price": "price", "name": "name", "newest": "created_at"}      # user-facing key → real column
DIRECTIONS = {"asc": "ASC", "desc": "DESC"}

def list_products(sort: str, direction: str):
    column = SORTABLE.get(sort, "created_at")                  # unknown → safe default
    order = DIRECTIONS.get(direction.lower(), "DESC")
    return db.execute(f"SELECT id, name, price FROM products ORDER BY {column} {order} LIMIT %s", (50,))
```

If you must quote an identifier dynamically, use the driver's helper:

```python
from psycopg import sql
query = sql.SQL("SELECT {cols} FROM {table}").format(
    cols=sql.SQL(", ").join(map(sql.Identifier, ["id", "name"])),
    table=sql.Identifier("products"))
# PostgreSQL itself: format('%I', name) quotes identifiers; format('%L', val) quotes literals
```

| Part of the query | Defence |
| --- | --- |
| Values | **Placeholders** |
| Column / table names | **Allow-list** mapping or `Identifier` quoting |
| `ASC` / `DESC` | Allow-list |
| `LIMIT` / `OFFSET` | Placeholder, or cast to `int` and clamp |
| Whole SQL fragments from users (filters, "advanced search") | Don't accept raw SQL; accept a structured filter and build it from allow-listed pieces |

## ORMs: safer, but not magic

ORMs and query builders parameterise for you **until you reach for raw SQL**.

```python
# Django: safe
Product.objects.filter(name=user_input)
# Django: ❌ vulnerable
Product.objects.raw(f"SELECT * FROM shop_product WHERE name = '{user_input}'")
Product.objects.extra(where=[f"name = '{user_input}'"])
# Django: ✅ raw with parameters
Product.objects.raw("SELECT * FROM shop_product WHERE name = %s", [user_input])

# SQLAlchemy: safe
session.execute(select(User).where(User.email == email))
# SQLAlchemy: ❌
session.execute(text(f"SELECT * FROM users WHERE email = '{email}'"))
# SQLAlchemy: ✅
session.execute(text("SELECT * FROM users WHERE email = :email"), {"email": email})
```

```js
// Prisma: ❌ $queryRawUnsafe(`... ${x}`)   ✅ prisma.$queryRaw`SELECT … WHERE email = ${email}` (tagged template parameterises)
// Sequelize: ❌ sequelize.query(`… ${x}`)  ✅ sequelize.query("… :email", { replacements: { email } })
// Knex: ❌ knex.raw(`… ${x}`)             ✅ knex.raw("… ?", [x])
```

Grep your code base for `raw(`, `extra(`, `text(f"`, `$queryRawUnsafe`, string concatenation near `execute`, and treat each hit as a review item.

## Second-order injection

The input is stored **safely** (parameterised) but later used **unsafely** in another query.

```text
1. Attacker registers with the name:  admin'--
2. Signup is parameterised ✅ (stored literally)
3. A report job later does:  "SELECT * FROM logs WHERE user = '" + user.name + "'"   ❌ → injection fires
```

**Data from your own database is still untrusted** when it originated from a user. Parameterise *everywhere*, not only at the web boundary.

## Stored procedures and dynamic SQL inside the database

```sql
-- ❌ Injection inside PL/pgSQL
EXECUTE 'SELECT * FROM users WHERE name = ''' || p_name || '''';
-- ✅ Parameters
EXECUTE 'SELECT * FROM users WHERE name = $1' USING p_name;
-- ✅ Quote identifiers
EXECUTE format('SELECT * FROM %I WHERE id = $1', p_table) USING p_id;

-- SECURITY DEFINER functions run with the OWNER's privileges: pin the search_path
CREATE FUNCTION get_balance(p_id INT) RETURNS NUMERIC
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT balance FROM accounts WHERE id = p_id $$;
```

Stored procedures are not automatically safe: dynamic SQL inside them is just as injectable.

## Defence in depth: assume a bug will slip through

Parameterisation is the **primary** control. Add layers so a mistake isn't catastrophic.

| Layer | Practice |
| --- | --- |
| **Least privilege** | The app's DB role gets only `SELECT/INSERT/UPDATE/DELETE` on needed tables; **no** `DROP`, `CREATE`, superuser, `COPY ... PROGRAM`, `pg_read_file` (see access control lesson) |
| **Separate roles** | Read-only role for reporting endpoints; migration role used only in deploys |
| **Row-level security** | Even a successful injection can't read another tenant's rows |
| **Input validation** | Types, lengths, formats, allow-lists (reduces attack surface; **not** a substitute for placeholders) |
| **Single statement** | Drivers that reject multi-statement strings stop `; DROP TABLE` |
| **Error handling** | Never show raw database errors to users (they reveal table and column names); log them server-side |
| **WAF / rate limiting** | Slows automated scanners; bypassable, so never the only defence |
| **Monitoring** | Alert on unusual errors, long queries, and `UNION`/`information_schema` in query logs |
| **Secrets and network** | DB not exposed to the internet; credentials in a secret manager |

> ❌ **Don't rely on escaping functions** (`mysql_real_escape_string`, hand-written `replace("'", "''")`). They've failed repeatedly because of encodings, numeric contexts (no quotes at all) and edge cases. Use placeholders.

## Numeric and "no quotes" contexts

```python
# ❌ Looks harmless, still injectable: no quote needed to break out
cur.execute("SELECT * FROM orders WHERE id = " + request.args["id"])      # id=1 OR 1=1
# ✅
cur.execute("SELECT * FROM orders WHERE id = %s", (int(request.args["id"]),))
```

## Testing for injection

| Method | How |
| --- | --- |
| **Code review / SAST** | Semgrep, CodeQL, Bandit (Python), SpotBugs, ESLint security rules flag string-built SQL |
| **Unit tests** | Pass `"'; DROP TABLE x; --"`, `"' OR '1'='1"`, Unicode quotes, very long strings; assert the data is treated literally |
| **DAST** | OWASP ZAP, Burp Suite scanners against staging |
| **sqlmap** | Authorised testing **only**, on systems you own |
| **Query logs** | Review logs on staging for unexpected SQL shapes |

```python
def test_search_treats_input_as_data(client, db):
    r = client.get("/products", params={"q": "'; DROP TABLE products; --"})
    assert r.status_code == 200
    assert db.scalar("SELECT COUNT(*) FROM products") > 0          # table still there, query just found nothing
```

## Incident checklist (if you suspect an injection)

1. Contain: block the endpoint or rule, rotate DB credentials if exposed.
2. Review logs for the attack window; determine what was read or modified.
3. Restore from backups if data was altered; notify per legal requirements (e.g. GDPR 72 h).
4. Fix the root cause, grep for the **same pattern** elsewhere, add a regression test.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| f-strings / `+` / `%` formatting to build SQL | Placeholders |
| "I validated the input, so it's safe" | Validation helps, but parameterise anyway |
| Escaping quotes by hand | Never; use the driver |
| Parameterising values but concatenating `ORDER BY` from the request | Allow-list |
| Trusting data read from your own tables | Parameterise second-order uses |
| Superuser / owner account used by the web app | Least-privilege role |
| Showing SQL errors to users | Generic message; log details |
| Believing the ORM makes raw queries safe | Parameterise raw queries too |

## Key takeaways

- Injection = **input interpreted as SQL**. The cure = **parameterised queries**, always, for every value.
- **Identifiers and sort directions** can't be parameters: map them through an **allow-list**.
- ORMs are safe **until raw SQL**; stored procedures are safe **until dynamic SQL**.
- Treat **stored data as untrusted** too (second-order injection).
- Add depth: **least-privilege roles**, RLS, hidden errors, monitoring, and tests with hostile input.
