import type { LessonSummary } from "@/lib/db";

export interface LessonGroup {
  title: string;
  description: string;
  lessons: LessonSummary[];
}

type GroupDefinition = { title: string; description: string; positions: readonly number[] };

const groupedCategories: Record<string, readonly GroupDefinition[]> = {
  ai: [
    { title: "Start Here", description: "The 15 topics, the recommended stack and a six-month schedule.", positions: [1] },
    { title: "LLM Foundations", description: "Tokens, context windows and transformers; prompt and context engineering; calling OpenAI, Claude and Gemini reliably.", positions: [2, 3, 4] },
    { title: "Knowledge: RAG and Vector Search", description: "Document processing, chunking, retrieval and reranking, then semantic and hybrid search on PostgreSQL with pgvector.", positions: [5, 6] },
    { title: "Agents, MCP and Multi-Agent Systems", description: "Agent architecture, the OpenAI Agents SDK and LangGraph, MCP servers and clients, and orchestrating multiple agents.", positions: [7, 8, 9, 10] },
    { title: "Trust: Evaluation, Security and LLMOps", description: "Hallucination and RAG evaluation, prompt injection and authorization, tracing, monitoring and cost with Langfuse.", positions: [11, 12, 13] },
    { title: "Scale: Infrastructure, System Design and Coding Agents", description: "Serving open models with vLLM, scalable AI architecture, and autonomous development with Claude Code and Codex.", positions: [14, 15, 16] },
    { title: "Capstone and Career", description: "A portfolio project that combines every topic, plus the AI Engineer to AI Solutions Architect career guide.", positions: [17] },
  ],
  "coding-standards": [
    { title: "Start Here: How to Write Code", description: "What a standard is, a step-by-step method for writing a function, and rules for errors, validation and security.", positions: [1, 2, 3] },
    { title: "Coding With AI", description: "Sixteen mistakes AI makes and their fixes, then how to prompt, set rules and review AI-written code.", positions: [4, 5] },
    { title: "OOP and Functional Programming", description: "Standards, common mistakes and solutions for each style, and how to choose or combine them.", positions: [6, 7, 8] },
    { title: "Language-Specific Mistakes and Solutions", description: "Real pitfalls with fixes in JavaScript and Node.js, TypeScript and React, Python, Go, Rust and SQL.", positions: [9, 10, 11, 12, 13, 14] },
    { title: "Put It Into Practice", description: "Formatters, linters, CI, code review and one master checklist for every change.", positions: [15] },
  ],
  career: [
    { title: "Start Here: Plan Your Search", description: "Pick a clear target role, then build a resume, LinkedIn profile and portfolio that match it.", positions: [1, 2, 3, 4] },
    { title: "Finding Opportunities", description: "The best job sites, referrals and cold outreach, and certifications that help you get shortlisted.", positions: [5, 6, 7] },
    { title: "Interview Preparation", description: "Technical rounds, behavioral answers with STAR, and smart questions to ask the interviewer.", positions: [8, 9, 10] },
    { title: "Offer and Beyond", description: "Negotiate your offer, handle follow-ups and rejection, and start strong in your first 90 days.", positions: [11, 12] },
  ],
  "system-design-l6": [
    { title: "Start Here: Learn the STAR Method", description: "Define the situation and task, explain your actions, then validate the result.", positions: [1, 12, 39] },
    { title: "Core Concepts Through Worked Scenarios", description: "Connect capacity, caching, networking and data choices to concrete user requirements.", positions: [7, 33, 8, 10, 11, 23, 24, 25, 26, 40, 38] },
    { title: "Reliability: Failure and Recovery", description: "Walk through retries, overload, coordination and regional failures without losing correctness.", positions: [2, 3, 34, 6, 35, 9, 27, 28, 36, 37, 42] },
    { title: "Architecture and Operations", description: "Use measurable outcomes to choose boundaries, analytical pipelines and safe releases.", positions: [19, 29, 30] },
    { title: "STAR Case Studies", description: "Follow a user scenario from requirements through normal requests, failures, recovery and validation.", positions: [4, 5, 13, 14, 15, 16, 17, 18, 20, 21, 22, 31, 32, 41] },
  ],
  "system-design-problems": [
    { title: "Start Here", description: "The full map of twenty prompts, which are covered in L6, and one answer structure for all of them.", positions: [1] },
    { title: "Product Systems", description: "Collaboration-product designs where data modelling, permissions and multi-tenancy are the hard parts.", positions: [2, 3, 5, 8] },
    { title: "Platform and Infrastructure", description: "Shared services every product depends on: gateways, identity, rate limits, messaging, scheduling and analytics.", positions: [4, 7, 9, 10, 11, 6] },
    { title: "Low-Level Design and Data Modelling", description: "Object-oriented and schema design rounds: clean classes, correct invariants and constraints the database enforces.", positions: [12, 13, 14] },
  ],
  aws: [
    { title: "AWS Foundations", description: "Core services every developer uses to build, deploy and secure applications.", positions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
    { title: "Advanced AWS", description: "Policy evaluation, hybrid networking, data modeling, governance, resilience, containers at scale and cost.", positions: [17, 18, 19, 20, 21, 22, 23, 24] },
    { title: "Interview Prep", description: "Short, correct answers to common AWS interview questions.", positions: [16] },
    { title: "Practical Project", description: "Hands-on labs: S3 uploads with CloudFront delivery, and a containerized app end to end on EKS with ECR, Pod Identity, RDS, ingress and CI/CD.", positions: [25, 26] },
  ],
  databases: [
    { title: "Database Design & Performance", description: "Relations, normalization, transactions, indexes, query performance and scaling.", positions: [1, 2, 3, 4, 5, 6, 7] },
    { title: "Database Interview Prep", description: "Thirty DBMS interview questions with detailed answers and SQL practice.", positions: [8, 9, 10, 11, 12] },
  ],
  "linux-devops": [
    { title: "Start Here", description: "What DevOps means and the path from git push to a live server.", positions: [1] },
    { title: "Linux Server Essentials", description: "The command line, users and permissions, processes and systemd, SSH, firewalls, Bash and cron.", positions: [2, 3, 4, 5, 6] },
    { title: "Deploying to Production", description: "Nginx with HTTPS, a step-by-step VPS deploy, Docker in production, zero-downtime releases, monitoring and backups.", positions: [7, 8, 10, 11, 12] },
    { title: "CI/CD Pipelines", description: "Pipeline design that works in any tool, GitHub Actions, and Jenkins from first Jenkinsfile to production deploys.", positions: [14, 9, 15, 16] },
    { title: "Operating Platform Services", description: "Running Kafka in production: clusters, tuning, security, monitoring, topics as code and upgrades.", positions: [17] },
    { title: "Troubleshooting & Interview Prep", description: "A step-by-step playbook for production problems and common DevOps interview questions.", positions: [13] },
  ],
  "programming-languages": [
    { title: "Start Here", description: "How to choose a programming language for the job.", positions: [1] },
    { title: "JavaScript, TypeScript & Node.js", description: "Language fundamentals, async code, TypeScript in practice, and servers with Express and NestJS.", positions: [2, 3, 4, 5, 6] },
    { title: "Python", description: "Fundamentals first, then the data model, decorators and generators, concurrency with asyncio, and professional tooling and testing.", positions: [7, 14, 15, 16, 17] },
    { title: "FastAPI", description: "A full FastAPI track: the FastAPI and Django overview, Pydantic and request handling, SQLAlchemy with Alembic, OAuth2 and JWT security, background tasks, WebSockets and streaming, then testing and deployment.", positions: [8, 30, 31, 32, 33, 34] },
    { title: "Django", description: "A full Django track: project structure, the ORM, views and forms, admin and auth, REST APIs with DRF, and production deployment.", positions: [18, 19, 20, 21, 22, 23] },
    { title: "Go", description: "Go fundamentals, goroutines and channels, and web services with Gin.", positions: [9, 10, 11] },
    { title: "Rust", description: "Ownership and borrowing, then types and traits, error handling, collections and iterators, smart pointers and concurrency, async web services with Axum, and project practices like testing, workspaces and clippy.", positions: [12, 13, 24, 25, 26, 27, 28, 29] },
  ],
  sql: [
    { title: "Beginner: Your First Queries", description: "Tables, SELECT and WHERE, creating and changing data, joins, grouping, aggregates and subqueries.", positions: [1, 2, 3, 4] },
    { title: "Intermediate: Expressive SQL", description: "CTEs and window functions, dates, strings, CASE and JSON, with solutions to classic problems.", positions: [5, 6, 7] },
    { title: "Advanced: Performance and Concurrency", description: "Indexes and EXPLAIN, transactions and isolation levels, and every kind of database lock, deadlock and safe migration.", positions: [8, 9, 10] },
    { title: "Security", description: "SQL injection, roles, privileges and row-level security, encryption, auditing and backups.", positions: [11, 12, 13] },
    { title: "Reference", description: "Dialect differences between PostgreSQL, MySQL, SQL Server and SQLite, best practices and a final self-test.", positions: [14] },
  ],
  "software-architecture": [
    { title: "Beginner Foundations", description: "Start with the core vocabulary, common application structure, and C4 diagrams for explaining a system.", positions: [1, 2, 14] },
    { title: "Intermediate Architecture Patterns", description: "Compare boundaries, domain modelling, communication styles and practical trade-offs.", positions: [3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 18, 25] },
    { title: "Advanced Domain Design", description: "Apply tactical DDD patterns to model complex business rules safely.", positions: [8] },
    { title: "AI-Era Architecture & Process", description: "Spec-driven development, the AI-Driven Development Life Cycle (AIDLC), and agent-driven architecture with patterns, guardrails and worked examples.", positions: [15, 16, 17] },
    { title: "Scale, Migration & Modern Styles", description: "Multi-tenant SaaS, strangler fig migrations, actors and reactive systems, data architectures, local-first and edge, and BFF with service mesh.", positions: [19, 20, 21, 22, 23, 24] },
  ],
};

export function groupLessons(categorySlug: string, lessons: LessonSummary[]): LessonGroup[] {
  const definitions = groupedCategories[categorySlug];
  if (!definitions) return [{ title: "Lessons", description: "", lessons }];
  const byPosition = new Map(lessons.map((lesson) => [lesson.position, lesson]));
  return definitions.map((group) => ({
    title: group.title,
    description: group.description,
    lessons: group.positions.flatMap((position) => {
      const lesson = byPosition.get(position);
      return lesson ? [lesson] : [];
    }),
  })).filter((group) => group.lessons.length > 0);
}
