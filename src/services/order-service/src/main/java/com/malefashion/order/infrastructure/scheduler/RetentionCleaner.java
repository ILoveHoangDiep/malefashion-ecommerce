package com.malefashion.order.infrastructure.scheduler;

import com.malefashion.order.config.OrderProperties;
import com.malefashion.order.infrastructure.persistence.OutboxEventRepository;
import com.malefashion.order.infrastructure.persistence.ProcessedMessageRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;

/**
 * Dọn dữ liệu kỹ thuật đã xử lý xong: outbox đã publish (SENT) và marker inbox quá hạn giữ.
 * Dòng PENDING tuyệt đối không bị xóa; đơn hàng, order_items và checkout_idempotency không có
 * chính sách xóa tự động.
 *
 * <p>Xóa theo batch {@value #BATCH_SIZE}, mỗi batch một transaction riêng, lặp tới khi không còn
 * dòng quá hạn để không giữ khóa lâu trên bảng lớn.</p>
 */
@Component
@ConditionalOnProperty(
        prefix = "order.scheduler",
        name = "cleanup-enabled",
        havingValue = "true",
        matchIfMissing = true)
public class RetentionCleaner {

    static final int BATCH_SIZE = 1000;
    private static final Logger log = LoggerFactory.getLogger(RetentionCleaner.class);

    private final OutboxEventRepository outboxEventRepository;
    private final ProcessedMessageRepository processedMessageRepository;
    private final OrderProperties properties;
    private final Clock clock;
    private final TransactionTemplate transactionTemplate;

    public RetentionCleaner(OutboxEventRepository outboxEventRepository,
                            ProcessedMessageRepository processedMessageRepository,
                            OrderProperties properties,
                            Clock clock,
                            PlatformTransactionManager transactionManager) {
        this.outboxEventRepository = outboxEventRepository;
        this.processedMessageRepository = processedMessageRepository;
        this.properties = properties;
        this.clock = clock;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
    }

    @Scheduled(
            fixedDelayString = "${order.scheduler.cleanup-interval}",
            initialDelayString = "${order.scheduler.cleanup-interval}")
    public void scheduledCleanup() {
        try {
            cleanup();
        } catch (RuntimeException failure) {
            log.error("Retention cleanup aborted", failure);
        }
    }

    /**
     * Public để test điều khiển thời điểm. Trả tổng số dòng đã xóa của cả hai bảng.
     */
    public CleanupSummary cleanup() {
        OffsetDateTime outboxCutoff = cutoff(properties.retention().outboxPublished());
        OffsetDateTime processedCutoff = cutoff(properties.retention().processedMessages());

        int outboxDeleted = deleteInBatches(() -> outboxEventRepository
                .deleteSentPublishedBefore(outboxCutoff, BATCH_SIZE));
        int processedDeleted = deleteInBatches(() -> processedMessageRepository
                .deleteProcessedBefore(processedCutoff, BATCH_SIZE));

        if (outboxDeleted > 0 || processedDeleted > 0) {
            log.info("Retention cleanup deleted outboxEvents={} processedMessages={}",
                    outboxDeleted, processedDeleted);
        } else {
            log.debug("Retention cleanup found nothing to delete");
        }
        return new CleanupSummary(outboxDeleted, processedDeleted);
    }

    private int deleteInBatches(DeleteBatch deleteBatch) {
        int total = 0;
        int deleted;
        do {
            Integer batch = transactionTemplate.execute(status -> deleteBatch.delete());
            deleted = batch == null ? 0 : batch;
            total += deleted;
        } while (deleted >= BATCH_SIZE);
        return total;
    }

    private OffsetDateTime cutoff(Duration retention) {
        return clock.instant().minus(retention).atOffset(ZoneOffset.UTC);
    }

    @FunctionalInterface
    private interface DeleteBatch {

        int delete();
    }

    public record CleanupSummary(int outboxEvents, int processedMessages) {
    }
}
