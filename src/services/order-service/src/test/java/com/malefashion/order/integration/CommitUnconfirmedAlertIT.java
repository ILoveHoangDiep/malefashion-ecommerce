package com.malefashion.order.integration;

import com.malefashion.order.domain.model.Order;
import com.malefashion.order.support.LogCapture;
import com.malefashion.order.support.OrderFixtures;
import com.malefashion.order.support.SchedulerIntegrationTestBase;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * C.6: job commit_unconfirmed chỉ log WARN một dòng gồm count, mốc cũ nhất và tối đa 10 id mẫu;
 * không log email; không WARN khi count = 0; gauge Micrometer phản ánh số đơn.
 */
class CommitUnconfirmedAlertIT extends SchedulerIntegrationTestBase {

    @Test
    void warnsOnceWithCountOldestAndSampleWithoutPii() {
        Order first = saveCommitUnconfirmed();
        Order second = saveCommitUnconfirmed();

        long count;
        List<String> lines;
        try (LogCapture capture = LogCapture.attach()) {
            count = deadlineScanner.checkCommitUnconfirmed();
            lines = capture.lines();
        }

        assertThat(count).isEqualTo(2);
        List<String> warnings = lines.stream()
                .filter(line -> line.startsWith("COMMIT_UNCONFIRMED_ORDERS"))
                .toList();
        assertThat(warnings).hasSize(1);
        String warning = warnings.getFirst();
        assertThat(warning).contains("count=2", "oldest=" + NOW);
        assertThat(warning).contains(first.getId().toString(), second.getId().toString());
        assertThat(warning).doesNotContain(OrderFixtures.USER_EMAIL);

        assertThat(meterRegistry.get("order.commit.unconfirmed").gauge().value()).isEqualTo(2.0);
    }

    @Test
    void logsNoWarningWhenNothingIsUnconfirmed() {
        try (LogCapture capture = LogCapture.attach()) {
            long count = deadlineScanner.checkCommitUnconfirmed();

            assertThat(count).isZero();
            assertThat(capture.lines())
                    .noneMatch(line -> line.startsWith("COMMIT_UNCONFIRMED_ORDERS"));
        }
        assertThat(meterRegistry.get("order.commit.unconfirmed").gauge().value()).isZero();
    }
}
