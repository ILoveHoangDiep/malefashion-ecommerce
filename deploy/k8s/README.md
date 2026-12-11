# Kubernetes Local Deployment (Minikube)

## 1. Khởi tạo cụm Minikube
~~~bash
minikube start --driver=docker --container-runtime=containerd --cpus=4 --memory=4200 --addons=ingress
~~~

## 2. Build và nạp 9 Docker image local vào Minikube
~~~bash
COMPOSE_PARALLEL_LIMIT=1 docker compose -f deploy/docker-compose/docker-compose.full.yml build

for img in \
  malefashion-identity-service:latest \
  malefashion-catalog-service:latest \
  malefashion-cart-coupon-service:latest \
  malefashion-order-service:latest \
  malefashion-inventory-service:latest \
  malefashion-payment-service:latest \
  malefashion-notification-service:latest \
  malefashion-api-gateway:latest \
  malefashion-storefront:latest; do
  minikube image load --overwrite=true "$img"
done
~~~

## 3. Triển khai toàn bộ tài nguyên Kubernetes
~~~bash
kubectl apply -R -f deploy/k8s/
kubectl get pods,ingress
~~~
Chờ toàn bộ 15 Pod đạt trạng thái `1/1 Running` (RabbitMQ có `startupProbe` cho phép chờ khởi động tối đa ~165 giây để tránh bị `livenessProbe` khởi động lại sớm).

## 4. Đồng bộ tồn kho ban đầu từ `catalog_db` sang `inventory_db`
Sau lần khởi tạo cụm mới, chạy lệnh sau để nạp toàn bộ biến thể từ `catalog_db.variants` vào `inventory_db.stock_items` (tồn kho mặc định `50`, an toàn khi chạy lại nhờ `ON CONFLICT DO NOTHING`), tránh lỗi hủy đơn `OUT_OF_STOCK`:
~~~bash
kubectl exec deployment/postgres -- psql -U postgres -d catalog_db -t -A -c \
  "SELECT format('INSERT INTO stock_items (variant_id, sku, available_quantity, reserved_quantity, version, created_at, updated_at) VALUES (%L, %L, 50, 0, 0, NOW(), NOW()) ON CONFLICT (variant_id) DO NOTHING;', id, sku) FROM variants;" \
| kubectl exec -i deployment/postgres -- psql -U postgres -d inventory_db -v ON_ERROR_STOP=1
~~~

## 5. Mở cổng truy cập (WSL 2 / Windows)
Mở đồng thời cổng `8888` cho Storefront/API Gateway (qua NGINX Ingress) và cổng `8025` cho hộp thư giả lập MailHog:
~~~bash
pkill -f "port-forward.*(8888:80|8025:8025)" || true
nohup kubectl port-forward -n ingress-nginx svc/ingress-nginx-controller 8888:80 > /tmp/k8s-pf-8888.log 2>&1 &
nohup kubectl port-forward svc/mailhog 8025:8025 > /tmp/k8s-pf-8025.log 2>&1 &
~~~
- **Storefront & API Gateway:** `http://127.0.0.1:8888`
- **MailHog (Email thông báo đơn hàng):** `http://127.0.0.1:8025`

## 6. Ghi chú cấu hình kiểm thử E2E
- **`order-service`:** Đã bật `ORDER_MOCK_SCENARIO_ENABLED="true"` trong `deploy/k8s/services/order-service.yaml` để hỗ trợ kiểm thử cả luồng COD và Mock Payment Saga trên Minikube.
- **`notification-service`:** Tự động mở bọc JSON envelope `"payload"` từ RabbitMQ, lưu `notification_db`, đẩy thông báo realtime qua SignalR và gửi email SMTP nội bộ tới `mailhog:1025` (`Smtp__Host=mailhog`, `Smtp__Port=1025`).

## 7. Cập nhật lại 1 service sau khi sửa code
Ví dụ với `notification-service`:
~~~bash
docker compose -f deploy/docker-compose/docker-compose.full.yml build notification-service
kubectl scale deployment/malefashion-notification-service --replicas=0
kubectl wait --for=delete pod -l app=malefashion-notification-service --timeout=60s
minikube image rm docker.io/library/malefashion-notification-service:latest || true
minikube image load --overwrite=true malefashion-notification-service:latest
kubectl scale deployment/malefashion-notification-service --replicas=1
kubectl rollout status deployment/malefashion-notification-service --timeout=180s
~~~

## 8. Xử lý nhanh sự cố thường gặp
- **`kubectl` báo `connection refused`:** Cụm Minikube vừa dừng, chạy `minikube start` rồi mở lại 2 lệnh `port-forward` ở Mục 5.
- **Pod kẹt trạng thái `Unknown` sau khi Minikube khởi động lại:** Chạy `kubectl delete pod <ten-pod>` để Deployment tự tạo lại.
- **Trạng thái `Mất kết nối` SignalR trên giao diện:** Kiểm tra lại `port-forward` cổng `8888`, tải lại trang (`F5`), hoặc đăng nhập lại nếu JWT đã hết hạn.
