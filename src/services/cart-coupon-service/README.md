# Cart & Coupon Service (MaleFashion)

Quản lý giỏ hàng phiên mua sắm tốc độ cao trên Redis, động cơ kiểm tra / tính toán mã giảm giá (Voucher Engine) trên PostgreSQL và RabbitMQ Consumer đồng bộ kết quả Choreography Saga từ `order-service`.

## 1. Công nghệ sử dụng
- **Java 17 / Spring Boot 3.3.5**
- **Spring Data Redis** (lưu trữ POJO JSON `cart:{userId}`, sliding TTL 30 ngày)
- **Spring Data JPA + PostgreSQL 16** (database `cart_db` lưu `coupons` và `coupon_usages`)
- **Spring AMQP / RabbitMQ** (`OrderConfirmedConsumer` lắng nghe queue `cart-coupon-service.events`)
- **Flyway Migration** (`V1__init_coupon_schema.sql`, `V2__seed_coupons.sql`)
- **ProblemDetail RFC 9457** (`application/problem+json`)
- **Multi-stage Docker Build** (`maven:3.9-eclipse-temurin-17-alpine` → `eclipse-temurin:17-jre-alpine`, non-root `app` user)

## 2. API Endpoints & Messaging
### Nội bộ (Internal – gọi trực tiếp từ `order-service`):
- `GET /internal/v1/carts/{userId}`: Lấy snapshot giỏ hàng kèm coupon đang áp dụng khi tạo đơn (`404` chưa có giỏ, `409` giỏ rỗng, `422` coupon hết hạn/không hợp lệ).

### Storefront (Public qua API Gateway):
- `GET /api/v1/cart`: Lấy giỏ hàng hiện tại (header `X-User-Id`).
- `POST /api/v1/cart/items`: Thêm sản phẩm vào giỏ hàng.
- `PUT /api/v1/cart/items/{variantId}`: Cập nhật số lượng (`quantity <= 0` tự xóa item).
- `DELETE /api/v1/cart/items/{variantId}`: Xóa biến thể khỏi giỏ hàng.
- `DELETE /api/v1/cart`: Xóa toàn bộ giỏ hàng.
- `POST /api/v1/cart/validate`: Kiểm tra tính hợp lệ của giỏ & mã giảm giá trước khi chốt đơn.
- `POST /api/v1/cart/coupons`: Áp dụng mã giảm giá (`SUMMER10`, `WELCOME20`, `FREESHIP`).
- `DELETE /api/v1/cart/coupons`: Gỡ mã giảm giá đang áp dụng.
- `GET /api/v1/cart/coupons`: Danh sách các mã giảm giá khả dụng.

### RabbitMQ Event Consumer (`cart-coupon-service.events`):
- `order.confirmed`: Tăng `used_count`, lưu bản ghi `coupon_usages` (idempotent theo `orderId` và `(couponId, userId)`), sau đó xóa giỏ `cart:{userId}` trên Redis.
- `order.cancelled`: Giữ nguyên giỏ hàng trên Redis để khách hàng đặt lại.

## 3. Khởi chạy & Kiểm thử
```bash
# Khởi chạy hạ tầng phụ trợ:
docker compose -f deploy/docker-compose/docker-compose.infra.yml up -d

# Chạy ứng dụng (cổng 8083):
mvn spring-boot:run

# Chạy unit tests:
mvn test

# Build Docker image tối ưu cho K8s:
docker build -t malefashion-cart-coupon-service:latest src/services/cart-coupon-service
```

Chi tiết cấu trúc Redis Cart & luồng đồng bộ Saga xem thêm tại [`docs/architecture/caching-and-storage.md`](../../../docs/architecture/caching-and-storage.md).
