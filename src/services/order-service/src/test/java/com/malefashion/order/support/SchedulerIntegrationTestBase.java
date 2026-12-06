package com.malefashion.order.support;

import com.malefashion.order.domain.model.CancelReason;
import com.malefashion.order.domain.model.Order;
import com.malefashion.order.domain.model.SagaStep;
import com.malefashion.order.infrastructure.scheduler.DeadlineScanner;
import com.malefashion.order.infrastructure.scheduler.RetentionCleaner;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * PostgreSQL thật + scheduler bật (nhưng interval 24 giờ để không tự chạy) + clock MutableClock.
 * Test gọi thẳng {@link DeadlineScanner#scanOnce()} / {@code checkCommitUnconfirmed()} và
 * {@link RetentionCleaner#cleanup()} để kiểm soát thời điểm tuyệt đối.
 */
public abstract class SchedulerIntegrationTestBase extends SagaHandlerTestBase {

    private static final AtomicInteger SEQUENCE = new AtomicInteger();

    @Autowired
    protected DeadlineScanner deadlineScanner;

    @Autowired
    protected RetentionCleaner retentionCleaner;

    @Autowired
    protected MeterRegistry meterRegistry;

    @DynamicPropertySource
    static void enableScheduler(DynamicPropertyRegistry registry) {
        registry.add("order.test.scheduler-enabled", () -> "true");
        registry.add("order.scheduler.enabled", () -> "true");
        // Interval dài để scheduler thật không tự chen vào giữa test.
        registry.add("order.scheduler.deadline-scan-interval", () -> "PT24H");
        registry.add("order.scheduler.unconfirmed-alert-interval", () -> "PT24H");
        registry.add("order.scheduler.cleanup-enabled", () -> "true");
        registry.add("order.scheduler.cleanup-interval", () -> "PT24H");
    }

    protected Order saveNewOrder(Instant sagaDeadlineAt) {
        return orderRepository.saveAndFlush(OrderFixtures.newOrder(randomId(), nextOrderNumber(),
                NOW, sagaDeadlineAt));
    }

    protected Order saveAwaitingPayment(Instant sagaDeadlineAt) {
        Order order = saveNewOrder(sagaDeadlineAt);
        order.applyReservation(UUID.randomUUID(), NOW.plus(Duration.ofMinutes(15)), NOW);
        order.moveToStep(SagaStep.AWAITING_PAYMENT, NOW);
        return orderRepository.saveAndFlush(order);
    }

    protected Order saveAwaitingRelease(CancelReason reason, Instant compensationDeadlineAt) {
        Order order = saveAwaitingPayment(NOW.plus(Duration.ofMinutes(10)));
        order.setPendingCancelReason(reason, NOW);
        order.moveToStep(SagaStep.AWAITING_RELEASE, NOW);
        order.setCompensationDeadline(compensationDeadlineAt, NOW);
        order.clearSagaDeadline(NOW);
        return orderRepository.saveAndFlush(order);
    }

    protected Order saveAwaitingRefund(Instant refundDeadlineAt) {
        Order order = saveNewOrder(NOW.plus(Duration.ofMinutes(10)));
        order.applyReservation(UUID.randomUUID(), NOW.plus(Duration.ofMinutes(15)), NOW);
        order.applyPayment(UUID.randomUUID(), OrderFixtures.TOTAL,
                OrderFixtures.PROVIDER_TRANSACTION_ID, NOW);
        order.setPendingCancelReason(CancelReason.STOCK_COMMIT_FAILED, NOW);
        order.moveToStep(SagaStep.AWAITING_REFUND, NOW);
        order.startRefund(Duration.ofMinutes(2), NOW, UUID.randomUUID());
        order.setRefundDeadline(refundDeadlineAt, NOW);
        return orderRepository.saveAndFlush(order);
    }

    protected Order saveAwaitingCommit(Instant commitDeadlineAt) {
        Order order = saveNewOrder(NOW.plus(Duration.ofMinutes(10)));
        order.applyReservation(UUID.randomUUID(), NOW.plus(Duration.ofMinutes(15)), NOW);
        order.applyPayment(UUID.randomUUID(), OrderFixtures.TOTAL,
                OrderFixtures.PROVIDER_TRANSACTION_ID, NOW);
        order.startCommit(Duration.ofMinutes(1), NOW, UUID.randomUUID());
        order.moveToStep(SagaStep.AWAITING_COMMIT, NOW);
        order.setCommitDeadline(commitDeadlineAt, NOW);
        return orderRepository.saveAndFlush(order);
    }

    protected Order saveCommitUnconfirmed() {
        Order order = saveAwaitingCommit(NOW.minusSeconds(1));
        order.markCommitUnconfirmed(NOW);
        return orderRepository.saveAndFlush(order);
    }

    protected Order reload(UUID orderId) {
        return orderRepository.findWithItemsById(orderId).orElseThrow();
    }

    protected long countByStatus(com.malefashion.order.domain.model.OrderStatus status) {
        Long count = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM orders WHERE status = ?", Long.class, status.name());
        return count == null ? 0 : count;
    }

    protected static UUID randomId() {
        return UUID.randomUUID();
    }

    /**
     * order_number có unique constraint và check constraint; sequence bảo đảm duy nhất trong test.
     */
    protected static String nextOrderNumber() {
        String suffix = String.format("%06d", SEQUENCE.incrementAndGet());
        return "MF-20261022-" + suffix;
    }
}
