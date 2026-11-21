package com.malefashion.order.support;

import org.springframework.context.ApplicationContextInitializer;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Supplier;

/**
 * Áp override của test SAU khi mọi {@code @DynamicPropertySource} đã đăng ký (dynamic property của
 * lớp cha chạy sau lớp con nên không thể override bằng DynamicPropertySource thường).
 *
 * <ul>
 *   <li>Test chỉ có PostgreSQL: tắt scheduler và cleanup để không quét dữ liệu test. Test cần
 *   scheduler đặt marker {@code order.test.scheduler-enabled=true}.</li>
 *   <li>Test có RabbitMQ: bật lại listener/publisher mà {@link IntegrationTestBase} đã tắt.</li>
 *   <li>Test E2E đặt {@code order.test.auto-publish=true}: publisher tự chạy nhanh thay vì chờ 1
 *   giờ như test messaging cũ.</li>
 * </ul>
 */
public final class OrderTestEnvironmentInitializer
        implements ApplicationContextInitializer<ConfigurableApplicationContext> {

    private OrderTestEnvironmentInitializer() {
    }

    @Override
    public void initialize(ConfigurableApplicationContext context) {
        ConfigurableEnvironment environment = context.getEnvironment();
        Map<String, Object> overrides = new LinkedHashMap<>();

        if (!"true".equals(environment.getProperty("order.test.scheduler-enabled"))) {
            overrides.put("order.scheduler.enabled", "false");
            overrides.put("order.scheduler.cleanup-enabled", "false");
        }

        if (hasDynamicRabbitPort(environment)) {
            overrides.put("order.messaging.listener.auto-startup", "true");
            overrides.put("order.outbox.publisher.enabled", "true");
            if ("true".equals(environment.getProperty("order.test.auto-publish"))) {
                overrides.put("order.outbox.publish-interval-ms", "200");
            }
        }

        if (!overrides.isEmpty()) {
            environment.getPropertySources().addFirst(
                    new MapPropertySource("orderTestOverrides", overrides));
        }
    }

    private static boolean hasDynamicRabbitPort(ConfigurableEnvironment environment) {

        return environment.getPropertySources().stream()
                .filter(MapPropertySource.class::isInstance)
                .map(MapPropertySource.class::cast)
                // DynamicValuesPropertySource lưu Supplier làm giá trị.
                .anyMatch(source -> {
                    Map<String, Object> values = source.getSource();
                    return values != null
                            && values.get("spring.rabbitmq.port") instanceof Supplier<?>;
                });
    }
}
