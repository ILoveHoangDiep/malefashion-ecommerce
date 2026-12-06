# Đề xuất bổ sung order-api.yaml: quyền ADMIN và field quản trị

- Trạng thái: DRAFT, chưa áp dụng.
- Phạm vi: chỉ đề xuất thay đổi contract. Không sửa `contracts/openapi/order-api.yaml` trong giai đoạn này.
- Người cần duyệt: nhóm B/C phụ trách contract, trước khi merge thay đổi contract.
- Ngày: 2026-11-21.

## 1. Vấn đề

Code order-service đã triển khai hành vi mà `contracts/openapi/order-api.yaml` chưa mô tả:

| Hành vi | Vị trí code | Contract hiện tại |
| --- | --- | --- |
| ADMIN xem được đơn của người khác ở `GET /api/v1/orders/{orderId}` | `OrderController.getOrder`: chỉ trả 404 khi không phải ADMIN và không phải chủ đơn | Mô tả 200 ghi "chỉ trả đơn có userId trùng X-User-Id", 404 ghi "đơn thuộc người khác"; không nhắc ADMIN |
| ADMIN nhận thêm `sagaStep` và `commitUnconfirmed` | `OrderResponseMapper.toResponse(order, admin)`: hai field null với CUSTOMER, Jackson bỏ khỏi JSON nhờ `default-property-inclusion: non_null` | `OrderResponse` không khai báo hai field này |
| Mọi role nhận `refundState` | `OrderResponseMapper` truyền `order.getRefundState()` không điều kiện | `OrderResponse` không khai báo `refundState` |

Hệ quả:

- Công cụ sinh client từ OpenAPI không thấy các field quản trị, dù API thực tế trả về cho ADMIN.
- Test contract đang phải tắt kiểm tra `additionalProperties` để các field này không bị báo lỗi (`OrderApiContract.java`), nên một field mới phát sinh sẽ không bị test bắt.
- Tài liệu cho đội vận hành/CSKH không mô tả được cách đọc trạng thái saga và cờ commit chưa xác nhận.

## 2. Nguyên tắc đề xuất

- Chỉ thay đổi additive: thêm field tùy chọn và mô tả quyền, không đổi mã lỗi, không đổi kiểu dữ liệu đã có, không đổi đường dẫn.
- Giữ một schema `OrderResponse` dùng chung cho checkout và đọc đơn, vì code dùng cùng một mapper cho cả hai.
- Không đưa `X-Internal-Api-Key` và `X-Caller-Service` vào contract công khai: đây là header do gateway chèn, đã ghi trong README mục 5; contract đang mô hình hóa request đã qua gateway.
- `refundState` được mô tả là field công khai cho mọi role, đúng với hành vi đang chạy. Nếu muốn chỉ ADMIN thấy, phải sửa code mapper và đó là thay đổi hành vi riêng, không nằm trong đề xuất này.

## 3. Patch đề xuất cho `contracts/openapi/order-api.yaml`

### 3.1. Mô tả lại operation `GET /api/v1/orders/{orderId}`

Thay khối `summary` và `description` của response 200:

```yaml
  /api/v1/orders/{orderId}:
    get:
      tags:
        - Orders
      summary: Xem chi tiết đơn (chủ đơn hoặc ADMIN)
      description: >
        CUSTOMER chỉ xem được đơn có userId trùng X-User-Id; ADMIN xem được đơn của mọi người.
        Đơn không tồn tại và đơn của người khác đều trả 404 ORDER_NOT_FOUND với CUSTOMER.
      operationId: getOrder
      security:
        - bearerAuth: []
      parameters:
        - name: orderId
          in: path
          required: true
          schema:
            type: string
            format: uuid
        - $ref: './common.yaml#/components/parameters/UserIdHeader'
        - $ref: './common.yaml#/components/parameters/UserRolesHeader'
        - $ref: './common.yaml#/components/parameters/TraceIdHeader'
      responses:
        '200':
          description: >
            Chi tiết đơn. ADMIN nhận thêm sagaStep và commitUnconfirmed; CUSTOMER không nhận
            hai field này.
```

Lý do thêm `UserRolesHeader`: server đọc header này để quyết định quyền ADMIN; thiếu header thì
request vẫn hợp lệ với vai trò rỗng, nhưng client cần biết đây là header quyết định quyền xem đơn.

### 3.2. Bổ sung property vào schema `OrderResponse`

Thêm ba property vào cuối danh sách `properties` của `OrderResponse`:

```yaml
        refundState:
          type: string
          enum:
            - NONE
            - REQUESTED
            - REFUNDED
            - REFUND_FAILED
          description: >
            Trạng thái bồi hoàn. Luôn có trong response với mọi role; NONE khi chưa từng yêu cầu
            hoàn tiền.
        sagaStep:
          type: string
          enum:
            - AWAITING_RESERVATION
            - AWAITING_PAYMENT
            - AWAITING_COMMIT
            - AWAITING_RELEASE
            - AWAITING_REFUND
            - DONE
          description: >
            Bước saga hiện tại. Chỉ ADMIN nhận field này; CUSTOMER không thấy field trong JSON.
        commitUnconfirmed:
          type: boolean
          description: >
            true khi order-service đã gửi đủ số lần commit-stock nhưng chưa nhận xác nhận.
            Chỉ ADMIN nhận field này; CUSTOMER không thấy field trong JSON.
```

Không thêm ba field vào danh sách `required`, vì CUSTOMER không nhận `sagaStep` và
`commitUnconfirmed`, còn `refundState` tuy luôn có nhưng giữ nhất quán với các field không bắt buộc
hiện tại như `updatedAt`, `shippingAddress`, `cancelReason`.

### 3.3. Bổ sung example cho ADMIN

Giữ example hiện tại là response của CUSTOMER. Thêm example thứ hai dưới khóa `examples` để client
sinh từ contract thấy đúng hình dạng của ADMIN:

```yaml
              examples:
                customer:
                  summary: CUSTOMER xem đơn của mình
                  value:
                    orderId: 5d1c9b2a-8e4f-4a6b-b1c2-3d4e5f6a7b8c
                    orderNumber: MF-20261022-7K3Q9A
                    status: CONFIRMED
                    userId: 9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d
                    currency: VND
                    refundState: NONE
                    items:
                      - variantId: 52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5
                        sku: MF-TEE-BLACK-M
                        productName: Basic Tee
                        size: M
                        color: BLACK
                        quantity: 2
                        unitPrice:
                          amount: '299000.00'
                          currency: VND
                        lineTotal:
                          amount: '598000.00'
                          currency: VND
                    subtotal:
                      amount: '598000.00'
                      currency: VND
                    discountAmount:
                      amount: '50000.00'
                      currency: VND
                    shippingFee:
                      amount: '30000.00'
                      currency: VND
                    totalAmount:
                      amount: '578000.00'
                      currency: VND
                    createdAt: '2026-10-22T03:15:30.123Z'
                    updatedAt: '2026-10-22T03:16:01.000Z'
                    shippingAddress:
                      recipientName: Nguyen Van An
                      phone: '0901234567'
                      addressLine: 1 Dai Co Viet
                      ward: Le Dai Hanh
                      district: Hai Ba Trung
                      city: Ha Noi
                admin:
                  summary: ADMIN xem đơn kèm trạng thái saga
                  value:
                    orderId: 5d1c9b2a-8e4f-4a6b-b1c2-3d4e5f6a7b8c
                    orderNumber: MF-20261022-7K3Q9A
                    status: CONFIRMED
                    userId: 9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d
                    currency: VND
                    refundState: NONE
                    sagaStep: DONE
                    commitUnconfirmed: false
                    items:
                      - variantId: 52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5
                        sku: MF-TEE-BLACK-M
                        productName: Basic Tee
                        size: M
                        color: BLACK
                        quantity: 2
                        unitPrice:
                          amount: '299000.00'
                          currency: VND
                        lineTotal:
                          amount: '598000.00'
                          currency: VND
                    subtotal:
                      amount: '598000.00'
                      currency: VND
                    discountAmount:
                      amount: '50000.00'
                      currency: VND
                    shippingFee:
                      amount: '30000.00'
                      currency: VND
                    totalAmount:
                      amount: '578000.00'
                      currency: VND
                    createdAt: '2026-10-22T03:15:30.123Z'
                    updatedAt: '2026-10-22T03:16:01.000Z'
                    shippingAddress:
                      recipientName: Nguyen Van An
                      phone: '0901234567'
                      addressLine: 1 Dai Co Viet
                      ward: Le Dai Hanh
                      district: Hai Ba Trung
                      city: Ha Noi
```

Ghi chú: nếu nhóm contract muốn giữ đúng một example, chỉ cần thêm `refundState: NONE` vào example
CUSTOMER hiện tại và mô tả `sagaStep`/`commitUnconfirmed` trong schema.

## 4. Việc phải làm kèm theo khi contract được duyệt

1. Bỏ ngoại lệ `validation.schema.additionalProperties` trong
   `src/test/java/com/malefashion/order/support/OrderApiContract.java`, hoặc thu hẹp nó chỉ cho
   schema chưa đóng. Sau khi contract khai báo đủ field, ngoại lệ này không còn lý do tồn tại và
   đang che các field phát sinh ngoài contract.
2. Chạy `.\mvnw.cmd -B clean verify`: `OrderReadApiIT` và các test validate response phải xanh với
   validator strict hơn.
3. Cập nhật README mục 5: thêm ghi chú ADMIN nhận `sagaStep`, `commitUnconfirmed` và mọi role nhận
   `refundState`.
4. Không cần đổi code sản xuất, không cần migration, không đổi hành vi runtime.

## 5. Phương án thay thế và đánh đổi

| Phương án | Ưu điểm | Nhược điểm |
| --- | --- | --- |
| Thêm field tùy chọn vào `OrderResponse` (đề xuất) | Additive, một schema cho checkout và đọc đơn, client cũ không ảnh hưởng | Contract không diễn đạt được "chỉ ADMIN mới có" bằng kiểu dữ liệu; phải ghi trong description |
| Tách `AdminOrderResponse` và trả schema khác theo role | Kiểu dữ liệu chính xác cho từng role | OpenAPI 3.0 không chọn schema theo giá trị header một cách sạch sẽ; phải dùng `oneOf` hoặc hai operation, làm client phức tạp hơn |
| Đưa `sagaStep`/`commitUnconfirmed` ra endpoint quản trị riêng | Tách bạch quyền | Phải thêm endpoint, tăng phạm vi và việc bảo trì; chưa có nhu cầu từ consumer |

Đề xuất chọn phương án đầu vì thay đổi nhỏ, không phá vỡ consumer hiện có, và phản ánh đúng hành vi
đã được kiểm chứng.

## 6. Bằng chứng hành vi hiện tại

- `OrderReadApiIT.ownerReadsOwnOrderButOthersGet404AndAdminSeesAny`: CUSTOMER không có `sagaStep`,
  `commitUnconfirmed`; ADMIN có hai field; người khác nhận 404 `ORDER_NOT_FOUND`.
- `OrderReadApiIT.adminSeesCommitUnconfirmedFlag`: ADMIN thấy `sagaStep=DONE`,
  `commitUnconfirmed=true`; CUSTOMER không thấy hai field.
- `OrderResponseMapper`: `refundState` luôn được truyền, `sagaStep` và `commitUnconfirmed` chỉ truyền
  khi `admin=true`.
- Smoke test OrderOnly bước 5.1 đến 5.4 và 6.1 đến 6.2 đã chạy thật trên image cuối, xác nhận 401,
  403, quyền chủ đơn và 404 cho người khác.
