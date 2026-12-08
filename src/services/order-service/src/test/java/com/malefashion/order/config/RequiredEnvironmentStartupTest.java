package com.malefashion.order.config;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.support.PropertySourcesPlaceholderConfigurer;

import java.util.LinkedHashMap;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

/**
 * B.3: biến môi trường bắt buộc không có default trong application.yml. Thiếu một biến thì context
 * không khởi động và thông báo lỗi nêu đúng tên biến, không nêu giá trị của các biến khác.
 *
 * <p>Test chạy một SpringApplication tối giản chỉ bind {@link OrderProperties} và ép resolve các
 * placeholder datasource/rabbitmq; không cần PostgreSQL hay RabbitMQ thật.</p>
 */
class RequiredEnvironmentStartupTest {

    @ParameterizedTest(name = "missing {0} prevents startup and is named")
    @ValueSource(strings = {
            "POSTGRES_HOST",
            "POSTGRES_PASSWORD",
            "RABBITMQ_HOST",
            "RABBITMQ_USER",
            "RABBITMQ_PASSWORD",
            "ORDER_INTERNAL_API_KEY",
            "ORDER_CART_BASE_URL",
            "ORDER_CATALOG_BASE_URL"
    })
    void missingRequiredVariablePreventsStartupAndNamesIt(String missing) {
        Map<String, Object> properties = requiredValues();
        properties.remove(missing);

        Throwable failure = catchThrowable(() -> new SpringApplicationBuilder(
                MinimalConfiguration.class)
                .web(WebApplicationType.NONE)
                .properties(properties)
                .run());

        assertThat(failure).as("startup must fail when %s is missing", missing).isNotNull();
        assertThat(failure).hasStackTraceContaining(missing);
    }

    private static Map<String, Object> requiredValues() {
        Map<String, Object> properties = new LinkedHashMap<>();
        properties.put("spring.main.banner-mode", "off");
        properties.put("logging.level.root", "OFF");
        properties.put("POSTGRES_HOST", "localhost");
        properties.put("POSTGRES_PASSWORD", "postgrespassword");
        properties.put("RABBITMQ_HOST", "localhost");
        properties.put("RABBITMQ_USER", "guest");
        properties.put("RABBITMQ_PASSWORD", "guest");
        properties.put("ORDER_INTERNAL_API_KEY", "test-internal-api-key");
        properties.put("ORDER_CART_BASE_URL", "http://localhost:8083");
        properties.put("ORDER_CATALOG_BASE_URL", "http://localhost:8082");
        return properties;
    }

    @SpringBootConfiguration
    @Import(RequiredEnvironmentConfiguration.class)
    static class MinimalConfiguration {

        /**
         * Không có auto-configuration trong context tối giản, nên phải tự bật placeholder strict;
         * mặc định của ApplicationContext chỉ resolve lenient và để nguyên chuỗi ${...}.
         */
        @Bean
        static PropertySourcesPlaceholderConfigurer propertyPlaceholderConfigurer() {
            return new PropertySourcesPlaceholderConfigurer();
        }
    }
}
