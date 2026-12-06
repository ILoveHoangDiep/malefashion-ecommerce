package com.malefashion.order.integration;

import com.malefashion.order.support.IntegrationTestBase;
import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * C.9: scheduler dựa vào bốn partial index của V1/V2; nếu index bị bỏ hoặc predicate đổi thì quét
 * hạn chờ sẽ thành full scan. Flyway hiện chỉ có V1 và V2 nên KHÔNG cần V3.
 */
class OrderDeadlineIndexSchemaIT extends IntegrationTestBase {

    @Test
    void hasPartialIndexForEveryDeadlineScan() {
        Map<String, String> indexes = new HashMap<>();
        jdbcTemplate.query("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'orders'",
                resultSet -> {
                    indexes.put(resultSet.getString("indexname"),
                            resultSet.getString("indexdef"));
                });

        assertThat(indexes).containsKeys(
                "idx_orders_saga_deadline",
                "idx_orders_compensation_deadline",
                "idx_orders_refund_deadline",
                "idx_orders_commit_deadline");

        assertThat(indexes.get("idx_orders_saga_deadline"))
                .contains("(saga_deadline_at)")
                .contains("AWAITING_RESERVATION")
                .contains("AWAITING_PAYMENT");
        assertThat(indexes.get("idx_orders_compensation_deadline"))
                .contains("(compensation_deadline_at)")
                .contains("AWAITING_RELEASE");
        // PostgreSQL chuẩn hóa predicate varchar thành ((refund_state)::text = 'REQUESTED'::text).
        assertThat(indexes.get("idx_orders_refund_deadline"))
                .contains("(refund_deadline_at)")
                .contains("(refund_state)::text = 'REQUESTED'::text");
        assertThat(indexes.get("idx_orders_commit_deadline"))
                .contains("(commit_deadline_at)")
                .contains("AWAITING_COMMIT");
    }
}
