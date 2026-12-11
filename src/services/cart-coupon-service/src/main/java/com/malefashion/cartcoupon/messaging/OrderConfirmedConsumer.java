package com.malefashion.cartcoupon.messaging;

import com.malefashion.cartcoupon.domain.entity.Coupon;
import com.malefashion.cartcoupon.domain.entity.CouponUsage;
import com.malefashion.cartcoupon.domain.model.Cart;
import com.malefashion.cartcoupon.messaging.event.OrderConfirmedEvent;
import com.malefashion.cartcoupon.repository.CouponRepository;
import com.malefashion.cartcoupon.repository.CouponUsageRepository;
import com.malefashion.cartcoupon.service.CartService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * Lắng nghe sự kiện từ queue cart-coupon-service.events.
 *
 * <p>Routing keys được xử lý:</p>
 * <ul>
 *   <li>{@code order.confirmed} – ghi nhận coupon usage (idempotent) + xóa cart Redis</li>
 *   <li>{@code order.cancelled} – chỉ log, KHÔNG xóa cart theo contracts/events/order-cancelled.json</li>
 * </ul>
 *
 * <p>Queue, exchange, DLQ đã được khai báo bởi order-service khi khởi động.
 * Service này KHÔNG tự khai báo lại (theo contracts/README.md).</p>
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class OrderConfirmedConsumer {

    private final CartService cartService;
    private final CouponRepository couponRepository;
    private final CouponUsageRepository couponUsageRepository;

    @RabbitListener(queues = "cart-coupon-service.events")
    @Transactional
    public void handleOrderEvent(
            OrderConfirmedEvent event,
            @Header(value = "amqp_receivedRoutingKey", defaultValue = "") String routingKey) {

        if (event == null) {
            log.warn("Received null event on routingKey={}", routingKey);
            return;
        }

        String effectiveKey = (routingKey != null && !routingKey.isBlank())
                ? routingKey
                : (event.eventType() != null ? event.eventType() : "");

        log.info("Received event routingKey={} eventId={}", effectiveKey, event.eventId());

        switch (effectiveKey) {
            case "order.confirmed" -> handleOrderConfirmed(event);
            case "order.cancelled" -> handleOrderCancelled(event);
            default -> log.warn("Unknown routing key '{}', ignoring event eventId={}", effectiveKey, event.eventId());
        }
    }

    // ─────────────────────────────────────────────────────────────────────────

    private void handleOrderConfirmed(OrderConfirmedEvent event) {
        OrderConfirmedEvent.Payload payload = event.payload();
        if (payload == null) {
            log.error("order.confirmed event {} has null payload, skipping", event.eventId());
            return;
        }

        UUID orderId = payload.orderId();
        UUID userId  = payload.userId();
        String couponCode = payload.couponCode();

        // Fallback: order-confirmed.json không bắt buộc chứa couponCode, nên đọc từ Redis cart trước khi xóa
        if ((couponCode == null || couponCode.isBlank()) && userId != null) {
            Cart cart = cartService.getCart(userId);
            if (cart != null && cart.getAppliedCouponCode() != null && !cart.getAppliedCouponCode().isBlank()) {
                couponCode = cart.getAppliedCouponCode();
            }
        }

        log.info("Processing order.confirmed orderId={} userId={} couponCode={}", orderId, userId, couponCode);

        // ── 1. Ghi nhận coupon usage (idempotent theo orderId & couponId+userId)
        if (couponCode != null && !couponCode.isBlank()) {
            recordCouponUsage(couponCode, userId, orderId);
        }

        // ── 2. Xóa cart Redis ────────────────────────────────────────────────
        if (userId != null) {
            cartService.clearCart(userId);
            log.info("Cart cleared for userId={} after order.confirmed", userId);
        }
    }

    private void handleOrderCancelled(OrderConfirmedEvent event) {
        OrderConfirmedEvent.Payload payload = event.payload();
        if (payload == null) return;

        // Theo contracts/events/order-cancelled.json: giữ nguyên giỏ để khách có thể thử lại checkout
        log.info("Received order.cancelled orderId={} userId={} reason={} – keeping Redis cart intact",
                payload.orderId(), payload.userId(), payload.reason());
    }

    // ─────────────────────────────────────────────────────────────────────────

    /**
     * Tăng usedCount của coupon và tạo bản ghi CouponUsage.
     * Idempotent: kiểm tra {@code orderId} và {@code (couponId, userId)} trước khi ghi để tránh double-processing.
     */
    private void recordCouponUsage(String couponCode, UUID userId, UUID orderId) {
        // Idempotency guard: nếu orderId đã được ghi trước đó → bỏ qua
        if (orderId != null && couponUsageRepository.existsByOrderId(orderId)) {
            log.info("CouponUsage already recorded for orderId={}, skipping", orderId);
            return;
        }

        Optional<Coupon> couponOpt = couponRepository.findByCode(couponCode.trim().toUpperCase());
        if (couponOpt.isEmpty()) {
            log.warn("Coupon code '{}' not found in DB, cannot record usage", couponCode);
            return;
        }

        Coupon coupon = couponOpt.get();

        // Guard theo uq_coupon_user (coupon_id, user_id) tránh ConstraintViolationException
        if (userId != null && couponUsageRepository.existsByCouponIdAndUserId(coupon.getId(), userId)) {
            log.info("CouponUsage already exists for coupon={} userId={}, skipping", couponCode, userId);
            return;
        }

        // Tăng usedCount
        int currentUsed = coupon.getUsedCount() != null ? coupon.getUsedCount() : 0;
        coupon.setUsedCount(currentUsed + 1);
        couponRepository.save(coupon);

        // Lưu usage record
        CouponUsage usage = CouponUsage.builder()
                .coupon(coupon)
                .userId(userId)
                .orderId(orderId)
                .build();
        couponUsageRepository.save(usage);

        log.info("CouponUsage recorded: coupon={} userId={} orderId={}", couponCode, userId, orderId);
    }
}
