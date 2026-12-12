# MaleFashion E-Commerce — Polyglot Microservices Platform

[![MaleFashion CI](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/ci.yml/badge.svg)](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/ci.yml)
[![MaleFashion CD](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/cd.yml/badge.svg)](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/cd.yml)
![.NET 8](https://img.shields.io/badge/.NET-8.0-512BD4?logo=dotnet&logoColor=white)
![Java 17/21](https://img.shields.io/badge/Java-17%20%7C%2021-ED8B00?logo=openjdk&logoColor=white)
![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.x-6DB33F?logo=springboot&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-Node%2020-000000?logo=nextdotjs&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Kubernetes](https://img.shields.io/badge/Kubernetes-Manifests-326CE5?logo=kubernetes&logoColor=white)

A production-oriented **polyglot microservices e-commerce platform** for menswear retail built with **.NET 8**, **Java 17/21 (Spring Boot)**, and **Next.js**. The platform implements **Orchestration-based Saga**, **Transactional Outbox & Inbox**, **Pessimistic Stock Locking**, **Contract-First API & Event Schemas**, **Real-time SignalR Notifications**, and **Automated CI/CD via GitHub Actions & GHCR**.

* **Live Storefront:** [https://136-110-30-43.sslip.io](https://136-110-30-43.sslip.io)
* **MailHog Sandbox:** [https://mail.136-110-30-43.sslip.io](https://mail.136-110-30-43.sslip.io)

---

## 1. Architecture & Checkout Saga

### Core Engineering Patterns
* **Database-per-Service:** Dedicated PostgreSQL schemas (`identity_db`, `catalog_db`, `cart_db`, `order_db`, `inventory_db`, `payment_db`, `notification_db`) managed via EF Core and Flyway migrations.
* **Orchestrated Saga & Compensation:** `order-service` coordinates `inventory-service` and `payment-service` asynchronously over RabbitMQ with deterministic state transitions, deadline timeouts, and automatic stock release/refund rollbacks.
* **Transactional Outbox & Inbox:** Guarantees at-least-once event publishing and idempotent message processing across services.
* **Concurrency-Safe Inventory:** Uses pessimistic locking (`StockItemLocker`) and TTL-based reservation expiration (`ReservationExpiryService`) to prevent overselling.
* **Contract-First Specs:** Shared OpenAPI 3 definitions (`contracts/openapi/`) and JSON Schema event envelopes (`contracts/events/`).

### System Topology

```mermaid
flowchart TB
    Client["Browser"] --> Proxy["Caddy Reverse Proxy (Auto HTTPS)"]
    Proxy --> Storefront["Storefront (Next.js)"]
    Proxy --> Gateway["API Gateway (.NET 8)"]
    Proxy --> MailUI["MailHog UI"]

    Storefront -->|REST / SSR| Gateway
    Storefront <-->|SignalR WebSocket| Notification

    subgraph Services ["Polyglot Microservices"]
        Identity["Identity (.NET 8)"]
        Catalog["Catalog (Java 17)"]
        Cart["Cart & Coupon (Java 17)"]
        Order["Order / Saga Orchestrator (Java 21)"]
        Inventory["Inventory (Java 21)"]
        Payment["Payment (Java 21)"]
        Notification["Notification (.NET 8)"]
    end

    Gateway --> Identity & Catalog & Cart & Order & Inventory & Notification
    Order -->|Sync Validation| Cart & Catalog

    subgraph Infra ["Infrastructure & Observability"]
        PG[("PostgreSQL 16")]
        Redis[("Redis")]
        RMQ(("RabbitMQ"))
        MinIO[("MinIO")]
        MailHog["MailHog (SMTP)"]
        Jaeger["Jaeger (Tracing)"]
    end

    Identity & Order & Payment --> PG
    Catalog --> PG & Redis & MinIO
    Cart & Inventory --> PG & Redis
    Notification --> PG & MailHog
    Order & Inventory & Payment <--> RMQ
    RMQ --> Cart & Notification
```

### Order Checkout Saga Sequence

```mermaid
sequenceDiagram
    actor User
    participant Order as Order Service
    participant Cart as Cart & Coupon
    participant Catalog as Catalog
    participant Inv as Inventory
    participant Pay as Payment
    participant Notif as Notification

    User->>Order: POST /api/v1/orders/checkout
    Order->>Cart: Validate cart & coupon
    Order->>Catalog: Fetch authoritative variant snapshot
    Order-->>User: 201 Created (PENDING)
    Order->>Notif: order.created (SignalR + Email)

    Order->>Inv: Command: inventory.reserve-stock
    alt Stock Reserved
        Inv-->>Order: Event: inventory.stock-reserved
        Order->>Pay: Command: payment.process-payment
        alt Payment Succeeded
            Pay-->>Order: Event: payment.succeeded
            Order->>Inv: Command: inventory.commit-stock
            Inv-->>Order: Event: inventory.stock-committed
            Order->>Cart: Event: order.confirmed (clear cart & track coupon)
            Order->>Notif: Event: order.confirmed (SignalR + Email)
        else Payment Failed / Timeout
            Pay-->>Order: Event: payment.failed
            Order->>Inv: Command: inventory.release-stock (Compensate)
            Inv-->>Order: Event: inventory.stock-released
            Order->>Notif: Event: order.cancelled (SignalR + Email)
        end
    else Out of Stock
        Inv-->>Order: Event: inventory.stock-reservation-failed
        Order->>Notif: Event: order.cancelled (SignalR + Email)
    end
```

---

## 2. Services & Infrastructure

| Component | Stack / Engine | Role | Data & Messaging |
| :--- | :--- | :--- | :--- |
| **api-gateway** | .NET 8 | Unified API entry point & request routing | — |
| **identity-service** | .NET 8, EF Core | Registration, login, JWT & hashed refresh tokens | PostgreSQL (`identity_db`) |
| **catalog-service** | Java 17, Spring Boot | Categories, menswear products, variants, caching, media | PostgreSQL, Redis, MinIO |
| **cart-coupon-service** | Java 17, Spring Boot | Cart operations, coupon validation & usage tracking | Redis, PostgreSQL, RabbitMQ |
| **order-service** | Java 21, Spring Boot | Checkout API, Saga State Machine, Outbox/Inbox, deadlines | PostgreSQL, RabbitMQ |
| **inventory-service** | Java 21, Spring Boot | Stock reservations, locking, expiry, Outbox/Inbox | PostgreSQL, Redis, RabbitMQ |
| **payment-service** | Java 21, Spring Boot | Async payment & refund processor (mock scenarios) | PostgreSQL, RabbitMQ |
| **notification-service** | .NET 8, SignalR | Real-time SignalR push (`NotificationHub`) & SMTP emails | PostgreSQL, RabbitMQ, MailHog |
| **storefront** | Next.js (Node 20) | Standalone menswear storefront & SignalR live alerts | API Gateway, SignalR Hub |
| **Infrastructure** | Compose / K8s | PostgreSQL 16, Redis, RabbitMQ, MinIO, Jaeger, MailHog | Pre-seeded via `scripts/` & `deploy/` |

---

## 3. Repository Structure

```text
malefashion-ecommerce/
├── .github/workflows/
│   ├── ci.yml                     # .NET 8, Java 17/21, Next.js, Compose & K8s validation
│   └── cd.yml                     # GHCR image build/push, SSH deploy & tag rollback
├── contracts/                     # OpenAPI 3 specs, JSON Schema events & variant seed data
├── deploy/
│   ├── docker-compose/            # infra, full (local build) & prod (GHCR overrides)
│   ├── k8s/                       # Kubernetes manifests (base, infra, services)
│   └── rabbitmq/                  # Pre-configured exchanges, queues, DLQs & bindings
├── docs/architecture/             # Caching, object storage & architecture notes
├── scripts/                       # Multi-DB init, MinIO bucket seeding & seed generator
└── src/
    ├── gateways/api-gateway/      # .NET 8 API Gateway
    ├── services/                  # 7 microservices (.NET 8 & Java 17/21)
    └── web/storefront/            # Next.js standalone frontend
```

---

## 4. Quick Start (Local Development)

**Prerequisites:** Docker & Docker Compose v2+.

```bash
git clone [https://github.com/ILoveHoangDiep/malefashion-ecommerce.git](https://github.com/ILoveHoangDiep/malefashion-ecommerce.git)
cd malefashion-ecommerce

# First run on a fresh database (seeds 60 SKU variants into inventory_db once):
INVENTORY_SEED_ENABLED=true docker compose \
  -f deploy/docker-compose/docker-compose.infra.yml \
  -f deploy/docker-compose/docker-compose.full.yml \
  up -d --build

# Subsequent restarts (keeps existing database state without re-seeding):
docker compose \
  -f deploy/docker-compose/docker-compose.infra.yml \
  -f deploy/docker-compose/docker-compose.full.yml \
  up -d
```

* **Local URLs:** Storefront `http://localhost:3000` | API Gateway `http://localhost:7000` | RabbitMQ `http://localhost:15672` (`guest`/`guest`) | MinIO `http://localhost:9001` (`minioadmin`/`minioadminpassword`) | MailHog `http://localhost:8025` | Jaeger `http://localhost:16686`.
* **Demo Checkout:** Apply coupon `WELCOME20` and select mock payment scenarios (`SUCCESS`, `FAILED`, or `TIMEOUT`) to test both confirmation and Saga compensation flows.

---

## 5. CI/CD, Production & Kubernetes

* **CI (`ci.yml`):** Runs on every push/PR to `main` — builds all 3 .NET services, 5 Java services (with Maven caching and rate-limit retries), Next.js storefront, Docker Compose syntax checks, and Kubernetes manifest validation via `kubeconform`.
* **CD (`cd.yml`):** Automatically triggers after CI passes on `main` — builds and pushes all 9 images to `ghcr.io/ilovehoangdiep/malefashion-<service>:sha-<commit>` and `:latest`, SSH deploys onto the Google Cloud VM behind Caddy HTTPS without touching persistent DB volumes, and runs post-deploy health checks.
* **Instant Rollback:** Trigger **MaleFashion CD** manually (`workflow_dispatch`) and pass an older tag (e.g., `sha-be5364c`) into `rollback_tag` to roll back immediately without rebuilding.
* **Required GitHub Secrets:** `VM_HOST`, `VM_USER`, `VM_SSH_KEY`, `PUBLIC_BASE_URL`.
* **Kubernetes:** Ready-to-apply manifests for `base`, `infra`, and `services` live in [`deploy/k8s/README.md`](deploy/k8s/README.md).

---

## 6. Testing & Documentation

```bash
# Run unit & integration tests (example)
cd src/services/catalog-service && mvn test
cd src/services/inventory-service && ./mvnw test
cd src/services/order-service && ./mvnw test
```

* [API & Event Contracts](contracts/README.md) | [Caching & Storage Architecture](docs/architecture/caching-and-storage.md) | [Kubernetes Guide](deploy/k8s/README.md)
* Service Docs: [Catalog](src/services/catalog-service/README.md) | [Cart & Coupon](src/services/cart-coupon-service/README.md) | [Inventory](src/services/inventory-service/README.md) | [Order](src/services/order-service/README.md)
