# MaleFashion Storefront

Giao diện thương mại điện tử thời trang nam xây dựng bằng **Next.js 14 (App Router, Standalone Build)**, **TypeScript**, **Tailwind CSS**, **Lucide Icons** và **`@microsoft/signalr`**.

## 1. Tính năng chính
- **Danh mục & Sản phẩm (`/` & `/products/[id]`)**: Render SSR động (`force-dynamic`) từ `catalog-service`, lọc danh mục, chọn Size/Màu theo SKU.
- **Kiểm tra Tồn kho & Cảnh báo Hết hàng**: Gọi batch `GET /api/v1/inventory/variants`, hiển thị badge `Còn hàng`, `Sắp hết` hoặc `Hết hàng`, khóa đặt hàng khi vượt tồn kho khả dụng.
- **Giỏ hàng & Voucher Engine (`/cart`)**: Thao tác thời gian thực với Redis Cart (`cart-coupon-service`), áp dụng / gỡ mã ưu đãi (`SUMMER10`, `WELCOME20`, `FREESHIP`).
- **Thanh toán & Choreography Saga (`/checkout`)**: Form địa chỉ chuẩn hóa số điện thoại `9–11` số, hỗ trợ **COD** và **Mock Card Saga (`SUCCESS` / `FAILURE` / `TIMEOUT`)**, gửi `Idempotency-Key` (UUID) sang `order-service` qua YARP API Gateway.
- **SignalR Realtime Notification & Loading Skeletons**: Kết nối WebSocket tới `/hubs/notification` (`notification-service`) kèm xác thực JWT, bật Popup Toast `"Đơn hàng đã được xác nhận"` / `"Đơn hàng đã bị hủy"` ngay lập tức không cần reload trang, đồng bộ lịch sử chuông thông báo và Loading Skeleton trên mọi trang.

## 2. Biến môi trường

| Biến môi trường | Mặc định | Mô tả |
|---|---|---|
| `NEXT_PUBLIC_GATEWAY_URL` | `http://localhost:8080` | Địa chỉ API Gateway cho trình duyệt (tự động dùng `window.location.origin` khi đi qua K8s Ingress cổng 80/443). |
| `INTERNAL_GATEWAY_URL` | `http://malefashion-api-gateway:8080` | Địa chỉ nội bộ gọi từ Next.js SSR bên trong Docker / Kubernetes. |
| `INTERNAL_CATALOG_URL` | `http://malefashion-catalog-service:8082` | Địa chỉ nội bộ `catalog-service` cho SSR. |
| `INTERNAL_CART_URL` | `http://malefashion-cart-coupon-service:8083` | Địa chỉ nội bộ `cart-coupon-service` cho SSR. |
| `INTERNAL_INVENTORY_URL` | `http://malefashion-inventory-service:8085` | Địa chỉ nội bộ `inventory-service` cho SSR. |

## 3. Khởi chạy & Đóng gói Docker
```bash
cd src/web/storefront

# Cài đặt dependencies & chạy dev server (http://localhost:3000):
npm install
npm run dev

# Kiểm tra TypeScript & build standalone production:
npx tsc --noEmit
npm run build

# Build Docker image tối ưu cho K8s (node:20-alpine standalone, non-root):
docker build -t malefashion-storefront:latest .
```
