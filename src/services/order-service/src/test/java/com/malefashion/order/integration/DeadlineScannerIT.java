package com.malefashion.order.integration;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import com.malefashion.order.domain.model.CancelReason;
import com.malefashion.order.domain.model.Order;
import com.malefashion.order.domain.model.OrderStatus;
import com.malefashion.order.domain.model.RefundState;
import com.malefashion.order.domain.model.SagaStep;
import com.malefashion.order.infrastructure.messaging.MessageTypes;
import com.malefashion.order.infrastructure.persistence.OutboxEvent;
import com.malefashion.order.infrastructure.scheduler.DeadlineScanner;
import com.malefashion.order.infrastructure.scheduler.DeadlineScanner.ScanSummary;
import com.malefashion.order.support.LogCapture;
import com.malefashion.order.support.SchedulerIntegrationTestBase;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * C.1–C.5: scheduler gọi đúng method cho từng loại hạn, xử lý theo batch + thứ tự hạn chờ, cô lập
 * lỗi từng order, an toàn khi quét lặp/đồng thời và retry dùng lại eventId.
 */
class DeadlineScannerIT extends SchedulerIntegrationTestBase {

    @Test
    void sagaDeadlineProcessesOnlyOverdueOrders() {
        Order overdue = saveNewOrder(NOW.minusSeconds(1));
        Order notDue = saveNewOrder(NOW.plusSeconds(60));

        ScanSummary summary = deadlineScanner.scanOnce();

        assertThat(summary.processed()).isEqualTo(1);
        Order cancelled = reload(overdue.getId());
        assertThat(cancelled.getStatus()).isEqualTo(OrderStatus.CANCELLED);
        assertThat(cancelled.getCancelReason()).isEqualTo(CancelReason.SAGA_TIMEOUT);
        assertThat(cancelled.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(cancelled.getSagaDeadlineAt()).isNull();
        assertThat(outboxEvents(MessageTypes.EVENT_ORDER_CANCELLED)).hasSize(1);

        Order untouched = reload(notDue.getId());
        assertThat(untouched.getStatus()).isEqualTo(OrderStatus.PENDING);
        assertThat(untouched.getSagaStep()).isEqualTo(SagaStep.AWAITING_RESERVATION);
        assertThat(untouched.getSagaDeadlineAt()).isEqualTo(notDue.getSagaDeadlineAt());
    }

    @Test
    void compensationDeadlineProcessesOnlyOverdueOrders() {
        Order overdue = saveAwaitingRelease(CancelReason.PAYMENT_FAILED, NOW.minusSeconds(1));
        Order notDue = saveAwaitingRelease(CancelReason.PAYMENT_FAILED, NOW.plusSeconds(60));

        ScanSummary summary = deadlineScanner.scanOnce();

        assertThat(summary.processed()).isEqualTo(1);
        Order cancelled = reload(overdue.getId());
        assertThat(cancelled.getStatus()).isEqualTo(OrderStatus.CANCELLED);
        assertThat(cancelled.getCancelReason()).isEqualTo(CancelReason.PAYMENT_FAILED);
        assertThat(cancelled.getCompensationDeadlineAt()).isNull();
        assertThat(outboxEvents(MessageTypes.EVENT_ORDER_CANCELLED)).hasSize(1);

        Order untouched = reload(notDue.getId());
        assertThat(untouched.getStatus()).isEqualTo(OrderStatus.PENDING);
        assertThat(untouched.getSagaStep()).isEqualTo(SagaStep.AWAITING_RELEASE);
    }

    @Test
    void refundDeadlineProcessesOnlyOverdueOrders() {
        Order overdue = saveAwaitingRefund(NOW.minusSeconds(1));
        Order notDue = saveAwaitingRefund(NOW.plusSeconds(60));
        UUID refundEventId = overdue.getRefundCommandEventId();

        ScanSummary summary = deadlineScanner.scanOnce();

        assertThat(summary.processed()).isEqualTo(1);
        Order retried = reload(overdue.getId());
        assertThat(retried.getRefundRetryCount()).isEqualTo(1);
        assertThat(retried.getRefundDeadlineAt()).isEqualTo(NOW.plus(Duration.ofMinutes(1)));
        List<OutboxEvent> refunds = outboxEvents(MessageTypes.COMMAND_REFUND_PAYMENT);
        assertThat(refunds).hasSize(1);
        assertThat(refunds.getFirst().getEventId()).isEqualTo(refundEventId);

        Order untouched = reload(notDue.getId());
        assertThat(untouched.getRefundRetryCount()).isZero();
        assertThat(untouched.getRefundState()).isEqualTo(RefundState.REQUESTED);
    }

    @Test
    void commitDeadlineProcessesOnlyOverdueOrders() {
        Order overdue = saveAwaitingCommit(NOW.minusSeconds(1));
        Order notDue = saveAwaitingCommit(NOW.plusSeconds(60));
        UUID commitEventId = overdue.getCommitCommandEventId();

        ScanSummary summary = deadlineScanner.scanOnce();

        assertThat(summary.processed()).isEqualTo(1);
        Order retried = reload(overdue.getId());
        assertThat(retried.getCommitRetryCount()).isEqualTo(1);
        assertThat(retried.getCommitDeadlineAt()).isEqualTo(NOW.plus(Duration.ofSeconds(30)));
        List<OutboxEvent> commits = outboxEvents(MessageTypes.COMMAND_COMMIT_STOCK);
        assertThat(commits).hasSize(1);
        assertThat(commits.getFirst().getEventId()).isEqualTo(commitEventId);

        Order untouched = reload(notDue.getId());
        assertThat(untouched.getCommitRetryCount()).isZero();
        assertThat(untouched.getSagaStep()).isEqualTo(SagaStep.AWAITING_COMMIT);
    }

    /**
     * C.2: 120 đơn quá hạn, batch 50 → 3 vòng (50 + 50 + 20), xử lý đúng thứ tự hạn chờ tăng dần.
     */
    @Test
    void processesOverdueOrdersInDeadlineOrderAcrossBatches() {
        int total = 120;
        List<UUID> expectedOrder = new ArrayList<>();
        for (int i = 0; i < total; i++) {
            // i nhỏ hơn → hạn sớm hơn; mỗi đơn lệch nhau 1 giây để thứ tự xác định.
            expectedOrder.add(saveNewOrder(NOW.minusSeconds(total - i)).getId());
        }

        Logger logger = (Logger) LoggerFactory.getLogger(DeadlineScanner.class);
        Level previous = logger.getLevel();
        logger.setLevel(Level.DEBUG);
        ScanSummary summary;
        List<UUID> processedOrder = new ArrayList<>();
        try (LogCapture capture = LogCapture.attach()) {
            summary = deadlineScanner.scanOnce();
            capture.lines().stream()
                    .filter(line -> line.startsWith("Deadline processed type=SAGA orderId="))
                    .map(line -> UUID.fromString(
                            line.substring(line.indexOf("orderId=") + "orderId=".length())))
                    .forEach(processedOrder::add);
        } finally {
            logger.setLevel(previous);
        }

        assertThat(summary.loops()).isEqualTo(3);
        assertThat(summary.processed()).isEqualTo(total);
        assertThat(summary.errors()).isZero();
        assertThat(processedOrder).containsExactlyElementsOf(expectedOrder);
        assertThat(countByStatus(OrderStatus.CANCELLED)).isEqualTo(total);
    }

    /**
     * C.2: batch đầy liên tiếp chỉ chạy tối đa 10 vòng một lần gọi; phần còn lại để lần sau.
     */
    @Test
    void stopsAfterTenConsecutiveFullBatches() {
        int total = 501;
        for (int i = 0; i < total; i++) {
            saveNewOrder(NOW.minusSeconds(total - i));
        }

        ScanSummary summary = deadlineScanner.scanOnce();

        assertThat(summary.loops()).isEqualTo(DeadlineScanner.MAX_LOOPS);
        assertThat(summary.processed()).isEqualTo(500);
        assertThat(countByStatus(OrderStatus.CANCELLED)).isEqualTo(500);
        assertThat(countByStatus(OrderStatus.PENDING)).isEqualTo(1);
    }

    /**
     * C.3: một order lỗi (refund thiếu paymentId nên outbox refund ném lỗi) không chặn order khác,
     * được log ERROR kèm type/orderId, tăng counter lỗi và được thử lại ở lần quét sau.
     */
    @Test
    void perOrderFailureIsIsolatedLoggedAndRetriedNextScan() {
        Order broken = saveBrokenRefund(NOW.minusSeconds(2));
        Order valid = saveNewOrder(NOW.minusSeconds(1));

        try (LogCapture capture = LogCapture.attach()) {
            ScanSummary summary = deadlineScanner.scanOnce();

            assertThat(summary.processed()).isEqualTo(1);
            assertThat(summary.errors()).isEqualTo(1);
            assertThat(capture.lines()).anyMatch(line -> line
                    .startsWith("Deadline processing failed type=REFUND orderId="
                            + broken.getId()));
        }

        Order stillRequested = reload(broken.getId());
        assertThat(stillRequested.getRefundState()).isEqualTo(RefundState.REQUESTED);
        // Transaction của order lỗi rollback nên retry count/outbox không bị ghi dở.
        assertThat(stillRequested.getRefundRetryCount()).isZero();
        assertThat(outboxEvents(MessageTypes.COMMAND_REFUND_PAYMENT)).isEmpty();
        assertThat(reload(valid.getId()).getStatus()).isEqualTo(OrderStatus.CANCELLED);
        assertThat(meterRegistry.get("order.deadline.errors").tag("type", "REFUND")
                .counter().count()).isGreaterThanOrEqualTo(1.0);

        // Lần quét sau vẫn thử lại đúng order lỗi.
        ScanSummary second = deadlineScanner.scanOnce();
        assertThat(second.errors()).isEqualTo(1);
        assertThat(reload(broken.getId()).getRefundState()).isEqualTo(RefundState.REQUESTED);
    }

    /**
     * C.4: hai lần quét đồng thời cùng thấy một order; khóa ghi + kiểm tra lại khiến chỉ một lần
     * áp dụng, không sinh outbox trùng.
     */
    @Test
    void concurrentScansApplySingleTransition() throws Exception {
        Order order = saveAwaitingPayment(NOW.minusSeconds(1));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<ScanSummary> first = pool.submit(() -> {
                start.await();
                return deadlineScanner.scanOnce();
            });
            Future<ScanSummary> second = pool.submit(() -> {
                start.await();
                return deadlineScanner.scanOnce();
            });
            start.countDown();
            int processed = first.get().processed() + second.get().processed();
            assertThat(processed).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }

        deadlineScanner.scanOnce();
        deadlineScanner.scanOnce();

        Order released = reload(order.getId());
        assertThat(released.getStatus()).isEqualTo(OrderStatus.PENDING);
        assertThat(released.getSagaStep()).isEqualTo(SagaStep.AWAITING_RELEASE);
        assertThat(outboxEvents(MessageTypes.COMMAND_RELEASE_STOCK)).hasSize(1);
        assertThat(outboxEvents(MessageTypes.EVENT_ORDER_CANCELLED)).isEmpty();
    }

    /**
     * C.5 refund: retry 1 và retry 2 chèn hai dòng outbox cùng event_id; lần thứ ba hết lượt →
     * REFUND_FAILED, không phát order.cancelled.
     */
    @Test
    void refundDeadlineRetriesWithSameEventIdThenFails() {
        Order order = saveAwaitingRefund(NOW.minusSeconds(1));
        UUID refundEventId = order.getRefundCommandEventId();

        deadlineScanner.scanOnce();
        assertThat(outboxEvents(MessageTypes.COMMAND_REFUND_PAYMENT)).hasSize(1);

        clock.advance(Duration.ofMinutes(1).plusSeconds(1));
        deadlineScanner.scanOnce();
        List<OutboxEvent> refunds = outboxEvents(MessageTypes.COMMAND_REFUND_PAYMENT);
        assertThat(refunds).hasSize(2);
        assertThat(refunds).allSatisfy(refund ->
                assertThat(refund.getEventId()).isEqualTo(refundEventId));

        clock.advance(Duration.ofMinutes(2).plusSeconds(1));
        deadlineScanner.scanOnce();

        Order failed = reload(order.getId());
        assertThat(failed.getStatus()).isEqualTo(OrderStatus.FAILED);
        assertThat(failed.getCancelReason()).isEqualTo(CancelReason.STOCK_COMMIT_FAILED);
        assertThat(failed.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(failed.getRefundState()).isEqualTo(RefundState.REFUND_FAILED);
        assertThat(failed.getRefundDeadlineAt()).isNull();
        assertThat(outboxEvents(MessageTypes.COMMAND_REFUND_PAYMENT)).hasSize(2);
        assertThat(outboxEvents(MessageTypes.EVENT_ORDER_CANCELLED)).isEmpty();
    }

    /**
     * C.5 commit: hai lần gửi lại dùng đúng event_id; hết lượt → FAILED/commit_unconfirmed và
     * KHÔNG phát order.cancelled.
     */
    @Test
    void commitDeadlineRetriesWithSameEventIdThenMarksUnconfirmed() {
        Order order = saveAwaitingCommit(NOW.minusSeconds(1));
        UUID commitEventId = order.getCommitCommandEventId();

        deadlineScanner.scanOnce();
        assertThat(outboxEvents(MessageTypes.COMMAND_COMMIT_STOCK)).hasSize(1);

        clock.advance(Duration.ofSeconds(30).plusSeconds(1));
        deadlineScanner.scanOnce();
        List<OutboxEvent> commits = outboxEvents(MessageTypes.COMMAND_COMMIT_STOCK);
        assertThat(commits).hasSize(2);
        assertThat(commits).allSatisfy(commit ->
                assertThat(commit.getEventId()).isEqualTo(commitEventId));

        clock.advance(Duration.ofMinutes(1).plusSeconds(2));
        deadlineScanner.scanOnce();

        Order unconfirmed = reload(order.getId());
        assertThat(unconfirmed.getStatus()).isEqualTo(OrderStatus.FAILED);
        assertThat(unconfirmed.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(unconfirmed.isCommitUnconfirmed()).isTrue();
        assertThat(unconfirmed.getCancelReason()).isNull();
        assertThat(outboxEvents(MessageTypes.COMMAND_COMMIT_STOCK)).hasSize(2);
        assertThat(outboxEvents(MessageTypes.EVENT_ORDER_CANCELLED)).isEmpty();
    }

    /**
     * Refund REQUESTED nhưng chưa có paymentId: outbox refund ném NPE, transaction rollback.
     */
    private Order saveBrokenRefund(java.time.Instant deadline) {
        Order order = saveNewOrder(NOW.plus(Duration.ofMinutes(10)));
        order.applyReservation(UUID.randomUUID(), NOW.plus(Duration.ofMinutes(15)), NOW);
        order.moveToStep(SagaStep.AWAITING_REFUND, NOW);
        order.startRefund(Duration.ofMinutes(2), NOW, UUID.randomUUID());
        order.setRefundDeadline(deadline, NOW);
        return orderRepository.saveAndFlush(order);
    }
}
