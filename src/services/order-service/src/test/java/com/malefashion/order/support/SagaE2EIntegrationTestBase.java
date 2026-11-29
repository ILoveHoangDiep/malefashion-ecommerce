package com.malefashion.order.support;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.malefashion.order.domain.model.Order;
import com.malefashion.order.domain.model.OrderStatus;
import com.malefashion.order.domain.model.SagaStep;
import com.malefashion.order.infrastructure.messaging.MessagingTopology;
import com.malefashion.order.infrastructure.persistence.OrderRepository;
import com.malefashion.order.infrastructure.scheduler.DeadlineScanner;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.amqp.core.Message;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.BooleanSupplier;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * E2E với RabbitMQ thật: inventory/payment được thay bằng {@link FakeInventoryPayment}, còn
 * order-service, outbox publisher, broker, listener, inbox và scheduler đều thật. Outbox publisher
 * tự chạy mỗi 200ms; scheduler bật nhưng interval 24 giờ để test gọi {@code scanOnce()} đúng thời
 * điểm trên {@link SagaTestClockConfig} clock.
 */
@Import({SagaTestClockConfig.class, FakeInventoryPaymentConfig.class})
public abstract class SagaE2EIntegrationTestBase extends MessagingWebIntegrationTestBase {

    private static final Duration E2E_TIMEOUT = Duration.ofSeconds(30);

    @Autowired
    protected FakeInventoryPayment fake;

    @Autowired
    protected DeadlineScanner deadlineScanner;

    @Autowired
    protected OrderRepository orderRepository;

    @Autowired
    protected MutableClock clock;

    @DynamicPropertySource
    static void enableE2EScheduler(DynamicPropertyRegistry registry) {
        registry.add("order.test.scheduler-enabled", () -> "true");
        registry.add("order.test.auto-publish", () -> "true");
        registry.add("order.scheduler.enabled", () -> "true");
        registry.add("order.scheduler.deadline-scan-interval", () -> "PT24H");
        registry.add("order.scheduler.unconfirmed-alert-interval", () -> "PT24H");
        registry.add("order.scheduler.cleanup-enabled", () -> "false");
    }

    @BeforeEach
    void resetFake() {
        // Clock là bean singleton trong context: test trước có thể đã đẩy thời gian đi.
        clock.setInstant(SagaTestClockConfig.NOW);
        fake.reset();
    }

    /**
     * Đổi order đích của event ở cả envelope và payload để parser vẫn chấp nhận.
     */
    protected void retarget(JsonNode envelope, UUID orderId) {
        ((ObjectNode) envelope).put("correlationId", orderId.toString());
        ((ObjectNode) envelope.get("payload")).put("orderId", orderId.toString());
    }

    protected UUID checkoutOrder() {
        WireMockUpstream.stubCart(OrderFixtures.USER_ID);
        WireMockUpstream.stubCatalog();
        ResponseEntity<String> response = checkout(UpstreamFixtures.checkoutBody(),
                UUID.randomUUID());
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return UUID.fromString(json(response).path("orderId").asText());
    }

    protected Order reload(UUID orderId) {
        return orderRepository.findById(orderId).orElseThrow();
    }

    protected void awaitStatus(UUID orderId, OrderStatus status) {
        Awaitility.await("order " + orderId + " status " + status)
                .atMost(E2E_TIMEOUT)
                .pollInterval(Duration.ofMillis(100))
                .untilAsserted(() -> assertThat(reload(orderId).getStatus()).isEqualTo(status));
    }

    protected void awaitSagaStep(UUID orderId, SagaStep step) {
        Awaitility.await("order " + orderId + " saga step " + step)
                .atMost(E2E_TIMEOUT)
                .pollInterval(Duration.ofMillis(100))
                .untilAsserted(() -> assertThat(reload(orderId).getSagaStep()).isEqualTo(step));
    }

    protected void awaitCondition(String description, BooleanSupplier condition) {
        Awaitility.await(description)
                .atMost(E2E_TIMEOUT)
                .pollInterval(Duration.ofMillis(100))
                .until(condition::getAsBoolean);
    }

    /**
     * Chờ có ít nhất {@code minCount} notification rồi rút hết queue để assert nội dung.
     */
    protected List<Notification> drainNotifications(int minCount) {
        Awaitility.await("notification messages >= " + minCount)
                .atMost(E2E_TIMEOUT)
                .pollInterval(Duration.ofMillis(100))
                .until(() -> messageCount(MessagingTopology.NOTIFICATION_EVENTS_QUEUE) >= minCount);
        List<Notification> notifications = new ArrayList<>();
        Message message;
        while ((message = rabbitTemplate.receive(MessagingTopology.NOTIFICATION_EVENTS_QUEUE,
                300)) != null) {
            notifications.add(toNotification(message));
        }
        return notifications;
    }

    protected List<Notification> notificationsFor(List<Notification> notifications,
                                                  UUID orderId, String eventType) {
        return notifications.stream()
                .filter(notification -> eventType.equals(notification.eventType()))
                .filter(notification -> orderId.toString()
                        .equals(notification.body().path("payload").path("orderId").asText()))
                .toList();
    }

    protected Notification toNotification(Message message) {
        try {
            String body = new String(message.getBody(), StandardCharsets.UTF_8);
            return new Notification(
                    message.getMessageProperties().getType(),
                    message.getMessageProperties().getMessageId(),
                    String.valueOf(message.getMessageProperties().getHeaders()
                            .get("x-event-version")),
                    String.valueOf(message.getMessageProperties().getHeaders()
                            .get("traceparent")),
                    objectMapper.readTree(body));
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    /**
     * D.8: mọi message đi ra phải có messageId = eventId, type/x-event-version khớp body,
     * traceparent W3C hợp lệ và envelope/payload đúng JSON Schema của contract.
     */
    protected void assertOutgoingMessage(String type,
                                         String messageId,
                                         String eventVersion,
                                         String traceparent,
                                         String body) {
        JsonNode root;
        try {
            root = objectMapper.readTree(body);
        } catch (IOException failure) {
            throw new AssertionError("Outgoing message is not JSON: " + body, failure);
        }
        assertThat(messageId).as("messageId = eventId").isEqualTo(root.path("eventId").asText());
        assertThat(type).as("type header = body eventType")
                .isEqualTo(root.path("eventType").asText());
        assertThat(eventVersion).as("x-event-version = body eventVersion")
                .isEqualTo(String.valueOf(root.path("eventVersion").asInt()));
        assertThat(traceparent).matches("^00-[0-9a-f]{32}-[0-9a-f]{16}-01$");
        assertThat(traceparent.split("-")[1]).as("traceparent trace-id = body traceId")
                .isEqualTo(root.path("traceId").asText());
        ContractSchemas.validate(root.path("eventType").asText(), body);
    }

    /**
     * Message notification đã bóc header để assert D.8 và nội dung event.
     */
    public record Notification(String eventType,
                               String messageId,
                               String eventVersion,
                               String traceparent,
                               JsonNode body) {

        public String payloadText(String field) {
            return body.path("payload").path(field).asText();
        }
    }
}
