"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import {
  DEMO_USER_ID,
  SIGNALR_ORDER_EVENT,
  fetchCart,
  fetchAvailableCoupons,
  fetchVariantsStockBatch,
  applyCartCoupon,
  removeCartCoupon,
  validateCart,
  checkoutOrder,
  fetchOrderById,
  emitLocalOrderNotification,
  generateIdempotencyKey,
  getActiveUserId,
  getStoredAuth,
  loginUser,
  setStoredAuth,
  AuthSession,
  CartResponse,
  CouponItem,
  NotificationItem,
  OrderResponse,
  MockPaymentScenario,
  ShippingAddress,
  StockSummary,
} from "@/lib/api-client";
import { CheckoutPageSkeleton } from "@/components/skeletons";
import { formatVND } from "@/lib/utils";

const SHIPPING_FEE = 30000;
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 60000;

type UiPaymentChoice = "COD" | "MOCK_CARD";
type FormErrors = Partial<Record<keyof ShippingAddress, string>>;

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\s+/g, "");
  if (digits.startsWith("+84")) {
    return "0" + digits.slice(3);
  }
  return digits;
}

function validateAddress(addr: ShippingAddress): FormErrors {
  const errs: FormErrors = {};
  if (!addr.recipientName.trim()) errs.recipientName = "Vui lòng nhập họ tên";
  const normalizedPhone = normalizePhone(addr.phone.trim());
  if (!normalizedPhone) {
    errs.phone = "Vui lòng nhập số điện thoại";
  } else if (!/^[0-9]{9,11}$/.test(normalizedPhone)) {
    errs.phone = "Số điện thoại phải gồm 9–11 chữ số (vd: 0901234567)";
  }
  if (!addr.addressLine.trim())
    errs.addressLine = "Vui lòng nhập địa chỉ cụ thể";
  if (!addr.ward.trim()) errs.ward = "Vui lòng nhập phường/xã";
  if (!addr.district.trim()) errs.district = "Vui lòng nhập quận/huyện";
  if (!addr.city.trim()) errs.city = "Vui lòng nhập tỉnh/thành phố";
  return errs;
}

export default function CheckoutPage() {
  // ── Session & Auth state ───────────────────────────────────────────────────
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [showLoginBox, setShowLoginBox] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  // ── Cart & Coupon state ────────────────────────────────────────────────────
  const [cart, setCart] = useState<CartResponse | null>(null);
  const [stockMap, setStockMap] = useState<Record<string, StockSummary>>({});
  const [availableCoupons, setAvailableCoupons] = useState<CouponItem[]>([]);
  const [couponInput, setCouponInput] = useState("");
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponSuccess, setCouponSuccess] = useState<string | null>(null);
  const [cartLoading, setCartLoading] = useState(true);
  const [cartError, setCartError] = useState<string | null>(null);

  // ── Shipping form state ────────────────────────────────────────────────────
  const [address, setAddress] = useState<ShippingAddress>({
    recipientName: "",
    phone: "",
    addressLine: "",
    ward: "",
    district: "",
    city: "",
  });
  const [formErrors, setFormErrors] = useState<FormErrors>({});

  // ── Payment state ──────────────────────────────────────────────────────────
  const [uiPaymentChoice, setUiPaymentChoice] =
    useState<UiPaymentChoice>("COD");
  const [mockScenario, setMockScenario] =
    useState<MockPaymentScenario>("SUCCESS");

  // ── Submit & Polling state ─────────────────────────────────────────────────
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [orderResult, setOrderResult] = useState<OrderResponse | null>(null);
  const [pollingTimedOut, setPollingTimedOut] = useState(false);
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey());

  const activeUserId = authSession?.userId || DEMO_USER_ID;

  // ── Initial load: session, cart, available coupons ─────────────────────────
  useEffect(() => {
    const stored = getStoredAuth();
    setAuthSession(stored);
    const uid = stored?.userId || getActiveUserId();

    setCartLoading(true);
    Promise.all([fetchCart(uid), fetchAvailableCoupons()])
      .then(async ([loadedCart, coupons]) => {
        setAvailableCoupons(coupons);
        if (!loadedCart.items || loadedCart.items.length === 0) {
          setCartError("Giỏ hàng đang trống. Vui lòng thêm sản phẩm trước.");
        } else {
          setCart(loadedCart);
          if (loadedCart.coupon?.code) {
            setCouponInput(loadedCart.coupon.code);
          }
          const stocks = await fetchVariantsStockBatch(
            loadedCart.items.map((i) => i.variantId)
          );
          setStockMap(stocks);
        }
      })
      .catch(() =>
        setCartError("Không tải được giỏ hàng. Vui lòng thử lại.")
      )
      .finally(() => setCartLoading(false));
  }, []);

  // ── Instant SignalR Saga Listener (0ms update when SignalR pushes event) ───
  useEffect(() => {
    if (!orderResult) return;

    const handleSignalROrderEvent = (e: Event) => {
      const detail = (e as CustomEvent<NotificationItem>).detail;
      if (!detail) return;
      const matchesOrder =
        detail.orderId === orderResult.orderId ||
        detail.orderId === orderResult.orderNumber;
      if (!matchesOrder) return;

      const lower = detail.type.toLowerCase();
      if (lower.includes("confirmed")) {
        setOrderResult((prev) =>
          prev ? { ...prev, status: "CONFIRMED" } : prev
        );
      } else if (lower.includes("cancelled")) {
        setOrderResult((prev) =>
          prev ? { ...prev, status: "CANCELLED" } : prev
        );
      }
    };

    window.addEventListener(SIGNALR_ORDER_EVENT, handleSignalROrderEvent);
    return () =>
      window.removeEventListener(SIGNALR_ORDER_EVENT, handleSignalROrderEvent);
  }, [orderResult?.orderId, orderResult?.orderNumber]);

  // ── Async Saga Polling (order-api.yaml: poll mỗi 2s, timeout 60s) ──────────
  useEffect(() => {
    if (!orderResult || orderResult.status !== "PENDING") return;

    let cancelled = false;
    const startedAt = Date.now();

    const interval = setInterval(async () => {
      if (Date.now() - startedAt >= POLL_TIMEOUT_MS) {
        if (!cancelled) {
          setPollingTimedOut(true);
        }
        clearInterval(interval);
        return;
      }

      try {
        const latest = await fetchOrderById(orderResult.orderId, activeUserId);
        if (!cancelled) {
          setOrderResult(latest);
          if (latest.status !== "PENDING") {
            clearInterval(interval);
            // Fallback popup nếu SignalR chưa kết nối (dedupe tự động theo orderId + type)
            if (latest.status === "CONFIRMED") {
              emitLocalOrderNotification({
                orderId: latest.orderId,
                type: "order-confirmed",
                title: "Đơn hàng đã được xác nhận",
                message: `Đơn hàng #${latest.orderNumber} đã được xác nhận và đang chuẩn bị giao.`,
              });
            } else if (
              latest.status === "CANCELLED" ||
              latest.status === "FAILED"
            ) {
              emitLocalOrderNotification({
                orderId: latest.orderId,
                type: "order-cancelled",
                title: "Đơn hàng đã bị hủy",
                message: latest.cancelReason
                  ? `Đơn hàng #${latest.orderNumber} đã bị hủy (${latest.cancelReason}).`
                  : `Đơn hàng #${latest.orderNumber} đã bị hủy.`,
              });
            }
          }
        }
      } catch {
        // Bỏ qua lỗi mạng tạm thời trong lúc poll
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [orderResult?.orderId, orderResult?.status, activeUserId]);

  // ── Field helpers ──────────────────────────────────────────────────────────
  function handleField(field: keyof ShippingAddress, value: string) {
    setAddress((prev) => ({ ...prev, [field]: value }));
    idempotencyKeyRef.current = generateIdempotencyKey();
    if (formErrors[field]) {
      setFormErrors((prev) => ({ ...prev, [field]: undefined }));
    }
  }

  function handleFillSampleAddress() {
    setAddress({
      recipientName: authSession?.fullName || "Nguyễn Văn An",
      phone: "0901234567",
      addressLine: "Số 1 Đại Cồ Việt",
      ward: "Lê Đại Hành",
      district: "Hai Bà Trưng",
      city: "Hà Nội",
    });
    setFormErrors({});
    idempotencyKeyRef.current = generateIdempotencyKey();
  }

  // ── Login helper ───────────────────────────────────────────────────────────
  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    try {
      const session = await loginUser(loginEmail, loginPassword);
      setAuthSession(session);
      setShowLoginBox(false);
      setLoginPassword("");
      const updatedCart = await fetchCart(session.userId);
      if (updatedCart.items && updatedCart.items.length > 0) {
        setCart(updatedCart);
        setCartError(null);
      }
    } catch (err: unknown) {
      setLoginError(
        err instanceof Error ? err.message : "Đăng nhập không thành công"
      );
    } finally {
      setLoggingIn(false);
    }
  }

  function handleLogout() {
    setStoredAuth(null);
    setAuthSession(null);
  }

  // ── Coupon handlers ────────────────────────────────────────────────────────
  async function handleApplyCoupon(codeOverride?: string) {
    const codeToApply = (codeOverride ?? couponInput).trim().toUpperCase();
    if (!codeToApply) return;

    setCouponError(null);
    setCouponSuccess(null);
    setCouponLoading(true);
    try {
      const updated = await applyCartCoupon(activeUserId, codeToApply);
      setCart(updated);
      setCouponInput(codeToApply);
      setCouponSuccess(
        `Đã áp dụng mã ${codeToApply} (-${formatVND(
          parseFloat(updated.discountAmount.amount)
        )})`
      );
      idempotencyKeyRef.current = generateIdempotencyKey();
    } catch (err: unknown) {
      setCouponError(
        err instanceof Error ? err.message : "Mã giảm giá không hợp lệ"
      );
    } finally {
      setCouponLoading(false);
    }
  }

  async function handleRemoveCoupon() {
    setCouponError(null);
    setCouponSuccess(null);
    setCouponLoading(true);
    try {
      const updated = await removeCartCoupon(activeUserId);
      setCart(updated);
      setCouponInput("");
      idempotencyKeyRef.current = generateIdempotencyKey();
    } catch (err: unknown) {
      setCouponError(
        err instanceof Error ? err.message : "Không thể gỡ mã giảm giá"
      );
    } finally {
      setCouponLoading(false);
    }
  }

  // ── Totals ─────────────────────────────────────────────────────────────────
  const subtotalNum = cart ? parseFloat(cart.subtotal.amount) : 0;
  const discountNum = cart ? parseFloat(cart.discountAmount.amount) : 0;
  const totalNum = Math.max(0, subtotalNum - discountNum) + SHIPPING_FEE;

  // ── Submit Checkout ────────────────────────────────────────────────────────
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);

    const errs = validateAddress(address);
    if (Object.keys(errs).length > 0) {
      setFormErrors(errs);
      return;
    }

    const sanitizedAddress: ShippingAddress = {
      recipientName: address.recipientName.trim(),
      phone: normalizePhone(address.phone.trim()),
      addressLine: address.addressLine.trim(),
      ward: address.ward.trim(),
      district: address.district.trim(),
      city: address.city.trim(),
    };

    setSubmitting(true);
    try {
      const validation = await validateCart(activeUserId);
      if (!validation.valid) {
        setSubmitError(
          `Giỏ hàng không hợp lệ: ${validation.reason || "Vui lòng kiểm tra lại."}`
        );
        return;
      }

      const activeCart = validation.cart || cart!;
      const selectedScenario: MockPaymentScenario =
        uiPaymentChoice === "COD" ? "SUCCESS" : mockScenario;

      const order = await checkoutOrder(
        activeUserId,
        {
          cartId: activeCart.cartId,
          couponCode: activeCart.coupon?.code ?? null,
          shippingAddress: sanitizedAddress,
          paymentMethod: "MOCK_CARD",
          mockPaymentScenario: selectedScenario,
        },
        idempotencyKeyRef.current
      );

      setOrderResult(order);
    } catch (err: unknown) {
      setSubmitError(
        err instanceof Error ? err.message : "Đặt hàng thất bại. Thử lại sau."
      );
    } finally {
      setSubmitting(false);
    }
  }

  // ── Order Result / Saga Polling Screen ─────────────────────────────────────
  if (orderResult) {
    const isConfirmed = orderResult.status === "CONFIRMED";
    const isCancelled =
      orderResult.status === "CANCELLED" || orderResult.status === "FAILED";

    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4 py-12">
        <div className="max-w-lg w-full bg-white rounded-2xl shadow-lg p-8 text-center space-y-6">
          <div className="text-6xl">
            {isConfirmed ? "✅" : isCancelled ? "❌" : "⏳"}
          </div>

          <div className="space-y-2">
            <h1 className="text-2xl font-bold text-gray-900">
              {isConfirmed
                ? "Đơn hàng đã được xác nhận!"
                : isCancelled
                ? "Đơn hàng đã bị hủy"
                : "Đặt hàng thành công – Đang xử lý Saga"}
            </h1>
            <p className="text-sm text-gray-500">
              {isConfirmed
                ? "Kho hàng đã giữ thành công và đơn hàng của bạn đang được chuẩn bị."
                : isCancelled
                ? `Lý do: ${orderResult.cancelReason || "Không đủ tồn kho hoặc thanh toán thất bại"}. Giỏ hàng của bạn vẫn được giữ nguyên.`
                : pollingTimedOut
                ? "Hệ thống vẫn đang xử lý đơn hàng. Vui lòng kiểm tra lại sau."
                : "Hệ thống đang kiểm tra tồn kho và xác nhận đơn hàng tự động…"}
            </p>
          </div>

          <div className="bg-gray-50 border border-gray-200 rounded-xl p-5 space-y-3 text-left">
            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-500">Mã đơn hàng</span>
              <span className="text-lg font-mono font-bold text-gray-900">
                #{orderResult.orderNumber}
              </span>
            </div>

            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-500">Trạng thái</span>
              <span
                className={`text-xs font-bold px-2.5 py-1 rounded-full ${
                  isConfirmed
                    ? "bg-green-100 text-green-700"
                    : isCancelled
                    ? "bg-red-100 text-red-700"
                    : "bg-amber-100 text-amber-700"
                }`}
              >
                {orderResult.status}
              </span>
            </div>

            {orderResult.cancelReason && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-500">Chi tiết hủy</span>
                <span className="text-xs font-semibold text-red-600">
                  {orderResult.cancelReason}
                </span>
              </div>
            )}

            <div className="border-t border-gray-200 pt-3 flex justify-between items-center">
              <span className="text-sm text-gray-500">Phương thức</span>
              <span className="text-sm font-medium text-gray-800">
                {uiPaymentChoice === "COD"
                  ? "Thanh toán khi nhận hàng (COD)"
                  : `MOCK_CARD (${mockScenario})`}
              </span>
            </div>

            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-500">Tổng thanh toán</span>
              <span className="text-lg font-bold text-gray-900">
                {formatVND(parseFloat(orderResult.totalAmount.amount))}
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            {isCancelled && (
              <Link
                href="/cart"
                className="flex-1 bg-rose-600 text-white py-3 px-6 rounded-xl font-semibold hover:bg-rose-700 transition-colors text-sm"
              >
                Quay lại giỏ hàng
              </Link>
            )}
            <Link
              href="/"
              className="flex-1 bg-gray-900 text-white py-3 px-6 rounded-xl font-semibold hover:bg-gray-700 transition-colors text-sm"
            >
              Tiếp tục mua sắm
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // ── Loading / Empty Cart ───────────────────────────────────────────────────
  if (cartLoading) {
    return <CheckoutPageSkeleton />;
  }

  const outOfStockItems = (cart?.items || []).filter((item) => {
    const s = stockMap[item.variantId];
    return s && (!s.inStock || s.availableQuantity < item.quantity);
  });

  if (cartError) {
    return (
      <div className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center space-y-4 max-w-sm">
          <p className="text-red-600">{cartError}</p>
          <Link
            href="/cart"
            className="inline-block bg-gray-900 text-white py-2 px-6 rounded-xl hover:bg-gray-700 transition-colors"
          >
            Quay lại giỏ hàng
          </Link>
        </div>
      </div>
    );
  }

  // ── Main Checkout Form ─────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="mb-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <Link
              href="/cart"
              className="text-sm text-gray-500 hover:text-gray-900 inline-flex items-center gap-1"
            >
              ← Quay lại giỏ hàng
            </Link>
            <h1 className="text-3xl font-bold text-gray-900 mt-3">
              Thanh toán đơn hàng
            </h1>
          </div>

          {/* User session banner */}
          <div className="bg-white border border-gray-200 rounded-xl px-4 py-2.5 text-xs flex items-center gap-3">
            {authSession ? (
              <>
                <span className="text-gray-600">
                  Đăng nhập: <strong className="text-gray-900">{authSession.email}</strong>
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="text-rose-600 font-semibold hover:underline"
                >
                  Đăng xuất
                </button>
              </>
            ) : (
              <>
                <span className="text-gray-500">
                  Chế độ Demo User ({DEMO_USER_ID.slice(0, 8)}…)
                </span>
                <button
                  type="button"
                  onClick={() => setShowLoginBox((s) => !s)}
                  className="text-gray-900 font-semibold underline"
                >
                  {showLoginBox ? "Đóng" : "Đăng nhập JWT"}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Optional JWT Login Box */}
        {showLoginBox && !authSession && (
          <form
            onSubmit={handleLoginSubmit}
            className="mb-6 bg-white border border-gray-200 rounded-2xl p-5 flex flex-wrap items-end gap-3"
          >
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Email
              </label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="customer@malefashion.vn"
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"
              />
            </div>
            <div className="flex-1 min-w-[180px]">
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Mật khẩu
              </label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={loggingIn}
              className="px-5 py-2 bg-gray-900 text-white text-sm font-semibold rounded-lg hover:bg-gray-700 disabled:opacity-60"
            >
              {loggingIn ? "Đang đăng nhập…" : "Đăng nhập"}
            </button>
            {loginError && (
              <p className="w-full text-xs text-red-600">{loginError}</p>
            )}
          </form>
        )}

        <form onSubmit={handleSubmit} noValidate>
          {outOfStockItems.length > 0 && (
            <div className="mb-6 bg-red-50 border border-red-200 rounded-2xl p-4 text-sm text-red-700 flex items-center justify-between gap-4">
              <div>
                <p className="font-bold">
                  Cảnh báo hết hàng ({outOfStockItems.length} sản phẩm trong giỏ)
                </p>
                <p className="text-xs mt-0.5">
                  Một số biến thể không còn đủ tồn kho:{" "}
                  {outOfStockItems
                    .map((i) => `${i.productName} (${i.size}/${i.color})`)
                    .join(", ")}
                  . Vui lòng quay lại giỏ hàng để điều chỉnh.
                </p>
              </div>
              <Link
                href="/cart"
                className="shrink-0 px-4 py-2 bg-red-600 text-white text-xs font-semibold rounded-xl hover:bg-red-700"
              >
                Sửa giỏ hàng
              </Link>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {/* ── LEFT: Shipping + Payment ───────────────────────────────── */}
            <div className="lg:col-span-2 space-y-6">
              {/* Shipping Address */}
              <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
                <div className="flex items-center justify-between mb-5">
                  <h2 className="text-lg font-semibold text-gray-900">
                    Địa chỉ giao hàng
                  </h2>
                  <button
                    type="button"
                    onClick={handleFillSampleAddress}
                    className="text-xs font-semibold text-gray-600 hover:text-gray-900 underline"
                  >
                    Điền nhanh địa chỉ mẫu
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field
                    label="Họ và tên người nhận *"
                    value={address.recipientName}
                    onChange={(v) => handleField("recipientName", v)}
                    error={formErrors.recipientName}
                    placeholder="Nguyễn Văn An"
                    className="sm:col-span-2"
                  />
                  <Field
                    label="Số điện thoại *"
                    value={address.phone}
                    onChange={(v) => handleField("phone", v)}
                    error={formErrors.phone}
                    placeholder="0901234567"
                    type="tel"
                  />
                  <Field
                    label="Tỉnh / Thành phố *"
                    value={address.city}
                    onChange={(v) => handleField("city", v)}
                    error={formErrors.city}
                    placeholder="Hà Nội"
                  />
                  <Field
                    label="Quận / Huyện *"
                    value={address.district}
                    onChange={(v) => handleField("district", v)}
                    error={formErrors.district}
                    placeholder="Hai Bà Trưng"
                  />
                  <Field
                    label="Phường / Xã *"
                    value={address.ward}
                    onChange={(v) => handleField("ward", v)}
                    error={formErrors.ward}
                    placeholder="Lê Đại Hành"
                  />
                  <Field
                    label="Địa chỉ cụ thể *"
                    value={address.addressLine}
                    onChange={(v) => handleField("addressLine", v)}
                    error={formErrors.addressLine}
                    placeholder="Số 1 Đại Cồ Việt"
                    className="sm:col-span-2"
                  />
                </div>
              </div>

              {/* Payment Method */}
              <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
                <h2 className="text-lg font-semibold text-gray-900 mb-5">
                  Phương thức thanh toán
                </h2>
                <div className="space-y-3">
                  <PaymentOption
                    id="cod"
                    label="Thanh toán khi nhận hàng (COD)"
                    description="Kiểm tra hàng và thanh toán tiền mặt khi nhận hàng."
                    icon="💵"
                    checked={uiPaymentChoice === "COD"}
                    onChange={() => setUiPaymentChoice("COD")}
                  />
                  <PaymentOption
                    id="mock-card"
                    label="Thẻ ngân hàng / Ví điện tử (Mock Payment Saga)"
                    description="Mô phỏng kịch bản thanh toán thành công, từ chối hoặc timeout."
                    icon="💳"
                    checked={uiPaymentChoice === "MOCK_CARD"}
                    onChange={() => setUiPaymentChoice("MOCK_CARD")}
                  />
                </div>

                {uiPaymentChoice === "MOCK_CARD" && (
                  <div className="mt-4 p-4 bg-blue-50 rounded-xl border border-blue-100 space-y-3">
                    <p className="text-xs font-medium text-blue-700 uppercase tracking-wide">
                      Kịch bản kiểm thử thanh toán (order-api.yaml)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ["SUCCESS", "✅ Thành công (SUCCESS)"],
                          ["FAILURE", "❌ Từ chối (FAILURE)"],
                          ["TIMEOUT", "⏱ Timeout (TIMEOUT)"],
                        ] as [MockPaymentScenario, string][]
                      ).map(([val, lbl]) => (
                        <label
                          key={val}
                          className={`flex items-center gap-1.5 cursor-pointer px-3 py-1.5 rounded-lg text-sm border transition-colors ${
                            mockScenario === val
                              ? "bg-blue-600 text-white border-blue-600"
                              : "bg-white text-gray-700 border-gray-200 hover:border-blue-400"
                          }`}
                        >
                          <input
                            type="radio"
                            className="sr-only"
                            checked={mockScenario === val}
                            onChange={() => setMockScenario(val)}
                          />
                          {lbl}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* ── RIGHT: Order Summary + Coupon ──────────────────────────── */}
            <div className="lg:col-span-1">
              <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 sticky top-6 space-y-5">
                <h2 className="text-lg font-semibold text-gray-900">
                  Đơn hàng ({cart?.items.reduce((s, i) => s + i.quantity, 0) || 0} sản phẩm)
                </h2>

                {/* Items */}
                <ul className="divide-y divide-gray-100 max-h-64 overflow-y-auto">
                  {cart?.items.map((item) => (
                    <li key={item.variantId} className="flex gap-3 py-3">
                      {item.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.imageUrl}
                          alt={item.productName}
                          className="w-14 h-14 rounded-lg object-cover flex-shrink-0 bg-gray-100"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-lg bg-gray-100 flex items-center justify-center text-xl flex-shrink-0">
                          👕
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">
                          {item.productName}
                        </p>
                        <p className="text-xs text-gray-400">
                          {item.size} · {item.color} · x{item.quantity}
                        </p>
                        <p className="text-sm font-semibold text-gray-900 mt-0.5">
                          {formatVND(parseFloat(item.lineTotal.amount))}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>

                {/* Coupon Section inside Checkout */}
                <div className="border-t border-gray-100 pt-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wide text-gray-700">
                      Mã giảm giá (Coupon)
                    </span>
                    {cart?.coupon?.code && (
                      <button
                        type="button"
                        disabled={couponLoading}
                        onClick={handleRemoveCoupon}
                        className="text-xs text-red-600 hover:underline font-medium"
                      >
                        Gỡ mã {cart.coupon.code}
                      </button>
                    )}
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={couponInput}
                      onChange={(e) =>
                        setCouponInput(e.target.value.toUpperCase())
                      }
                      placeholder="Nhập mã (vd: SUMMER10)"
                      className="flex-1 px-3 py-2 border border-gray-200 rounded-xl text-xs uppercase font-medium outline-none focus:border-gray-400"
                    />
                    <button
                      type="button"
                      disabled={couponLoading || !couponInput.trim()}
                      onClick={() => handleApplyCoupon()}
                      className="px-4 py-2 bg-gray-900 text-white text-xs font-semibold rounded-xl hover:bg-gray-700 disabled:opacity-50 transition-colors"
                    >
                      {couponLoading ? "…" : "Áp dụng"}
                    </button>
                  </div>

                  {/* Quick-select available coupons */}
                  {availableCoupons.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {availableCoupons.map((c) => {
                        const isApplied = cart?.coupon?.code === c.code;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            disabled={couponLoading}
                            title={c.description}
                            onClick={() => handleApplyCoupon(c.code)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                              isApplied
                                ? "bg-green-50 border-green-400 text-green-700"
                                : "bg-gray-50 border-gray-200 text-gray-700 hover:border-gray-400"
                            }`}
                          >
                            {c.code}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {couponError && (
                    <p className="text-xs text-red-600">{couponError}</p>
                  )}
                  {couponSuccess && (
                    <p className="text-xs text-green-600">{couponSuccess}</p>
                  )}
                </div>

                {/* Totals */}
                <div className="space-y-2 border-t border-gray-100 pt-4">
                  <SummaryRow
                    label="Tạm tính"
                    value={formatVND(subtotalNum)}
                  />
                  {discountNum > 0 && (
                    <SummaryRow
                      label={`Giảm giá (${cart?.coupon?.code})`}
                      value={`− ${formatVND(discountNum)}`}
                      valueClass="text-green-600"
                    />
                  )}
                  <SummaryRow
                    label="Phí vận chuyển"
                    value={formatVND(SHIPPING_FEE)}
                  />
                  <div className="border-t border-gray-200 pt-2 flex justify-between items-center">
                    <span className="font-bold text-gray-900">Tổng cộng</span>
                    <span className="font-bold text-xl text-gray-900">
                      {formatVND(totalNum)}
                    </span>
                  </div>
                </div>

                {/* Submit Error */}
                {submitError && (
                  <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">
                    {submitError}
                  </div>
                )}

                {/* CTA */}
                <button
                  type="submit"
                  disabled={submitting || outOfStockItems.length > 0}
                  className="w-full bg-rose-600 text-white py-3.5 rounded-xl font-semibold text-sm hover:bg-rose-700 disabled:opacity-60 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2 shadow-sm"
                >
                  {outOfStockItems.length > 0 ? (
                    "Có sản phẩm đã hết hàng"
                  ) : submitting ? (
                    <>
                      <span className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full" />
                      Đang xử lý đơn hàng…
                    </>
                  ) : (
                    "Thanh toán & Đặt hàng"
                  )}
                </button>

                <p className="text-xs text-gray-400 text-center">
                  Bằng cách đặt hàng, bạn đồng ý với điều khoản dịch vụ của
                  MaleFashion.
                </p>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Helper components ─────────────────────────────────────────────────────────

function Field({
  label,
  value,
  onChange,
  error,
  placeholder,
  type = "text",
  className = "",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  placeholder?: string;
  type?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <label className="block text-sm font-medium text-gray-700 mb-1">
        {label}
      </label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`w-full px-3 py-2.5 border rounded-xl text-sm outline-none focus:ring-2 transition-shadow ${
          error
            ? "border-red-400 focus:ring-red-200"
            : "border-gray-200 focus:ring-gray-900/20 focus:border-gray-400"
        }`}
      />
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </div>
  );
}

function PaymentOption({
  id,
  label,
  description,
  icon,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  description?: string;
  icon: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label
      htmlFor={id}
      className={`flex items-start gap-3 p-4 border rounded-xl cursor-pointer transition-colors ${
        checked
          ? "border-gray-900 bg-gray-900/5"
          : "border-gray-200 hover:border-gray-400"
      }`}
    >
      <input
        id={id}
        type="radio"
        className="accent-gray-900 w-4 h-4 mt-1"
        checked={checked}
        onChange={onChange}
      />
      <span className="text-xl leading-none mt-0.5">{icon}</span>
      <div>
        <span className="text-sm font-medium text-gray-900 block">{label}</span>
        {description && (
          <span className="text-xs text-gray-500 mt-0.5 block">
            {description}
          </span>
        )}
      </div>
    </label>
  );
}

function SummaryRow({
  label,
  value,
  valueClass = "text-gray-900",
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="flex justify-between text-sm text-gray-600">
      <span>{label}</span>
      <span className={`font-medium ${valueClass}`}>{value}</span>
    </div>
  );
}
