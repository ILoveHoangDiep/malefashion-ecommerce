#requires -Version 5.1
<#
.SYNOPSIS
    End-to-end smoke test for order-service (Windows PowerShell 5.1+).

.DESCRIPTION
    Two modes:

      OrderOnly (default)
        Plays inventory-service and payment-service through the RabbitMQ management HTTP API:
        consumes order-service commands (ack_requeue_false), validates the envelope, and publishes
        contract-shaped events back to malefashion.events. Requires PostgreSQL + RabbitMQ with the
        management plugin and definitions.json imported. Do NOT run the real inventory/payment
        services in this mode: the script consumes their command queues.

      Full
        Uses real inventory-service and payment-service. order-service must point at them (and at
        the cart/catalog URLs configured below). The stub cart/catalog is started automatically
        unless -CartUrl/-CatalogUrl are supplied.

    Cart/catalog: when -CartUrl/-CatalogUrl are omitted, scripts/stub-upstreams.ps1 is started on
    127.0.0.1:$StubPort. order-service must be started with ORDER_CART_BASE_URL and
    ORDER_CATALOG_BASE_URL pointing at that port (see README).

    Every step prints [PASS], [FAIL] or [SKIP]. The script always prints "N/M passed" and exits
    with 0 when every executed step passed, 1 when any step failed, and 2 when the environment is
    missing required pieces (RabbitMQ management API, real services, internal API key).

    Secrets are read from parameters/environment variables and are never printed:
      ORDER_INTERNAL_API_KEY, RABBITMQ_USER, RABBITMQ_PASSWORD.

.EXAMPLE
    $env:ORDER_INTERNAL_API_KEY = '<local key>'
    .\scripts\smoke-test.ps1 -Mode OrderOnly

.EXAMPLE
    .\scripts\smoke-test.ps1 -Mode Full -InventoryUrl http://localhost:8085 `
        -PaymentUrl http://localhost:8086 -MockPaymentScenario FAILURE
#>
[CmdletBinding()]
param(
    [string]$BaseUrl = 'http://localhost:8084',
    [string]$InternalApiKey = $env:ORDER_INTERNAL_API_KEY,
    [ValidateSet('OrderOnly', 'Full')]
    [string]$Mode = 'OrderOnly',
    [string]$RabbitMgmtUrl = $env:ORDER_RABBIT_MGMT_URL,
    [string]$RabbitUser = $env:RABBITMQ_USER,
    [string]$RabbitPassword = $env:RABBITMQ_PASSWORD,
    [string]$VHost = '/',
    [string]$CartUrl,
    [string]$CatalogUrl,
    [string]$InventoryUrl = 'http://localhost:8085',
    [string]$PaymentUrl = 'http://localhost:8086',
    [int]$StubPort = 15084,
    [string]$MockPaymentScenario = 'FAILURE',
    [int]$TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'

$script:passes = 0
$script:failures = 0
$script:skips = 0
$script:stubProcess = $null
$script:useStub = $false

# Dùng chung với stub-upstreams.ps1.
$script:cartId = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e'
$script:variantId = '52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5'
$script:outOfStockUserId = '11111111-1111-4111-8111-111111111111'
$script:userEmail = 'smoke.customer@example.test'

$BaseUrl = $BaseUrl.TrimEnd('/')
$InventoryUrl = $InventoryUrl.TrimEnd('/')
$PaymentUrl = $PaymentUrl.TrimEnd('/')
if ([string]::IsNullOrWhiteSpace($RabbitMgmtUrl)) { $RabbitMgmtUrl = 'http://localhost:15672' }
$RabbitMgmtUrl = $RabbitMgmtUrl.TrimEnd('/')
if ([string]::IsNullOrWhiteSpace($RabbitUser)) { $RabbitUser = 'guest' }
if ([string]::IsNullOrWhiteSpace($RabbitPassword)) { $RabbitPassword = 'guest' }
$script:vhostPath = [uri]::EscapeDataString($VHost)
$script:mgmtHeaders = @{
    Authorization = 'Basic ' + [Convert]::ToBase64String(
        [Text.Encoding]::ASCII.GetBytes("${RabbitUser}:${RabbitPassword}"))
}

function Add-Pass([string]$Message) {
    Write-Host "[PASS] $Message" -ForegroundColor Green
    $script:passes++
}

function Add-Fail([string]$Message) {
    Write-Host "[FAIL] $Message" -ForegroundColor Red
    $script:failures++
}

function Add-Skip([string]$Message) {
    Write-Host "[SKIP] $Message" -ForegroundColor Yellow
    $script:skips++
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-Step([string]$Name, [scriptblock]$Action) {
    try {
        & $Action
        Add-Pass $Name
    } catch {
        Add-Fail "$Name :: $($_.Exception.Message)"
    }
}

function Exit-Configuration([string]$Message) {
    Write-Host ''
    Write-Host "[CONFIG] $Message" -ForegroundColor Yellow
    Write-Host ("{0}/{1} passed" -f 0, 0)
    exit 2
}

function Get-Timestamp {
    return (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
}

function Get-TraceId {
    return [guid]::NewGuid().ToString('N')
}

# Windows PowerShell 5.1 trả byte[] khi response không khai báo charset (actuator).
function ConvertTo-Text($Content) {
    if ($null -eq $Content) { return '' }
    if ($Content -is [byte[]]) { return [Text.Encoding]::UTF8.GetString($Content) }
    return [string]$Content
}

function Get-HeaderValue($Headers, [string]$Name) {
    if ($null -eq $Headers) { return '' }
    try {
        if ($Headers.PSObject.Methods['TryGetValues']) {
            $values = $null
            if ($Headers.TryGetValues($Name, [ref]$values)) { return [string](@($values)[0]) }
            return ''
        }
        return [string]$Headers[$Name]
    } catch {
        return ''
    }
}

# Invoke-WebRequest ném lỗi với 4xx/5xx; trả status/headers/body thay vì ném trên cả PS 5.1 và 7.
function Invoke-Http {
    param(
        [string]$Method,
        [string]$Uri,
        [hashtable]$Headers = @{},
        [string]$JsonBody
    )
    $arguments = @{
        Uri = $Uri
        Method = $Method
        UseBasicParsing = $true
        TimeoutSec = 30
        ErrorAction = 'Stop'
    }
    if ($Headers.Count -gt 0) { $arguments.Headers = $Headers }
    if (-not [string]::IsNullOrEmpty($JsonBody)) {
        $arguments.Body = $JsonBody
        $arguments.ContentType = 'application/json'
    }
    try {
        $response = Invoke-WebRequest @arguments
        return [pscustomobject]@{
            Status = [int]$response.StatusCode
            Headers = $response.Headers
            Body = ConvertTo-Text $response.Content
        }
    } catch {
        $webResponse = $_.Exception.Response
        if ($null -eq $webResponse) { throw }
        $status = [int]$webResponse.StatusCode
        # Tên biến khác $Headers vì tham số đã bị ràng buộc kiểu [hashtable].
        if ($webResponse.PSObject.Methods['GetResponseStream']) {
            $errorHeaders = $webResponse.Headers
            $reader = New-Object System.IO.StreamReader($webResponse.GetResponseStream())
            $body = $reader.ReadToEnd()
            $reader.Dispose()
        } else {
            $errorHeaders = $webResponse.Headers
            $body = $webResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        }
        return [pscustomobject]@{
            Status = $status
            Headers = $errorHeaders
            Body = (ConvertTo-Text $body)
        }
    }
}

function Invoke-Management {
    param([string]$Method, [string]$Path, $Payload)
    $json = $null
    if ($null -ne $Payload) { $json = $Payload | ConvertTo-Json -Depth 20 -Compress }
    return Invoke-Http -Method $Method -Uri "$RabbitMgmtUrl$Path" `
        -Headers $script:mgmtHeaders -JsonBody $json
}

function Get-QueueMessages {
    param([string]$Queue)
    $response = Invoke-Management -Method POST `
        -Path "/api/queues/$script:vhostPath/$Queue/get" -Payload @{
            count = 50
            ackmode = 'ack_requeue_false'
            encoding = 'auto'
        }
    if ($response.Status -ne 200) {
        throw "Cannot read queue $Queue ($($response.Status)): $($response.Body)"
    }
    if ([string]::IsNullOrWhiteSpace($response.Body)) { return @() }
    return @($response.Body | ConvertFrom-Json)
}

function Clear-Queue {
    param([string]$Queue)
    Invoke-Management -Method DELETE -Path "/api/queues/$script:vhostPath/$Queue/contents" |
        Out-Null
}

function New-Headers {
    param(
        [string]$UserId,
        [string]$Roles = 'CUSTOMER',
        [switch]$OmitKey,
        [switch]$WrongKey,
        [switch]$OmitUser,
        [switch]$Checkout
    )
    $headers = @{
        'X-Caller-Service' = 'smoke-test'
        'X-Trace-Id' = (Get-TraceId)
    }
    if (-not $OmitKey) {
        if ($WrongKey) {
            $headers['X-Internal-Api-Key'] = 'wrong-internal-api-key'
        } else {
            $headers['X-Internal-Api-Key'] = $InternalApiKey
        }
    }
    if (-not $OmitUser) { $headers['X-User-Id'] = $UserId }
    if (-not [string]::IsNullOrWhiteSpace($Roles)) { $headers['X-User-Roles'] = $Roles }
    if ($Checkout) { $headers['X-User-Email'] = $script:userEmail }
    return $headers
}

function New-CheckoutBody {
    param([string]$Scenario)
    $body = [ordered]@{
        cartId = $script:cartId
        shippingAddress = [ordered]@{
            recipientName = 'Smoke Test'
            phone = '0901234567'
            addressLine = '1 Smoke Street'
            ward = 'Ward 1'
            district = 'District 1'
            city = 'Ha Noi'
        }
        paymentMethod = 'MOCK_CARD'
    }
    if (-not [string]::IsNullOrWhiteSpace($Scenario)) {
        $body['mockPaymentScenario'] = $Scenario
    }
    return ($body | ConvertTo-Json -Depth 5 -Compress)
}

function Invoke-Checkout {
    param(
        [string]$UserId,
        [string]$Body,
        [string]$IdempotencyKey,
        [switch]$OmitKey,
        [switch]$WrongKey,
        [switch]$OmitUser,
        [string]$Roles = 'CUSTOMER'
    )
    $headers = New-Headers -UserId $UserId -Roles $Roles -OmitKey:$OmitKey `
        -WrongKey:$WrongKey -OmitUser:$OmitUser -Checkout
    if (-not [string]::IsNullOrWhiteSpace($IdempotencyKey)) {
        $headers['Idempotency-Key'] = $IdempotencyKey
    }
    return Invoke-Http -Method POST -Uri "$BaseUrl/api/v1/orders/checkout" `
        -Headers $headers -JsonBody $Body
}

function Invoke-GetOrder {
    param([string]$OrderId, [string]$UserId, [string]$Roles = 'CUSTOMER')
    $headers = New-Headers -UserId $UserId -Roles $Roles
    return Invoke-Http -Method GET -Uri "$BaseUrl/api/v1/orders/$OrderId" -Headers $headers
}

function Invoke-ListOrders {
    param([string]$UserId, [string]$Query)
    $headers = New-Headers -UserId $UserId -Roles 'CUSTOMER'
    return Invoke-Http -Method GET -Uri "$BaseUrl/api/v1/orders$Query" -Headers $headers
}

function Wait-OrderStatus {
    param(
        [string]$OrderId,
        [string]$UserId,
        [string[]]$Statuses,
        [string]$Reason,
        [int]$Seconds = $TimeoutSeconds
    )
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        $response = Invoke-GetOrder -OrderId $OrderId -UserId $UserId
        if ($response.Status -eq 200) {
            $order = $response.Body | ConvertFrom-Json
            if ($Statuses -contains [string]$order.status) {
                if ([string]::IsNullOrEmpty($Reason)) { return $order }
                if ([string]$order.cancelReason -eq $Reason) { return $order }
            }
        }
        Start-Sleep -Milliseconds 500
    }
    return $null
}

function Wait-ForCommand {
    param(
        [string]$Queue,
        [string]$EventType,
        [string]$OrderId,
        [int]$Seconds = $TimeoutSeconds
    )
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        foreach ($message in (Get-QueueMessages -Queue $Queue)) {
            if ([string]::IsNullOrWhiteSpace($message.payload)) { continue }
            try { $envelope = $message.payload | ConvertFrom-Json } catch { continue }
            if ([string]$envelope.eventType -eq $EventType -and
                    [string]$envelope.correlationId -eq $OrderId) {
                return $envelope
            }
        }
        Start-Sleep -Milliseconds 250
    }
    return $null
}

function Publish-Event {
    param(
        [string]$EventType,
        [string]$OrderId,
        [string]$Producer,
        $Payload
    )
    $eventId = [guid]::NewGuid().ToString()
    $traceId = Get-TraceId
    $spanId = (Get-TraceId).Substring(0, 16)
    $envelope = [ordered]@{
        eventId = $eventId
        eventType = $EventType
        eventVersion = 1
        occurredAt = (Get-Timestamp)
        producer = $Producer
        correlationId = $OrderId
        traceId = $traceId
        payload = $Payload
    }
    $json = $envelope | ConvertTo-Json -Depth 20 -Compress
    $response = Invoke-Management -Method POST `
        -Path "/api/exchanges/$script:vhostPath/malefashion.events/publish" -Payload @{
            properties = @{
                content_type = 'application/json'
                delivery_mode = 2
                message_id = $eventId
                type = $EventType
                correlation_id = $OrderId
                headers = @{
                    'x-event-version' = 1
                    traceparent = "00-$traceId-$spanId-01"
                }
            }
            routing_key = $EventType
            payload = $json
            payload_encoding = 'string'
        }
    if ($response.Status -ne 200) {
        throw "publish $EventType failed ($($response.Status)): $($response.Body)"
    }
    $routed = $false
    try { $routed = (($response.Body | ConvertFrom-Json).routed -eq $true) } catch { }
    if (-not $routed) { throw "publish $EventType was not routed" }
    return $envelope
}

function Get-Stock {
    param([string]$VariantId)
    $response = Invoke-Http -Method GET `
        -Uri "$InventoryUrl/api/v1/inventory/variants/$VariantId"
    if ($response.Status -ne 200) { return $null }
    return ($response.Body | ConvertFrom-Json)
}

function Test-Health {
    param([string]$Url)
    $response = Invoke-Http -Method GET -Uri "$Url/actuator/health"
    if ($response.Status -ne 200) { return $false }
    $body = $response.Body | ConvertFrom-Json
    return ([string]$body.status -eq 'UP')
}

# ---------------------------------------------------------------------------- kiểm tra trước khi chạy
Write-Host "order-service smoke test"
Write-Host "  service : $BaseUrl"
Write-Host "  mode    : $Mode"

if ([string]::IsNullOrWhiteSpace($InternalApiKey)) {
    Exit-Configuration ('ORDER_INTERNAL_API_KEY is not set (use -InternalApiKey or the ' +
        'environment variable). Internal APIs cannot be called without it.')
}

if (($CartUrl -and -not $CatalogUrl) -or (-not $CartUrl -and $CatalogUrl)) {
    Exit-Configuration 'Pass both -CartUrl and -CatalogUrl, or neither to use the stub.'
}
$script:useStub = [string]::IsNullOrWhiteSpace($CartUrl)

if ($Mode -eq 'OrderOnly') {
    try {
        $overview = Invoke-Management -Method GET -Path '/api/overview'
    } catch {
        Exit-Configuration ("Cannot reach the RabbitMQ management API at $RabbitMgmtUrl. " +
            'Enable the rabbitmq_management plugin or pass the correct -RabbitMgmtUrl.')
    }
    if ($overview.Status -ne 200) {
        Exit-Configuration ("The RabbitMQ management API returned $($overview.Status) at " +
            "$RabbitMgmtUrl. Check the management plugin and -RabbitUser/-RabbitPassword.")
    }
    Write-Host "  rabbit  : $RabbitMgmtUrl (vhost $VHost)"
    Write-Host '  warning : OrderOnly consumes inventory-service.commands and payment-service.commands'
    Write-Host '            Do not run the real inventory/payment services during this smoke test.'
} else {
    $inventoryUp = $false
    $paymentUp = $false
    try { $inventoryUp = Test-Health -Url $InventoryUrl } catch { }
    try { $paymentUp = Test-Health -Url $PaymentUrl } catch { }
    if (-not $inventoryUp -or -not $paymentUp) {
        Exit-Configuration ("Full mode needs inventory-service ($InventoryUrl) and payment-service " +
            "($PaymentUrl) running with /actuator/health UP. See the README smoke-test section " +
            'for how to start both services.')
    }
    Write-Host "  inventory: $InventoryUrl (UP)"
    Write-Host "  payment  : $PaymentUrl (UP)"
}

if ($script:useStub) {
    $stubScript = Join-Path $PSScriptRoot 'stub-upstreams.ps1'
    if (-not (Test-Path -LiteralPath $stubScript)) {
        Exit-Configuration "Cannot find $stubScript."
    }
    $script:stubProcess = Start-Process -FilePath 'powershell.exe' -PassThru `
        -WindowStyle Hidden -ArgumentList @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$stubScript`"",
            '-Port', "$StubPort"
        )
    $stubReady = $false
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        try {
            $health = Invoke-Http -Method GET -Uri "http://127.0.0.1:$StubPort/health"
            if ($health.Status -eq 200) { $stubReady = $true; break }
        } catch { }
        Start-Sleep -Milliseconds 200
    }
    if (-not $stubReady) {
        if ($null -ne $script:stubProcess -and -not $script:stubProcess.HasExited) {
            Stop-Process -Id $script:stubProcess.Id -Force
        }
        Exit-Configuration ("Could not start the cart/catalog stub at " +
            "http://127.0.0.1:$StubPort. The port may already be in use.")
    }
    Write-Host "  cart/cat: http://127.0.0.1:$StubPort (stub)"
    Write-Host '            order-service must use these URLs for ORDER_CART_BASE_URL/ORDER_CATALOG_BASE_URL'
} else {
    Write-Host "  cart    : $CartUrl"
    Write-Host "  catalog : $CatalogUrl"
}
Write-Host ''

$script:happyOrderId = $null
$script:happyUserId = [guid]::NewGuid().ToString()
$script:happyBody = New-CheckoutBody
$script:happyKey = [guid]::NewGuid().ToString()
$script:happyReservationId = $null

try {
    # ------------------------------------------------------------------ dùng chung
    Assert-Step '(0) /actuator/health is UP' {
        $response = Invoke-Http -Method GET -Uri "$BaseUrl/actuator/health"
        Assert-True ($response.Status -eq 200) "status $($response.Status)"
        Assert-True (([string](($response.Body | ConvertFrom-Json).status)) -eq 'UP') `
            "health body: $($response.Body)"
    }

    if ($Mode -eq 'OrderOnly') {
        Clear-Queue -Queue 'inventory-service.commands'
        Clear-Queue -Queue 'payment-service.commands'
    }

    # ------------------------------------------------------------------ 1. luồng thành công
    Assert-Step '(1.1) checkout returns 201 PENDING' {
        $response = Invoke-Checkout -UserId $script:happyUserId -Body $script:happyBody `
            -IdempotencyKey $script:happyKey
        Assert-True ($response.Status -eq 201) "status $($response.Status): $($response.Body)"
        $order = $response.Body | ConvertFrom-Json
        Assert-True ([string]$order.status -eq 'PENDING') "status field $($order.status)"
        $script:happyOrderId = [string]$order.orderId
        Assert-True (-not [string]::IsNullOrWhiteSpace($script:happyOrderId)) 'missing orderId'
    }

    if ($Mode -eq 'OrderOnly') {
        Assert-Step '(1.2) inventory.reserve-stock command received' {
            Assert-True ($null -ne $script:happyOrderId) 'checkout did not create an order'
            $reserve = Wait-ForCommand -Queue 'inventory-service.commands' `
                -EventType 'inventory.reserve-stock' -OrderId $script:happyOrderId
            Assert-True ($null -ne $reserve) 'no inventory.reserve-stock within timeout'
            $script:happyReservationId = [guid]::NewGuid().ToString()
            $items = @()
            foreach ($item in @($reserve.payload.items)) {
                $items += [ordered]@{
                    variantId = [string]$item.variantId
                    sku = [string]$item.sku
                    quantity = [int]$item.quantity
                }
            }
            Publish-Event -EventType 'inventory.stock-reserved' `
                -OrderId $script:happyOrderId -Producer 'inventory-service' -Payload ([ordered]@{
                    orderId = $script:happyOrderId
                    reservationId = $script:happyReservationId
                    expiresAt = (Get-Date).AddMinutes(10).ToUniversalTime().ToString(
                        "yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
                    items = $items
                }) | Out-Null
        }

        Assert-Step '(1.3) payment.process-payment command received' {
            $process = Wait-ForCommand -Queue 'payment-service.commands' `
                -EventType 'payment.process-payment' -OrderId $script:happyOrderId
            Assert-True ($null -ne $process) 'no payment.process-payment within timeout'
            Publish-Event -EventType 'payment.succeeded' `
                -OrderId $script:happyOrderId -Producer 'payment-service' -Payload ([ordered]@{
                    orderId = $script:happyOrderId
                    paymentId = [guid]::NewGuid().ToString()
                    amount = [ordered]@{
                        amount = [string]$process.payload.amount.amount
                        currency = [string]$process.payload.amount.currency
                    }
                    providerTransactionId = 'SMOKE-TXN-000001'
                    paidAt = (Get-Timestamp)
                }) | Out-Null
        }

        Assert-Step '(1.4) inventory.commit-stock command received' {
            $commit = Wait-ForCommand -Queue 'inventory-service.commands' `
                -EventType 'inventory.commit-stock' -OrderId $script:happyOrderId
            Assert-True ($null -ne $commit) 'no inventory.commit-stock within timeout'
            Assert-True ([string]$commit.payload.reservationId -eq $script:happyReservationId) `
                'reservationId does not match stock-reserved'
            Publish-Event -EventType 'inventory.stock-committed' `
                -OrderId $script:happyOrderId -Producer 'inventory-service' -Payload ([ordered]@{
                    orderId = $script:happyOrderId
                    reservationId = $script:happyReservationId
                    committedAt = (Get-Timestamp)
                }) | Out-Null
        }

        Assert-Step '(1.5) order becomes CONFIRMED' {
            $order = Wait-OrderStatus -OrderId $script:happyOrderId -UserId $script:happyUserId `
                -Statuses @('CONFIRMED')
            Assert-True ($null -ne $order) 'order did not reach CONFIRMED within timeout'
            Assert-True ([string]$order.status -eq 'CONFIRMED') "status $($order.status)"
        }
    } else {
        $stockBefore = Get-Stock -VariantId $script:variantId
        Assert-Step '(1.2) order becomes CONFIRMED through real inventory/payment' {
            $order = Wait-OrderStatus -OrderId $script:happyOrderId -UserId $script:happyUserId `
                -Statuses @('CONFIRMED')
            Assert-True ($null -ne $order) 'order did not reach CONFIRMED within timeout'
        }

        Assert-Step '(1.3) stock decreased by checkout quantity' {
            if ($null -eq $stockBefore) { throw 'inventory read API unavailable; cannot compare' }
            $stockAfter = Get-Stock -VariantId $script:variantId
            Assert-True ($null -ne $stockAfter) 'inventory read API disappeared'
            Assert-True ([int]$stockAfter.availableQuantity -eq
                ([int]$stockBefore.availableQuantity - 1)) `
                "availableQuantity before=$($stockBefore.availableQuantity) after=$($stockAfter.availableQuantity)"
        }
    }

    # ------------------------------------------------------------------ 2. idempotency
    Assert-Step '(2.1) replay with same key/body returns 200 + Idempotent-Replayed' {
        Assert-True ($null -ne $script:happyOrderId) 'no order from scenario 1'
        $response = Invoke-Checkout -UserId $script:happyUserId -Body $script:happyBody `
            -IdempotencyKey $script:happyKey
        Assert-True ($response.Status -eq 200) "status $($response.Status): $($response.Body)"
        $replayed = Get-HeaderValue -Headers $response.Headers -Name 'Idempotent-Replayed'
        Assert-True ($replayed -eq 'true') "Idempotent-Replayed header: '$replayed'"
        $order = $response.Body | ConvertFrom-Json
        Assert-True ([string]$order.orderId -eq $script:happyOrderId) `
            'replay returned a different orderId'
    }

    Assert-Step '(2.2) same key with different body returns 409 IDEMPOTENCY_KEY_REUSED' {
        $otherCart = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f'
        $differentBody = New-CheckoutBody
        $differentBody = $differentBody.Replace($script:cartId, $otherCart)
        $response = Invoke-Checkout -UserId $script:happyUserId -Body $differentBody `
            -IdempotencyKey $script:happyKey
        Assert-True ($response.Status -eq 409) "status $($response.Status): $($response.Body)"
        $problem = $response.Body | ConvertFrom-Json
        Assert-True ([string]$problem.code -eq 'IDEMPOTENCY_KEY_REUSED') "code $($problem.code)"
    }

    # ------------------------------------------------------------------ 3. hết hàng
    $stockUser = if ($Mode -eq 'OrderOnly') { [guid]::NewGuid().ToString() } `
        else { $script:outOfStockUserId }
    $stockBody = New-CheckoutBody
    $stockKey = [guid]::NewGuid().ToString()
    $script:stockOrderId = $null

    Assert-Step '(3.1) out-of-stock checkout is accepted as PENDING' {
        $response = Invoke-Checkout -UserId $stockUser -Body $stockBody `
            -IdempotencyKey $stockKey
        Assert-True ($response.Status -eq 201) "status $($response.Status): $($response.Body)"
        $script:stockOrderId = [string](($response.Body | ConvertFrom-Json).orderId)
        Assert-True (-not [string]::IsNullOrWhiteSpace($script:stockOrderId)) 'missing orderId'
    }

    if ($Mode -eq 'OrderOnly') {
        Assert-Step '(3.2) reservation-failed cancels OUT_OF_STOCK' {
            $reserve = Wait-ForCommand -Queue 'inventory-service.commands' `
                -EventType 'inventory.reserve-stock' -OrderId $script:stockOrderId
            Assert-True ($null -ne $reserve) 'no inventory.reserve-stock within timeout'
            $failedItems = @()
            foreach ($item in @($reserve.payload.items)) {
                $failedItems += [ordered]@{
                    variantId = [string]$item.variantId
                    sku = [string]$item.sku
                    requestedQuantity = [int]$item.quantity
                    availableQuantity = 0
                }
            }
            Publish-Event -EventType 'inventory.stock-reservation-failed' `
                -OrderId $script:stockOrderId -Producer 'inventory-service' -Payload ([ordered]@{
                    orderId = $script:stockOrderId
                    reason = 'INSUFFICIENT_STOCK'
                    failedItems = $failedItems
                    failedAt = (Get-Timestamp)
                }) | Out-Null
            $order = Wait-OrderStatus -OrderId $script:stockOrderId -UserId $stockUser `
                -Statuses @('CANCELLED') -Reason 'OUT_OF_STOCK'
            Assert-True ($null -ne $order) 'order did not reach CANCELLED/OUT_OF_STOCK'
        }
    } elseif ($script:useStub) {
        Assert-Step '(3.2) real inventory rejects the reservation (OUT_OF_STOCK)' {
            $order = Wait-OrderStatus -OrderId $script:stockOrderId -UserId $stockUser `
                -Statuses @('CANCELLED') -Reason 'OUT_OF_STOCK'
            Assert-True ($null -ne $order) 'order did not reach CANCELLED/OUT_OF_STOCK'
        }
    } else {
        Add-Skip ('3.2 out-of-stock needs a cart containing more units than stock; ' +
            'pass no -CartUrl to use the stub, or prepare such a cart in the real cart service')
    }

    # ------------------------------------------------------------------ 4. thanh toán thất bại
    $payUser = if ($Mode -eq 'OrderOnly') { [guid]::NewGuid().ToString() } `
        else { [guid]::NewGuid().ToString() }
    $payBody = New-CheckoutBody
    $payKey = [guid]::NewGuid().ToString()
    $script:payOrderId = $null
    $payReservationId = [guid]::NewGuid().ToString()

    if ($Mode -eq 'Full') {
        $payBody = New-CheckoutBody -Scenario $MockPaymentScenario
    }
    $payStockBefore = $null
    if ($Mode -eq 'Full') { $payStockBefore = Get-Stock -VariantId $script:variantId }

    Assert-Step '(4.1) payment-failure checkout is accepted as PENDING' {
        $response = Invoke-Checkout -UserId $payUser -Body $payBody -IdempotencyKey $payKey
        Assert-True ($response.Status -eq 201) "status $($response.Status): $($response.Body)"
        $script:payOrderId = [string](($response.Body | ConvertFrom-Json).orderId)
        Assert-True (-not [string]::IsNullOrWhiteSpace($script:payOrderId)) 'missing orderId'
    }

    if ($Mode -eq 'OrderOnly') {
        Assert-Step '(4.2) payment.failed releases stock then cancels PAYMENT_FAILED' {
            $reserve = Wait-ForCommand -Queue 'inventory-service.commands' `
                -EventType 'inventory.reserve-stock' -OrderId $script:payOrderId
            Assert-True ($null -ne $reserve) 'no inventory.reserve-stock within timeout'
            $items = @()
            foreach ($item in @($reserve.payload.items)) {
                $items += [ordered]@{
                    variantId = [string]$item.variantId
                    sku = [string]$item.sku
                    quantity = [int]$item.quantity
                }
            }
            Publish-Event -EventType 'inventory.stock-reserved' -OrderId $script:payOrderId `
                -Producer 'inventory-service' -Payload ([ordered]@{
                    orderId = $script:payOrderId
                    reservationId = $payReservationId
                    expiresAt = (Get-Date).AddMinutes(10).ToUniversalTime().ToString(
                        "yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
                    items = $items
                }) | Out-Null

            $process = Wait-ForCommand -Queue 'payment-service.commands' `
                -EventType 'payment.process-payment' -OrderId $script:payOrderId
            Assert-True ($null -ne $process) 'no payment.process-payment within timeout'
            Publish-Event -EventType 'payment.failed' -OrderId $script:payOrderId `
                -Producer 'payment-service' -Payload ([ordered]@{
                    orderId = $script:payOrderId
                    paymentId = [guid]::NewGuid().ToString()
                    amount = [ordered]@{
                        amount = [string]$process.payload.amount.amount
                        currency = [string]$process.payload.amount.currency
                    }
                    failureCode = 'PAYMENT_DECLINED'
                    failureMessage = 'Declined by smoke test'
                    failedAt = (Get-Timestamp)
                }) | Out-Null

            $release = Wait-ForCommand -Queue 'inventory-service.commands' `
                -EventType 'inventory.release-stock' -OrderId $script:payOrderId
            Assert-True ($null -ne $release) 'no inventory.release-stock within timeout'
            Publish-Event -EventType 'inventory.stock-released' -OrderId $script:payOrderId `
                -Producer 'inventory-service' -Payload ([ordered]@{
                    orderId = $script:payOrderId
                    reservationId = [string]$release.payload.reservationId
                    reason = [string]$release.payload.reason
                    releasedAt = (Get-Timestamp)
                }) | Out-Null

            $order = Wait-OrderStatus -OrderId $script:payOrderId -UserId $payUser `
                -Statuses @('CANCELLED') -Reason 'PAYMENT_FAILED'
            Assert-True ($null -ne $order) 'order did not reach CANCELLED/PAYMENT_FAILED'
        }
    } else {
        Assert-Step '(4.2) mock payment failure cancels PAYMENT_FAILED' {
            $order = Wait-OrderStatus -OrderId $script:payOrderId -UserId $payUser `
                -Statuses @('CANCELLED') -Reason 'PAYMENT_FAILED'
            if ($null -eq $order) {
                $check = Invoke-GetOrder -OrderId $script:payOrderId -UserId $payUser
                throw ("order did not reach CANCELLED/PAYMENT_FAILED. order-service needs " +
                    "ORDER_MOCK_SCENARIO_ENABLED=true and payment-service needs its local mock " +
                    "profile; last response: $($check.Body)")
            }
        }

        Assert-Step '(4.3) stock restored after payment failure' {
            if ($null -eq $payStockBefore) { throw 'inventory read API unavailable; cannot compare' }
            $payStockAfter = Get-Stock -VariantId $script:variantId
            Assert-True ($null -ne $payStockAfter) 'inventory read API disappeared'
            Assert-True ([int]$payStockAfter.availableQuantity -eq
                [int]$payStockBefore.availableQuantity) `
                "availableQuantity before=$($payStockBefore.availableQuantity) after=$($payStockAfter.availableQuantity)"
        }
    }

    # ------------------------------------------------------------------ 5. header
    Assert-Step '(5.1) missing X-Internal-Api-Key returns 401' {
        $response = Invoke-Checkout -UserId ([guid]::NewGuid().ToString()) `
            -Body (New-CheckoutBody) -IdempotencyKey ([guid]::NewGuid().ToString()) -OmitKey
        Assert-True ($response.Status -eq 401) "status $($response.Status): $($response.Body)"
    }

    Assert-Step '(5.2) wrong X-Internal-Api-Key returns 401' {
        $response = Invoke-Checkout -UserId ([guid]::NewGuid().ToString()) `
            -Body (New-CheckoutBody) -IdempotencyKey ([guid]::NewGuid().ToString()) -WrongKey
        Assert-True ($response.Status -eq 401) "status $($response.Status): $($response.Body)"
    }

    Assert-Step '(5.3) missing X-User-Id returns 401' {
        $response = Invoke-Checkout -UserId ([guid]::NewGuid().ToString()) `
            -Body (New-CheckoutBody) -IdempotencyKey ([guid]::NewGuid().ToString()) -OmitUser
        Assert-True ($response.Status -eq 401) "status $($response.Status): $($response.Body)"
    }

    Assert-Step '(5.4) unknown role returns 403' {
        $response = Invoke-Checkout -UserId ([guid]::NewGuid().ToString()) `
            -Body (New-CheckoutBody) -IdempotencyKey ([guid]::NewGuid().ToString()) `
            -Roles 'STAFF'
        Assert-True ($response.Status -eq 403) "status $($response.Status): $($response.Body)"
    }

    # ------------------------------------------------------------------ 6. quyền đọc
    Assert-Step '(6.1) owner can read own order' {
        Assert-True ($null -ne $script:happyOrderId) 'no order from scenario 1'
        $response = Invoke-GetOrder -OrderId $script:happyOrderId -UserId $script:happyUserId
        Assert-True ($response.Status -eq 200) "status $($response.Status): $($response.Body)"
        Assert-True ([string](($response.Body | ConvertFrom-Json).orderId) -eq
            $script:happyOrderId) 'orderId mismatch'
    }

    Assert-Step '(6.2) another user gets 404 ORDER_NOT_FOUND' {
        $response = Invoke-GetOrder -OrderId $script:happyOrderId `
            -UserId ([guid]::NewGuid().ToString())
        Assert-True ($response.Status -eq 404) "status $($response.Status): $($response.Body)"
        Assert-True ([string](($response.Body | ConvertFrom-Json).code) -eq 'ORDER_NOT_FOUND') `
            "body: $($response.Body)"
    }

    # ------------------------------------------------------------------ 7. phân trang danh sách
    Assert-Step '(7) list orders honours page/size and current user only' {
        $response = Invoke-ListOrders -UserId $script:happyUserId -Query '?page=0&size=1'
        Assert-True ($response.Status -eq 200) "status $($response.Status): $($response.Body)"
        $page = $response.Body | ConvertFrom-Json
        Assert-True ([int]$page.page -eq 0) "page $($page.page)"
        Assert-True ([int]$page.size -eq 1) "size $($page.size)"
        Assert-True (@($page.content).Count -le 1) 'more than size items returned'
        Assert-True ([int]$page.totalElements -ge 1) "totalElements $($page.totalElements)"
        foreach ($item in @($page.content)) {
            Assert-True ([string]$item.userId -eq $script:happyUserId) `
                "list leaked order of another user: $($item.userId)"
        }
    }
} catch {
    Add-Fail "unexpected error: $($_.Exception.Message)"
} finally {
    if ($Mode -eq 'OrderOnly') {
        try { Clear-Queue -Queue 'inventory-service.commands' } catch { }
        try { Clear-Queue -Queue 'payment-service.commands' } catch { }
    }
    if ($null -ne $script:stubProcess -and -not $script:stubProcess.HasExited) {
        Stop-Process -Id $script:stubProcess.Id -Force
    }
}

$total = $script:passes + $script:failures
Write-Host ''
Write-Host ("PASS: {0}  FAIL: {1}  SKIP: {2}" -f $script:passes, $script:failures, $script:skips)
Write-Host ("{0}/{1} passed" -f $script:passes, $total)
if ($script:failures -gt 0) { exit 1 }
exit 0
