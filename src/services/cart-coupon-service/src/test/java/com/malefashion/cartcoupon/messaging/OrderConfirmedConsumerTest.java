package com.malefashion.cartcoupon.messaging;

import com.malefashion.cartcoupon.domain.entity.Coupon;
import com.malefashion.cartcoupon.domain.entity.CouponUsage;
import com.malefashion.cartcoupon.domain.model.Cart;
import com.malefashion.cartcoupon.dto.MoneyDto;
import com.malefashion.cartcoupon.messaging.event.OrderConfirmedEvent;
import com.malefashion.cartcoupon.repository.CouponRepository;
import com.malefashion.cartcoupon.repository.CouponUsageRepository;
import com.malefashion.cartcoupon.service.CartService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class OrderConfirmedConsumerTest {

    @Mock
    private CartService cartService;

    @Mock
    private CouponRepository couponRepository;

    @Mock
    private CouponUsageRepository couponUsageRepository;

    @InjectMocks
    private OrderConfirmedConsumer consumer;

    @Test
    @DisplayName("order.confirmed with couponCode records usage, increments usedCount, and clears cart")
    void handleOrderConfirmed_withPayloadCoupon() {
        UUID orderId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        UUID couponId = UUID.randomUUID();

        Coupon coupon = Coupon.builder()
                .id(couponId)
                .code("SUMMER10")
                .usedCount(2)
                .build();

        when(couponUsageRepository.existsByOrderId(orderId)).thenReturn(false);
        when(couponRepository.findByCode("SUMMER10")).thenReturn(Optional.of(coupon));
        when(couponUsageRepository.existsByCouponIdAndUserId(couponId, userId)).thenReturn(false);

        OrderConfirmedEvent event = new OrderConfirmedEvent(
                UUID.randomUUID().toString(),
                "order.confirmed",
                "trace-123",
                Instant.now(),
                new OrderConfirmedEvent.Payload(
                        orderId,
                        "MF-20261126-ABC123",
                        userId,
                        "an@example.com",
                        "Nguyen Van An",
                        "SUMMER10",
                        List.of(),
                        new MoneyDto("578000.00", "VND"),
                        Instant.now(),
                        null,
                        null
                )
        );

        consumer.handleOrderEvent(event, "order.confirmed");

        assertThat(coupon.getUsedCount()).isEqualTo(3);
        verify(couponRepository).save(coupon);

        ArgumentCaptor<CouponUsage> usageCaptor = ArgumentCaptor.forClass(CouponUsage.class);
        verify(couponUsageRepository).save(usageCaptor.capture());
        assertThat(usageCaptor.getValue().getOrderId()).isEqualTo(orderId);
        assertThat(usageCaptor.getValue().getUserId()).isEqualTo(userId);
        assertThat(usageCaptor.getValue().getCoupon()).isEqualTo(coupon);

        verify(cartService).clearCart(userId);
    }

    @Test
    @DisplayName("order.confirmed without couponCode in payload falls back to Redis cart coupon")
    void handleOrderConfirmed_fallbackToRedisCartCoupon() {
        UUID orderId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();
        UUID couponId = UUID.randomUUID();

        Cart redisCart = Cart.builder()
                .cartId(UUID.randomUUID())
                .userId(userId)
                .appliedCouponCode("WELCOME20")
                .build();

        Coupon coupon = Coupon.builder()
                .id(couponId)
                .code("WELCOME20")
                .usedCount(0)
                .build();

        when(cartService.getCart(userId)).thenReturn(redisCart);
        when(couponUsageRepository.existsByOrderId(orderId)).thenReturn(false);
        when(couponRepository.findByCode("WELCOME20")).thenReturn(Optional.of(coupon));
        when(couponUsageRepository.existsByCouponIdAndUserId(couponId, userId)).thenReturn(false);

        OrderConfirmedEvent event = new OrderConfirmedEvent(
                UUID.randomUUID().toString(),
                "order.confirmed",
                "trace-456",
                Instant.now(),
                new OrderConfirmedEvent.Payload(
                        orderId,
                        "MF-20261126-XYZ999",
                        userId,
                        "an@example.com",
                        "Nguyen Van An",
                        null,
                        List.of(),
                        new MoneyDto("400000.00", "VND"),
                        Instant.now(),
                        null,
                        null
                )
        );

        consumer.handleOrderEvent(event, "order.confirmed");

        assertThat(coupon.getUsedCount()).isEqualTo(1);
        verify(couponUsageRepository).save(any(CouponUsage.class));
        verify(cartService).clearCart(userId);
    }

    @Test
    @DisplayName("order.confirmed is idempotent when orderId was already recorded")
    void handleOrderConfirmed_idempotentByOrderId() {
        UUID orderId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();

        when(couponUsageRepository.existsByOrderId(orderId)).thenReturn(true);

        OrderConfirmedEvent event = new OrderConfirmedEvent(
                UUID.randomUUID().toString(),
                "order.confirmed",
                "trace-dup",
                Instant.now(),
                new OrderConfirmedEvent.Payload(
                        orderId,
                        "MF-20261126-DUP111",
                        userId,
                        "an@example.com",
                        "Nguyen Van An",
                        "SUMMER10",
                        List.of(),
                        new MoneyDto("500000.00", "VND"),
                        Instant.now(),
                        null,
                        null
                )
        );

        consumer.handleOrderEvent(event, "order.confirmed");

        verify(couponRepository, never()).save(any());
        verify(couponUsageRepository, never()).save(any());
        verify(cartService).clearCart(userId);
    }

    @Test
    @DisplayName("order.cancelled keeps Redis cart intact per contract")
    void handleOrderCancelled_keepsCartIntact() {
        UUID orderId = UUID.randomUUID();
        UUID userId = UUID.randomUUID();

        OrderConfirmedEvent event = new OrderConfirmedEvent(
                UUID.randomUUID().toString(),
                "order.cancelled",
                "trace-cancel",
                Instant.now(),
                new OrderConfirmedEvent.Payload(
                        orderId,
                        "MF-20261126-CAN111",
                        userId,
                        "an@example.com",
                        "Nguyen Van An",
                        null,
                        null,
                        null,
                        null,
                        "PAYMENT_FAILED",
                        Instant.now()
                )
        );

        consumer.handleOrderEvent(event, "order.cancelled");

        verify(cartService, never()).clearCart(any());
        verify(couponUsageRepository, never()).save(any());
    }
}
