# Catalog Service (MaleFashion)

Quản lý danh mục, sản phẩm, các biến thể thời trang (Size, Color, SKU), lưu trữ và phân phối hình ảnh sản phẩm qua MinIO S3 SDK, tích hợp Redis Cache-Aside và tự động nạp dữ liệu mẫu đồng bộ (`CatalogSeedLoader`).

## 1. Công nghệ sử dụng
- **Java 17 / Spring Boot 3.3.5**
- **Spring Data JPA + PostgreSQL 16** (database `catalog_db`)
- **Flyway Migration** (`V1__init_catalog_schema.sql`)
- **Redis 7 Cache-Aside** (`@Cacheable` với `GenericJackson2JsonRedisSerializer`, TTL 10 phút, `PageResponseDto` chuẩn hóa)
- **MinIO S3 SDK** (`catalog-images` / `malefashion-products` buckets)
- **ProblemDetail RFC 9457** (`application/problem+json`)
- **Multi-stage Docker Build** (`maven:3.9-eclipse-temurin-17-alpine` → `eclipse-temurin:17-jre-alpine`, non-root `app` user)

## 2. API Endpoints
### Nội bộ (Internal – gọi trực tiếp giữa các microservices):
- `POST /internal/v1/variants/batch`: Lấy thông tin chi tiết nhiều variant theo danh sách UUID (đọc trực tiếp PostgreSQL để `order-service` đối chiếu giá & trạng thái `active` lúc checkout).

### Storefront (Public qua API Gateway):
- `GET /api/v1/products`: Danh sách sản phẩm phân trang (`PageResponseDto<ProductSummaryDto>`, filter theo `categoryId`, cache `products::*`).
- `GET /api/v1/products/{id}`: Chi tiết sản phẩm kèm biến thể (cache `product::{id}`).
- `GET /api/v1/categories`: Danh sách danh mục sản phẩm (cache `categories::all`).

## 3. Khởi chạy & Kiểm thử
```bash
# Khởi chạy hạ tầng phụ trợ:
docker compose -f deploy/docker-compose/docker-compose.infra.yml up -d

# Chạy ứng dụng (cổng 8082):
mvn spring-boot:run

# Chạy unit tests:
mvn test

# Build Docker image tối ưu cho K8s:
docker build -t malefashion-catalog-service:latest src/services/catalog-service
```

Chi tiết thiết kế Cache-Aside & MinIO xem thêm tại [`docs/architecture/caching-and-storage.md`](../../../docs/architecture/caching-and-storage.md).
