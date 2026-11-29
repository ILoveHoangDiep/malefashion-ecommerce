#requires -Version 5.1
<#
.SYNOPSIS
    Minimal cart-coupon-service + catalog-service stub for order-service smoke tests.

.DESCRIPTION
    Serves the two contract endpoints order-service calls during checkout:

      GET  /internal/v1/carts/{userId}
      POST /internal/v1/variants/batch

    The cart always contains one variant (MF-TEE-BLACK-M). For the well-known
    out-of-stock user the quantity is 999999 so the real inventory-service rejects the
    reservation; every other user gets quantity 1. Prices deliberately differ from the catalog
    price (299000 vs 275000) because order-service must use catalog as source of truth.

    Start it on the same machine as order-service and configure:
      ORDER_CART_BASE_URL=http://127.0.0.1:<Port>
      ORDER_CATALOG_BASE_URL=http://127.0.0.1:<Port>

    No secrets, no external calls. Stop with Ctrl+C or terminate the process.

.EXAMPLE
    .\scripts\stub-upstreams.ps1 -Port 15084
#>
[CmdletBinding()]
param(
    [int]$Port = 15084
)

$ErrorActionPreference = 'Stop'

# ID cố định dùng chung với smoke-test.ps1.
$script:cartId = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e'
$script:outOfStockUserId = '11111111-1111-4111-8111-111111111111'
$script:variantId = '52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5'
$script:productId = 'a9a46d2d-3802-5696-a45b-640da2d18386'
$script:imageUrl = 'http://localhost:9000/malefashion-products/basic-tee-black-m.jpg'

function Send-Json {
    param($Response, [int]$Status, [string]$Json)
    $bytes = [Text.Encoding]::UTF8.GetBytes($Json)
    $Response.StatusCode = $Status
    $Response.ContentType = 'application/json'
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $Response.Close()
}

function Send-Problem {
    param($Response, [int]$Status, [string]$Code, [string]$Detail)
    $problem = [ordered]@{
        type = "https://malefashion.local/errors/$($Code.ToLowerInvariant().Replace('_', '-'))"
        title = 'Stub error'
        status = $Status
        detail = $Detail
        code = $Code
    } | ConvertTo-Json -Depth 5 -Compress
    Send-Json -Response $Response -Status $Status -Json $problem
}

function New-CartJson {
    param([string]$UserId)
    $quantity = 1
    if ($UserId -eq $script:outOfStockUserId) { $quantity = 999999 }
    $unitPrice = '299000.00'
    $lineTotal = ([decimal]299000 * $quantity).ToString('0.00',
        [Globalization.CultureInfo]::InvariantCulture)
    $cart = [ordered]@{
        cartId = $script:cartId
        userId = $UserId
        currency = 'VND'
        items = @(
            [ordered]@{
                variantId = $script:variantId
                sku = 'MF-TEE-BLACK-M'
                productName = 'Basic Tee'
                size = 'M'
                color = 'BLACK'
                imageUrl = $script:imageUrl
                quantity = $quantity
                unitPrice = [ordered]@{ amount = $unitPrice; currency = 'VND' }
                lineTotal = [ordered]@{ amount = $lineTotal; currency = 'VND' }
            }
        )
        subtotal = [ordered]@{ amount = $lineTotal; currency = 'VND' }
        discountAmount = [ordered]@{ amount = '0.00'; currency = 'VND' }
        totalAmount = [ordered]@{ amount = $lineTotal; currency = 'VND' }
        updatedAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
    }
    return $cart | ConvertTo-Json -Depth 10 -Compress
}

function New-CatalogJson {
    param($VariantIds)
    $variants = @()
    foreach ($variantId in @($VariantIds)) {
        if ([string]::IsNullOrWhiteSpace([string]$variantId)) { continue }
        $variants += [ordered]@{
            variantId = [string]$variantId
            sku = 'MF-TEE-BLACK-M'
            productId = $script:productId
            productName = 'Basic Tee'
            price = [ordered]@{ amount = '275000.00'; currency = 'VND' }
            attributes = [ordered]@{ size = 'M'; color = 'BLACK' }
            imageUrl = $script:imageUrl
            active = $true
        }
    }
    return ([ordered]@{ variants = $variants; missingIds = @() } |
        ConvertTo-Json -Depth 10 -Compress)
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://127.0.0.1:$Port/")
$listener.Start()
Write-Host "stub-upstreams listening on http://127.0.0.1:$Port (Ctrl+C to stop)"

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        try {
            $path = $request.Url.AbsolutePath
            if ($request.HttpMethod -eq 'GET' -and $path -eq '/health') {
                Send-Json -Response $response -Status 200 -Json '{"status":"UP"}'
            } elseif ($request.HttpMethod -eq 'GET' -and
                    $path -match '^/internal/v1/carts/([0-9a-fA-F-]{36})$') {
                Send-Json -Response $response -Status 200 -Json (New-CartJson -UserId $Matches[1])
            } elseif ($request.HttpMethod -eq 'POST' -and
                    $path -eq '/internal/v1/variants/batch') {
                $reader = New-Object System.IO.StreamReader($request.InputStream,
                    [Text.Encoding]::UTF8)
                $body = $reader.ReadToEnd()
                $reader.Dispose()
                $ids = @()
                if (-not [string]::IsNullOrWhiteSpace($body)) {
                    $parsed = $body | ConvertFrom-Json
                    if ($null -ne $parsed.variantIds) { $ids = @($parsed.variantIds) }
                }
                Send-Json -Response $response -Status 200 -Json (New-CatalogJson -VariantIds $ids)
            } else {
                Send-Problem -Response $response -Status 404 -Code 'NOT_FOUND' `
                    -Detail "No stub for $($request.HttpMethod) $path"
            }
        } catch {
            try {
                Send-Problem -Response $response -Status 500 -Code 'STUB_ERROR' `
                    -Detail 'Stub failed to handle the request.'
            } catch {
                # response đã đóng; tiếp tục phục vụ request kế tiếp
            }
        }
    }
} finally {
    if ($listener.IsListening) { $listener.Stop() }
    $listener.Close()
}
