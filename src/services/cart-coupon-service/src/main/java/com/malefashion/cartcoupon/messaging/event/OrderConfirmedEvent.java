package com.malefashion.cartcoupon.messaging.event;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.malefashion.cartcoupon.dto.MoneyDto;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Event published by order-service khi đơn hàng được xác nhận hoặc hủy.
 * Routing key: order.confirmed / order.cancelled
 * Exchange   : malefashion.events (topic)
 * Queue      : cart-coupon-service.events
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record OrderConfirmedEvent(
        String eventId,
        String eventType,
        String traceId,
        Instant occurredAt,
        Payload payload
) {

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Payload(
            UUID orderId,
            String orderNumber,
            UUID userId,
            String userEmail,
            String customerName,
            String couponCode,       // optional / nullable
            List<OrderItem> items,
            MoneyDto totalAmount,
            Instant confirmedAt,
            String reason,           // có ở order.cancelled
            Instant cancelledAt      // có ở order.cancelled
    ) {}

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record OrderItem(
            UUID variantId,
            String sku,
            String productName,
            String size,
            String color,
            int quantity,
            MoneyDto lineTotal
    ) {}
}
