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

        // application.yml không còn default cho URL cart/catalog. Test không phải web không có
        // WireMock nên cần giá trị giả; test web đã có WireMock nên giữ nguyên giá trị đã đăng ký.
        putFallback(environment, overrides, "order.cart-base-url", "http://127.0.0.1:1");
        putFallback(environment, overrides, "order.catalog-base-url", "http://127.0.0.1:1");

        // RequiredEnvironmentConfiguration resolve trực tiếp tên biến môi trường lúc khởi động.
        // Test dùng datasource/RabbitMQ do Testcontainers cấp qua property Spring, nên các tên gốc
        // chỉ cần tồn tại; giá trị dưới đây không mở kết nối nào.
        putFallback(environment, overrides, "POSTGRES_HOST", "localhost");
        putFallback(environment, overrides, "POSTGRES_PASSWORD", "postgrespassword");
        putFallback(environment, overrides, "RABBITMQ_HOST", "localhost");
        putFallback(environment, overrides, "RABBITMQ_USER", "guest");
        putFallback(environment, overrides, "RABBITMQ_PASSWORD", "guest");
        putFallback(environment, overrides, "ORDER_INTERNAL_API_KEY", "test-internal-api-key");
        putFallback(environment, overrides, "ORDER_CART_BASE_URL", "http://127.0.0.1:1");
        putFallback(environment, overrides, "ORDER_CATALOG_BASE_URL", "http://127.0.0.1:1");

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

    /**
     * Placeholder chưa có giá trị làm {@code getProperty} ném IllegalArgumentException; khi đó mới
     * thêm fallback để không ghi đè property đã được test đăng ký (WireMock).
     */
    private static void putFallback(ConfigurableEnvironment environment,
                                    Map<String, Object> overrides,
                                    String key,
                                    String value) {
        try {
            if (environment.getProperty(key) == null) {
                overrides.put(key, value);
            }
        } catch (IllegalArgumentException unresolvedPlaceholder) {
            overrides.put(key, value);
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
