package com.malefashion.order.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;

/**
 * B.3: ép Spring resolve tám biến môi trường bắt buộc ngay khi khởi động.
 *
 * <p>Placeholder trong application.yml được resolve lenient trong một số đường bind, nên thiếu biến
 * có thể chỉ tạo ra giá trị literal {@code ${...}} thay vì dừng ứng dụng. Các tham số constructor dưới
 * đây đi qua {@code PropertySourcesPlaceholderConfigurer} strict: thiếu biến thì context không khởi
 * động và thông báo nêu đúng tên biến, không nêu giá trị của biến khác.</p>
 */
@Configuration(proxyBeanMethods = false)
public class RequiredEnvironmentConfiguration {

    public RequiredEnvironmentConfiguration(
            @Value("${POSTGRES_HOST}") String postgresHost,
            @Value("${POSTGRES_PASSWORD}") String postgresPassword,
            @Value("${RABBITMQ_HOST}") String rabbitHost,
            @Value("${RABBITMQ_USER}") String rabbitUser,
            @Value("${RABBITMQ_PASSWORD}") String rabbitPassword,
            @Value("${ORDER_INTERNAL_API_KEY}") String internalApiKey,
            @Value("${ORDER_CART_BASE_URL}") String cartBaseUrl,
            @Value("${ORDER_CATALOG_BASE_URL}") String catalogBaseUrl) {
        // Giá trị không dùng ở đây; mục đích duy nhất là kiểm tra sự tồn tại lúc khởi động.
    }
}
