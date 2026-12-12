# MaleFashion E-Commerce — Nền tảng Thương mại Điện tử Polyglot Microservices

[![MaleFashion CI](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/ci.yml/badge.svg)](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/ci.yml)
[![MaleFashion CD](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/cd.yml/badge.svg)](https://github.com/ILoveHoangDiep/malefashion-ecommerce/actions/workflows/cd.yml)
![.NET 8](https://img.shields.io/badge/.NET-8.0-512BD4?logo=dotnet&logoColor=white)
![Java 17/21](https://img.shields.io/badge/Java-17%20%7C%2021-ED8B00?logo=openjdk&logoColor=white)
![Spring Boot](https://img.shields.io/badge/Spring%20Boot-3.x-6DB33F?logo=springboot&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-Node%2020-000000?logo=nextdotjs&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Kubernetes](https://img.shields.io/badge/Kubernetes-Manifests-326CE5?logo=kubernetes&logoColor=white)

Hệ thống thương mại điện tử thời trang nam xây dựng theo kiến trúc **Polyglot Microservices**, kết hợp **.NET 8**, **Java 17/21 (Spring Boot)** và **Next.js**. Dự án áp dụng các mẫu thiết kế hệ thống phân tán thực tế gồm **Orchestration-based Saga**, **Transactional Outbox & Inbox**, **Khóa bi quan chống bán vượt tồn kho (Pessimistic Locking)**, **Contract-First (OpenAPI 3 & JSON Schema)**, **Thông báo thời gian thực qua SignalR** và **CI/CD tự động qua GitHub Actions & GHCR**.

* **Trang chủ (Live Demo):** [https://136-110-30-43.sslip.io](https://136-110-30-43.sslip.io)
* **MailHog (Hộp thư kiểm thử):** [https://mail.136-110-30-43.sslip.io](https://mail.136-110-30-43.sslip.io)

---

## 1. Kiến trúc hệ thống & Luồng Saga đặt hàng

### Điểm nổi bật về kỹ thuật
* **Database-per-Service:** Mỗi dịch vụ sở hữu cơ sở dữ liệu PostgreSQL độc lập (`identity_db`, `catalog_db`, `cart_db`, `order_db`, `inventory_db`, `payment_db`, `notification_db`), quản lý phiên bản schema qua EF Core và Flyway.
* **Điều phối giao dịch phân tán (Orchestrated Saga):** `order-service` điều phối bất đồng bộ giữa `inventory-service` và `payment-service` qua RabbitMQ bằng máy trạng thái (Saga State Machine), tự động giám sát quá hạn (deadline) và thực hiện giao dịch bù trừ (nhả giữ kho / hoàn tiền) khi có lỗi.
* **Truyền tin tin cậy (Transactional Outbox & Inbox):** Đảm bảo gửi sự kiện ít nhất một lần (at-least-once) và xử lý chống trùng lặp (idempotent) trên toàn bộ các consumer.
* **An toàn đồng thời cho kho hàng:** Sử dụng khóa bi quan (`StockItemLocker`) kết hợp cơ chế tự động hủy giữ chỗ hết hạn (`ReservationExpiryService`) để tránh bán âm tồn kho khi nhiều người đặt hàng cùng lúc.
* **Thiết kế Contract-First:** Chuẩn hóa tập trung toàn bộ đặc tả REST API (`contracts/openapi/`) và lược đồ sự kiện (`contracts/events/`).

### Sơ đồ tổng thể hệ thống

```mermaid
flowchart TB
    Client["Trình duyệt người dùng"] --> Proxy["Caddy Reverse Proxy (Auto HTTPS)"]
    Proxy --> Storefront["Storefront (Next.js)"]
    Proxy --> Gateway["API Gateway (.NET 8)"]
    Proxy --> MailUI["MailHog Web UI"]

    Storefront -->|REST / SSR| Gateway
    Storefront <-->|SignalR WebSocket| Notification

    subgraph Services ["Tầng Microservices (Polyglot)"]
        Identity["Identity Service (.NET 8)"]
        Catalog["Catalog Service (Java 17)"]
        Cart["Cart & Coupon Service (Java 17)"]
        Order["Order Service — Saga Orchestrator (Java 21)"]
        Inventory["Inventory Service (Java 21)"]
        Payment["Payment Service (Java 21)"]
        Notification["Notification Service (.NET 8)"]
    end

    Gateway --> Identity & Catalog & Cart & Order & Inventory & Notification
    Order -->|Xác thực đồng bộ| Cart & Catalog

    subgraph Infra ["Hạ tầng & Giám sát"]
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

### Luồng tuần tự Checkout Saga

```mermaid
sequenceDiagram
    actor User as Khách hàng
    participant Order as Order Service
    participant Cart as Cart & Coupon
    participant Catalog as Catalog
    participant Inv as Inventory
    participant Pay as Payment
    participant Notif as Notification

    User->>Order: POST /api/v1/orders/checkout
    Order->>Cart: Kiểm tra giỏ hàng & mã giảm giá
    Order->>Catalog: Lấy giá & thông tin biến thể chuẩn xác
    Order-->>User: 201 Created (Trạng thái: PENDING)
    Order->>Notif: Sự kiện order.created (SignalR + Email)

    Order->>Inv: Lệnh inventory.reserve-stock (Giữ hàng)
    alt Đủ tồn kho
        Inv-->>Order: Sự kiện inventory.stock-reserved
        Order->>Pay: Lệnh payment.process-payment (Thanh toán)
        alt Thanh toán thành công
            Pay-->>Order: Sự kiện payment.succeeded
            Order->>Inv: Lệnh inventory.commit-stock (Trừ kho thật)
            Inv-->>Order: Sự kiện inventory.stock-committed
            Order->>Cart: Sự kiện order.confirmed (Xóa giỏ & ghi nhận mã giảm giá)
            Order->>Notif: Sự kiện order.confirmed (SignalR + Email)
        else Thanh toán thất bại / Quá hạn
            Pay-->>Order: Sự kiện payment.failed
            Order->>Inv: Lệnh inventory.release-stock (Bù trừ: Nhả kho)
            Inv-->>Order: Sự kiện inventory.stock-released
            Order->>Notif: Sự kiện order.cancelled (SignalR + Email)
        end
    else Hết hàng
        Inv-->>Order: Sự kiện inventory.stock-reservation-failed
        Order->>Notif: Sự kiện order.cancelled (SignalR + Email)
    end
```

---

## 2. Danh sách dịch vụ & Thành phần hạ tầng

| Thành phần | Công nghệ | Vai trò chính | Lưu trữ & Hàng đợi |
| :--- | :--- | :--- | :--- |
| **api-gateway** | .NET 8 | Cổng vào thống nhất, định tuyến và chuyển tiếp yêu cầu | — |
| **identity-service** | .NET 8, EF Core | Đăng ký, đăng nhập, cấp phát JWT & refresh token băm (hash) | PostgreSQL (`identity_db`) |
| **catalog-service** | Java 17, Spring Boot | Quản lý danh mục, sản phẩm nam, biến thể SKU, bộ nhớ đệm, ảnh | PostgreSQL, Redis, MinIO |
| **cart-coupon-service** | Java 17, Spring Boot | Quản lý giỏ hàng, kiểm tra & ghi nhận lượt dùng mã giảm giá | Redis, PostgreSQL, RabbitMQ |
| **order-service** | Java 21, Spring Boot | Xử lý đặt hàng, Saga State Machine, Outbox/Inbox, giám sát timeout | PostgreSQL, RabbitMQ |
| **inventory-service** | Java 21, Spring Boot | Quản lý tồn kho, giữ hàng theo TTL, khóa bi quan, Outbox/Inbox | PostgreSQL, Redis, RabbitMQ |
| **payment-service** | Java 21, Spring Boot | Xử lý thanh toán & hoàn tiền bất đồng bộ (hỗ trợ kịch bản mock) | PostgreSQL, RabbitMQ |
| **notification-service** | .NET 8, SignalR | Đẩy thông báo thời gian thực (`NotificationHub`) & gửi email SMTP | PostgreSQL, RabbitMQ, MailHog |
| **storefront** | Next.js (Node 20) | Giao diện mua sắm thời trang nam & hiển thị thông báo SignalR | API Gateway, SignalR Hub |
| **Hạ tầng nền** | Compose / K8s | PostgreSQL 16, Redis, RabbitMQ, MinIO, Jaeger, MailHog | Khởi tạo tự động qua `scripts/` & `deploy/` |

---

## 3. Cấu trúc mã nguồn

```text
malefashion-ecommerce/
├── .github/workflows/
│   ├── ci.yml                     # Build .NET 8, Java 17/21, Next.js; kiểm tra Compose & K8s
│   └── cd.yml                     # Build/push image lên GHCR, SSH deploy & rollback theo tag
├── contracts/                     # Đặc tả OpenAPI 3, JSON Schema sự kiện & dữ liệu seed SKU
├── deploy/
│   ├── docker-compose/            # Cấu hình infra, full (build local) & prod (image GHCR)
│   ├── k8s/                       # Manifest triển khai Kubernetes (base, infra, services)
│   └── rabbitmq/                  # Định nghĩa sẵn exchange, queue, DLQ & binding
├── docs/architecture/             # Tài liệu thiết kế caching & lưu trữ đối tượng
├── scripts/                       # Script khởi tạo đa DB, MinIO bucket & sinh dữ liệu seed
└── src/
    ├── gateways/api-gateway/      # .NET 8 API Gateway
    ├── services/                  # 7 dịch vụ nghiệp vụ (.NET 8 & Java 17/21)
    └── web/storefront/            # Ứng dụng web Next.js (standalone)
```

---

## 4. Hướng dẫn cài đặt & Chạy Local

**Yêu cầu:** Đã cài đặt **Docker** và **Docker Compose v2+**.

```bash
git clone [https://github.com/ILoveHoangDiep/malefashion-ecommerce.git](https://github.com/ILoveHoangDiep/malefashion-ecommerce.git)
cd malefashion-ecommerce

# Lần chạy đầu tiên trên DB trống (bật seed 60 biến thể SKU vào inventory_db):
INVENTORY_SEED_ENABLED=true docker compose \
  -f deploy/docker-compose/docker-compose.infra.yml \
  -f deploy/docker-compose/docker-compose.full.yml \
  up -d --build

# Các lần khởi động lại sau (giữ nguyên dữ liệu DB, không chạy lại seed):
docker compose \
  -f deploy/docker-compose/docker-compose.infra.yml \
  -f deploy/docker-compose/docker-compose.full.yml \
  up -d
```

* **Địa chỉ truy cập Local:** Storefront `http://localhost:3000` | API Gateway `http://localhost:7000` | RabbitMQ `http://localhost:15672` (`guest`/`guest`) | MinIO `http://localhost:9001` (`minioadmin`/`minioadminpassword`) | MailHog `http://localhost:8025` | Jaeger `http://localhost:16686`.
* **Kiểm thử luồng đặt hàng:** Áp mã giảm giá `WELCOME20` tại bước thanh toán và chọn các kịch bản giả lập (`SUCCESS`, `FAILED` hoặc `TIMEOUT`) để kiểm chứng cả luồng xác nhận đơn lẫn luồng bù trừ Saga.

---

## 5. Quy trình CI/CD, Production & Kubernetes

* **CI (`ci.yml`):** Tự động chạy trên mỗi lần push/PR vào `main` — biên dịch 3 dịch vụ .NET 8, đóng gói 5 dịch vụ Java (có cache Maven & cơ chế retry chống giới hạn tần suất), build Next.js, kiểm tra cú pháp Docker Compose và xác thực manifest Kubernetes bằng `kubeconform`.
* **CD (`cd.yml`):** Tự động kích hoạt sau khi CI xanh trên `main` — build song song 9 Docker image đẩy lên `ghcr.io/ilovehoangdiep/malefashion-<service>:sha-<commit>` và `:latest`, sau đó SSH vào máy ảo Ubuntu trên Google Cloud (đứng sau Caddy tự động cấp HTTPS) để pull image mới và khởi động lại container mà không ảnh hưởng dữ liệu PostgreSQL.
* **Rollback nhanh theo phiên bản:** Chạy thủ công workflow **MaleFashion CD** (`workflow_dispatch`) và điền tag cũ (ví dụ `sha-be5364c`) vào ô `rollback_tag` để khôi phục toàn bộ cụm dịch vụ mà không cần build lại.
* **GitHub Secrets bắt buộc:** `VM_HOST`, `VM_USER`, `VM_SSH_KEY`, `PUBLIC_BASE_URL`.
* **Triển khai Kubernetes:** Xem hướng dẫn đầy đủ cho cụm K8s tại [`deploy/k8s/README.md`](deploy/k8s/README.md).

---

## 6. Kiểm thử & Tài liệu chi tiết

```bash
# Chạy unit test & integration test (ví dụ cho các dịch vụ Java)
cd src/services/catalog-service && mvn test
cd src/services/inventory-service && ./mvnw test
cd src/services/order-service && ./mvnw test
```

* [Tổng quan Contract API & Sự kiện](contracts/README.md) | [Kiến trúc Caching & Object Storage](docs/architecture/caching-and-storage.md) | [Hướng dẫn Kubernetes](deploy/k8s/README.md)
* Tài liệu từng dịch vụ: [Catalog Service](src/services/catalog-service/README.md) | [Cart & Coupon Service](src/services/cart-coupon-service/README.md) | [Inventory Service](src/services/inventory-service/README.md) | [Order Service](src/services/order-service/README.md)
