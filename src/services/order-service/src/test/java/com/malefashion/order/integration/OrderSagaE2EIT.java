package com.malefashion.order.integration;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.malefashion.order.domain.model.CancelReason;
import com.malefashion.order.domain.model.Order;
import com.malefashion.order.domain.model.OrderStatus;
import com.malefashion.order.domain.model.RefundState;
import com.malefashion.order.domain.model.SagaStep;
import com.malefashion.order.infrastructure.messaging.MessageTypes;
import com.malefashion.order.infrastructure.messaging.MessagingTopology;
import com.malefashion.order.support.FakeInventoryPayment.Command;
import com.malefashion.order.support.SagaE2EIntegrationTestBase;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * D.1–D.8: end-to-end với RabbitMQ thật. inventory-service/payment-service chỉ được thay bằng
 * {@link com.malefashion.order.support.FakeInventoryPayment} ở phía consumer command; order-service,
 * outbox publisher, broker, listener, inbox và scheduler đều là code thật. Clock điều khiển được nên
 * test hạn chờ không phải ngủ.
 */
class OrderSagaE2EIT extends SagaE2EIntegrationTestBase {

    private static final String CHECKOUT_TOTAL = "530000.00";

    /**
     * D.1: checkout → reserve → payment → commit → CONFIRMED, notification nhận order.created và
     * order.confirmed, không có order.cancelled.
     */
    @Test
    void happyPathBecomesConfirmedAndNotifies() {
        UUID orderId = checkoutOrder();

        awaitStatus(orderId, OrderStatus.CONFIRMED);
        Order confirmed = reload(orderId);
        assertThat(confirmed.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(confirmed.isCommitUnconfirmed()).isFalse();
        assertThat(confirmed.getCancelReason()).isNull();

        List<Notification> notifications = drainNotifications(2);
        Notification created = single(notifications, orderId, MessageTypes.EVENT_ORDER_CREATED);
        Notification confirmedNotification =
                single(notifications, orderId, MessageTypes.EVENT_ORDER_CONFIRMED);
        assertThat(created.payloadText("orderId")).isEqualTo(orderId.toString());
        assertThat(confirmedNotification.body().path("payload").path("confirmedAt").asText())
                .isNotEmpty();
        assertThat(notificationsFor(notifications, orderId, MessageTypes.EVENT_ORDER_CANCELLED))
                .isEmpty();

        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_RESERVE_STOCK, orderId))
                .hasSize(1);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_PROCESS_PAYMENT, orderId))
                .hasSize(1);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_COMMIT_STOCK, orderId))
                .hasSize(1);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_RELEASE_STOCK, orderId)).isEmpty();
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isZero();
    }

    /**
     * D.2: hết hàng khi giữ chỗ → CANCELLED/OUT_OF_STOCK, không gửi release, không gọi payment.
     */
    @Test
    void outOfStockCancelsWithoutRelease() {
        fake.failReservation();

        UUID orderId = checkoutOrder();

        awaitStatus(orderId, OrderStatus.CANCELLED);
        Order order = reload(orderId);
        assertThat(order.getCancelReason()).isEqualTo(CancelReason.OUT_OF_STOCK);
        assertThat(order.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_RELEASE_STOCK, orderId)).isEmpty();
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_PROCESS_PAYMENT, orderId)).isEmpty();

        List<Notification> notifications = drainNotifications(2);
        assertThat(notificationsFor(notifications, orderId, MessageTypes.EVENT_ORDER_CANCELLED))
                .hasSize(1);
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isEqualTo(1);
    }

    /**
     * D.3: thanh toán thất bại → release → stock-released → CANCELLED/PAYMENT_FAILED, không refund.
     */
    @Test
    void paymentFailureReleasesThenCancels() {
        fake.failPayment();

        UUID orderId = checkoutOrder();

        awaitStatus(orderId, OrderStatus.CANCELLED);
        Order order = reload(orderId);
        assertThat(order.getCancelReason()).isEqualTo(CancelReason.PAYMENT_FAILED);
        assertThat(order.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_RELEASE_STOCK, orderId))
                .hasSize(1);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_REFUND_PAYMENT, orderId)).isEmpty();
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isEqualTo(1);
    }

    /**
     * D.4: payment im lặng → scheduler hủy do SAGA_TIMEOUT và release kho; payment.succeeded đến
     * muộn chỉ sinh refund, không phát order.cancelled lần hai.
     */
    @Test
    void sagaTimeoutCancelsAndLatePaymentOnlyRefunds() {
        fake.silencePayment();

        UUID orderId = checkoutOrder();
        awaitSagaStep(orderId, SagaStep.AWAITING_PAYMENT);
        awaitCommands(MessageTypes.COMMAND_PROCESS_PAYMENT, orderId, 1);

        clock.advance(Duration.ofMinutes(10));
        deadlineScanner.scanOnce();

        awaitStatus(orderId, OrderStatus.CANCELLED);
        assertThat(reload(orderId).getCancelReason()).isEqualTo(CancelReason.SAGA_TIMEOUT);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_RELEASE_STOCK, orderId))
                .hasSize(1);
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isEqualTo(1);

        fake.emitPaymentSucceeded(orderId, CHECKOUT_TOTAL);
        awaitCommands(MessageTypes.COMMAND_REFUND_PAYMENT, orderId, 1);
        awaitCondition("late payment refunded", () -> {
            Order current = reload(orderId);
            return current.getRefundState() == RefundState.REFUNDED;
        });

        Order order = reload(orderId);
        assertThat(order.getStatus()).isEqualTo(OrderStatus.CANCELLED);
        assertThat(order.getCancelReason()).isEqualTo(CancelReason.SAGA_TIMEOUT);
        // Không có order.cancelled thứ hai sau refund muộn.
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isEqualTo(1);
    }

    /**
     * D.5: inventory im lặng khi commit → scheduler gửi lại đúng eventId hai lần → FAILED /
     * commit_unconfirmed; stock-committed muộn tự đưa đơn về CONFIRMED.
     */
    @Test
    void commitSilenceRetriesSameEventIdThenRecoversOnLateCommit() {
        fake.silenceCommit();

        UUID orderId = checkoutOrder();
        awaitSagaStep(orderId, SagaStep.AWAITING_COMMIT);
        awaitCommands(MessageTypes.COMMAND_COMMIT_STOCK, orderId, 1);
        UUID commitEventId = reload(orderId).getCommitCommandEventId();
        assertThat(commitEventId).isNotNull();

        clock.advance(Duration.ofMinutes(1));
        deadlineScanner.scanOnce();
        awaitCommands(MessageTypes.COMMAND_COMMIT_STOCK, orderId, 2);
        assertThat(reload(orderId).getCommitRetryCount()).isEqualTo(1);

        clock.advance(Duration.ofSeconds(30));
        deadlineScanner.scanOnce();
        awaitCommands(MessageTypes.COMMAND_COMMIT_STOCK, orderId, 3);
        assertThat(reload(orderId).getCommitRetryCount()).isEqualTo(2);

        clock.advance(Duration.ofMinutes(1));
        deadlineScanner.scanOnce();

        Order unconfirmed = reload(orderId);
        assertThat(unconfirmed.getStatus()).isEqualTo(OrderStatus.FAILED);
        assertThat(unconfirmed.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(unconfirmed.isCommitUnconfirmed()).isTrue();
        assertThat(unconfirmed.getCancelReason()).isNull();

        List<Command> commits =
                fake.receivedForOrder(MessageTypes.COMMAND_COMMIT_STOCK, orderId);
        assertThat(commits).hasSize(3);
        assertThat(commits).allSatisfy(command ->
                assertThat(command.messageId()).isEqualTo(commitEventId.toString()));

        fake.emitStockCommitted(orderId, unconfirmed.getReservationId());

        awaitStatus(orderId, OrderStatus.CONFIRMED);
        assertThat(reload(orderId).isCommitUnconfirmed()).isFalse();
    }

    /**
     * D.6a: inventory báo commit thất bại → refund → payment.refunded → CANCELLED/
     * STOCK_COMMIT_FAILED, không release kho.
     */
    @Test
    void stockCommitFailureRefundsThenCancels() {
        fake.failCommit();

        UUID orderId = checkoutOrder();

        awaitStatus(orderId, OrderStatus.CANCELLED);
        Order order = reload(orderId);
        assertThat(order.getCancelReason()).isEqualTo(CancelReason.STOCK_COMMIT_FAILED);
        assertThat(order.getRefundState()).isEqualTo(RefundState.REFUNDED);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_REFUND_PAYMENT, orderId))
                .hasSize(1);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_RELEASE_STOCK, orderId)).isEmpty();
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isEqualTo(1);
    }

    /**
     * D.6b: payment im lặng khi refund → scheduler gửi lại đúng eventId tới khi hết lượt →
     * REFUND_FAILED, đơn FAILED và không phát order.cancelled.
     */
    @Test
    void silentRefundExhaustsRetriesAndFailsOrder() {
        fake.failCommit();
        fake.silenceRefund();

        UUID orderId = checkoutOrder();
        awaitSagaStep(orderId, SagaStep.AWAITING_REFUND);
        awaitCommands(MessageTypes.COMMAND_REFUND_PAYMENT, orderId, 1);
        UUID refundEventId = reload(orderId).getRefundCommandEventId();
        assertThat(refundEventId).isNotNull();

        clock.advance(Duration.ofMinutes(2));
        deadlineScanner.scanOnce();
        awaitCommands(MessageTypes.COMMAND_REFUND_PAYMENT, orderId, 2);
        assertThat(reload(orderId).getRefundRetryCount()).isEqualTo(1);

        clock.advance(Duration.ofMinutes(1));
        deadlineScanner.scanOnce();
        awaitCommands(MessageTypes.COMMAND_REFUND_PAYMENT, orderId, 3);
        assertThat(reload(orderId).getRefundRetryCount()).isEqualTo(2);

        clock.advance(Duration.ofMinutes(2));
        deadlineScanner.scanOnce();

        Order failed = reload(orderId);
        assertThat(failed.getRefundState()).isEqualTo(RefundState.REFUND_FAILED);
        assertThat(failed.getStatus()).isEqualTo(OrderStatus.FAILED);
        assertThat(failed.getSagaStep()).isEqualTo(SagaStep.DONE);
        assertThat(failed.getCancelReason()).isEqualTo(CancelReason.STOCK_COMMIT_FAILED);

        List<Command> refunds =
                fake.receivedForOrder(MessageTypes.COMMAND_REFUND_PAYMENT, orderId);
        assertThat(refunds).hasSize(3);
        assertThat(refunds).allSatisfy(command ->
                assertThat(command.messageId()).isEqualTo(refundEventId.toString()));
        assertThat(orderEventCount(MessageTypes.EVENT_ORDER_CANCELLED)).isZero();
    }

    /**
     * D.7a: cùng một eventId gửi hai lần chỉ được xử lý một lần (inbox dedupe).
     */
    @Test
    void duplicateEventIdIsProcessedOnce() throws Exception {
        fake.silencePayment();

        UUID orderId = checkoutOrder();
        awaitCommands(MessageTypes.COMMAND_PROCESS_PAYMENT, orderId, 1);

        JsonNode paid = firstExample("payment-succeeded.json");
        retarget(paid, orderId);
        ((ObjectNode) paid.path("payload").path("amount")).put("amount", CHECKOUT_TOTAL);
        UUID eventId = UUID.randomUUID();
        ((ObjectNode) paid).put("eventId", eventId.toString());

        sendRawEvent(MessageTypes.EVENT_PAYMENT_SUCCEEDED, eventId, json(paid));
        sendRawEvent(MessageTypes.EVENT_PAYMENT_SUCCEEDED, eventId, json(paid));
        awaitProcessed(eventId);

        awaitStatus(orderId, OrderStatus.CONFIRMED);
        assertThat(processedMessageCount(eventId)).isEqualTo(1);
        assertThat(fake.receivedForOrder(MessageTypes.COMMAND_COMMIT_STOCK, orderId)).hasSize(1);
    }

    /**
     * D.7b: message hỏng (không phải JSON) đi thẳng DLQ, không kẹt queue chính.
     */
    @Test
    void brokenMessageGoesToDeadLetterQueue() {
        sendRaw(MessageTypes.EVENT_STOCK_RESERVED, MessageTypes.EVENT_STOCK_RESERVED,
                UUID.randomUUID(), "{not-json");

        awaitDeadLettered(MessagingTopology.ORDER_SAGA_EVENTS_DLQ);
        assertNoFurtherDelivery(MessagingTopology.ORDER_SAGA_EVENTS_DLQ);
    }

    /**
     * D.8: mọi message order-service phát ra (command lẫn event) đều có messageId = eventId, header
     * type/x-event-version khớp body, traceparent W3C hợp lệ và envelope/payload đúng schema.
     */
    @Test
    void allOutgoingMessagesMatchContract() {
        UUID orderId = checkoutOrder();
        awaitStatus(orderId, OrderStatus.CONFIRMED);
        List<Notification> notifications = drainNotifications(2);

        assertThat(notifications).isNotEmpty();
        assertThat(notifications).allSatisfy(notification ->
                assertOutgoingMessage(notification.eventType(), notification.messageId(),
                        notification.eventVersion(), notification.traceparent(),
                        json(notification.body())));

        List<Command> commands = fake.received();
        assertThat(commands).isNotEmpty();
        assertThat(commands).allSatisfy(command ->
                assertOutgoingMessage(command.type(), command.messageId(),
                        command.eventVersion(), command.traceparent(), command.body()));
        assertThat(commands).extracting(Command::messageId).doesNotHaveDuplicates();
    }

    private void awaitCommands(String type, UUID orderId, int count) {
        awaitCondition(type + " commands for " + orderId + " >= " + count,
                () -> fake.receivedForOrder(type, orderId).size() >= count);
    }

    private long orderEventCount(String eventType) {
        return outboxEventRepository.findAll().stream()
                .filter(event -> eventType.equals(event.getEventType()))
                .count();
    }

    private Notification single(List<Notification> notifications, UUID orderId,
                                String eventType) {
        List<Notification> matches = notificationsFor(notifications, orderId, eventType);
        assertThat(matches).as("notifications of type %s", eventType).hasSize(1);
        return matches.getFirst();
    }
}
