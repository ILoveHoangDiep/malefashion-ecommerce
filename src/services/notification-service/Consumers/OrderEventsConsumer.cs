using System.Net.Mail;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.SignalR;
using NotificationService.Data;
using NotificationService.Data.Entities;
using NotificationService.DTOs;
using NotificationService.Hubs;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;

namespace NotificationService.Consumers;

public class OrderEventsConsumer : BackgroundService
{
    private readonly IConfiguration _configuration;
    private readonly IHubContext<NotificationHub> _hubContext;
    private readonly IServiceScopeFactory _serviceScopeFactory;
    private readonly ILogger<OrderEventsConsumer> _logger;

    private IConnection? _connection;
    private IModel? _channel;

    private static readonly string[] SupportedEvents =
    {
        "order-confirmed",
        "order-cancelled",
        "order-created"
    };

    public OrderEventsConsumer(
        IConfiguration configuration,
        IHubContext<NotificationHub> hubContext,
        IServiceScopeFactory serviceScopeFactory,
        ILogger<OrderEventsConsumer> logger)
    {
        _configuration = configuration;
        _hubContext = hubContext;
        _serviceScopeFactory = serviceScopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                InitializeRabbitMQ();
                _logger.LogInformation("OrderEventsConsumer started consuming messages.");
                await Task.Delay(Timeout.Infinite, stoppingToken);
            }
            catch (OperationCanceledException)
            {
                _logger.LogInformation("OrderEventsConsumer is stopping due to cancellation.");
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "An error occurred in OrderEventsConsumer. Retrying in 5 seconds...");
                CleanupRabbitMq();
                await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
            }
        }
    }

    private void InitializeRabbitMQ()
    {
        var factory = new ConnectionFactory
        {
            HostName = _configuration["RabbitMQ:Host"] ?? "malefashion-rabbitmq",
            Port = int.Parse(_configuration["RabbitMQ:Port"] ?? "5672"),
            UserName = _configuration["RabbitMQ:Username"] ?? "guest",
            Password = _configuration["RabbitMQ:Password"] ?? "guest",
            DispatchConsumersAsync = true,
            AutomaticRecoveryEnabled = true
        };

        _connection = factory.CreateConnection();
        _channel = _connection.CreateModel();

        const string exchangeName = "malefashion.events";
        _channel.ExchangeDeclare(
            exchange: exchangeName,
            type: ExchangeType.Topic,
            durable: true
        );

        foreach (var eventName in SupportedEvents)
        {
            _channel.QueueDeclare(
                queue: eventName,
                durable: true,
                exclusive: false,
                autoDelete: false
            );

            _channel.QueueBind(
                queue: eventName,
                exchange: exchangeName,
                routingKey: eventName
            );

            _channel.QueueBind(
                queue: eventName,
                exchange: exchangeName,
                routingKey: eventName.Replace("-", ".")
            );

            var consumer = new AsyncEventingBasicConsumer(_channel);
            var currentEvent = eventName;

            consumer.Received += async (_, ea) =>
            {
                var body = ea.Body.ToArray();
                var rawJson = Encoding.UTF8.GetString(body);
                _logger.LogInformation("Received event [{EventName}]: {Payload}", currentEvent, rawJson);

                try
                {
                    await ProcessEventAsync(currentEvent, rawJson);
                    _channel.BasicAck(deliveryTag: ea.DeliveryTag, multiple: false);
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Error processing event [{EventName}]: {Payload}", currentEvent, rawJson);
                    _channel.BasicNack(deliveryTag: ea.DeliveryTag, multiple: false, requeue: !ea.Redelivered);
                }
            };

            _channel.BasicConsume(
                queue: eventName,
                autoAck: false,
                consumer: consumer
            );
        }
    }

    private async Task ProcessEventAsync(string eventType, string rawJson)
    {
        var options = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true
        };

        using var doc = JsonDocument.Parse(rawJson);
        var payloadJson = doc.RootElement.TryGetProperty("payload", out var nestedPayload)
                          && nestedPayload.ValueKind == JsonValueKind.Object
            ? nestedPayload.GetRawText()
            : rawJson;

        var payload = JsonSerializer.Deserialize<OrderEventDto>(payloadJson, options)
                    ?? throw new InvalidOperationException("Invalid event JSON payload.");

        if (string.IsNullOrWhiteSpace(payload.UserId))
        {
            throw new InvalidOperationException("UserId is missing in the event payload.");
        }

        var (title, message) = BuildNotificationContent(eventType, payload);

        var notification = new Notification
        {
            UserId = payload.UserId,
            OrderId = payload.OrderId,
            Type = eventType,
            Title = title,
            Message = message,
            CreatedAt = DateTime.UtcNow
        };

        using (var scope = _serviceScopeFactory.CreateScope())
        {
            var dbContext = scope.ServiceProvider.GetRequiredService<NotificationDbContext>();
            dbContext.Notifications.Add(notification);
            await dbContext.SaveChangesAsync();
        }

        await _hubContext.Clients.User(notification.UserId)
            .SendAsync("ReceiveNotification", new
            {
                notification.Id,
                notification.OrderId,
                notification.Type,
                notification.Title,
                notification.Message,
                notification.IsRead,
                notification.CreatedAt
            });

        await SendEmailAsync(payload, title, message);

        _logger.LogInformation(
            "Saved notification {NotificationId} and pushed via SignalR to User {UserId}",
            notification.Id,
            notification.UserId
        );
    }

    private async Task SendEmailAsync(OrderEventDto data, string title, string message)
    {
        var smtpHost = _configuration["Smtp:Host"];
        if (string.IsNullOrWhiteSpace(smtpHost) || string.IsNullOrWhiteSpace(data.UserEmail))
        {
            return;
        }

        var smtpPort = int.TryParse(_configuration["Smtp:Port"], out var parsedPort) ? parsedPort : 1025;
        var fromAddress = _configuration["Smtp:From"] ?? "noreply@malefashion.local";
        var greeting = string.IsNullOrWhiteSpace(data.CustomerName) ? "Quý khách" : data.CustomerName;
        var amountText = FormatAmount(data.TotalAmount);

        var bodyBuilder = new StringBuilder();
        bodyBuilder.AppendLine($"Xin chào {greeting},");
        bodyBuilder.AppendLine();
        bodyBuilder.AppendLine(message);
        if (!string.IsNullOrWhiteSpace(amountText))
        {
            bodyBuilder.AppendLine($"Tổng thanh toán: {amountText}");
        }
        bodyBuilder.AppendLine();
        bodyBuilder.AppendLine("Trân trọng,");
        bodyBuilder.AppendLine("MaleFashion Store");

        try
        {
            using var client = new SmtpClient(smtpHost, smtpPort)
            {
                EnableSsl = false,
                DeliveryMethod = SmtpDeliveryMethod.Network
            };
            using var mail = new MailMessage(fromAddress, data.UserEmail, $"[MaleFashion] {title}", bodyBuilder.ToString())
            {
                IsBodyHtml = false,
                SubjectEncoding = Encoding.UTF8,
                BodyEncoding = Encoding.UTF8
            };
            await client.SendMailAsync(mail);
            _logger.LogInformation("Sent email [{Title}] to {Email}", title, data.UserEmail);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to send SMTP email to {Email} via {Host}:{Port}", data.UserEmail, smtpHost, smtpPort);
        }
    }

    private static string? FormatAmount(JsonElement? totalAmount)
    {
        if (totalAmount is not JsonElement el) return null;
        if (el.ValueKind == JsonValueKind.Object && el.TryGetProperty("amount", out var amt))
        {
            var currency = el.TryGetProperty("currency", out var cur) ? cur.GetString() : "VND";
            return $"{amt} {currency}";
        }
        if (el.ValueKind == JsonValueKind.Number || el.ValueKind == JsonValueKind.String)
        {
            return el.ToString();
        }
        return null;
    }

    private static (string title, string message) BuildNotificationContent(string eventType, OrderEventDto data)
    {
        var orderRef = string.IsNullOrWhiteSpace(data.OrderNumber) ? data.OrderId : data.OrderNumber;
        return eventType switch
        {
            "order-confirmed" => (
                "Đơn hàng đã được xác nhận",
                $"Đơn hàng #{orderRef} đã được xác nhận và đang chuẩn bị giao."
            ),
            "order-cancelled" => (
                "Đơn hàng đã bị hủy",
                string.IsNullOrEmpty(data.Reason)
                    ? $"Đơn hàng #{orderRef} của bạn đã bị hủy."
                    : $"Đơn hàng #{orderRef} của bạn đã bị hủy. Lý do: {data.Reason}"
            ),
            "order-created" => (
                "Đặt hàng thành công",
                $"Đơn hàng #{orderRef} của bạn đã được tiếp nhận và đang chờ xác nhận."
            ),
            _ => (
                "Cập nhật đơn hàng",
                $"Đơn hàng #{orderRef} có cập nhật trạng thái mới."
            )
        };
    }

    private void CleanupRabbitMq()
    {
        try { _channel?.Close(); } catch { }
        try { _connection?.Close(); } catch { }
    }

    public override void Dispose()
    {
        CleanupRabbitMq();
        base.Dispose();
    }
}
