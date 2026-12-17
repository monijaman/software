---
title: "Start Here: The 20-Problem Interview Set"
summary: "A map of twenty common system design prompts: which ones are designed in this section, which are already covered in System Design L6, and one answer structure to use for all of them."
level: Intermediate
tags: [system-design, interview, problem-set, roadmap]
---

## The problem in context

Interview loops at product companies, especially ones that build collaboration and developer tools, use the same twenty or so design prompts again and again. Some are large distributed systems (an API gateway, a messaging system). Others are product systems (a Jira-like tracker, knowledge base search). A few are object-oriented, low-level design rounds (a parking lot, Snake).

This section works through each prompt in full. Prompts that the **System Design L6** section already answers in depth are not repeated here. Instead, the table below links straight to those lessons.

## What must be true

Every answer, big or small, should cover the same ground in about 45 minutes:

1. **Clarify** the scope: users, core features, and what is out of scope.
2. **Size** it: requests per second, storage, read/write ratio and peak versus average.
3. **Define the contract**: the API and data model.
4. **Draw the architecture**: the normal request path first.
5. **Deep dive** into the one or two parts that make this problem hard.
6. **Break it**: list the failure modes and how the system recovers.
7. **Prove it**: give metrics, tests and the trade-offs you accepted.

The full method is in [System Design Interview Framework](/learn/system-design-l6/interview-framework).

## Practical response

Use the table to choose what to study. Each "This section" lesson follows the same layout: context, requirements, the response, a failure walkthrough, then detailed concepts with estimates, APIs, schemas, a diagram, deep dives, failure and trade-off tables, and interview follow-ups.

### Walk through a failure and recovery

The most common interview failure is not a wrong component. It is **spending 30 minutes on boxes and never reaching the hard part**. In the rate limiter, the hard part is the race between concurrent counters. In the Jira-like tool, it is custom fields and search. In the job scheduler, it is "exactly one run per tick". Name the hard part out loud in the first five minutes, then spend your time there.

## How to prove it worked

You are ready for a prompt when you can, without notes, (a) give a one-minute summary of the design, (b) draw the diagram, (c) name three failure modes and their fixes, and (d) explain one trade-off you would change at ten times the scale.

### Check your understanding

"Design a Ticketing System like Jira" and "Design a Project Management Tool like Jira" are the same prompt. What would you clarify first to decide which part to deep-dive: workflow engine, search, or multi-tenancy?

---

## Concepts and implementation details

## The full problem map

| # | Prompt | Where it is designed | Notes |
| --- | --- | --- | --- |
| 1 | Design a Project Management Tool Like Jira | [This section](/learn/system-design-problems/project-management-tool-like-jira) | Merged with #15 |
| 2 | Design a Real-Time Collaboration Tool | [L6: Collaborative Document Editing](/learn/system-design-l6/collaborative-document-editing) | Already covered in L6 |
| 3 | Design a Scalable Notification System | [L6: Reliable Notification System](/learn/system-design-l6/notification-system) | Already covered; see also [Hot SKU Alerts](/learn/system-design-l6/hot-sku-price-alerts) for fan-out at scale |
| 4 | Design a Search System for Knowledge Base Articles | [This section](/learn/system-design-problems/knowledge-base-search) | |
| 5 | Design an API Gateway for Atlassian Services | [This section](/learn/system-design-problems/api-gateway-for-a-product-suite) | Background: [L6: API Contracts and Gateways](/learn/system-design-l6/api-contracts-and-security) |
| 6 | Design a Version Control System for Documentation | [This section](/learn/system-design-problems/documentation-version-control) | |
| 7 | Design a Real-Time Analytics Platform | [This section](/learn/system-design-problems/real-time-analytics-platform) | Background: [L6: Big Data Processing](/learn/system-design-l6/big-data-processing) |
| 8 | Design a Scalable User Authentication and Authorization System | [This section](/learn/system-design-problems/authentication-and-authorization) | |
| 9 | Design a Workflow Automation System | [This section](/learn/system-design-problems/workflow-automation) | |
| 10 | Design a Logging and Monitoring System | [L6: Logging and Monitoring Platform](/learn/system-design-l6/logging-and-monitoring-platform) | Already covered in L6 |
| 11 | Design a Rate Limiter | [This section](/learn/system-design-problems/rate-limiter) | |
| 12 | Design a Parking Lot | [This section](/learn/system-design-problems/parking-lot-low-level-design) | Low-level / OOP design |
| 13 | Database Design | [This section](/learn/system-design-problems/database-design-interview) | Method plus a worked schema |
| 14 | Design Snake Game | [This section](/learn/system-design-problems/snake-game-low-level-design) | Low-level / OOP design |
| 15 | Design a Ticketing System like Jira | [This section](/learn/system-design-problems/project-management-tool-like-jira) | Same prompt as #1 |
| 16 | Design a URL Shortening Service | [L6: URL Shortener](/learn/system-design-l6/url-shortener) | Already covered in L6 |
| 17 | Design a Notification System | [L6: Reliable Notification System](/learn/system-design-l6/notification-system) | Same prompt as #3 |
| 18 | Design a Distributed Messaging System | [This section](/learn/system-design-problems/distributed-messaging-system) | Building the broker; *using* one is in [L6: Message Delivery](/learn/system-design-l6/message-delivery-and-kafka) |
| 19 | Design a Scalable Chat Application | [L6: Chat Application](/learn/system-design-l6/chat-application) | Already covered in L6 |
| 20 | Design a Job Scheduler | [This section](/learn/system-design-problems/job-scheduler) | Related: [L6: Background Job Pipeline](/learn/system-design-l6/background-jobs-for-document-processing) |

## Three kinds of rounds

| Round type | Prompts | What the interviewer scores |
| --- | --- | --- |
| **Distributed systems** | API gateway, rate limiter, messaging, job scheduler, analytics, auth | Scaling, consistency, failure handling, numbers |
| **Product systems** | Jira-like tool, KB search, doc versioning, workflow automation | Data modelling, multi-tenancy, permissions, extensibility |
| **Low-level design / data modelling** | Parking lot, Snake, database design | Clean classes, correct invariants, testability, schema constraints |

For low-level design rounds, the matching foundations are in [Object-Oriented Programming](/learn/oop) and [Design Patterns](/learn/design-patterns). For data modelling, see [Database Design & Performance](/learn/databases).

## A 45-minute timing plan

```text
 0– 5 min  Clarify scope, users, must-haves, non-goals
 5–10 min  Estimates: QPS, storage, read/write ratio, peak factor
10–15 min  API + data model
15–25 min  High-level architecture, normal request path
25–38 min  Deep dive on the hard part (name it explicitly)
38–43 min  Failure modes, recovery, observability
43–45 min  Trade-offs, what changes at 10× scale
```

## Shared building blocks you will reuse

| Building block | Shows up in | Learn it in |
| --- | --- | --- |
| Idempotency keys | Workflow automation, job scheduler, messaging | [L6: Idempotent Payments](/learn/system-design-l6/idempotent-payments) |
| Transactional outbox / CDC | KB search indexing, Jira activity feed, analytics | [L6: Real-Time, Pub/Sub, Webhooks and CDC](/learn/system-design-l6/realtime-and-event-patterns) |
| Leases and fencing tokens | Job scheduler, messaging controller | [L6: Distributed Coordination](/learn/system-design-l6/distributed-coordination) |
| Per-tenant quotas | API gateway, workflow automation, rate limiter | [L6: Resilient Service Calls](/learn/system-design-l6/resilient-service-calls) |
| Sharding by tenant | Jira-like tool, KB search, auth | [L6: Caching, Consistent Hashing and Sharding](/learn/system-design-l6/data-distribution-and-caching) |
