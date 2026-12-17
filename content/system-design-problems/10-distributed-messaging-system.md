---
title: "Design a Distributed Messaging System"
summary: "Build the broker itself: a partitioned, replicated append-only log with segment files, leader/follower replication, a high watermark, Raft-managed metadata, consumer groups, retention and back-pressure."
level: Advanced
tags: [system-design, messaging, kafka, distributed-log, replication, consumer-groups, interview]
---

## The problem in context

Your company runs hundreds of services that exchange events: orders placed, issues updated, payments settled. Today every team uses a different queue, and events are lost during deploys. You are asked to design the **messaging platform itself**, not an application that uses one. Producers must be able to write about a million messages per second, many independent consumer teams must read the same stream at their own pace, and a broker crash must not lose acknowledged data.

> This lesson is about **building the broker**. If you want to know how to *use* Kafka safely (ordering keys, DLQs, idempotent consumers), read [Message Delivery: Queues, Kafka, Ordering and DLQs](/learn/system-design-l6/message-delivery-and-kafka). For how Kafka's replication works from an operator's view, see [Replication and Durability](/learn/kafka/replication-and-durability).

## What must be true

- A message acknowledged with the strongest setting survives the loss of any single broker (and of one availability zone).
- Messages with the same key are read in the order they were written.
- Many consumer groups read the same data independently; a slow group never slows producers or other groups.
- Throughput scales roughly linearly by adding brokers and partitions.
- Overload produces controlled back-pressure, not crashes or silent loss.

## Practical response

1. **Model the data as a log.** A topic is split into partitions; each partition is an ordered, append-only sequence of records identified by a monotonically increasing *offset*.
2. **Store each partition as segment files** on local disk, with a sparse offset index, so appends are sequential writes and reads are cheap seeks.
3. **Replicate each partition** to several brokers. One replica is the leader; followers pull from it. The leader tracks which followers are in sync (the ISR) and only exposes records that every in-sync replica has (the high watermark).
4. **Keep cluster metadata in a Raft quorum** (the controller). It decides partition leaders and bumps a *leader epoch* on every change so stale leaders are fenced.
5. **Let consumers pull** and keep their own position. A group coordinator assigns partitions to group members and stores committed offsets in an internal compacted log.
6. **Delete old data by policy**: time/size retention per topic, or log compaction that keeps only the latest record per key. Offload cold segments to object storage.
7. **Protect the cluster** with producer buffers that block, per-client byte-rate quotas and bounded request queues.

### Walk through a failure and recovery

Partition `orders-7` has replicas on brokers B1 (leader), B2 and B3; `min.insync.replicas = 2`. A producer sends with `acks=all`.

1. B1 appends offsets 1000–1009 and waits. B2 fetches them; B3 is in a long GC pause.
2. After `replica.lag.time.max` B1 removes B3 from the ISR. ISR = {B1, B2}, which still meets the minimum of 2, so B1 advances the high watermark to 1010 and acknowledges the producer.
3. B1's machine dies. The controller sees its session expire, picks B2 (in the ISR, so it has 1000–1009) as the new leader and bumps the leader epoch from 5 to 6.
4. B3 recovers. It asks B2: "where did epoch 5 end?" B2 answers 1010. B3 truncates anything it has past that point that B2 does not, then catches up and rejoins the ISR.
5. Producers and consumers get a `NOT_LEADER` error from stale metadata, refresh, and continue against B2. No acknowledged message was lost, and B1, if it comes back still believing it is leader, is rejected because its epoch is old.

If B2 had *also* been out of the ISR, the ISR would have shrunk below 2 and B1 would have rejected `acks=all` writes with `NOT_ENOUGH_REPLICAS`. That is the trade: availability for writes drops so durability promises stay true.

## How to prove it worked

- Chaos test: kill the leader of a busy partition every few minutes while producers use `acks=all` and record every acknowledged (key, sequence). Afterwards, consume the whole topic and prove every acknowledged record exists exactly once per key sequence.
- Partition a broker from the controller only (not from clients) and confirm it cannot keep accepting writes as a zombie leader.
- Load test at 1.5× target throughput and verify producers see increasing latency or quota throttling, never broker OOM.
- Watch: under-replicated partitions, ISR shrink/expand rate, produce/fetch p99, consumer lag, controller failover time and disk usage per broker.

### Check your understanding

A producer uses `acks=1` and the leader crashes right after acknowledging. Why can the message be lost even though there are three replicas? What exactly would `acks=all` plus `min.insync.replicas=2` change?

---

## Concepts and implementation details

## Requirements

**Functional**

- Create topics with N partitions and replication factor R.
- Produce records (key, value, headers, timestamp) to a topic; the key chooses the partition.
- Consume from a partition starting at any offset; consumer groups share partitions among members.
- Commit and fetch consumer offsets.
- Retention by time/size, or compaction by key.

**Non-functional**

- 1M messages/s ingress at peak, average record 1 KB.
- Produce p99 under 20 ms with `acks=all` inside one region.
- No loss of acknowledged data with one broker or one zone down.
- 7-day default retention; some topics forever (compacted).

## Back-of-the-envelope estimation

| Quantity | Calculation | Result |
| --- | --- | --- |
| Ingress bytes | 1M msg/s × 1 KB | ~1 GB/s |
| Disk write with RF=3 | 1 GB/s × 3 | ~3 GB/s cluster-wide |
| Egress | 5 consumer groups on average × 1 GB/s | ~5 GB/s (plus 2 GB/s replication) |
| Raw storage, 7 days | 1 GB/s × 86,400 × 7 × 3 | ~1.8 PB |
| Brokers (disk) | 1.8 PB ÷ ~24 TB usable each | ~75 brokers, or far fewer with tiered storage |
| Brokers (network) | ~10 GB/s total traffic ÷ ~1 GB/s usable NIC | at least ~10–15, so disk dominates |

The storage number is why tiered storage exists: keep only hours of data on local disk and move older segments to object storage.

## Client API

```text
Produce(topic, partition?, records[], acks, producerId, epoch, baseSequence)
  -> { partition, baseOffset } | error(NOT_LEADER, NOT_ENOUGH_REPLICAS, THROTTLED)

Fetch(topic, partition, offset, maxBytes, isolationLevel)
  -> { records[], highWatermark } | error(OFFSET_OUT_OF_RANGE, NOT_LEADER)

Metadata(topics[])  -> { partition -> leader, replicas, isr, leaderEpoch }

JoinGroup / SyncGroup / Heartbeat / LeaveGroup   (group membership)
CommitOffsets(group, generation, memberId, {tp -> offset})
FetchOffsets(group, partitions[])
```

Partition choice on the client: `hash(key) % partitionCount` when a key exists, otherwise a "sticky" partition that changes per batch so batches fill up.

## Architecture

```mermaid
flowchart LR
  P[Producers<br/>batching + compression] -- Produce to leader --> B1
  C[Consumer groups<br/>pull at own pace] -- Fetch --> B1
  subgraph Cluster
    B1[Broker 1<br/>leader of p0, follower of p1]
    B2[Broker 2<br/>leader of p1, follower of p0]
    B3[Broker 3<br/>follower of p0, p1]
    B2 -- follower fetch --> B1
    B3 -- follower fetch --> B1
    B1 -- follower fetch --> B2
  end
  CTRL[(Controller quorum<br/>Raft metadata log)] -- leaders, ISR, epochs --> B1
  CTRL --> B2
  CTRL --> B3
  B1 -- cold segments --> OBJ[(Object storage<br/>tiered segments)]
  B2 --> OBJ
  GC[Group coordinator<br/>on a broker] -- offsets topic --> B2
```

Every broker is the same binary. Leadership is spread so each broker leads roughly an equal share of partitions, which spreads produce load.

## Deep dive 1: the on-disk log

Each partition is a directory of segments. A segment is named after its first offset:

```text
orders-7/
  00000000000000000000.log        # record batches, appended sequentially
  00000000000000000000.index      # sparse: relative offset -> byte position
  00000000000000000000.timeindex  # sparse: timestamp -> offset
  00000000000005242880.log        # active segment (only this one is written)
  00000000000005242880.index
  leader-epoch-checkpoint         # epoch -> start offset
```

Why this shape:

- **Sequential appends** are what disks (and SSDs) do best; the OS page cache absorbs most reads of recent data.
- **Segments make deletion cheap**: retention deletes whole old files instead of rewriting.
- **A sparse index** (one entry every ~4 KB) stays small enough to memory-map.

Reading offset `X`: binary-search the segment list by base offset, binary-search that segment's index for the largest entry ≤ X, then scan forward a few KB in the `.log` file.

```go
func (p *Partition) Read(offset int64, maxBytes int) ([]byte, error) {
    seg := p.segments.Floor(offset)            // segment with baseOffset <= offset
    if seg == nil || offset >= p.logEndOffset {
        return nil, ErrOffsetOutOfRange
    }
    pos := seg.index.Lookup(offset - seg.baseOffset) // nearest earlier byte position
    return seg.log.ReadFrom(pos, offset, maxBytes)    // scan to exact batch, return bytes
}
```

**Durability choice:** the broker does not `fsync` every write. It relies on replication across machines for durability and lets the OS flush. A single fsync per write would cap throughput badly; three copies in three zones is the stronger guarantee in practice. Mention this explicitly in an interview — it surprises people.

**Zero-copy reads:** for plaintext connections the broker uses `sendfile()` so record bytes go from page cache to the socket without being copied into user space. That is why the broker stores batches in exactly the wire format the client sends and receives (compressed batches are never decompressed on the broker for consumers).

## Deep dive 2: replication, ISR and the high watermark

Terms:

- **LEO (log end offset):** the next offset a replica will write.
- **ISR (in-sync replicas):** the leader plus followers that have caught up within `replica.lag.time.max` (e.g. 30 s).
- **High watermark (HW):** the smallest LEO among the ISR. Records below HW are *committed*: they exist on every in-sync replica.

```go
// Leader side, called when a follower fetch reports its LEO.
func (p *Partition) onFollowerFetch(replica BrokerID, followerLEO int64, now time.Time) {
    p.replicaLEO[replica] = followerLEO
    if followerLEO >= p.logEndOffset {
        p.lastCaughtUp[replica] = now
    }
    p.maybeExpandISR(replica)          // add back once it reaches the HW
    newHW := p.logEndOffset
    for r := range p.isr {
        newHW = min(newHW, p.replicaLEO[r])
    }
    if newHW > p.highWatermark {
        p.highWatermark = newHW
        p.completeWaitingProduces(newHW) // ack acks=all producers whose offsets < HW
    }
}
```

Rules that keep it safe:

- Consumers only read up to the HW, so they never see a record that could disappear after failover.
- `acks=all` waits until the record is below the HW **and** the ISR size is ≥ `min.insync.replicas`.
- Only ISR members may become leader (unless an operator enables *unclean* leader election, which trades data loss for availability).
- **Leader epochs** fix a subtle bug: using only the HW for truncation can lose or diverge data across two quick failovers. Each replica keeps `epoch -> startOffset`. A returning follower asks the new leader where its last epoch ended and truncates to exactly that point.

## Deep dive 3: controller and metadata via Raft

The controller owns: topic list, partition assignment, current leader, ISR and leader epoch per partition, broker liveness.

- Three or five controller nodes run Raft over a **metadata log**. One is the active controller.
- Brokers send heartbeats to the controller. A missed session triggers leader election for every partition that broker led: choose the first live replica in the ISR, bump the epoch, append the change to the metadata log.
- Brokers replicate the metadata log and apply it locally, so every broker can answer `Metadata` requests without asking the controller.
- **Fencing:** every produce, fetch and ISR change carries the leader epoch. A broker that was cut off still believes it is leader with epoch 5; followers and the controller reject it because they are on epoch 6. ISR shrink requests are also sent through the controller, so a zombie leader cannot quietly shrink the ISR to itself and keep acknowledging writes.

Older Kafka used ZooKeeper for this; putting metadata into the broker's own Raft log removes a separate system and makes failover of thousands of partitions much faster, because the new controller already has the state in memory.

## Deep dive 4: consumer groups, offsets and rebalancing

A **consumer group** is a set of processes sharing a subscription. Each partition is assigned to exactly one member, which gives per-partition ordering and parallelism up to the partition count.

1. Members send `JoinGroup` to the group's coordinator (the broker leading the group's partition of the internal `__consumer_offsets` topic: `hash(groupId) % 50`).
2. The coordinator picks a leader member, which computes the assignment (range, round-robin, sticky) and returns it via `SyncGroup`.
3. Each join round increments the **generation**. Offset commits carry `(generation, memberId)`; the coordinator rejects commits from an old generation, so a member that was kicked out cannot overwrite progress.
4. Committed offsets are written as records keyed by `(group, topic, partition)` into the compacted offsets topic, so only the latest commit per key is kept forever.

**Eager vs cooperative rebalancing:** eager revokes every partition from every member, then reassigns — the whole group stops. Cooperative (incremental) rebalancing only moves the partitions that must change, in two short rounds. Use cooperative for large groups. *Static membership* (a stable member id per pod) avoids rebalances during rolling restarts.

## Ordering and delivery semantics

| Guarantee | How the broker provides it |
| --- | --- |
| Order per key | Same key → same partition; a partition is a single ordered log with one leader |
| No duplicates from producer retries | **Idempotent producer**: broker tracks `(producerId, partition) → last sequence`; a retried batch with an already-seen sequence is acknowledged without appending again |
| No reordering on retry | Sequence numbers must be contiguous; a gap returns `OUT_OF_ORDER_SEQUENCE` instead of appending |
| At-least-once consume | Consumer commits offsets *after* processing |
| At-most-once consume | Consumer commits *before* processing |
| Exactly-once read-process-write | **Transactions**: a coordinator writes commit/abort markers to all touched partitions, including the offsets topic; `read_committed` consumers skip aborted data and stop at the *last stable offset* |

"Exactly once" only holds inside the log. Effects on external systems (emails, payments) still need idempotency keys at the consumer.

## Retention, compaction and tiered storage

- **Delete policy:** a background thread deletes the oldest closed segments when they are older than `retention.ms` or the partition is above `retention.bytes`.
- **Compact policy:** a cleaner rewrites old segments keeping only the latest record per key; a record with a null value is a *tombstone* that deletes the key after `delete.retention.ms`. Good for "current state" topics such as user profiles or consumer offsets.
- **Tiered storage:** closed segments are uploaded to object storage and deleted locally after a short local retention (e.g. 12 hours). Fetches for old offsets are served from the remote tier. Brokers become mostly stateless for old data, so adding or replacing a broker moves hours of data instead of days.

## Back-pressure and multi-tenant protection

- **Producer side:** the client buffers records up to `buffer.memory`. When full, `send()` blocks for `max.block.ms` and then fails — the application feels the pressure instead of the broker.
- **Quotas:** per client-id/user byte-rate limits for produce and fetch. A client above quota gets its response delayed by the amount needed to bring it back under the rate (throttling), rather than an error.
- **Bounded request queues** between network threads and I/O threads: when full, network threads stop reading from sockets, so TCP flow control pushes back.
- **Consumers are pull-based**, which is the natural back-pressure: a slow consumer simply falls behind (lag grows) and only risks data aging out of retention.

## Failures and edge cases

| Situation | Safe behavior |
| --- | --- |
| Leader broker crashes | Controller elects an ISR replica, bumps epoch; clients refresh metadata and retry |
| Follower falls behind | Removed from ISR after `replica.lag.time.max`; rejoins after catching up to HW |
| ISR shrinks below `min.insync.replicas` | `acks=all` writes rejected; reads of committed data continue |
| Network partition isolates old leader | Its epoch is stale; it cannot advance HW or have writes acknowledged by followers |
| Producer retries after timeout | Idempotent sequence check discards the duplicate batch |
| Consumer crashes mid-batch | Uncommitted offsets are reprocessed by the next owner — consumers must be idempotent |
| Disk full on a broker | Broker stops accepting writes for its partitions; alerting on disk well before that, plus tiered storage |
| Hot partition (one huge key) | Cannot be fixed by the broker alone: add a key suffix to spread load, or accept the throughput cap of one partition |
| Partition count increase | Changes `hash(key) % N`, so new records for a key may land in another partition — plan counts up front |

## Trade-offs

| Choice | Benefit | Cost |
| --- | --- | --- |
| Pull consumers | Natural back-pressure, consumers control pace, easy replay | Polling latency; long-poll needed to avoid busy loops |
| No per-write fsync | Very high throughput | Relies on replicas in separate failure domains |
| More partitions | More parallelism | More open files, slower failover, more metadata, larger rebalances |
| `acks=all` | No loss of acknowledged data | Higher produce latency (slowest ISR member) |
| Unclean leader election | Partition stays writable | Committed data can be lost |
| Compaction | Infinite retention of current state | Cleaner I/O; old history gone |
| Tiered storage | Cheap long retention, fast rebalances | Slower reads of old data, dependency on object store |

## Common interview follow-ups

**How do you support a message queue (delete-after-ack) on top of a log?** Consumer groups with committed offsets give queue-like behavior per partition. Per-message acks and redelivery of one message require extra state (in-flight tracking per message), which newer "share groups" add; otherwise use a traditional queue for that workload.

**How would you add delayed messages?** Write them to per-delay-bucket topics (1 min, 10 min, 1 h); a consumer only forwards a record when its due time arrives and pauses the partition otherwise.

**Why not one global ordering?** It would force a single leader and a single log, capping throughput at one machine. Almost every business need is per entity, so per-key ordering is enough.

**How do you go multi-region?** Keep each cluster inside one region (replication latency would hurt `acks=all`) and mirror topics asynchronously to other regions, translating offsets. Accept that a regional failover can lose the last few seconds unless producers dual-write.

**How fast is failover?** Detection (session timeout, a few seconds) plus election (milliseconds with Raft-held metadata) plus client metadata refresh. Expect single-digit seconds for affected partitions.
