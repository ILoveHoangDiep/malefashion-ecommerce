export interface Money {
  amount: string;
  currency: string;
}

export interface ProductSummary {
  productId: string;
  name: string;
  slug: string;
  categoryName: string;
  minPrice: Money;
  maxPrice: Money;
  primaryImageUrl: string | null;
  variantCount: number;
}

export interface VariantAttributes {
  size: string;
  color: string;
}

export interface Variant {
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  price: Money;
  attributes: VariantAttributes;
  imageUrl: string | null;
  active: boolean;
}

export interface ProductDetail {
  productId: string;
  name: string;
  slug: string;
  description: string;
  categoryName: string;
  variants: Variant[];
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  description?: string;
  parentId?: string | null;
}

export interface CartItem {
  variantId: string;
  sku: string;
  productName: string;
  size: string;
  color: string;
  imageUrl?: string;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
}

export interface AppliedCoupon {
  code: string;
  discountAmount: Money;
}

export interface CartResponse {
  cartId: string;
  userId: string;
  currency: string;
  items: CartItem[];
  coupon?: AppliedCoupon | null;
  subtotal: Money;
  discountAmount: Money;
  totalAmount: Money;
  updatedAt: string;
}

export interface CouponItem {
  id: string;
  code: string;
  description: string;
  discountType: string;
  discountValue: number;
  minOrderAmount?: number;
  maxDiscountAmount?: number;
}

// ── Environment-aware Service URLs (Browser vs SSR inside Docker/K8s) ──────────

function getBrowserBase(specificUrl?: string, fallback = "http://localhost:7000"): string {
  if (typeof window !== "undefined" && window.location.port !== "3000") {
    return window.location.origin;
  }
  return (
    specificUrl ||
    process.env.NEXT_PUBLIC_GATEWAY_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    fallback
  );
}

function getGatewayBase(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_GATEWAY_URL ||
      process.env.NEXT_PUBLIC_GATEWAY_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      "http://localhost:8080"
    );
  }
  return getBrowserBase(undefined, "http://localhost:8080");
}

function getCatalogBase(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_CATALOG_URL ||
      process.env.INTERNAL_GATEWAY_URL ||
      "http://localhost:8082"
    );
  }
  return getBrowserBase(process.env.NEXT_PUBLIC_CATALOG_URL, "http://localhost:8082");
}

function getCartBase(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_CART_URL ||
      process.env.INTERNAL_GATEWAY_URL ||
      "http://localhost:8083"
    );
  }
  return getBrowserBase(process.env.NEXT_PUBLIC_CART_URL, "http://localhost:8083");
}

function getInventoryBase(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_INVENTORY_URL ||
      process.env.INTERNAL_GATEWAY_URL ||
      "http://localhost:8085"
    );
  }
  return getBrowserBase(process.env.NEXT_PUBLIC_INVENTORY_URL, "http://localhost:8085");
}

export function getNotificationBase(): string {
  if (typeof window === "undefined") {
    return (
      process.env.INTERNAL_GATEWAY_URL ||
      process.env.NEXT_PUBLIC_NOTIFICATION_URL ||
      process.env.NEXT_PUBLIC_GATEWAY_URL ||
      "http://localhost:8080"
    );
  }
  return getBrowserBase(process.env.NEXT_PUBLIC_NOTIFICATION_URL, "http://localhost:8080");
}

export function getNotificationHubUrl(): string {
  return `${getNotificationBase().replace(/\/$/, "")}/hubs/notification`;
}

// Fallback demo user ID
export const DEMO_USER_ID = "9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

export interface AuthSession {
  accessToken: string;
  refreshToken?: string;
  userId: string;
  fullName: string;
  email: string;
  role: string;
}

const AUTH_STORAGE_KEY = "malefashion_auth_session";

function isJwtExpired(token?: string): boolean {
  if (!token) return true;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return true;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const bytes = Uint8Array.from(window.atob(padded), (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: number };
    if (typeof payload.exp !== "number") return false;
    return Date.now() >= (payload.exp - 30) * 1000;
  } catch {
    return true;
  }
}

export function getStoredAuth(): AuthSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as AuthSession;
    if (isJwtExpired(session?.accessToken)) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return session;
  } catch {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
    return null;
  }
}

export const AUTH_CHANGED_EVENT = "malefashion:auth-changed";
export const LOCAL_NOTIFICATION_EVENT = "malefashion:local-notification";
export const SIGNALR_ORDER_EVENT = "malefashion:signalr-order-event";

export function setStoredAuth(session: AuthSession | null): void {
  if (typeof window === "undefined") return;
  if (!session) {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } else {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  }
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT, { detail: session }));
}

export function getActiveUserId(): string {
  return getStoredAuth()?.userId || DEMO_USER_ID;
}

function buildAuthHeaders(
  userId: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  const session = getStoredAuth();
  const headers: Record<string, string> = {
    "X-User-Id": session?.userId || userId,
    ...extra,
  };
  if (session?.accessToken) {
    headers["Authorization"] = `Bearer ${session.accessToken}`;
  }
  if (session?.email) {
    headers["X-User-Email"] = session.email;
  }
  if (session?.role) {
    headers["X-User-Roles"] = session.role.toUpperCase();
  }
  return headers;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// ── Auth API ──────────────────────────────────────────────────────────────────

export async function loginUser(
  email: string,
  password: string
): Promise<AuthSession> {
  const res = await fetch(`${getGatewayBase()}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || data.detail || "Đăng nhập thất bại");
  }
  const session: AuthSession = {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    userId: data.userId || data.id,
    fullName: data.fullName || email,
    email: data.email || email,
    role: data.role || "Customer",
  };
  setStoredAuth(session);
  return session;
}

export async function registerUser(
  fullName: string,
  email: string,
  password: string
): Promise<AuthSession> {
  const res = await fetch(`${getGatewayBase()}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullName, email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || data.detail || "Đăng ký tài khoản thất bại");
  }
  const session: AuthSession = {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    userId: data.userId || data.id,
    fullName: data.fullName || fullName,
    email: data.email || email,
    role: data.role || "Customer",
  };
  setStoredAuth(session);
  return session;
}

// ── Catalog API ───────────────────────────────────────────────────────────────

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveProductImageUrl(
  url: string | null | undefined,
  hint = ""
): string | null {
  if (!url) return null;
  if (!url.startsWith("http://localhost:9000/malefashion-products/")) {
    return url;
  }
  const key = `${hint} ${url}`.toLowerCase();
  if (key.includes("oxford") || (key.includes("shirt") && !key.includes("polo") && !key.includes("t-shirt"))) {
    return "https://images.unsplash.com/photo-1602810318383-e386cc2a3ccf?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("polo")) {
    return "https://images.unsplash.com/photo-1586363104862-3a5e2ab60d99?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("hoodie") || key.includes("sweat")) {
    return "https://images.unsplash.com/photo-1556821840-3a63f95609a7?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("chino") || key.includes("trouser") || key.includes("pant") || key.includes("jogger")) {
    return "https://images.unsplash.com/photo-1473966968600-fa801b869a1a?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("jean")) {
    return "https://images.unsplash.com/photo-1542272604-787c3835535d?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("jacket") || key.includes("denim") || key.includes("coat") || key.includes("blazer")) {
    return "https://images.unsplash.com/photo-1576995853123-5a10305d93c0?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("short")) {
    return "https://images.unsplash.com/photo-1591195853828-11db59a44f6b?w=800&auto=format&fit=crop&q=80";
  }
  if (key.includes("sweater") || key.includes("knit") || key.includes("cardigan")) {
    return "https://images.unsplash.com/photo-1620799140408-edc6dcb6d633?w=800&auto=format&fit=crop&q=80";
  }
  return "https://images.unsplash.com/photo-1521572267360-ee0c2909d518?w=800&auto=format&fit=crop&q=80";
}

export async function fetchCategories(): Promise<Category[]> {
  try {
    const res = await fetch(`${getCatalogBase()}/api/v1/categories`, {
      cache: "no-store",
    });
    if (res.ok) {
      const list = (await res.json()) as Category[];
      if (Array.isArray(list) && list.length > 0) {
        const hasAll = list.some((cat) => cat.slug === "all");
        return hasAll
          ? list
          : [{ id: "all", name: "Tất cả", slug: "all" }, ...list];
      }
    }
  } catch {
    // fallback below
  }

  return [
    { id: "1", name: "Tất cả", slug: "all" },
    { id: "2", name: "Áo sơ mi", slug: "ao-so-mi" },
    { id: "3", name: "Áo thun nam", slug: "ao-thun" },
    { id: "4", name: "Quần âu & Chino", slug: "quan" },
    { id: "5", name: "Áo khoác", slug: "ao-khoac" },
  ];
}

export async function fetchProducts(
  categoryId?: string
): Promise<ProductSummary[]> {
  try {
    const url = new URL(`${getCatalogBase()}/api/v1/products`);
    if (categoryId && UUID_PATTERN.test(categoryId)) {
      url.searchParams.append("categoryId", categoryId);
    }
    const res = await fetch(url.toString(), { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (data.content && Array.isArray(data.content)) {
        return (data.content as ProductSummary[]).map((prod) => ({
          ...prod,
          primaryImageUrl: resolveProductImageUrl(
            prod.primaryImageUrl,
            prod.slug || prod.name
          ),
        }));
      }
    }
  } catch {
    // fallback below
  }

  // Fallback sample catalog for instant UI preview
  return [
    {
      productId: "a9a46d2d-3802-5696-a45b-640da2d18386",
      name: "Basic Premium Cotton Tee",
      slug: "basic-tee",
      categoryName: "Áo thun nam",
      minPrice: { amount: "299000.00", currency: "VND" },
      maxPrice: { amount: "329000.00", currency: "VND" },
      primaryImageUrl:
        "https://images.unsplash.com/photo-1521572267360-ee0c2909d518?w=800&auto=format&fit=crop&q=80",
      variantCount: 4,
    },
    {
      productId: "b8b37c1c-2901-4585-b34a-530ca1c07275",
      name: "Oxford Long Sleeve Shirt",
      slug: "oxford-shirt",
      categoryName: "Áo sơ mi",
      minPrice: { amount: "489000.00", currency: "VND" },
      maxPrice: { amount: "520000.00", currency: "VND" },
      primaryImageUrl:
        "https://images.unsplash.com/photo-1602810318383-e386cc2a3ccf?w=800&auto=format&fit=crop&q=80",
      variantCount: 6,
    },
    {
      productId: "c7c26b0b-1890-3474-a239-429b90b96164",
      name: "Slim Fit Stretch Chino",
      slug: "slim-fit-chino",
      categoryName: "Quần âu & Chino",
      minPrice: { amount: "550000.00", currency: "VND" },
      maxPrice: { amount: "590000.00", currency: "VND" },
      primaryImageUrl:
        "https://images.unsplash.com/photo-1473966968600-fa801b869a1a?w=800&auto=format&fit=crop&q=80",
      variantCount: 4,
    },
    {
      productId: "d6d15a9a-0789-2363-9128-318a8f085053",
      name: "Classic Denim Trucker Jacket",
      slug: "denim-jacket",
      categoryName: "Áo khoác",
      minPrice: { amount: "899000.00", currency: "VND" },
      maxPrice: { amount: "950000.00", currency: "VND" },
      primaryImageUrl:
        "https://images.unsplash.com/photo-1576995853123-5a10305d93c0?w=800&auto=format&fit=crop&q=80",
      variantCount: 3,
    },
  ];
}

export async function fetchProductById(
  id: string
): Promise<ProductDetail | null> {
  try {
    const res = await fetch(`${getCatalogBase()}/api/v1/products/${id}`, {
      cache: "no-store",
    });
    if (res.ok) {
      const detail = (await res.json()) as ProductDetail;
      return {
        ...detail,
        variants: (detail.variants || []).map((variant) => ({
          ...variant,
          imageUrl: resolveProductImageUrl(
            variant.imageUrl,
            detail.slug || detail.name
          ),
        })),
      };
    }
  } catch {
    // fallback below
  }

  return {
    productId: id,
    name: "Basic Premium Cotton Tee",
    slug: "basic-tee",
    description:
      "Áo thun nam may từ chất liệu 100% cotton chải kỹ cao cấp, thoáng mát, thấm hút mồ hôi vượt trội cùng form dáng regular trẻ trung, thanh lịch.",
    categoryName: "Áo thun nam",
    variants: [
      {
        variantId: "514a23b0-f6c0-52a2-95ca-2f5fce134d37",
        sku: "MF-TEE-BLACK-S",
        productId: id,
        productName: "Basic Premium Cotton Tee",
        price: { amount: "299000.00", currency: "VND" },
        attributes: { size: "S", color: "BLACK" },
        imageUrl:
          "https://images.unsplash.com/photo-1521572267360-ee0c2909d518?w=800&auto=format&fit=crop&q=80",
        active: true,
      },
      {
        variantId: "52e1d8ae-7c8f-5ec8-9ce7-a4c81caed6f5",
        sku: "MF-TEE-BLACK-M",
        productId: id,
        productName: "Basic Premium Cotton Tee",
        price: { amount: "299000.00", currency: "VND" },
        attributes: { size: "M", color: "BLACK" },
        imageUrl:
          "https://images.unsplash.com/photo-1521572267360-ee0c2909d518?w=800&auto=format&fit=crop&q=80",
        active: true,
      },
      {
        variantId: "ed5b314f-a04b-551c-a903-05a9ce3ad087",
        sku: "MF-TEE-WHITE-M",
        productId: id,
        productName: "Basic Premium Cotton Tee",
        price: { amount: "299000.00", currency: "VND" },
        attributes: { size: "M", color: "WHITE" },
        imageUrl:
          "https://images.unsplash.com/photo-1581655353564-df123a1eb820?w=800&auto=format&fit=crop&q=80",
        active: true,
      },
    ],
  };
}

// ── Cart & Coupon API ─────────────────────────────────────────────────────────

export async function fetchCart(
  userId: string = DEMO_USER_ID
): Promise<CartResponse> {
  try {
    const res = await fetch(`${getCartBase()}/api/v1/cart`, {
      headers: buildAuthHeaders(userId),
      cache: "no-store",
    });
    if (res.ok) return await res.json();
  } catch {
    // fallback empty cart
  }

  return {
    cartId: "demo-cart-id",
    userId,
    currency: "VND",
    items: [],
    subtotal: { amount: "0.00", currency: "VND" },
    discountAmount: { amount: "0.00", currency: "VND" },
    totalAmount: { amount: "0.00", currency: "VND" },
    updatedAt: new Date().toISOString(),
  };
}

export async function addItemToCart(
  userId: string = DEMO_USER_ID,
  payload: {
    variantId: string;
    sku: string;
    productName: string;
    size: string;
    color: string;
    imageUrl?: string;
    unitPrice: number;
    quantity: number;
  }
): Promise<CartResponse> {
  const res = await fetch(`${getCartBase()}/api/v1/cart/items`, {
    method: "POST",
    headers: buildAuthHeaders(userId, { "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Không thể thêm sản phẩm vào giỏ hàng");
  }
  return await res.json();
}

export async function updateCartItemQuantity(
  userId: string = DEMO_USER_ID,
  variantId: string,
  quantity: number
): Promise<CartResponse> {
  const res = await fetch(`${getCartBase()}/api/v1/cart/items/${variantId}`, {
    method: "PUT",
    headers: buildAuthHeaders(userId, { "Content-Type": "application/json" }),
    body: JSON.stringify({ quantity }),
  });
  if (!res.ok) throw new Error("Không thể cập nhật số lượng");
  return await res.json();
}

export async function removeCartItem(
  userId: string = DEMO_USER_ID,
  variantId: string
): Promise<CartResponse> {
  const res = await fetch(`${getCartBase()}/api/v1/cart/items/${variantId}`, {
    method: "DELETE",
    headers: buildAuthHeaders(userId),
  });
  if (!res.ok) throw new Error("Không thể xóa sản phẩm khỏi giỏ hàng");
  return await res.json();
}

export async function applyCartCoupon(
  userId: string = DEMO_USER_ID,
  code: string
): Promise<CartResponse> {
  const res = await fetch(`${getCartBase()}/api/v1/cart/coupons`, {
    method: "POST",
    headers: buildAuthHeaders(userId, { "Content-Type": "application/json" }),
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Mã giảm giá không hợp lệ hoặc đã hết hạn");
  }
  return await res.json();
}

export async function removeCartCoupon(
  userId: string = DEMO_USER_ID
): Promise<CartResponse> {
  const res = await fetch(`${getCartBase()}/api/v1/cart/coupons`, {
    method: "DELETE",
    headers: buildAuthHeaders(userId),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Không thể gỡ mã giảm giá");
  }
  return await res.json();
}

export async function fetchAvailableCoupons(): Promise<CouponItem[]> {
  try {
    const res = await fetch(`${getCartBase()}/api/v1/cart/coupons`, {
      cache: "no-store",
    });
    if (res.ok) return await res.json();
  } catch {
    // fallback seeded demo coupons
  }
  return [
    {
      id: "11111111-1111-1111-1111-111111111111",
      code: "SUMMER10",
      description: "Giảm 10% tối đa 50k (đơn từ 200k)",
      discountType: "PERCENTAGE",
      discountValue: 10,
      minOrderAmount: 200000,
      maxDiscountAmount: 50000,
    },
    {
      id: "22222222-2222-2222-2222-222222222222",
      code: "WELCOME20",
      description: "Giảm 20% tối đa 100k (đơn từ 300k)",
      discountType: "PERCENTAGE",
      discountValue: 20,
      minOrderAmount: 300000,
      maxDiscountAmount: 100000,
    },
    {
      id: "33333333-3333-3333-3333-333333333333",
      code: "FREESHIP",
      description: "Giảm 30k phí vận chuyển (đơn từ 150k)",
      discountType: "FIXED_AMOUNT",
      discountValue: 30000,
      minOrderAmount: 150000,
    },
  ];
}

// ── Checkout & Orders API (order-api.yaml) ────────────────────────────────────

export interface ShippingAddress {
  recipientName: string;
  phone: string;
  addressLine: string;
  ward: string;
  district: string;
  city: string;
}

export type PaymentMethod = "MOCK_CARD";
export type MockPaymentScenario = "SUCCESS" | "FAILURE" | "TIMEOUT";

export interface CheckoutRequest {
  cartId: string;
  couponCode?: string | null;
  shippingAddress: ShippingAddress;
  paymentMethod: PaymentMethod;
  mockPaymentScenario?: MockPaymentScenario;
}

export interface OrderItemResponse {
  variantId: string;
  sku: string;
  productName: string;
  size?: string;
  color?: string;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
}

export interface OrderResponse {
  orderId: string;
  orderNumber: string;
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "FAILED" | string;
  cancelReason?: string | null;
  userId: string;
  currency?: string;
  items: OrderItemResponse[];
  subtotal: Money;
  discountAmount: Money;
  shippingFee: Money;
  totalAmount: Money;
  shippingAddress?: ShippingAddress;
  createdAt: string;
  updatedAt?: string;
}

export interface CartValidateResponse {
  valid: boolean;
  reason?: string;
  cart?: CartResponse;
}

export async function validateCart(
  userId: string = DEMO_USER_ID
): Promise<CartValidateResponse> {
  const res = await fetch(`${getCartBase()}/api/v1/cart/validate`, {
    method: "POST",
    headers: buildAuthHeaders(userId),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Không thể xác thực giỏ hàng");
  }
  return await res.json();
}

export async function checkoutOrder(
  userId: string = DEMO_USER_ID,
  payload: CheckoutRequest,
  idempotencyKey: string = generateIdempotencyKey()
): Promise<OrderResponse> {
  const bodyPayload: CheckoutRequest = {
    cartId: payload.cartId,
    ...(payload.couponCode ? { couponCode: payload.couponCode } : {}),
    shippingAddress: payload.shippingAddress,
    paymentMethod: payload.paymentMethod,
    ...(payload.mockPaymentScenario
      ? { mockPaymentScenario: payload.mockPaymentScenario }
      : {}),
  };

  const res = await fetch(`${getGatewayBase()}/api/v1/orders/checkout`, {
    method: "POST",
    headers: buildAuthHeaders(userId, {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    }),
    body: JSON.stringify(bodyPayload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.detail || err.message || `Đặt hàng thất bại (${res.status})`
    );
  }
  return await res.json();
}

export async function fetchOrderById(
  orderId: string,
  userId: string = DEMO_USER_ID
): Promise<OrderResponse> {
  const res = await fetch(`${getGatewayBase()}/api/v1/orders/${orderId}`, {
    headers: buildAuthHeaders(userId),
    cache: "no-store",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.detail || err.message || `Không lấy được trạng thái đơn (${res.status})`
    );
  }
  return await res.json();
}

// ── Inventory Public Read API (inventory-api.yaml) ────────────────────────────

export interface StockSummary {
  variantId: string;
  sku: string;
  availableQuantity: number;
  inStock: boolean;
  updatedAt?: string;
}

export interface StockBatchResponse {
  items: StockSummary[];
  missingIds: string[];
}

export async function fetchVariantStock(
  variantId: string
): Promise<StockSummary | null> {
  try {
    const res = await fetch(
      `${getInventoryBase()}/api/v1/inventory/variants/${variantId}`,
      { cache: "no-store" }
    );
    if (res.ok) return await res.json();
  } catch {
    // inventory-service unavailable in standalone frontend mode
  }
  return null;
}

export async function fetchVariantsStockBatch(
  variantIds: string[]
): Promise<Record<string, StockSummary>> {
  const uniqueIds = Array.from(new Set(variantIds.filter(Boolean))).slice(0, 50);
  if (uniqueIds.length === 0) return {};

  try {
    const url = new URL(`${getInventoryBase()}/api/v1/inventory/variants`);
    url.searchParams.set("ids", uniqueIds.join(","));
    const res = await fetch(url.toString(), { cache: "no-store" });
    if (res.ok) {
      const data: StockBatchResponse = await res.json();
      const map: Record<string, StockSummary> = {};
      for (const item of data.items || []) {
        map[item.variantId] = item;
      }
      return map;
    }
  } catch {
    // inventory-service unavailable in standalone preview; return empty map
  }
  return {};
}

// ── Realtime Notifications API (notification-service) ─────────────────────────

export interface NotificationItem {
  id: string;
  orderId: string;
  type: "order-confirmed" | "order-cancelled" | "order-created" | string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export function normalizeNotificationPayload(
  raw: Record<string, unknown>
): NotificationItem {
  return {
    id: String(raw.id ?? raw.Id ?? generateIdempotencyKey()),
    orderId: String(raw.orderId ?? raw.OrderId ?? ""),
    type: String(raw.type ?? raw.Type ?? "order-updated"),
    title: String(raw.title ?? raw.Title ?? "Thông báo đơn hàng"),
    message: String(raw.message ?? raw.Message ?? ""),
    isRead: Boolean(raw.isRead ?? raw.IsRead ?? false),
    createdAt: String(
      raw.createdAt ?? raw.CreatedAt ?? new Date().toISOString()
    ),
  };
}

export async function fetchMyNotifications(): Promise<NotificationItem[]> {
  const session = getStoredAuth();
  if (!session?.accessToken) return [];

  try {
    const res = await fetch(`${getNotificationBase()}/api/notifications`, {
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
      },
      cache: "no-store",
    });
    if (res.ok) {
      const list = await res.json();
      if (Array.isArray(list)) {
        return list.map((item) =>
          normalizeNotificationPayload(item as Record<string, unknown>)
        );
      }
    }
  } catch {
    // ignore if notification-service is offline
  }
  return [];
}

export async function markNotificationAsRead(id: string): Promise<void> {
  const session = getStoredAuth();
  if (!session?.accessToken) return;

  try {
    await fetch(`${getNotificationBase()}/api/notifications/${id}/read`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
      },
    });
  } catch {
    // ignore transient error
  }
}

export function emitLocalOrderNotification(
  partial: Omit<NotificationItem, "id" | "isRead" | "createdAt">
): void {
  if (typeof window === "undefined") return;
  const item: NotificationItem = {
    id: generateIdempotencyKey(),
    isRead: false,
    createdAt: new Date().toISOString(),
    ...partial,
  };
  window.dispatchEvent(
    new CustomEvent<NotificationItem>(LOCAL_NOTIFICATION_EVENT, { detail: item })
  );
}
