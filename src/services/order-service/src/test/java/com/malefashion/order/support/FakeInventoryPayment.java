package com.malefashion.order.support;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.malefashion.order.infrastructure.messaging.MessageTypes;
import com.malefashion.order.infrastructure.messaging.MessagingTopology;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.rabbit.core.RabbitTemplate;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Thay inventory-service và payment-service trong E2E: nghe queue command thật do
 * definitions.json tạo và phát event trả lời hợp contract qua events exchange thật. Không có
 * service giả nào khác — order-service, broker, outbox, listener, inbox và scheduler đều thật.
 *
 * <p>Mỗi test đổi hành vi bằng các cờ fail/silence; {@link #reset()} trả về happy path.</p>
 */
public class FakeInventoryPayment {

    private static final Logger log = LoggerFactory.getLogger(FakeInventoryPayment.class);
    private static final DateTimeFormatter CONTRACT_INSTANT =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private final ObjectMapper objectMapper;
    private final RabbitTemplate rabbitTemplate;
    private final Clock clock;
    private final List<Command> received = new CopyOnWriteArrayList<>();

    private volatile boolean reservationFailure;
    private volatile boolean paymentFailure;
    private volatile boolean paymentSilent;
    private volatile boolean commitFailure;
    private volatile boolean commitSilent;
    private volatile boolean refundSilent;

    public FakeInventoryPayment(ObjectMapper objectMapper, RabbitTemplate rabbitTemplate,
                                Clock clock) {
        this.objectMapper = objectMapper;
        this.rabbitTemplate = rabbitTemplate;
        this.clock = clock;
    }

    @RabbitListener(queues = {
            MessagingTopology.INVENTORY_COMMANDS_QUEUE,
            MessagingTopology.PAYMENT_COMMANDS_QUEUE})
    public void onCommand(Message message) {
        MessageProperties properties = message.getMessageProperties();
        String type = properties.getType();
        String body = new String(message.getBody(), StandardCharsets.UTF_8);
        received.add(new Command(type, properties.getMessageId(),
                String.valueOf(properties.getHeaders().get("x-event-version")),
                String.valueOf(properties.getHeaders().get("traceparent")), body));
        try {
            handle(type, objectMapper.readTree(body).path("payload"));
        } catch (RuntimeException | IOException failure) {
            // Không ném tiếp: command hỏng của order-service phải làm test đỏ ở assert, không
            // biến thành vòng retry/DLQ che mất lỗi.
            log.warn("Fake upstream could not handle command type={}", type, failure);
        }
    }

    private void handle(String type, JsonNode payload) throws IOException {
        String orderId = payload.path("orderId").asText();
        switch (type) {
            case MessageTypes.COMMAND_RESERVE_STOCK -> reserve(orderId, payload);
            case MessageTypes.COMMAND_PROCESS_PAYMENT -> processPayment(orderId, payload);
            case MessageTypes.COMMAND_COMMIT_STOCK -> commit(orderId, payload);
            case MessageTypes.COMMAND_RELEASE_STOCK -> release(orderId, payload);
            case MessageTypes.COMMAND_REFUND_PAYMENT -> refund(orderId, payload);
            default -> log.debug("Fake upstream ignores command type={}", type);
        }
    }

    private void reserve(String orderId, JsonNode payload) {
        ObjectNode response = objectMapper.createObjectNode();
        response.put("orderId", orderId);
        if (reservationFailure) {
            response.put("reason", "INSUFFICIENT_STOCK");
            ArrayNode failedItems = response.putArray("failedItems");
            for (JsonNode item : payload.path("items")) {
                failedItems.addObject()
                        .put("variantId", item.path("variantId").asText())
                        .put("sku", item.path("sku").asText())
                        .put("requestedQuantity", item.path("quantity").asInt())
                        .put("availableQuantity", 0);
            }
            response.put("failedAt", now());
            publish(MessageTypes.EVENT_STOCK_RESERVATION_FAILED, "inventory-service", orderId,
                    response);
            return;
        }
        response.put("reservationId", UUID.randomUUID().toString());
        response.put("expiresAt", CONTRACT_INSTANT.format(clock.instant().plus(Duration.ofMinutes(15))));
        ArrayNode items = response.putArray("items");
        for (JsonNode item : payload.path("items")) {
            items.addObject()
                    .put("variantId", item.path("variantId").asText())
                    .put("sku", item.path("sku").asText())
                    .put("quantity", item.path("quantity").asInt());
        }
        publish(MessageTypes.EVENT_STOCK_RESERVED, "inventory-service", orderId, response);
    }

    private void processPayment(String orderId, JsonNode payload) {
        if (paymentSilent) {
            return;
        }
        UUID paymentId = UUID.randomUUID();
        if (paymentFailure) {
            ObjectNode response = objectMapper.createObjectNode()
                    .put("orderId", orderId)
                    .put("paymentId", paymentId.toString())
                    .put("failureCode", "PAYMENT_DECLINED")
                    .put("failureMessage", "Mock payment declined")
                    .put("failedAt", now());
            response.set("amount", money(payload.path("amount").path("amount").asText()));
            publish(MessageTypes.EVENT_PAYMENT_FAILED, "payment-service", orderId, response);
            return;
        }
        ObjectNode response = objectMapper.createObjectNode()
                .put("orderId", orderId)
                .put("paymentId", paymentId.toString())
                .put("providerTransactionId", "MOCK-TXN-" + paymentId)
                .put("paidAt", now());
        response.set("amount", money(payload.path("amount").path("amount").asText()));
        publish(MessageTypes.EVENT_PAYMENT_SUCCEEDED, "payment-service", orderId, response);
    }

    private void commit(String orderId, JsonNode payload) {
        if (commitSilent) {
            return;
        }
        String reservationId = payload.path("reservationId").asText();
        if (commitFailure) {
            ObjectNode response = objectMapper.createObjectNode()
                    .put("orderId", orderId)
                    .put("reservationId", reservationId)
                    .put("reason", "RESERVATION_EXPIRED")
                    .put("failedAt", now());
            publish(MessageTypes.EVENT_STOCK_COMMIT_FAILED, "inventory-service", orderId, response);
            return;
        }
        ObjectNode response = objectMapper.createObjectNode()
                .put("orderId", orderId)
                .put("reservationId", reservationId)
                .put("committedAt", now());
        publish(MessageTypes.EVENT_STOCK_COMMITTED, "inventory-service", orderId, response);
    }

    private void release(String orderId, JsonNode payload) {
        ObjectNode response = objectMapper.createObjectNode()
                .put("orderId", orderId)
                .put("reservationId", payload.path("reservationId").asText())
                .put("reason", payload.path("reason").asText())
                .put("releasedAt", now());
        publish(MessageTypes.EVENT_STOCK_RELEASED, "inventory-service", orderId, response);
    }

    private void refund(String orderId, JsonNode payload) {
        if (refundSilent) {
            return;
        }
        ObjectNode response = objectMapper.createObjectNode()
                .put("orderId", orderId)
                .put("paymentId", payload.path("paymentId").asText())
                .put("refundId", UUID.randomUUID().toString())
                .put("refundedAt", now());
        response.set("amount", money(payload.path("amount").path("amount").asText()));
        publish(MessageTypes.EVENT_PAYMENT_REFUNDED, "payment-service", orderId, response);
    }

    /**
     * D.4: payment-service "tỉnh dậy" muộn sau khi saga đã timeout.
     */
    public void emitPaymentSucceeded(UUID orderId, String amount) {
        ObjectNode response = objectMapper.createObjectNode()
                .put("orderId", orderId.toString())
                .put("paymentId", UUID.randomUUID().toString())
                .put("providerTransactionId", "MOCK-LATE-TXN-" + orderId)
                .put("paidAt", now());
        response.set("amount", money(amount));
        publish(MessageTypes.EVENT_PAYMENT_SUCCEEDED, "payment-service", orderId.toString(),
                response);
    }

    /**
     * D.5: inventory xác nhận commit muộn sau khi order đã FAILED/commit_unconfirmed.
     */
    public void emitStockCommitted(UUID orderId, UUID reservationId) {
        ObjectNode response = objectMapper.createObjectNode()
                .put("orderId", orderId.toString())
                .put("reservationId", reservationId.toString())
                .put("committedAt", now());
        publish(MessageTypes.EVENT_STOCK_COMMITTED, "inventory-service", orderId.toString(),
                response);
    }

    private ObjectNode money(String amount) {
        ObjectNode money = objectMapper.createObjectNode();
        money.put("amount", amount);
        money.put("currency", "VND");
        return money;
    }

    private String now() {
        Instant instant = clock.instant();
        return CONTRACT_INSTANT.format(instant);
    }

    private void publish(String eventType, String producer, String orderId, ObjectNode payload) {
        UUID eventId = UUID.randomUUID();
        ObjectNode envelope = objectMapper.createObjectNode();
        envelope.put("eventId", eventId.toString());
        envelope.put("eventType", eventType);
        envelope.put("eventVersion", 1);
        envelope.put("occurredAt", now());
        envelope.put("producer", producer);
        envelope.put("correlationId", orderId);
        envelope.put("traceId", TestOrderProperties.TRACE_ID);
        envelope.set("payload", payload);
        try {
            MessageProperties properties = new MessageProperties();
            properties.setMessageId(eventId.toString());
            properties.setType(eventType);
            properties.setContentType(MessageProperties.CONTENT_TYPE_JSON);
            properties.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
            properties.setHeader("x-event-version", 1);
            rabbitTemplate.send(MessagingTopology.EVENTS_EXCHANGE, eventType,
                    new Message(objectMapper.writeValueAsBytes(envelope), properties));
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    public void reset() {
        reservationFailure = false;
        paymentFailure = false;
        paymentSilent = false;
        commitFailure = false;
        commitSilent = false;
        refundSilent = false;
        received.clear();
    }

    public void failReservation() {
        reservationFailure = true;
    }

    public void failPayment() {
        paymentFailure = true;
    }

    public void silencePayment() {
        paymentSilent = true;
    }

    public void failCommit() {
        commitFailure = true;
    }

    public void silenceCommit() {
        commitSilent = true;
    }

    public void silenceRefund() {
        refundSilent = true;
    }

    public List<Command> received() {
        return List.copyOf(received);
    }

    public List<Command> received(String type) {
        return received.stream().filter(command -> type.equals(command.type())).toList();
    }

    public List<Command> receivedForOrder(String type, UUID orderId) {
        return received(type).stream()
                .filter(command -> orderId.toString().equals(orderIdOf(command)))
                .toList();
    }

    public String orderIdOf(Command command) {
        try {
            return objectMapper.readTree(command.body()).path("payload").path("orderId").asText();
        } catch (IOException failure) {
            throw new UncheckedIOException(failure);
        }
    }

    public record Command(String type,
                          String messageId,
                          String eventVersion,
                          String traceparent,
                          String body) {

        public JsonNode payload(ObjectMapper objectMapper) {
            try {
                return objectMapper.readTree(body).path("payload");
            } catch (IOException failure) {
                throw new UncheckedIOException(failure);
            }
        }
    }
}
