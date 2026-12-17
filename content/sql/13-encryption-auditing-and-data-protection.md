---
title: Encryption, Auditing, Backups and Data Protection
summary: Protect data at rest, in transit and in use. TLS, disk and column encryption, pgcrypto and password hashing, tokenisation and masking, audit logs and triggers, backups and point-in-time recovery, GDPR-style deletion, and a production hardening checklist.
level: Advanced
tags: [sql, security, encryption, tls, pgcrypto, audit, backup, pitr, gdpr, pii]
---

## The big idea

Even with perfect access control, data can leak through **stolen disks, backups, network sniffing, insiders or a compromised server**. Defence in depth means protecting data in **three states**, proving **who did what**, and being able to **recover**.

```mermaid
flowchart LR
    subgraph T["In transit"]
      TL["TLS between app and DB, and between replicas"]
    end
    subgraph R["At rest"]
      DE["Disk / volume encryption<br/>+ encrypted backups"]
      CE["Column / field encryption<br/>for the most sensitive values"]
    end
    subgraph U["In use / visible"]
      MK["Masking, views, RLS,<br/>tokenisation"]
    end
    AU["📜 Audit log: who did what, when"] --- T
    AU --- R
    AU --- U
    BK["💾 Backups + tested restore"] --- R
```

## 1. Classify your data first

| Class | Examples | Controls |
| --- | --- | --- |
| **Public** | Product names, prices | Normal |
| **Internal** | Order totals, analytics | Access control |
| **Confidential / PII** | Email, phone, address, date of birth | Encryption at rest, masking, audit, retention limits |
| **Highly sensitive** | Passwords, card numbers, national IDs, health data, API secrets | **Don't store if you can avoid it**; tokenise or encrypt per field; strict audit |

> The safest sensitive data is the data you **never collected** or **already deleted**. Data minimisation is a security control.

## 2. Encryption in transit (TLS)

```conf
# postgresql.conf
ssl = on
ssl_cert_file = 'server.crt'
ssl_key_file  = 'server.key'
ssl_min_protocol_version = 'TLSv1.2'
```

```text
# Client connection string: VERIFY the server, not just encrypt
postgresql://shop_api@db.internal:5432/shop?sslmode=verify-full&sslrootcert=/etc/ssl/db-ca.pem
```

| `sslmode` | Protects against |
| --- | --- |
| `disable` / `prefer` | Nothing (can silently fall back to plaintext) |
| `require` | Eavesdropping, but **not** a man-in-the-middle |
| `verify-ca` | MITM with a valid-CA cert for another host |
| **`verify-full`** | Eavesdropping + MITM + wrong host ✅ |

Also encrypt **replication links**, connections through poolers (PgBouncer `server_tls_sslmode`), and **backup transfers**. Managed services (RDS, Cloud SQL) provide a CA bundle to verify.

## 3. Encryption at rest

| Layer | What it protects | Notes |
| --- | --- | --- |
| **Disk / volume** (LUKS, EBS, Cloud KMS-backed disks) | Stolen disks and snapshots | Transparent: the running DB sees plaintext. Doesn't stop a SQL-level attacker |
| **Database-level TDE** (SQL Server, MySQL Enterprise, Oracle; PostgreSQL via vendor builds / cloud) | Data files and backups | Same limitation: protects media, not queries |
| **Application / column-level** | Specific fields, even from DBAs and SQL injection | Keys held outside the database |
| **Backup encryption** | Backup files | Encrypt before storing off-site; separate keys |

Disk encryption is a **baseline**, not a complete answer: once the server is running, anyone who can `SELECT` sees plaintext. For secrets, use column-level encryption.

### Hash vs encrypt vs tokenise: pick the right tool

| Need | Technique | Reversible? |
| --- | --- | --- |
| **User passwords** | **Slow salted hash**: Argon2id / bcrypt / scrypt | ❌ never; verify only |
| Compare without revealing (e.g. API key lookup) | Fast keyed hash (HMAC-SHA-256) or SHA-256 of a random high-entropy key | ❌ |
| Store a value you must read back (card last-4 source, SSN, access tokens) | **Encryption** (AES-256-GCM) with a managed key | ✅ with the key |
| Keep format but hide the real value for other systems | **Tokenisation** (vault maps token → value) | ✅ via vault |
| Analytics without identity | **Pseudonymise / anonymise / aggregate** | Partly / ❌ |

```sql
-- ❌ NEVER store plaintext or fast hashes of passwords
-- ✅ Hash in the application with Argon2id/bcrypt. If you must do it in SQL (PostgreSQL pgcrypto):
CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO users (email, password_hash) VALUES ('a@x.com', crypt('s3cret-passphrase', gen_salt('bf', 12)));   -- bcrypt, cost 12
SELECT id FROM users WHERE email = 'a@x.com' AND password_hash = crypt('s3cret-passphrase', password_hash);    -- verify
```

### Column-level encryption

```sql
-- Symmetric encryption with pgcrypto (key supplied per session; never stored in the DB or logs)
SET app.enc_key = '…';       -- ⚠️ visible to superusers and may appear in logs: prefer app-side encryption
INSERT INTO patients (name, national_id_enc)
VALUES ('Asha', pgp_sym_encrypt('1234567890', current_setting('app.enc_key')));

SELECT name, pgp_sym_decrypt(national_id_enc, current_setting('app.enc_key')) AS national_id FROM patients;
```

**Better: encrypt in the application** with a KMS-managed key (envelope encryption), so the database never sees plaintext or keys.

```python
# Envelope encryption sketch
data_key = kms.generate_data_key(KeyId="alias/pii")           # returns plaintext key + encrypted copy
ciphertext = AESGCM(data_key.plaintext).encrypt(nonce, b"1234567890", associated_data=b"patient:42")
db.execute("INSERT INTO patients (national_id_enc, dek_enc) VALUES (%s, %s)", (nonce + ciphertext, data_key.encrypted))
# Later: kms.decrypt(dek_enc) → data key → decrypt. Rotating the master key doesn't re-encrypt all rows.
```

Trade-offs: encrypted columns **can't be searched or indexed** except by exact match on a **deterministic keyed hash** stored alongside (a "blind index": `HMAC(key, normalised_value)`), so design which fields need lookup.

### Key management rules

| Rule | Why |
| --- | --- |
| Keys live in a **KMS / HSM / Vault**, not in code, config files or the database | A DB dump must not include the key |
| **Separate** key access from data access | Admins who see data shouldn't see keys |
| **Rotate** keys; support re-encryption | Limits the blast radius |
| Different keys per purpose/tenant where practical | Compartmentalise |
| Back up keys **separately** (and test recovery) | Lost key = lost data |

## 4. Masking, minimisation and test data

| Technique | Example |
| --- | --- |
| **Partial display** | `•••• •••• •••• 4242`, `a***@example.com` |
| **Dynamic masking views** | Support sees masked email; admin role sees full (previous lesson) |
| **Static masking** for non-production copies | Replace real names/emails with fake ones before copying prod to staging |
| **Synthetic data** | Generate realistic fake data (Faker) instead of using production |
| **Retention** | Delete or anonymise after the legal/business need ends |

```sql
-- Anonymise a copy for the analytics team
CREATE TABLE customers_anon AS
SELECT id, md5(email || :'salt') AS customer_key, left(city, 3) AS city_prefix,
       date_trunc('year', created_at) AS signup_year FROM customers;
```

Never copy raw production data into dev/test environments.

## 5. Auditing: who did what, when

### What to record

| Event | Why |
| --- | --- |
| Logins, failed logins, role changes, `GRANT`/`REVOKE` | Detect attacks and privilege creep |
| DDL (`CREATE`, `ALTER`, `DROP`) | Change tracking |
| Access to sensitive tables (`SELECT` on PII) | Insider threat, compliance |
| Data changes to critical tables | Accountability, forensics |
| Superuser / break-glass use | Must be exceptional and reviewed |

### Built-in logging

```conf
# postgresql.conf
log_connections = on
log_disconnections = on
log_statement = 'ddl'                    # 'none' | 'ddl' | 'mod' | 'all'
log_min_duration_statement = 500         # log slow statements (ms)
log_line_prefix = '%m [%p] %q%u@%d app=%a '
log_lock_waits = on
```

For serious auditing use **pgAudit** (object- and session-level audit with the statements and objects touched), `shared_preload_libraries = 'pgaudit'`, and `pgaudit.log = 'ddl, role, write'`. (MySQL: Enterprise Audit or MariaDB audit plugin; SQL Server: SQL Server Audit; cloud: CloudTrail, Cloud Audit Logs, RDS database activity streams.)

### Audit trail table with a trigger

```sql
CREATE TABLE audit_log (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    table_name  TEXT        NOT NULL,
    row_id      TEXT        NOT NULL,
    action      TEXT        NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE')),
    old_data    JSONB,
    new_data    JSONB,
    changed_by  TEXT        NOT NULL DEFAULT current_setting('app.user_id', true),   -- the application user, not just the DB role
    db_role     TEXT        NOT NULL DEFAULT current_user,
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
    INSERT INTO audit_log (table_name, row_id, action, old_data, new_data)
    VALUES (TG_TABLE_NAME,
            COALESCE(NEW.id, OLD.id)::text,
            TG_OP,
            CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) END,
            CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) END);
    RETURN COALESCE(NEW, OLD);
END $$;

CREATE TRIGGER trg_audit_orders AFTER INSERT OR UPDATE OR DELETE ON orders FOR EACH ROW EXECUTE FUNCTION audit_row();
```

Make the audit log **tamper-resistant**: the app role can only `INSERT` into it (no `UPDATE`/`DELETE`), ship entries to an **append-only external store** (SIEM, S3 with object lock), and optionally chain hashes.

```sql
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM PUBLIC, app_readwrite;
```

Sensitive values (passwords, card numbers) must be **excluded or redacted** from audit payloads.

### Alerts worth having

- Many failed logins from one source, or a successful login after many failures.
- A new superuser or `BYPASSRLS` role.
- Large `SELECT` on a PII table by a service that normally reads little (data exfiltration).
- DDL outside deployment windows.
- `COPY … TO` / `pg_dump` by unexpected roles.

## 6. Backups and point-in-time recovery

Backups are a **security control**: ransomware, accidental `DROP TABLE`, and bad migrations all end with "restore".

| Type | What | Notes |
| --- | --- | --- |
| **Logical** (`pg_dump`, `mysqldump`) | SQL/data export | Portable, slow on big DBs; good for single tables and migrations |
| **Physical** (`pg_basebackup`, snapshots) | Copy of data files | Fast restore of the whole cluster |
| **PITR** (base backup + archived **WAL**) | Restore to **any second** | Recover from "someone ran the DELETE at 14:03" |
| **Replicas** | High availability | **Not** a backup: they replicate the mistake too |

```bash
pg_dump --format=custom --file=shop_2026-12-11.dump shop            # logical backup
pg_restore --dbname=shop_restore --jobs=4 shop_2026-12-11.dump      # restore into a NEW database to verify
```

```conf
# PITR: continuous WAL archiving
archive_mode = on
archive_command = 'aws s3 cp %p s3://db-wal-archive/%f --sse aws:kms'
# Restore: recovery_target_time = '2026-12-11 14:02:30+00'
```

### The 3-2-1-1-0 rule

| | |
| --- | --- |
| **3** copies of the data | Production + 2 backups |
| **2** different media/storage types | e.g. block snapshots + object storage |
| **1** off-site (another region/account) | Survive a region or account compromise |
| **1** immutable/offline (S3 Object Lock, vault) | Ransomware can't delete it |
| **0** errors: **restore tests** pass | An untested backup is a hope, not a backup |

Define **RPO** (how much data you can lose) and **RTO** (how long you can be down), then choose the schedule and method to meet them. **Encrypt** backups and protect their keys, and restrict who can read or delete them.

## 7. Privacy rights and retention (GDPR-style)

| Requirement | Database implication |
| --- | --- |
| **Right to erasure** | Be able to find **all** of a person's data (including logs, backups policy, analytics copies) and delete or anonymise it |
| **Data portability / access** | Export a person's data in a structured form |
| **Retention limits** | Scheduled deletion or anonymisation jobs |
| **Purpose limitation** | Don't reuse data for unrelated purposes |
| **Breach notification** | Audit logs and monitoring to know what was accessed |

```sql
-- Erasure: anonymise rather than delete where records must be kept (invoices)
UPDATE customers
SET name = 'Deleted user', email = 'deleted+' || id || '@invalid', phone = NULL, address = NULL, deleted_at = now()
WHERE id = :id;
DELETE FROM marketing_prefs WHERE customer_id = :id;

-- Retention job
DELETE FROM sessions WHERE last_seen < now() - INTERVAL '90 days';
```

Design for erasure up front: foreign keys that **don't block** it, PII concentrated in a few tables, and per-user encryption keys ("crypto-shredding": delete the key, the data becomes unreadable everywhere, including backups).

## 8. Application-database secrets and hygiene

| Practice | Detail |
| --- | --- |
| **Secrets** | Secret manager; rotate; never commit; use short-lived credentials (IAM auth) |
| **Connection limits** | Per-role `CONNECTION LIMIT`; use a pooler |
| **Patching** | Keep the DB engine and extensions updated (CVE feeds) |
| **Extensions** | Install only what you need; restrict `CREATE EXTENSION` |
| **Dangerous functions** | Revoke `pg_read_server_files`, `pg_write_server_files`, `pg_execute_server_program` from app roles |
| **Logging hygiene** | Don't log bound parameters containing PII/secrets; mask in slow-query logs |
| **Error messages** | Generic to clients, detailed in server logs |

## Production hardening checklist

| ✅ | Item |
| --- | --- |
| ☐ | Data classified; PII inventory exists; unnecessary data not collected |
| ☐ | TLS required with `verify-full`; replication and backup traffic encrypted |
| ☐ | Disk and backup encryption on; keys in a KMS, rotated, separately backed up |
| ☐ | Passwords: Argon2id/bcrypt in the app; secrets and tokens encrypted per field |
| ☐ | Sensitive columns masked or hidden for non-privileged roles; non-prod uses synthetic or masked data |
| ☐ | pgAudit (or equivalent) + application-level audit trail; logs shipped to tamper-resistant storage |
| ☐ | Alerts for failed logins, privilege changes, mass reads, off-hours DDL |
| ☐ | PITR enabled; **restore tested** regularly; 3-2-1-1-0 followed; RPO and RTO documented |
| ☐ | Erasure and retention procedures implemented and tested |
| ☐ | Engine patched; dangerous server-file functions revoked; minimal extensions |

## Common mistakes

| Mistake | Fix |
| --- | --- |
| "We encrypted the disk, so we're encrypted" | Add column-level encryption for secrets; control SQL access |
| `sslmode=require` and thinking it's secure | `verify-full` |
| Encryption key stored in the same database or repo | KMS/Vault |
| Hashing passwords with SHA-256/MD5 | Argon2id or bcrypt |
| Replicas as the only backup | Real backups + PITR |
| Never testing a restore | Scheduled restore drills |
| Copying production to staging unmasked | Mask or synthesise |
| Audit logs the same admin can edit | Append-only, external storage |
| Logging query parameters with PII | Redact |
| Keeping all data forever | Retention and minimisation |

## Key takeaways

- Protect data **in transit (TLS `verify-full`)**, **at rest (disk + backups + column encryption)**, and **in use (masking, views, RLS)**.
- **Hash** passwords (Argon2id/bcrypt), **encrypt** secrets you must read back, **tokenise** when other systems need a stand-in; keep **keys in a KMS**.
- **Audit** logins, DDL, privilege changes and sensitive reads or writes, into **tamper-resistant** storage, with alerts.
- **Backups + PITR** with **tested restores** (3-2-1-1-0) are your ransomware and mistake insurance.
- Build in **minimisation, retention and erasure** from the start.
