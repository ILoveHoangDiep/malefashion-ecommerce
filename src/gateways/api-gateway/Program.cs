using System.Security.Claims;
using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.IdentityModel.Tokens;
using Yarp.ReverseProxy.Transforms;

var builder = WebApplication.CreateBuilder(args);

var jwtSettings = builder.Configuration.GetSection("JwtSettings");
var secret = jwtSettings["Secret"] ?? "MalefashionSecretKeyMustBeVeryLongAndSecure2026!";
var issuer = jwtSettings["Issuer"] ?? "malefashion-identity";
var audience = jwtSettings["Audience"] ?? "malefashion-clients";
var internalApiKey = builder.Configuration["ORDER_INTERNAL_API_KEY"] ?? "malefashion-internal-api-key-2026";
var key = Encoding.UTF8.GetBytes(secret);

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.RequireHttpsMetadata = false;
        options.SaveToken = false;
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(key),
            ValidateIssuer = true,
            ValidIssuer = issuer,
            ValidateAudience = true,
            ValidAudiences = new[] { "malefashion-client", "malefashion-clients", audience },
            ValidateLifetime = true,
            ClockSkew = TimeSpan.Zero
        };
    });

builder.Services.AddAuthorization(options =>
{
    options.AddPolicy("AuthenticatedUser", policy => policy.RequireAuthenticatedUser());
});

builder.Services.AddReverseProxy()
    .LoadFromConfig(builder.Configuration.GetSection("ReverseProxy"))
    .AddTransforms(builderContext =>
    {
        builderContext.AddRequestTransform(transformContext =>
        {
            var headers = transformContext.ProxyRequest.Headers;

            headers.Remove("X-Internal-Api-Key");
            headers.Add("X-Internal-Api-Key", internalApiKey);

            headers.Remove("X-Caller-Service");
            headers.Add("X-Caller-Service", "api-gateway");

            if (!headers.Contains("X-Trace-Id"))
            {
                headers.Add("X-Trace-Id", Guid.NewGuid().ToString("N"));
            }

            var user = transformContext.HttpContext.User;
            if (user.Identity?.IsAuthenticated == true)
            {
                headers.Remove("X-User-Id");
                headers.Remove("X-User-Role");
                headers.Remove("X-User-Roles");
                headers.Remove("X-User-Email");

                var userId = user.FindFirstValue(ClaimTypes.NameIdentifier)
                             ?? user.FindFirstValue("sub");
                if (!string.IsNullOrEmpty(userId))
                {
                    headers.Add("X-User-Id", userId);
                }

                var role = (user.FindFirstValue(ClaimTypes.Role) ?? "CUSTOMER").Trim().ToUpperInvariant();
                headers.Add("X-User-Role", role);
                headers.Add("X-User-Roles", role);

                var email = user.FindFirstValue(ClaimTypes.Email) ?? "demo@malefashion.local";
                headers.Add("X-User-Email", email);
            }
            else if (headers.Contains("X-User-Id"))
            {
                if (!headers.Contains("X-User-Role")) headers.Add("X-User-Role", "CUSTOMER");
                if (!headers.Contains("X-User-Roles")) headers.Add("X-User-Roles", "CUSTOMER");
                if (!headers.Contains("X-User-Email")) headers.Add("X-User-Email", "demo@malefashion.local");
            }

            return ValueTask.CompletedTask;
        });
    });

builder.Services.AddCors(options =>
{
    options.AddPolicy("AllowFrontend", policy =>
    {
        policy.SetIsOriginAllowed(_ => true)
              .AllowAnyHeader()
              .AllowAnyMethod()
              .AllowCredentials();
    });
});

builder.Services.AddHealthChecks();

var app = builder.Build();

app.UseCors("AllowFrontend");
app.UseAuthentication();
app.UseAuthorization();

app.MapHealthChecks("/healthz");
app.MapReverseProxy();

app.Run();
