package com.malefashion.order.integration;

import com.malefashion.order.domain.model.Order;
import com.malefashion.order.infrastructure.scheduler.RetentionCleaner.CleanupSummary;
import com.malefashion.order.support.OrderFixtures;
import com.malefashion.order.support.SchedulerIntegrationTestBase;
import org.junit.jupiter.api.Test;

import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * C.7: chỉ xóa outbox đã publish (SENT) và marker inbox quá hạn; PENDING và dòng mới còn hạn được
 * giữ; bảng lớn được xóa qua nhiều batch; đơn hàng không bị đụng tới.
 */
class RetentionCleanerIT extends SchedulerIntegrationTestBase {

    private static final Instant OLD = NOW.minus(Duration.ofDays(31));
    private static final Instant RECENT = NOW.minus(Duration.ofDays(1));

    @Test
    void deletesOnlyExpiredPublishedOutboxAndProcessedMarkers() {
        UUID oldSent = insertOutbox("SENT", OLD, OLD);
        UUID recentSent = insertOutbox("SENT", RECENT, RECENT);
        UUID oldPending = insertOutbox("PENDING", OLD, null);
        UUID oldProcessed = insertProcessed(OLD);
        UUID recentProcessed = insertProcessed(RECENT);
        Order retainedOrder = saveNewOrder(NOW.plus(Duration.ofMinutes(10)));

        CleanupSummary summary = retentionCleaner.cleanup();

        assertThat(summary.outboxEvents()).isEqualTo(1);
        assertThat(summary.processedMessages()).isEqualTo(1);
        assertThat(outboxIds()).containsExactlyInAnyOrder(recentSent, oldPending);
        assertThat(processedIds()).containsExactly(recentProcessed);
        assertThat(outboxIds()).doesNotContain(oldSent);
        assertThat(processedIds()).doesNotContain(oldProcessed);
        assertThat(orderRepository.findById(retainedOrder.getId())).isPresent();
    }

    @Test
    void deletesMoreThanOneBatchAndReportsTotal() {
        int total = 2500;
        List<Object[]> rows = new ArrayList<>(total);
        for (int i = 0; i < total; i++) {
            rows.add(new Object[]{UUID.randomUUID(), UUID.randomUUID(), "order.created",
                    OrderFixtures.ORDER_ID, "malefashion.events", "order.created", "{}",
                    Timestamp.from(OLD), Timestamp.from(OLD)});
        }
        jdbcTemplate.batchUpdate("""
                INSERT INTO outbox_events
                    (id, event_id, event_type, aggregate_id, exchange, routing_key, payload,
                     status, attempts, created_at, published_at)
                VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, 'SENT', 0, ?, ?)
                """, rows);

        CleanupSummary summary = retentionCleaner.cleanup();

        assertThat(summary.outboxEvents()).isEqualTo(total);
        assertThat(outboxIds()).isEmpty();
    }

    private UUID insertOutbox(String status, Instant createdAt, Instant publishedAt) {
        UUID id = UUID.randomUUID();
        jdbcTemplate.update("""
                INSERT INTO outbox_events
                    (id, event_id, event_type, aggregate_id, exchange, routing_key, payload,
                     status, attempts, created_at, published_at)
                VALUES (?, ?, 'order.created', ?, 'malefashion.events', 'order.created',
                        '{}'::jsonb, ?, 0, ?, ?)
                """, id, UUID.randomUUID(), OrderFixtures.ORDER_ID, status,
                Timestamp.from(createdAt), publishedAt == null ? null : Timestamp.from(publishedAt));
        return id;
    }

    private UUID insertProcessed(Instant processedAt) {
        UUID messageId = UUID.randomUUID();
        jdbcTemplate.update("""
                INSERT INTO processed_messages (consumer, message_id, processed_at)
                VALUES ('order-service', ?, ?)
                """, messageId, Timestamp.from(processedAt));
        return messageId;
    }

    private List<UUID> outboxIds() {
        return jdbcTemplate.queryForList("SELECT id FROM outbox_events", UUID.class);
    }

    private List<UUID> processedIds() {
        return jdbcTemplate.queryForList("SELECT message_id FROM processed_messages", UUID.class);
    }
}
