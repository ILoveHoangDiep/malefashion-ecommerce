# Kubernetes Local Deployment (Minikube)

## 1. Khởi tạo cụm Minikube
~~~bash
minikube start --driver=docker --container-runtime=containerd --cpus=4 --memory=4200 --addons=ingress
~~~

## 2. Build và nạp 9 Docker image local vào Minikube
~~~bash
docker compose -f deploy/docker-compose/docker-compose.full.yml build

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
  minikube image load "$img"
done
~~~

## 3. Triển khai toàn bộ 15 Pods
~~~bash
kubectl apply -R -f deploy/k8s/
kubectl get pods,ingress
~~~

## 4. Truy cập Storefront & API Gateway qua NGINX Ingress (WSL 2 / Windows)
~~~bash
kubectl port-forward -n ingress-nginx svc/ingress-nginx-controller 8888:80
~~~
Mở `http://localhost:8888` trên trình duyệt.
