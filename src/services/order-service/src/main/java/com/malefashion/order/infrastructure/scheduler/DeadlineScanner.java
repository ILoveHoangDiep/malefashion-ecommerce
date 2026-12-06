package com.malefashion.order.infrastructure.scheduler;

import com.malefashion.order.application.OrderDeadlineService;
import com.malefashion.order.config.OrderProperties;
import com.malefashion.order.domain.support.Instants;
import com.malefashion.order.infrastructure.persistence.OrderRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Quét bốn loại hạn chờ bằng đúng partial index của V1/V2 rồi gọi
 * {@link OrderDeadlineService} cho từng đơn. Mỗi đơn chạy trong transaction riêng của service nên
 * một đơn lỗi không ảnh hưởng đơn khác và scheduler không giữ transaction dài.
 *
 * <p>An toàn nhiều instance: query chỉ trả id, mỗi lần xử lý khóa ghi dòng order và kiểm tra lại
 * hạn/trạng thái; instance thứ hai thấy transition không áp dụng được nên không ghi gì. Không cần
 * distributed lock.</p>
 *
 * <p>Batch đầy nghĩa là còn đơn quá hạn, vòng sau chạy ngay — tối đa {@value #MAX_LOOPS} vòng liên
 * tiếp để một lần chạy không chiếm scheduler vô hạn.</p>
 */
@Component
@ConditionalOnProperty(
        prefix = "order.scheduler",
        name = "enabled",
        havingValue = "true",
        matchIfMissing = true)
public class DeadlineScanner {

    public static final int MAX_LOOPS = 10;
    private static final Logger log = LoggerFactory.getLogger(DeadlineScanner.class);

    private final OrderRepository orderRepository;
    private final OrderDeadlineService deadlineService;
    private final OrderProperties properties;
    private final Clock clock;
    private final ObjectProvider<MeterRegistry> meterRegistries;
    private final AtomicInteger unconfirmedCount = new AtomicInteger();

    public DeadlineScanner(OrderRepository orderRepository,
                           OrderDeadlineService deadlineService,
                           OrderProperties properties,
                           Clock clock,
                           ObjectProvider<MeterRegistry> meterRegistries) {
        this.orderRepository = orderRepository;
        this.deadlineService = deadlineService;
        this.properties = properties;
        this.clock = clock;
        this.meterRegistries = meterRegistries;

        MeterRegistry registry = meterRegistries.getIfAvailable();
        if (registry != null) {
            Gauge.builder("order.commit.unconfirmed", unconfirmedCount, AtomicInteger::get)
                    .description("Số đơn FAILED đang chờ inventory xác nhận commit")
                    .register(registry);
        }
    }

    @Scheduled(
            fixedDelayString = "${order.scheduler.deadline-scan-interval}",
            initialDelayString = "${order.scheduler.deadline-scan-interval}")
    public void scheduledScan() {
        try {
            scanOnce();
        } catch (RuntimeException failure) {
            // Chỉ lỗi ngoài dự kiến (ví dụ mất kết nối DB khi lấy danh sách) mới tới đây.
            log.error("Deadline scan aborted", failure);
        }
    }

    /**
     * Một lần quét đầy đủ; public để test điều khiển thời điểm thay vì chờ scheduler thật.
     */
    public ScanSummary scanOnce() {
        int loops = 0;
        int processed = 0;
        int errors = 0;
        boolean fullBatch;
        do {
            loops++;
            fullBatch = false;
            Instant now = Instants.millis(clock.instant());
            for (DeadlineType type : DeadlineType.values()) {
                TypeScan scan = scanType(type, now);
                processed += scan.processed();
                errors += scan.errors();
                fullBatch |= scan.fullBatch();
            }
        } while (fullBatch && loops < MAX_LOOPS);
        return new ScanSummary(loops, processed, errors);
    }

    @Scheduled(
            fixedDelayString = "${order.scheduler.unconfirmed-alert-interval}",
            initialDelayString = "${order.scheduler.unconfirmed-alert-interval}")
    public void scheduledCommitUnconfirmedCheck() {
        try {
            checkCommitUnconfirmed();
        } catch (RuntimeException failure) {
            log.error("COMMIT_UNCONFIRMED_ORDERS check failed", failure);
        }
    }

    /**
     * Đếm và cảnh báo các đơn đã thu tiền nhưng inventory chưa xác nhận commit. Chỉ log id và mốc
     * thời gian, không log email hay payload.
     */
    public long checkCommitUnconfirmed() {
        long count = orderRepository.countCommitUnconfirmed();
        unconfirmedCount.set((int) Math.min(count, Integer.MAX_VALUE));
        if (count == 0) {
            log.debug("COMMIT_UNCONFIRMED_ORDERS count=0");
            return 0;
        }
        Instant oldest = orderRepository.findOldestCommitUnconfirmedAt();
        List<UUID> sample = orderRepository.findCommitUnconfirmedIds(PageRequest.of(0, 10));
        log.warn("COMMIT_UNCONFIRMED_ORDERS count={} oldest={} sampleOrderIds={}",
                count, oldest, sample);
        return count;
    }

    private TypeScan scanType(DeadlineType type, Instant now) {
        List<UUID> orderIds;
        try {
            orderIds = findDue(type, now);
        } catch (RuntimeException failure) {
            countErrors(type, 1);
            log.error("Deadline scan query failed type={}", type, failure);
            return new TypeScan(0, 1, false);
        }
        if (orderIds.isEmpty()) {
            log.debug("Deadline scan type={} found no overdue orders", type);
            return TypeScan.EMPTY;
        }

        int processed = 0;
        int errors = 0;
        for (UUID orderId : orderIds) {
            try {
                if (process(type, orderId)) {
                    processed++;
                    log.debug("Deadline processed type={} orderId={}", type, orderId);
                }
            } catch (RuntimeException failure) {
                errors++;
                countErrors(type, 1);
                // Chỉ id/loại, không log email hay nội dung đơn.
                log.error("Deadline processing failed type={} orderId={}", type, orderId, failure);
            }
        }
        if (processed > 0) {
            countProcessed(type, processed);
        }
        log.info("Deadline scan type={} count={} errors={}", type, processed, errors);
        return new TypeScan(processed, errors, orderIds.size() >= batchSize());
    }

    private List<UUID> findDue(DeadlineType type, Instant now) {
        Pageable page = PageRequest.of(0, batchSize());
        return switch (type) {
            case SAGA -> orderRepository.findOverdueSagaDeadlineIds(now, page);
            case COMPENSATION -> orderRepository.findOverdueCompensationDeadlineIds(now, page);
            case REFUND -> orderRepository.findOverdueRefundDeadlineIds(now, page);
            case COMMIT -> orderRepository.findOverdueCommitDeadlineIds(now, page);
        };
    }

    private boolean process(DeadlineType type, UUID orderId) {
        return switch (type) {
            case SAGA -> deadlineService.onSagaDeadline(orderId);
            case COMPENSATION -> deadlineService.onCompensationDeadline(orderId);
            case REFUND -> deadlineService.onRefundDeadline(orderId);
            case COMMIT -> deadlineService.onCommitDeadline(orderId);
        };
    }

    private int batchSize() {
        return properties.scheduler().deadlineBatchSize();
    }

    private void countProcessed(DeadlineType type, int amount) {
        MeterRegistry registry = meterRegistries.getIfAvailable();
        if (registry != null) {
            registry.counter("order.deadline.processed", "type", type.name()).increment(amount);
        }
    }

    private void countErrors(DeadlineType type, int amount) {
        MeterRegistry registry = meterRegistries.getIfAvailable();
        if (registry != null) {
            registry.counter("order.deadline.errors", "type", type.name()).increment(amount);
        }
    }

    public enum DeadlineType {
        SAGA,
        COMPENSATION,
        REFUND,
        COMMIT
    }

    public record ScanSummary(int loops, int processed, int errors) {
    }

    private record TypeScan(int processed, int errors, boolean fullBatch) {

        private static final TypeScan EMPTY = new TypeScan(0, 0, false);
    }
}
