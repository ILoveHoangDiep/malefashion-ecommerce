# order-service

Order-service là **Saga Orchestrator** của luồng checkout trong hệ thống MaleFashion. Service tạo đơn
từ giỏ hiện tại, điều phối inventory-service (giữ/chốt/nhả kho) và payment-service (thu tiền/hoàn tiền)
qua RabbitMQ, rồi ghi event bằng **Transactional Outbox**. Service chạy cổng `8084`, dùng PostgreSQL
`order_db`, mọi thời gian lưu và trả ra đều là UTC.

- Java 21, Spring Boot 3.5.16, Maven wrapper.
- REST theo `contracts/openapi/order-api.yaml`; message theo `contracts/events/`.
- Topology RabbitMQ do `deploy/rabbitmq/definitions.json` tạo, service **không** tự khai báo.
- Chỉ mở `health,info` trên Actuator; không lộ cấu hình, stack trace hay thông tin cá nhân.

## 1. Tổng quan

### 1.1. Trách nhiệm

| Việc | Cách làm |
|---|---|
| Tạo đơn | Đọc giỏ từ cart-coupon-service, đọc giá từ catalog-service, tính tiền, ghi `orders` + `order_items` + idempotency + outbox trong **một transaction** |
| Điều phối saga | Gửi command qua `malefashion.commands`, nhận 8 loại event qua `order-service.saga.events` |
| Chống trùng | `Idempotency-Key` cho checkout, inbox `processed_messages (consumer, message_id)` cho event |
| Không mất message | Outbox PENDING/SENT, publisher confirm + return, retry có backoff rồi DLQ |
| Hạn chờ | Deadline scanner xử lý timeout reservation/payment, retry commit/refund, cảnh báo commit chưa xác nhận |
| Vận hành | Graceful shutdown, retention cleaner, health/readiness/liveness, log có `traceId` và `userId` |

### 1.2. Thành phần dữ liệu

`orders`, `order_items`, `checkout_idempotency`, `outbox_events`, `processed_messages` (Flyway
`V1__init.sql`, `V2__commit_deadline.sql`). Các cột deadline có partial index riêng để scanner không
quét toàn bảng.

## 2. Kiến trúc

```mermaid
flowchart LR
    Store[Storefront] --> Gateway[API Gateway]
    Gateway -->|REST + header danh tính| Order[order-service :8084]

    Order -->|GET /internal/v1/carts/{userId}| Cart[cart-coupon-service]
    Order -->|POST /internal/v1/variants/batch| Catalog[catalog-service]
    Order --> DB[(PostgreSQL order_db)]

    Order -->|command| MQ[(RabbitMQ)]
    MQ -->|inventory.reserve-stock<br/>inventory.commit-stock<br/>inventory.release-stock| Inventory[inventory-service]
    MQ -->|payment.process-payment<br/>payment.refund-payment| Payment[payment-service]
    Inventory -->|inventory.* events| MQ
    Payment -->|payment.* events| MQ
    MQ -->|order-service.saga.events| Order
    MQ -->|order.created / order.confirmed / order.cancelled| Others[notification-service<br/>cart-coupon-service]

    Order --> Actuator[/actuator/health/]
```

- Order-service là nguồn sự thật của trạng thái đơn; inventory/payment chỉ phản hồi command.
- Giá đơn lấy từ **catalog**, không tin giá trong giỏ; giảm giá lấy từ cart; phí ship lấy từ cấu hình.
- Gateway xác thực JWT và inject `X-User-Id`, `X-User-Email`, `X-User-Roles`, `X-Trace-Id`,
  `X-Caller-Service`, `X-Internal-Api-Key`. Gọi trực tiếp service phải tự gửi đủ header.

## 3. State machine

### 3.1. Trạng thái

`OrderStatus`: `PENDING` → `CONFIRMED` hoặc `CANCELLED`/`FAILED`.
`SagaStep`: `AWAITING_RESERVATION`, `AWAITING_PAYMENT`, `AWAITING_COMMIT`, `AWAITING_RELEASE`,
`AWAITING_REFUND`, `DONE`.
`RefundState`: `NONE`, `REQUESTED`, `REFUNDED`, `REFUND_FAILED`.
`CancelReason`: `OUT_OF_STOCK`, `PAYMENT_FAILED`, `SAGA_TIMEOUT`, `STOCK_COMMIT_FAILED`.

### 3.2. Chuyển trạng thái chính

| Event nhận | Điều kiện | Kết quả | Hành động |
|---|---|---|---|
| `inventory.stock-reserved` | PENDING/AWAITING_RESERVATION | AWAITING_PAYMENT | gửi `payment.process-payment` |
| `inventory.stock-reservation-failed` | PENDING/AWAITING_RESERVATION | CANCELLED/OUT_OF_STOCK, DONE | phát `order.cancelled` |
| `payment.succeeded` | PENDING/AWAITING_PAYMENT | AWAITING_COMMIT | gửi `inventory.commit-stock` (eventId cố định) |
| `payment.failed` | PENDING/AWAITING_PAYMENT | AWAITING_RELEASE, pending reason PAYMENT_FAILED | gửi `inventory.release-stock` |
| `inventory.stock-committed` | PENDING/AWAITING_COMMIT | CONFIRMED, DONE | phát `order.confirmed` |
| `inventory.stock-commit-failed` | PENDING/AWAITING_COMMIT | AWAITING_REFUND | gửi `payment.refund-payment` |
| `inventory.stock-released` | PENDING/AWAITING_RELEASE | CANCELLED theo pending reason, DONE | phát `order.cancelled` |
| `payment.refunded` | REFUND_REQUESTED + AWAITING_REFUND | CANCELLED/STOCK_COMMIT_FAILED, DONE | phát `order.cancelled` |
| `payment.refunded` | REFUND_REQUESTED + đơn FAILED đã bỏ chờ commit | giữ FAILED | chỉ đóng sổ refund, không phát event |
| Timeout reservation/payment | quá `sagaDeadlineAt` | hủy hoặc chuyển AWAITING_RELEASE | `order.cancelled` hoặc release |
| Timeout release | quá compensation deadline | CANCELLED, DONE | `order.cancelled` + log `STOCK_RELEASE_TIMEOUT` |
| Timeout commit | quá commit deadline, còn lượt | gửi lại **cùng** `commit_command_event_id` | backoff ×2 |
| Hết lượt commit | quá `commitMaxRetries` | `FAILED`, `saga_step=DONE`, `commit_unconfirmed=true`, không phát `order.cancelled`; `stock-committed` muộn thì về `CONFIRMED` | log `COMMIT_RETRY_EXHAUSTED` |
| Commit đến muộn | `commit_unconfirmed` + FAILED | CONFIRMED | `order.confirmed` + log `COMMIT_CONFIRMED_AFTER_DEADLINE` |
| Hết lượt refund | quá `refundMaxRetries` | `refund_state=REFUND_FAILED`; nếu đang AWAITING_REFUND thì FAILED | log `REFUND_RETRY_EXHAUSTED` |
| Payment đến muộn sau timeout | đơn đã hủy do SAGA_TIMEOUT hoặc đang chờ release | giữ nguyên, `refund_state=REQUESTED` | gửi `payment.refund-payment` |

Mọi event lặp lại hoặc không áp dụng được đều trả `IGNORED`, không ném exception. Event lạ, JSON hỏng,
thiếu field hoặc sai enum bị `AmqpRejectAndDontRequeueException` → vào DLQ ngay.

## 4. Luồng thành công và bồi hoàn

### 4.1. Happy path

1. Storefront `POST /api/v1/orders/checkout` kèm `Idempotency-Key` (UUID).
2. Order-service đọc cart (user, cartId, currency VND, item), đọc catalog (giá, sku, size, color,
   active), tính `subtotal = giá catalog × quantity`, `total = subtotal - discount + shippingFee`.
3. Trong một transaction: ghi order PENDING, order items, idempotency record, outbox `order.created`
   và `inventory.reserve-stock`.
4. Outbox publisher gửi command; inventory trả `inventory.stock-reserved`.
5. Order-service gửi `payment.process-payment`; payment trả `payment.succeeded`.
6. Order-service gửi `inventory.commit-stock`; inventory trả `inventory.stock-committed`.
7. Order CONFIRMED, phát `order.confirmed` cho notification và cart.

Outbox dùng `publisher-confirm-type=correlated`, `publisher-returns=true`, `mandatory=true`; message
không route được hoặc không được confirm sẽ không bị đánh SENT.

### 4.2. Bồi hoàn

- **Hết hàng**: `inventory.stock-reservation-failed` → CANCELLED/OUT_OF_STOCK, không có gì để nhả.
- **Thanh toán thất bại**: `payment.failed` → release stock → `inventory.stock-released` → CANCELLED/
  PAYMENT_FAILED. Nếu release quá hạn, đơn vẫn bị hủy với pending reason và log cảnh báo.
- **Commit thất bại**: đã thu tiền nhưng kho không chốt được → refund → `payment.refunded` → CANCELLED/
  STOCK_COMMIT_FAILED.
- **Payment đến muộn sau timeout**: đơn đã hủy, tiền đã thu → gửi refund; refund chỉ đóng sổ, không phát
  thêm `order.cancelled`.
- **Commit đến muộn**: đơn đã FAILED vì hết lượt chờ, inventory xác nhận muộn → CONFIRMED và phát
  `order.confirmed`, log `COMMIT_CONFIRMED_AFTER_DEADLINE`.

## 5. REST API

Base path `/api/v1/orders`, nội dung `application/json`; lỗi trả `application/problem+json`.

| Method | Path | Ý nghĩa | Thành công |
|---|---|---|---|
| POST | `/checkout` | Tạo đơn từ giỏ hiện tại | `201` order PENDING; replay cùng key/body → `200` + `Idempotent-Replayed: true` |
| GET | `/{orderId}` | Xem chi tiết đơn của chính mình (ADMIN xem được đơn người khác) | `200` OrderResponse |
| GET | `/` | Danh sách đơn của chính mình, `page` mặc định 0, `size` mặc định 20 (1..100), `sort=createdAt,desc` | `200` OrderPageResponse |

### 5.1. Header

| Header | Bắt buộc | Ghi chú |
|---|---|---|
| `X-Internal-Api-Key` | có | so sánh constant-time với `ORDER_INTERNAL_API_KEY` |
| `X-Caller-Service` | có | `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$` |
| `X-User-Id` | có | UUID |
| `X-User-Email` | chỉ POST `/checkout` | không log, không trả lại |
| `X-User-Roles` | không | rỗng, `CUSTOMER` hoặc `ADMIN`; role khác → 403 |
| `X-Trace-Id` | không | 32 hex thường; sai/thiếu thì service tự sinh |
| `Idempotency-Key` | POST `/checkout` | UUID; cùng key + body khác → 409 |

Body checkout: `cartId`, `couponCode` (tuỳ chọn), `shippingAddress` (`recipientName`, `phone` 9-11 số,
`addressLine`, `ward`, `district`, `city`), `paymentMethod=MOCK_CARD`, `mockPaymentScenario` (chỉ có
tác dụng khi `ORDER_MOCK_SCENARIO_ENABLED=true`).

### 5.2. Mã lỗi

| HTTP | Code | Khi nào |
|---|---|---|
| 400 | `VALIDATION_ERROR`, `MISSING_IDEMPOTENCY_KEY`, `INVALID_PAGE_SIZE`, `MOCK_PAYMENT_NOT_ALLOWED` | body/header/query sai |
| 401 | `INVALID_INTERNAL_API_KEY`, `MISSING_USER_CONTEXT`, `MISSING_USER_EMAIL` | thiếu/sai danh tính |
| 403 | `FORBIDDEN` | role không phải CUSTOMER/ADMIN |
| 404 | `ORDER_NOT_FOUND`, `CART_NOT_FOUND` | không có đơn/giỏ, hoặc đơn của người khác |
| 409 | `IDEMPOTENCY_KEY_REUSED`, `CART_EMPTY`, `CART_CHANGED`, `VARIANT_UNAVAILABLE` | xung đột nghiệp vụ |
| 422 | `COUPON_INVALID` | coupon bị cart-coupon-service từ chối |
| 503 | `SERVICE_UNAVAILABLE` | cart lỗi mạng/5xx sau 3 lần thử; catalog lỗi mạng/5xx; dữ liệu upstream không hợp lệ |
| 500 | `INTERNAL_ERROR` | lỗi không mong đợi; body không chứa message nội bộ hay stack trace |

`ProblemDetail` gồm `type`, `title`, `status`, `detail`, `instance`, `code`, `traceId`, `timestamp`,
`errors[]`.

## 6. Messaging

### 6.1. Envelope

Mọi message dùng envelope chung: `eventId`, `eventType`, `eventVersion`, `occurredAt` (ISO-8601 UTC
mili-giây), `producer`, `correlationId` (= `orderId`), `traceId` (32 hex thường), `payload`. AMQP
`messageId = eventId`, `type = eventType`, header `x-event-version`, `traceparent` dạng
`00-<traceId>-<spanId>-01`.

### 6.2. Command service phát (exchange `malefashion.commands`)

| Routing key | Queue đích | Khi nào |
|---|---|---|
| `inventory.reserve-stock` | `inventory-service.commands` | sau khi tạo đơn |
| `inventory.commit-stock` | `inventory-service.commands` | sau `payment.succeeded`; retry dùng lại eventId |
| `inventory.release-stock` | `inventory-service.commands` | payment thất bại, timeout reservation/payment, reservation đến muộn |
| `payment.process-payment` | `payment-service.commands` | sau `inventory.stock-reserved` |
| `payment.refund-payment` | `payment-service.commands` | commit thất bại, payment đến muộn; retry dùng lại eventId |

### 6.3. Event service phát (exchange `malefashion.events`)

| Routing key | Queue đích |
|---|---|
| `order.created` | `notification-service.events`, `cart-coupon-service.events` |
| `order.confirmed` | `notification-service.events`, `cart-coupon-service.events` |
| `order.cancelled` | `notification-service.events`, `cart-coupon-service.events` |

### 6.4. Event service nhận (queue `order-service.saga.events`)

`inventory.stock-reserved`, `inventory.stock-reservation-failed`, `inventory.stock-committed`,
`inventory.stock-commit-failed`, `inventory.stock-released`, `payment.succeeded`, `payment.failed`,
`payment.refunded`. Mọi type khác là lỗi vĩnh viễn.

- Inbox dedupe theo `(consumer, message_id)` trong cùng transaction với thay đổi trạng thái.
- Retry tối đa `ORDER_MESSAGE_MAX_ATTEMPTS` (mặc định 3), backoff 500ms ×2, tối đa 5s; hết lượt →
  `order-service.saga.events.dlq`.
- Header `type` và `payload.eventType` phải khớp; `payload.orderId` phải khớp `correlationId`.

## 7. Cấu hình

Biến **không có default** thì thiếu biến service không khởi động và log nêu đúng tên biến (không nêu
giá trị). Không commit giá trị thật; dùng biến môi trường hoặc secret manager.

### 7.1. Bắt buộc

| Biến | Ý nghĩa |
|---|---|
| `POSTGRES_HOST` | host PostgreSQL |
| `POSTGRES_PASSWORD` | mật khẩu PostgreSQL |
| `RABBITMQ_HOST` | host RabbitMQ |
| `RABBITMQ_USER` | user RabbitMQ |
| `RABBITMQ_PASSWORD` | mật khẩu RabbitMQ |
| `ORDER_INTERNAL_API_KEY` | internal key dùng cho REST và gọi cart/catalog |
| `ORDER_CART_BASE_URL` | base URL cart-coupon-service, ví dụ `http://localhost:8083` |
| `ORDER_CATALOG_BASE_URL` | base URL catalog-service, ví dụ `http://localhost:8082` |

### 7.2. Có default

| Biến | Default | Ý nghĩa |
|---|---|---|
| `ORDER_SERVICE_PORT` | `8084` | cổng HTTP |
| `POSTGRES_PORT` | `5432` | cổng PostgreSQL |
| `POSTGRES_USER` | `postgres` | user PostgreSQL |
| `ORDER_DB_NAME` | `order_db` | database |
| `RABBITMQ_PORT` | `5672` | cổng AMQP |
| `RABBITMQ_VHOST` | `/` | virtual host |
| `ORDER_SHUTDOWN_TIMEOUT` | `30s` | thời gian tối đa mỗi phase shutdown |
| `ORDER_SAGA_TIMEOUT` | `PT10M` | hạn chờ reservation/payment |
| `ORDER_COMPENSATION_TIMEOUT` | `PT2M` | hạn chờ release |
| `ORDER_COMMIT_TIMEOUT` | `PT1M` | hạn chờ lần gửi commit đầu |
| `ORDER_COMMIT_MAX_RETRIES` | `2` | số lần gửi lại commit |
| `ORDER_COMMIT_RETRY_BACKOFF` | `PT30S` | backoff lần gửi lại đầu |
| `ORDER_COMMIT_RETRY_BACKOFF_MULTIPLIER` | `2.0` | hệ số backoff |
| `ORDER_REFUND_MAX_RETRIES` | `2` | số lần gửi lại refund |
| `ORDER_REFUND_RETRY_BACKOFF` | `PT1M` | backoff refund lần đầu |
| `ORDER_REFUND_RETRY_BACKOFF_MULTIPLIER` | `2.0` | hệ số backoff refund |
| `ORDER_SHIPPING_FEE` | `30000.00` | phí ship (VND) |
| `ORDER_TIMEOUT_SCAN_INTERVAL_MS` | `5000` | chu kỳ đồng hồ deadline |
| `ORDER_MOCK_SCENARIO_ENABLED` | `false` | cho phép `mockPaymentScenario` |
| `ORDER_OUTBOX_PUBLISH_INTERVAL_MS` | `500` | chu kỳ outbox publisher |
| `ORDER_OUTBOX_BATCH_SIZE` | `100` | số message mỗi lượt |
| `ORDER_OUTBOX_CONFIRM_TIMEOUT` | `PT5S` | hạn chờ publisher confirm |
| `ORDER_OUTBOX_PUBLISHER_ENABLED` | `true` | bật outbox publisher |
| `ORDER_SCHEDULER_ENABLED` | `true` | bật deadline scanner/cleanup |
| `ORDER_DEADLINE_SCAN_INTERVAL` | `PT10S` | chu kỳ quét deadline |
| `ORDER_DEADLINE_BATCH_SIZE` | `50` | số đơn mỗi lượt quét |
| `ORDER_UNCONFIRMED_ALERT_INTERVAL` | `PT5M` | chu kỳ cảnh báo commit chưa xác nhận |
| `ORDER_CLEANUP_ENABLED` | `true` | bật retention cleaner |
| `ORDER_CLEANUP_INTERVAL` | `PT1H` | chu kỳ dọn dữ liệu |
| `ORDER_RETENTION_OUTBOX_PUBLISHED` | `P7D` | giữ outbox SENT bao lâu |
| `ORDER_RETENTION_PROCESSED_MESSAGES` | `P30D` | giữ inbox marker bao lâu |
| `ORDER_MESSAGING_CONSUMER_NAME` | `order-service` | tên consumer trong inbox |
| `ORDER_MESSAGING_LISTENER_AUTO_STARTUP` | `true` | tự start listener |
| `ORDER_LISTENER_CONCURRENCY` | `1` | số consumer đồng thời |
| `ORDER_SAGA_EVENTS_QUEUE` | `order-service.saga.events` | queue nhận event |
| `ORDER_MESSAGE_MAX_ATTEMPTS` | `3` | tổng số lần xử lý trước DLQ |

Profile `local` bật log DEBUG cho `com.malefashion.order` và `mock-scenario-enabled=true`.

## 8. Chạy local

### 8.1. Hạ tầng

Từ thư mục gốc repo:

```powershell
cd D:\malefashion-ecommerce
docker compose -f deploy\docker-compose\docker-compose.infra.yml up -d
docker compose -f deploy\docker-compose\docker-compose.infra.yml ps
```

Script khởi tạo PostgreSQL tạo sẵn `order_db` cùng các database khác. Nếu cổng 5432 đã bị chiếm, dùng
override của service:

```powershell
docker compose -f deploy\docker-compose\docker-compose.infra.yml `
               -f src\services\order-service\scripts\docker-compose.local-db-port.yml `
               up -d postgres
$env:POSTGRES_PORT = "15432"
```

Override này publish PostgreSQL ra `15432` và **xung đột** với override cùng cổng của inventory-service;
chỉ dùng một trong hai tại một thời điểm.

### 8.2. Topology RabbitMQ

Topology do `deploy/rabbitmq/definitions.json` tạo, nạp một lần sau khi RabbitMQ chạy. Dùng
**Admin → Import definitions** trên <http://localhost:15672>, hoặc:

```powershell
$user = "guest"
$pass = $env:RABBITMQ_PASSWORD
if (-not $pass) { $pass = "guest" }
$auth = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("${user}:${pass}"))
Invoke-RestMethod -Uri "http://localhost:15672/api/definitions" -Method Post `
  -Headers @{ Authorization = "Basic $auth" } -ContentType "application/json" `
  -Body (Get-Content -Raw "D:\malefashion-ecommerce\deploy\rabbitmq\definitions.json")
```

Kiểm tra có `order-service.saga.events`, DLQ của nó, `inventory-service.commands`,
`payment-service.commands` và ba exchange `malefashion.events`, `malefashion.commands`,
`malefashion.dlx`.

### 8.3. Chạy service

Đặt biến môi trường (giá trị dưới đây là placeholder, không phải secret thật):

```powershell
cd D:\malefashion-ecommerce\src\services\order-service
$env:POSTGRES_HOST = "localhost"
$env:POSTGRES_PORT = "15432"                 # hoặc 5432 nếu không dùng override
$env:POSTGRES_USER = "postgres"
$env:POSTGRES_PASSWORD = "<local-postgres-password>"
$env:RABBITMQ_HOST = "localhost"
$env:RABBITMQ_USER = "guest"
$env:RABBITMQ_PASSWORD = "<local-rabbitmq-password>"
$env:ORDER_INTERNAL_API_KEY = "<local-internal-api-key>"
$env:ORDER_CART_BASE_URL = "http://localhost:8083"
$env:ORDER_CATALOG_BASE_URL = "http://localhost:8082"
$env:SPRING_PROFILES_ACTIVE = "local"
.\mvnw.cmd spring-boot:run
```

Service lắng nghe ở <http://localhost:8084>; kiểm tra <http://localhost:8084/actuator/health> (chỉ trả
`status`, không trả chi tiết). `liveness`/`readiness` nằm dưới `/actuator/health/`.

Nếu chưa chạy cart/catalog thật, dùng stub có sẵn (cùng máy, cổng `15084`):

```powershell
.\scripts\stub-upstreams.ps1 -Port 15084
```

rồi đặt `ORDER_CART_BASE_URL` và `ORDER_CATALOG_BASE_URL` thành `http://127.0.0.1:15084`. Stub trả giỏ
1 sản phẩm cho mọi user, riêng user `11111111-1111-4111-8111-111111111111` trả số lượng `999999` để
kiểm tra hết hàng.

### 8.4. Docker

```powershell
cd D:\malefashion-ecommerce\src\services\order-service
docker build -t malefashion/order-service:0.1.0-SNAPSHOT .
docker run --rm -p 8084:8084 `
  -e POSTGRES_HOST=host.docker.internal -e POSTGRES_PORT=15432 `
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD="<local-postgres-password>" `
  -e RABBITMQ_HOST=host.docker.internal `
  -e RABBITMQ_USER=guest -e RABBITMQ_PASSWORD="<local-rabbitmq-password>" `
  -e ORDER_INTERNAL_API_KEY="<local-internal-api-key>" `
  -e ORDER_CART_BASE_URL=http://host.docker.internal:15084 `
  -e ORDER_CATALOG_BASE_URL=http://host.docker.internal:15084 `
  malefashion/order-service:0.1.0-SNAPSHOT
```

- Multi-stage: `maven:3.9-eclipse-temurin-21-alpine` build với cache dependency, `-DskipTests`; runtime
  `eclipse-temurin:21-jre-alpine`, user `app` (không phải root), `EXPOSE 8084`.
- `HEALTHCHECK` gọi `/actuator/health` mỗi 30s, `start-period` 60s.
- `ENTRYPOINT` dạng exec với `-XX:MaxRAMPercentage=75`.
- Image không chứa `.env`, key hay mật khẩu; mọi cấu hình truyền qua biến môi trường.
- Chạy test trước khi build image; image không chạy test.

## 9. Test

```powershell
cd D:\malefashion-ecommerce\src\services\order-service
.\mvnw.cmd -B clean verify
```

- Unit test chạy bằng Surefire; integration test (`*IT`) chạy bằng Failsafe ở pha `verify`.
- Integration test dùng **Testcontainers thật** (PostgreSQL 16, RabbitMQ 3) và WireMock cho cart/catalog.
  Cần Docker đang chạy.
- Test chỉ có PostgreSQL tắt listener, outbox publisher, health Rabbit và scheduler bằng property để
  không gọi broker thật; test RabbitMQ E2E bật đủ thành phần.
- Outbox payload được đối chiếu với JSON Schema trong `contracts/events/`; REST được đối chiếu với
  `contracts/openapi/order-api.yaml`.
- Hiện có 15 lớp unit test và 28 lớp integration test; số test cụ thể in ở cuối `verify`.

Chạy một lớp:

```powershell
.\mvnw.cmd -B -Dtest=SagaStateMachineTest test
.\mvnw.cmd -B -Dit.test=CheckoutLoggingIT verify
```

## 10. Smoke test

`scripts\smoke-test.ps1` chạy trên Windows PowerShell 5.1+ (chỉ dùng cmdlet có sẵn). Script in
`[PASS]`/`[FAIL]`/`[SKIP]` cho từng bước, luôn in `N/M passed`, thoát `0` khi mọi bước chạy đều pass,
`1` khi có FAIL, `2` khi thiếu điều kiện môi trường (không tính là FAIL logic).

Script cần `ORDER_INTERNAL_API_KEY` (tham số `-InternalApiKey` hoặc biến môi trường); không in key,
không in mật khẩu RabbitMQ.

### 10.1. Chế độ OrderOnly (mặc định)

Order-service + PostgreSQL + RabbitMQ có Management API. Script **đóng vai** inventory-service và
payment-service: đọc command trong `inventory-service.commands`/`payment-service.commands` bằng
Management API (`ack_requeue_false`), kiểm tra envelope, rồi publish event hợp lệ vào
`malefashion.events`.

> Không chạy inventory-service/payment-service thật trong chế độ này: script lấy mất command của chúng.
> Script xoá hai queue command ở đầu và cuối mỗi lần chạy.

```powershell
cd D:\malefashion-ecommerce\src\services\order-service
$env:ORDER_INTERNAL_API_KEY = "<local-internal-api-key>"
.\scripts\smoke-test.ps1 -Mode OrderOnly
```

Các bước:

| Bước | Kiểm tra |
|---|---|
| 0 | `/actuator/health` UP |
| 1 | checkout 201 → reserve → stock-reserved → process-payment → payment.succeeded → commit-stock → stock-committed → CONFIRMED |
| 2 | replay cùng key/body → 200 + `Idempotent-Replayed: true`; cùng key body khác → 409 `IDEMPOTENCY_KEY_REUSED` |
| 3 | reservation-failed `INSUFFICIENT_STOCK` → CANCELLED/OUT_OF_STOCK |
| 4 | payment.failed → release-stock → stock-released → CANCELLED/PAYMENT_FAILED |
| 5 | thiếu key → 401; sai key → 401; thiếu `X-User-Id` → 401; role lạ → 403 |
| 6 | chủ đơn đọc 200; user khác đọc 404 `ORDER_NOT_FOUND` |
| 7 | `page=0&size=1`: đúng page/size/totalElements, không lộ đơn người khác |

Nếu Management API không bật hoặc sai tài khoản, script in `[CONFIG]` giải thích và thoát `2`.

### 10.2. Chế độ Full

Dùng inventory-service và payment-service thật. Script kiểm tra health hai service trước khi chạy; thiếu
một service thì in hướng dẫn và thoát `2`. Cart/catalog mặc định dùng stub (trừ khi truyền
`-CartUrl`/`-CatalogUrl`), nên order-service phải trỏ `ORDER_CART_BASE_URL`/`ORDER_CATALOG_BASE_URL`
vào stub.

```powershell
.\scripts\smoke-test.ps1 -Mode Full `
  -InventoryUrl http://localhost:8085 -PaymentUrl http://localhost:8086 `
  -MockPaymentScenario FAILURE
```

Điều kiện:

- order-service chạy với `ORDER_MOCK_SCENARIO_ENABLED=true` và profile local của payment-service bật mock.
- Variant `52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5` (`MF-TEE-BLACK-M`) còn đủ tồn kho; nếu không, bước
  happy path sẽ FAIL và cần seed lại.
- Bước hết hàng dùng stub với user `11111111-1111-4111-8111-111111111111`. Nếu truyền `-CartUrl` thật,
  bước này bị `[SKIP]` vì không tạo được giỏ vượt tồn kho.

Các bước: health, happy path → CONFIRMED, tồn kho giảm 1, payment failure → CANCELLED/PAYMENT_FAILED,
tồn kho hoàn lại, idempotency, header, quyền đọc, phân trang.

### 10.3. Tham số

| Tham số | Default | Ý nghĩa |
|---|---|---|
| `-BaseUrl` | `http://localhost:8084` | order-service |
| `-Mode` | `OrderOnly` | `OrderOnly` hoặc `Full` |
| `-InternalApiKey` | `$env:ORDER_INTERNAL_API_KEY` | không in ra |
| `-RabbitMgmtUrl` | `$env:ORDER_RABBIT_MGMT_URL` hoặc `http://localhost:15672` | Management API |
| `-RabbitUser` / `-RabbitPassword` | `$env:RABBITMQ_USER` / `$env:RABBITMQ_PASSWORD`, mặc định `guest` | không in mật khẩu |
| `-VHost` | `/` | virtual host |
| `-CartUrl` / `-CatalogUrl` | rỗng | truyền cả hai để dùng service thật |
| `-InventoryUrl` / `-PaymentUrl` | `http://localhost:8085` / `http://localhost:8086` | chỉ Full |
| `-StubPort` | `15084` | cổng stub |
| `-MockPaymentScenario` | `FAILURE` | chỉ Full |
| `-TimeoutSeconds` | `30` | hạn chờ mỗi bước |

## 11. Vận hành

| Thành phần | Hành vi |
|---|---|
| Outbox publisher | mỗi 500ms, batch 100, confirm timeout 5s; chỉ đánh SENT khi broker confirm; message bị return giữ PENDING để gửi lại |
| Deadline scanner | mỗi 10s quét 4 loại deadline (saga, compensation, commit, refund) theo partial index; retry commit/refund có backoff; cảnh báo commit chưa xác nhận mỗi 5 phút |
| Retention cleaner | mỗi giờ; xoá outbox SENT quá 7 ngày và inbox marker quá 30 ngày; không xoá đơn hay idempotency |
| Shutdown | `server.shutdown=graceful`, lifecycle timeout 30s; listener chờ worker xong, scheduler chờ lượt đang chạy; outbox chưa gửi vẫn PENDING cho lần khởi động sau |
| Health | `/actuator/health` chỉ trả `status`; `liveness`/`readiness` bật; chỉ expose `health,info` |
| Log | mỗi request có `traceId` (từ `X-Trace-Id` hoặc tự sinh) và `userId`; không log email, `Authorization`, `X-Internal-Api-Key` |
| DLQ | `order-service.saga.events.dlq`; message lỗi vĩnh viễn vào ngay, lỗi tạm thời retry 3 lần rồi vào DLQ |

Khi có sự cố:

1. `GET /actuator/health` và `readiness` để xác định service còn nhận traffic được không.
2. Kiểm tra `outbox_events` PENDING tăng liên tục → broker/confirm có vấn đề.
3. Kiểm tra `order-service.saga.events.dlq` → event sai contract hoặc lỗi xử lý.
4. Đơn `commit_unconfirmed=true` → inventory chưa xác nhận commit; xem log `COMMIT_RETRY_EXHAUSTED`.
5. `refund_state=REFUND_FAILED` → cần xử lý thủ công với payment-service (xem mục 12).

## 12. Hạn chế và nợ kỹ thuật

- **Refund retry**: gửi lại dùng cùng `eventId` chỉ bảo đảm lệnh không bị mất nếu lần trước chưa tới
  payment-service. Payment dedupe theo `eventId`, nên nếu lệnh đã xử lý thì bản gửi lại bị bỏ qua và
  **không sinh event mới**; `payment.refunded` của lần đầu đã nằm trong outbox của payment và sẽ tới theo
  at-least-once. Vì vậy retry không lấy lại được event đã mất. Hết lượt retry → `REFUND_FAILED`, cần đối
  chiếu bảng `payments`/`refunds` và DLQ để xử lý thủ công.
- **OrderOnly smoke chiếm queue command**: chế độ này giả lập inventory/payment nên không được chạy cùng
  hai service thật; script xoá queue command đầu/cuối để tránh sót message.
- **Full smoke phụ thuộc môi trường**: cần inventory/payment thật, mock payment bật, variant còn tồn kho;
  thiếu điều kiện thì script thoát `2` chứ không coi là lỗi logic.
- **Mock payment**: `mockPaymentScenario` chỉ có tác dụng khi `ORDER_MOCK_SCENARIO_ENABLED=true`; mặc
  định production tắt.
- **Scheduler không có distributed lock**: chạy nhiều replica thì mỗi replica cùng quét deadline. State
  machine bỏ qua event lặp nên trạng thái không sai, nhưng nên chạy một replica hoặc bổ sung lock trước
  khi scale ngang.
- **Không có metrics Prometheus**: chưa thêm registry/metrics; chỉ có health/info. Muốn metrics phải bổ
  sung dependency và mở endpoint có kiểm soát.
- **Chưa có test tải/độ trễ broker**: các test hiện tại kiểm tra đúng/sai nghiệp vụ, chưa đo throughput
  outbox hay độ trễ end-to-end dưới tải lớn.
