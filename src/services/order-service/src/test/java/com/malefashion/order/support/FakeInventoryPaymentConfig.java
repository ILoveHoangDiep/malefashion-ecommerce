package com.malefashion.order.support;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;

import java.time.Clock;

@TestConfiguration
public class FakeInventoryPaymentConfig {

    @Bean
    public FakeInventoryPayment fakeInventoryPayment(ObjectMapper objectMapper,
                                                     RabbitTemplate rabbitTemplate,
                                                     Clock clock) {
        return new FakeInventoryPayment(objectMapper, rabbitTemplate, clock);
    }
}
