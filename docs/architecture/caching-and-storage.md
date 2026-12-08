# Chiến Lược Bộ Nhớ Đệm Redis & Lưu Trữ Đối Tượng MinIO

Tài liệu kiến trúc này mô tả chi tiết cách hệ thống **MaleFashion E-Commerce** thiết kế và vận hành tầng bộ nhớ đệm **Redis 7** cùng kho lưu trữ đối tượng **MinIO (S3-Compatible)** cho hai dịch vụ `catalog-service`, `cart-coupon-service` và giao diện `storefront`.

---

## 1. Tổng Quan Kiến Trúc Lưu Trữ & Bộ Nhớ Đệm

Trong mô hình Microservices của MaleFashion, dữ liệu đọc tần suất cao (danh mục sản phẩm, biến thể, ảnh thời trang) và trạng thái phiên mua sắm tạm thời (giỏ hàng) được tách biệt khỏi cơ sở dữ liệu quan hệ PostgreSQL để giảm độ trễ phản hồi xuống dưới `10ms` và chịu tải tốt trên Kubernetes.

```mermaid
flowchart LR
    Browser["Next.js 14 Storefront\n(SSR + Browser)"]
    GW["YARP API Gateway\n(:8080 / Ingress)"]
    Catalog["catalog-service\n(Spring Boot :8082)"]
    Cart["cart-coupon-service\n(Spring Boot :8083)"]
    Order["order-service\n(Saga Orchestrator)"]
    Redis[("Redis 7\nCache & Cart Store")]
    MinIO[("MinIO S3\nObject Storage :9000")]
    PGCatalog[("PostgreSQL\ncatalog_db")]
    PGCart[("PostgreSQL\ncart_db")]
    MQ[["RabbitMQ\nmalefashion.events"]]

    Browser -->|"HTTP / REST"| GW
    Browser -.->|"GET public image URL"| MinIO
    GW --> Catalog
    GW --> Cart
    GW --> Order

    Catalog -->|"1. Cache-Aside\n@Cacheable (TTL 10m)"| Redis
    Catalog -->|"2. Cache Miss / Batch Verify"| PGCatalog
    Catalog -->|"PutObject (MinIO SDK)"| MinIO

    Cart -->|"Read/Write POJO\ncart:{userId} (TTL 30d)"| Redis
    Cart -->|"Validate & Record\ncoupons / coupon_usages"| PGCart

    Order -->|"Internal REST\n/internal/v1/*"| Catalog
    Order -->|"Internal REST\n/internal/v1/carts/*"| Cart
    Order -->|"Publish order.confirmed"| MQ
    MQ -->|"Consume cart-coupon-service.events"| Cart
```

### Phân vai lưu trữ

| Thành phần | Dịch vụ sở hữu | Công nghệ | Vai trò chính |
|---|---|---|---|
| **Catalog Read Cache** | `catalog-service` | Spring Cache + Redis | Tăng tốc `GET /api/v1/products`, `GET /api/v1/products/{id}`, `GET /api/v1/categories` theo mô hình Cache-Aside. |
| **Catalog Source of Truth** | `catalog-service` | PostgreSQL (`catalog_db`) | Lưu bền vững `categories`, `products`, `product_variants` (quản lý schema bằng Flyway). |
| **Shopping Cart Store** | `cart-coupon-service` | Spring Data Redis | Lưu toàn bộ phiên giỏ hàng `cart:{userId}` trên RAM, truy xuất O(1) không chạm PostgreSQL. |
| **Voucher / Coupon Store** | `cart-coupon-service` | PostgreSQL (`cart_db`) | Lưu quy tắc mã giảm giá (`coupons`) và lịch sử sử dụng chống dùng lặp (`coupon_usages`). |
| **Media Object Storage** | `catalog-service` | MinIO S3 | Lưu trữ file ảnh sản phẩm gốc và phục vụ tải ảnh trực tiếp (`public-read`) về trình duyệt. |

---

## 2. Chiến Lược Redis Cache-Aside tại `catalog-service`

### 2.1. Mô hình Cache-Aside (Lazy Loading)

`catalog-service` áp dụng mô hình **Cache-Aside** thông qua `@EnableCaching` và `RedisCacheManager` (`RedisCacheConfig.java`):

1. Khi nhận request đọc dữ liệu công khai từ Storefront, Spring Cache kiểm tra key tương ứng trên Redis trước.
2. **Cache Hit**: Trả kết quả JSON trực tiếp từ Redis về client (thời gian phản hồi thực tế `< 10ms`, bỏ qua toàn bộ truy vấn JOIN giữa `products` và `product_variants`).
3. **Cache Miss**: Truy vấn PostgreSQL (`catalog_db`), ánh xạ sang DTO phân trang `PageResponseDto` / `ProductDetailDto`, ghi ngược vào Redis kèm TTL rồi trả về cho client.

```mermaid
sequenceDiagram
    autonumber
    participant UI as Storefront / Client
    participant CS as catalog-service
    participant RD as Redis 7
    participant DB as PostgreSQL (catalog_db)

    UI->>CS: GET /api/v1/products/{id}
    CS->>RD: GET product::{id}
    alt Cache Hit
        RD-->>CS: JSON ProductDetailDto
        CS-->>UI: 200 OK (< 10ms)
    else Cache Miss
        RD-->>CS: (nil)
        CS->>DB: SELECT product + variants WHERE id = {id}
        DB-->>CS: Product & Variant entities
        CS->>RD: SETEX product::{id} (TTL = 600s)
        CS-->>UI: 200 OK
    end
```

### 2.2. Quy ước Keyspace, Serializer & TTL

Cấu hình chi tiết trong `com.malefashion.catalog.config.RedisCacheConfig`:

| Cache Name | Key Pattern thực tế trên Redis | Endpoint áp dụng | TTL | Ghi chú kỹ thuật |
|---|---|---|---|---|
| `product` | `product::{productId}` | `GET /api/v1/products/{id}` | `10 phút` | Lưu `ProductDetailDto` gồm toàn bộ danh sách `variants` (SKU, size, color, giá, link ảnh). |
| `products` | `products::{page}-{size}-{categoryId\|all}` | `GET /api/v1/products` | `10 phút` | Lưu `PageResponseDto<ProductSummaryDto>` (POJO chuẩn có default constructor, tương thích Jackson Redis). |
| `categories` | `categories::all` | `GET /api/v1/categories` | `10 phút` | Lưu danh sách cây danh mục thời trang nam. |

**Các quyết định thiết kế quan trọng:**
* **JSON Serialization rõ ràng, dễ debug**: Sử dụng `StringRedisSerializer` cho key và `GenericJackson2JsonRedisSerializer` (tích hợp `JavaTimeModule`) cho value thay vì JDK binary serialization, giúp kiểm tra trực tiếp nội dung cache qua `redis-cli` mà không bị lỗi phiên bản bytecode.
* **Tránh lỗi `PageImpl` khi Deserialize**: `org.springframework.data.domain.PageImpl` của Spring Data không có no-args constructor nên sẽ gây lỗi khi đọc lần thứ 2 từ Redis JSON. `catalog-service` chuẩn hóa kết quả phân trang về `PageResponseDto<T>` (`content`, `page`, `size`, `totalElements`, `totalPages`), vừa khớp hợp đồng OpenAPI `common.yaml` vừa serialize/deserialize an toàn 100%.
* **Chống Cache Penetration rỗng**: Bật `.disableCachingNullValues()` để không lưu các giá trị `null` vào cache; sản phẩm không tồn tại ném `NoSuchElementException` và trả về chuẩn `404 ProblemDetail` (`application/problem+json`).
* **Bypass Cache cho luồng chốt đơn nội bộ**: Endpoint `POST /internal/v1/variants/batch` (được `order-service` gọi khi checkout) **không** đọc từ cache mà đọc trực tiếp từ `catalog_db` để luôn đảm bảo giá bán và cờ `active` của SKU là dữ liệu chuẩn xác nhất tại thời điểm tạo đơn.

---

## 3. Lưu Trữ Giỏ Hàng & Đồng Bộ Saga trên Redis tại `cart-coupon-service`

### 3.1. Cấu trúc Lưu trữ Giỏ hàng (`cart:{userId}`)

Khác với dữ liệu danh mục chỉ dùng Redis làm tầng đệm, giỏ hàng là dữ liệu phiên có tần suất ghi liên tục (thêm món, tăng/giảm số lượng, thử mã coupon). Vì vậy `cart-coupon-service` sử dụng Redis làm **kho lưu trữ chính** thông qua `RedisTemplate<String, Object>` (`RedisConfig.java`):

* **Key pattern**: `cart:{userId}` (ví dụ: `cart:9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d`).
* **Sliding TTL**: `30 ngày` (`Duration.ofDays(30)`). Mỗi thao tác chỉnh sửa giỏ sẽ tự động gia hạn TTL thêm 30 ngày; các giỏ hàng bị bỏ quên tự động được Redis thu hồi bộ nhớ mà không cần cronjob dọn dẹp.
* **Cấu trúc Value (JSON POJO `Cart`)**:
  ```json
  {
    "cartId": "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
    "userId": "9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
    "appliedCouponCode": "SUMMER10",
    "updatedAt": "2026-12-08T01:30:00Z",
    "items": [
      {
        "variantId": "52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5",
        "sku": "MF-TEE-BLACK-M",
        "productName": "Basic Tee",
        "size": "M",
        "color": "BLACK",
        "imageUrl": "http://localhost:9000/malefashion-products/basic-tee-black-m.jpg",
        "quantity": 2,
        "unitPrice": 299000.00
      }
    ]
  }
  ```

### 3.2. Kết hợp Redis (Cart) + PostgreSQL (Coupon) + RabbitMQ (Saga Cleanup)

```mermaid
sequenceDiagram
    autonumber
    participant MQ as RabbitMQ (malefashion.events)
    participant CC as OrderConfirmedConsumer
    participant RD as Redis (cart:{userId})
    participant PG as PostgreSQL (cart_db)

    alt Đơn hàng thành công (routingKey = order.confirmed)
        MQ->>CC: OrderConfirmedEvent (orderId, userId, couponCode?)
        CC->>RD: GET cart:{userId} (fallback lấy appliedCouponCode nếu payload thiếu)
        CC->>PG: SELECT existsByOrderId(orderId) (Idempotency check)
        opt Chưa ghi nhận orderId & có dùng coupon
            CC->>PG: UPDATE coupons SET used_count = used_count + 1
            CC->>PG: INSERT INTO coupon_usages(coupon_id, user_id, order_id)
        end
        CC->>RD: DEL cart:{userId}
    else Đơn hàng thất bại/hủy (routingKey = order.cancelled)
        MQ->>CC: OrderCancelledEvent (reason = OUT_OF_STOCK / PAYMENT_FAILED)
        Note over CC,RD: KHÔNG xóa cart:{userId} để khách điều chỉnh & đặt lại
    end
```

* **Tính Idempotent**: Nếu RabbitMQ phát lại cùng một message `order.confirmed`, `OrderConfirmedConsumer` kiểm tra `couponUsageRepository.existsByOrderId(orderId)` và ràng buộc `UNIQUE(coupon_id, user_id)` (`uq_coupon_user`) để không bao giờ trừ lượt sử dụng coupon 2 lần.
* **Bảo toàn giỏ khi Rollback**: Khi Saga thất bại (`order.cancelled`, ví dụ hết kho hoặc thanh toán lỗi), giỏ hàng trên Redis được giữ nguyên theo đúng hợp đồng `contracts/events/order-cancelled.json`.

---

## 4. Cấu Trúc Lưu Trữ Bucket MinIO (S3 Object Storage)

### 4.1. Tổ chức Buckets & Quyền truy cập

Hệ thống sử dụng **MinIO** tương thích chuẩn Amazon S3 (API port `9000`, Web Console port `9001`). Script `scripts/seed-minio-buckets.sh` khởi tạo sẵn 3 bucket với chính sách **`anonymous download` (`public-read`)**:

| Tên Bucket | Đối tượng sử dụng | Mục đích & Quy ước Object Key |
|---|---|---|
| `catalog-images` | `catalog-service` (`MinioStorageService`) | Bucket mặc định khi upload ảnh sản phẩm mới qua MinIO Java SDK (`minio.bucket-name=catalog-images`). |
| `malefashion-products` | Seed data (`contracts/seed/variants.json`) | Chứa ảnh thực tế của các biến thể thời trang mẫu theo chuẩn tên `{product-slug}-{color}-{size}.jpg` (vd: `basic-tee-black-m.jpg`). |
| `malefashion-media` | Media dùng chung toàn hệ thống | Lưu trữ banner chiến dịch, lookbook và tài nguyên tĩnh chia sẻ giữa các dịch vụ. |

### 4.2. Luồng Upload & Phân phối Ảnh

1. **Upload nội bộ**: `MinioStorageService.uploadImage()` tự động kiểm tra tồn tại bucket (`BucketExistsArgs` / `MakeBucketArgs`), đẩy luồng byte qua `PutObjectArgs` kèm `Content-Type` chuẩn (`image/jpeg`, `image/png`, `image/webp`) và trả về URL công khai `{endpoint}/{bucket}/{objectName}`.
2. **Tải ảnh trực tiếp ở Client**: Trong PostgreSQL và Redis chỉ lưu chuỗi URL gọn nhẹ (`image_url`). Khi khách hàng mở trang chủ hoặc chi tiết sản phẩm, trình duyệt tải ảnh trực tiếp từ MinIO mà không đi vòng qua JVM của `catalog-service` hay YARP Gateway, giúp tiết kiệm CPU/RAM cho các pod microservice.

---

## 5. Kịch Bản Kiểm Thử & Quay Video Demo Hoàn Chỉnh (3 – 5 Phút)

Phần này dùng làm kịch bản chuẩn để kiểm thử nghiệm thu E2E luồng **`UI -> API Gateway -> Kubernetes -> RabbitMQ -> SignalR`**:

1. **Phút 0:00 – 0:45 | Giới thiệu Hạ tầng K8s, Cache Redis & MinIO**
   * Chiếu `kubectl get pods` và `kubectl get ingress` cho thấy toàn bộ các pod (`storefront`, `api-gateway`, `identity`, `catalog`, `cart-coupon`, `order`, `inventory`, `payment`, `notification`, `postgres`, `redis`, `rabbitmq`, `minio`) đang `Running (1/1)`.
   * Mở trình duyệt vào trang chủ Storefront, mở DevTools Network hoặc chạy `redis-cli KEYS "*"` cho thấy key cache `products::*`, `product::*` được nạp trên Redis và ảnh sản phẩm trả về trực tiếp.
2. **Phút 0:45 – 1:45 | Đăng nhập JWT & Kết nối SignalR Realtime**
   * Bấm biểu tượng tài khoản trên Header Storefront → **Đăng ký / Đăng nhập**.
   * Ngay sau khi nhận JWT từ `identity-service` qua Gateway, chỉ ra badge **`SignalR Live`** màu xanh trên thanh Header (WebSocket đã kết nối thành công tới `/hubs/notification`).
3. **Phút 1:45 – 3:00 | Xem Tồn kho, Thêm Giỏ hàng Redis & Áp Mã Coupon**
   * Vào trang chi tiết một sản phẩm: chỉ ra badge tồn kho realtime (`Còn hàng (X)` từ `inventory-service`), chọn Size/Màu và bấm **Thêm vào giỏ hàng**.
   * Chạy nhanh `redis-cli GET cart:<userId>` (hoặc chiếu màn hình Giỏ hàng / Checkout) để thấy giỏ hàng lưu trực tiếp trên Redis; áp dụng mã **`SUMMER10`** hoặc **`WELCOME20`** và kiểm tra số tiền chiết khấu + phí vận chuyển `30.000đ`.
4. **Phút 3:00 – 4:30 | Đặt hàng Choreography Saga & Nhận Popup SignalR Tức thì**
   * Trên trang `/checkout`, bấm **Điền nhanh địa chỉ mẫu**, chọn **Thanh toán khi nhận hàng (COD)** và nhấn **Thanh toán & Đặt hàng**.
   * Đơn hàng khởi tạo ở trạng thái `PENDING` → Luồng Saga chạy qua RabbitMQ (`order-service` ↔ `inventory-service` ↔ `payment-service`) → Khi `order.confirmed` phát ra:
     * **`notification-service`** đẩy sự kiện qua SignalR → Trên giao diện Web bật ngay **Popup Toast màu xanh `"Đơn hàng đã được xác nhận"`** và trạng thái đơn chuyển sang `CONFIRMED` không cần tải lại trang.
     * **`cart-coupon-service`** tự động tăng `used_count` trong `cart_db` và xóa key `cart:<userId>` khỏi Redis.
   * *(Tùy chọn 30s cuối)*: Thử thêm 1 sản phẩm và chọn kịch bản `MOCK_CARD (FAILURE)` để demo luồng **Saga Rollback**: nhận popup đỏ `"Đơn hàng đã bị hủy"` qua SignalR và giỏ hàng vẫn được bảo toàn để đặt lại.
