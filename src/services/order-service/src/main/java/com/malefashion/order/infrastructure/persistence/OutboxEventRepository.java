package com.malefashion.order.infrastructure.persistence;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

public interface OutboxEventRepository extends JpaRepository<OutboxEvent, UUID> {

    /**
     * Giữ tối đa {@code limit} dòng PENDING trong transaction hiện tại; instance khác bỏ qua chúng
     * nhờ SKIP LOCKED. Mỗi dòng được publish độc lập kể cả khi nhiều dòng cùng eventId.
     */
    @Query(value = """
            SELECT * FROM outbox_events
            WHERE status = 'PENDING'
            ORDER BY created_at
            LIMIT :limit
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<OutboxEvent> findPendingForUpdate(@Param("limit") int limit);

    /**
     * Xóa tối đa {@code limit} dòng đã publish (status SENT, có published_at) cũ hơn cutoff.
     * PENDING không bao giờ bị xóa vì predicate chỉ chọn SENT; gọi từng batch trong transaction
     * riêng để không giữ khóa lâu.
     */
    @Modifying
    @Query(value = """
            DELETE FROM outbox_events
            WHERE id IN (
                SELECT id FROM outbox_events
                WHERE status = 'SENT'
                  AND published_at IS NOT NULL
                  AND published_at < :cutoff
                ORDER BY published_at
                LIMIT :limit
            )
            """, nativeQuery = true)
    int deleteSentPublishedBefore(@Param("cutoff") OffsetDateTime cutoff,
                                  @Param("limit") int limit);
}
