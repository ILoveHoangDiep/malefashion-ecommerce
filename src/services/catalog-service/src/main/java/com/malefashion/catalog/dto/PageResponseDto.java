package com.malefashion.catalog.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.springframework.data.domain.Page;

import java.util.Collections;
import java.util.List;

/**
 * DTO phân trang chuẩn hóa theo common.yaml#/components/schemas/PageResponse.
 * Có constructor rỗng (@NoArgsConstructor) để GenericJackson2JsonRedisSerializer
 * đọc/ghi an toàn trong Redis Cache-Aside (tránh lỗi deserialize của PageImpl).
 */
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class PageResponseDto<T> {

    @Builder.Default
    private List<T> content = Collections.emptyList();
    private int page;
    private int size;
    private long totalElements;
    private int totalPages;

    public static <T> PageResponseDto<T> of(List<T> content, Page<?> sourcePage) {
        return PageResponseDto.<T>builder()
                .content(content)
                .page(sourcePage.getNumber())
                .size(sourcePage.getSize())
                .totalElements(sourcePage.getTotalElements())
                .totalPages(sourcePage.getTotalPages())
                .build();
    }
}
