package com.malefashion.order.config;

import com.malefashion.order.application.OrderDeadlineService;
import com.malefashion.order.infrastructure.persistence.OrderRepository;
import com.malefashion.order.infrastructure.persistence.OutboxEventRepository;
import com.malefashion.order.infrastructure.persistence.ProcessedMessageRepository;
import com.malefashion.order.infrastructure.scheduler.DeadlineScanner;
import com.malefashion.order.infrastructure.scheduler.RetentionCleaner;
import com.malefashion.order.support.TestOrderProperties;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.PlatformTransactionManager;

import java.time.Clock;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * C.8: bean scheduler chỉ tồn tại khi công tắc bật, và @Scheduled đọc đúng property đã validate
 * (không hard-code interval trong code).
 */
class SchedulerConfigurationTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withBean(OrderProperties.class, TestOrderProperties::valid)
            .withBean(OrderRepository.class, () -> mock(OrderRepository.class))
            .withBean(OrderDeadlineService.class, () -> mock(OrderDeadlineService.class))
            .withBean(OutboxEventRepository.class, () -> mock(OutboxEventRepository.class))
            .withBean(ProcessedMessageRepository.class,
                    () -> mock(ProcessedMessageRepository.class))
            .withBean(PlatformTransactionManager.class,
                    () -> mock(PlatformTransactionManager.class))
            .withBean(Clock.class, Clock::systemUTC);

    @Test
    void deadlineScannerExistsOnlyWhenEnabled() {
        runner.withUserConfiguration(DeadlineScanner.class)
                .withPropertyValues("order.scheduler.enabled=true")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).hasSingleBean(DeadlineScanner.class);
                });

        runner.withUserConfiguration(DeadlineScanner.class)
                .withPropertyValues("order.scheduler.enabled=false")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).doesNotHaveBean(DeadlineScanner.class);
                });
    }

    @Test
    void retentionCleanerExistsOnlyWhenCleanupEnabled() {
        runner.withUserConfiguration(RetentionCleaner.class)
                .withPropertyValues("order.scheduler.cleanup-enabled=true")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).hasSingleBean(RetentionCleaner.class);
                });

        runner.withUserConfiguration(RetentionCleaner.class)
                .withPropertyValues("order.scheduler.cleanup-enabled=false")
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context).doesNotHaveBean(RetentionCleaner.class);
                });
    }

    @Test
    void scheduledMethodsUseValidatedProperties() throws Exception {
        Scheduled scan = DeadlineScanner.class.getMethod("scheduledScan")
                .getAnnotation(Scheduled.class);
        assertThat(scan.fixedDelayString())
                .isEqualTo("${order.scheduler.deadline-scan-interval}");
        assertThat(scan.initialDelayString())
                .isEqualTo("${order.scheduler.deadline-scan-interval}");

        Scheduled alert = DeadlineScanner.class.getMethod("scheduledCommitUnconfirmedCheck")
                .getAnnotation(Scheduled.class);
        assertThat(alert.fixedDelayString())
                .isEqualTo("${order.scheduler.unconfirmed-alert-interval}");

        Scheduled cleanup = RetentionCleaner.class.getMethod("scheduledCleanup")
                .getAnnotation(Scheduled.class);
        assertThat(cleanup.fixedDelayString()).isEqualTo("${order.scheduler.cleanup-interval}");
    }
}
