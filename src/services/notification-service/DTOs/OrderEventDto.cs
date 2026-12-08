using System.Text.Json;

namespace NotificationService.DTOs;

public class OrderEventDto
{
    public string OrderId { get; set; } = string.Empty;
    public string? OrderNumber { get; set; }
    public string UserId { get; set; } = string.Empty;
    public string? UserEmail { get; set; }
    public string? CustomerName { get; set; }

    public decimal? TotalAmout { get; set; }
    public JsonElement? TotalAmount { get; set; }

    public string? Reason { get; set; } // li do huy don hang, hoac ly do khong thanh cong khi thanh toan

    public DateTime? Timestamp { get; set; } // thoi gian xay ra event
}
