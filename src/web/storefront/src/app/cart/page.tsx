"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Trash2,
  ArrowLeft,
  Tag,
  ShoppingBag,
  ShieldCheck,
  AlertTriangle,
  ShieldAlert,
} from "lucide-react";
import {
  fetchCart,
  fetchVariantsStockBatch,
  updateCartItemQuantity,
  removeCartItem,
  applyCartCoupon,
  removeCartCoupon,
  getActiveUserId,
  CartResponse,
  StockSummary,
} from "@/lib/api-client";
import { CartPageSkeleton } from "@/components/skeletons";
import { formatVND } from "@/lib/utils";

const FIXED_SHIPPING_FEE = 30000;

export default function CartPage() {
  const [cart, setCart] = useState<CartResponse | null>(null);
  const [stockMap, setStockMap] = useState<Record<string, StockSummary>>({});
  const [couponCode, setCouponCode] = useState("");
  const [couponError, setCouponError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [userId, setUserId] = useState<string>("");

  const refreshStocks = async (loadedCart: CartResponse | null) => {
    if (!loadedCart?.items?.length) {
      setStockMap({});
      return;
    }
    const stocks = await fetchVariantsStockBatch(
      loadedCart.items.map((i) => i.variantId)
    );
    setStockMap(stocks);
  };

  const loadCart = async (uid: string) => {
    try {
      const data = await fetchCart(uid);
      setCart(data);
      await refreshStocks(data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const uid = getActiveUserId();
    setUserId(uid);
    loadCart(uid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpdateQuantity = async (variantId: string, newQty: number) => {
    setActionLoading(true);
    try {
      const updated = await updateCartItemQuantity(
        userId || getActiveUserId(),
        variantId,
        newQty
      );
      setCart(updated);
      await refreshStocks(updated);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Lỗi khi cập nhật số lượng");
    } finally {
      setActionLoading(false);
    }
  };

  const handleRemove = async (variantId: string) => {
    setActionLoading(true);
    try {
      const updated = await removeCartItem(
        userId || getActiveUserId(),
        variantId
      );
      setCart(updated);
      await refreshStocks(updated);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Lỗi khi xóa sản phẩm");
    } finally {
      setActionLoading(false);
    }
  };

  const handleApplyCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponCode.trim()) return;

    setCouponError(null);
    setActionLoading(true);

    try {
      const updated = await applyCartCoupon(
        userId || getActiveUserId(),
        couponCode.trim()
      );
      setCart(updated);
      setCouponCode("");
    } catch (err: unknown) {
      setCouponError(
        err instanceof Error ? err.message : "Mã coupon không hợp lệ"
      );
    } finally {
      setActionLoading(false);
    }
  };

  const handleRemoveCoupon = async () => {
    setCouponError(null);
    setActionLoading(true);
    try {
      const updated = await removeCartCoupon(userId || getActiveUserId());
      setCart(updated);
    } catch (err: unknown) {
      setCouponError(
        err instanceof Error ? err.message : "Không thể gỡ mã giảm giá"
      );
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return <CartPageSkeleton />;
  }

  const items = cart?.items || [];
  const subtotal = parseFloat(cart?.subtotal?.amount || "0");
  const discount = parseFloat(cart?.discountAmount?.amount || "0");
  const finalTotal = Math.max(
    0,
    subtotal - discount + (items.length > 0 ? FIXED_SHIPPING_FEE : 0)
  );

  const stockIssues = items.filter((item) => {
    const s = stockMap[item.variantId];
    return s && (!s.inStock || s.availableQuantity < item.quantity);
  });

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <Link
        href="/"
        className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-500 hover:text-zinc-900 transition-colors mb-6"
      >
        <ArrowLeft className="w-4 h-4" /> Tiếp tục mua sắm
      </Link>

      <h1 className="text-2xl sm:text-3xl font-extrabold text-zinc-950 mb-6">
        Giỏ Hàng Của Bạn ({items.reduce((acc, i) => acc + i.quantity, 0)})
      </h1>

      {/* Global Stock Warning Banner */}
      {stockIssues.length > 0 && (
        <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3 text-red-700 text-xs">
          <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold text-sm">
              Cảnh báo tồn kho ({stockIssues.length} sản phẩm)
            </p>
            <p className="mt-0.5">
              Một số sản phẩm trong giỏ đã hết hàng hoặc vượt quá số lượng khả
              dụng trong kho. Vui lòng điều chỉnh số lượng trước khi đặt hàng.
            </p>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <div className="bg-zinc-50 border border-zinc-200 rounded-lg p-12 text-center">
          <ShoppingBag className="w-12 h-12 text-zinc-400 mx-auto mb-4" />
          <h2 className="text-lg font-bold text-zinc-900 mb-2">
            Giỏ hàng của bạn đang trống
          </h2>
          <p className="text-sm text-zinc-500 mb-6">
            Hãy lựa chọn những bộ trang phục thời thượng nhất từ danh mục của
            chúng tôi.
          </p>
          <Link
            href="/#products"
            className="inline-block px-6 py-3 bg-zinc-900 text-white text-xs font-bold uppercase tracking-wider rounded hover:bg-zinc-800 transition-colors"
          >
            Khám phá sản phẩm
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-10 items-start">
          {/* Cart Items Table */}
          <div className="lg:col-span-2 divide-y divide-zinc-100 border-t border-b border-zinc-100">
            {items.map((item) => {
              const stock = stockMap[item.variantId];
              const outOfStock = Boolean(
                stock && (!stock.inStock || stock.availableQuantity <= 0)
              );
              const exceedsStock = Boolean(
                !outOfStock && stock && item.quantity > stock.availableQuantity
              );

              return (
                <div
                  key={item.variantId}
                  className={`py-6 flex gap-4 sm:gap-6 items-center ${
                    outOfStock || exceedsStock ? "bg-red-50/40 px-3 rounded-lg" : ""
                  }`}
                >
                  <div className="w-20 h-24 bg-zinc-100 rounded overflow-hidden shrink-0">
                    {item.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={item.imageUrl}
                        alt={item.productName}
                        className="w-full h-full object-cover object-center"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-zinc-400 text-xs">
                        No img
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <h3 className="font-semibold text-sm text-zinc-950 truncate">
                      {item.productName}
                    </h3>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      Size:{" "}
                      <span className="font-medium text-zinc-800 uppercase">
                        {item.size}
                      </span>{" "}
                      | Màu:{" "}
                      <span className="font-medium text-zinc-800 uppercase">
                        {item.color}
                      </span>
                    </p>
                    <p className="text-xs font-semibold text-zinc-900 mt-2">
                      {formatVND(item.unitPrice.amount)}
                    </p>

                    {outOfStock && (
                      <span className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded bg-red-100 text-red-700 text-[11px] font-bold">
                        <ShieldAlert className="w-3 h-3" /> Đã hết hàng
                      </span>
                    )}
                    {exceedsStock && (
                      <span className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-[11px] font-bold">
                        <AlertTriangle className="w-3 h-3" /> Kho chỉ còn{" "}
                        {stock?.availableQuantity} sản phẩm
                      </span>
                    )}
                  </div>

                  {/* Quantity Controls */}
                  <div className="flex items-center border border-zinc-300 rounded h-9 bg-white">
                    <button
                      type="button"
                      disabled={actionLoading}
                      onClick={() =>
                        handleUpdateQuantity(item.variantId, item.quantity - 1)
                      }
                      className="w-8 h-full flex items-center justify-center text-zinc-600 hover:bg-zinc-100 text-xs font-bold"
                    >
                      -
                    </button>
                    <span className="w-8 text-center text-xs font-semibold text-zinc-900">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      disabled={
                        actionLoading ||
                        Boolean(
                          stock && item.quantity >= stock.availableQuantity
                        )
                      }
                      onClick={() =>
                        handleUpdateQuantity(item.variantId, item.quantity + 1)
                      }
                      className="w-8 h-full flex items-center justify-center text-zinc-600 hover:bg-zinc-100 text-xs font-bold disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>

                  {/* Line Total */}
                  <div className="text-right min-w-[90px]">
                    <p className="text-sm font-bold text-zinc-950">
                      {formatVND(item.lineTotal.amount)}
                    </p>
                  </div>

                  {/* Remove Button */}
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleRemove(item.variantId)}
                    className="p-2 text-zinc-400 hover:text-red-600 transition-colors"
                    aria-label="Xóa sản phẩm"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>

          {/* Order Summary & Coupon */}
          <div className="bg-zinc-50 border border-zinc-200/80 rounded-lg p-6 flex flex-col gap-6">
            <h2 className="text-base font-bold text-zinc-950 uppercase tracking-wider pb-3 border-b border-zinc-200">
              Tóm Tắt Đơn Hàng
            </h2>

            {/* Pricing details */}
            <div className="space-y-3 text-sm">
              <div className="flex justify-between text-zinc-600">
                <span>Tạm tính hàng hóa</span>
                <span className="font-semibold text-zinc-900">
                  {formatVND(subtotal)}
                </span>
              </div>

              {discount > 0 && (
                <div className="flex justify-between items-center text-emerald-600 font-medium">
                  <span className="flex items-center gap-1">
                    <Tag className="w-3.5 h-3.5" /> Mã giảm giá (
                    {cart?.coupon?.code})
                    <button
                      type="button"
                      disabled={actionLoading}
                      onClick={handleRemoveCoupon}
                      className="ml-1 text-[11px] text-red-500 hover:underline"
                    >
                      (Gỡ)
                    </button>
                  </span>
                  <span>-{formatVND(discount)}</span>
                </div>
              )}

              <div className="flex justify-between text-zinc-600">
                <span>Phí vận chuyển tiêu chuẩn</span>
                <span className="font-semibold text-zinc-900">
                  {formatVND(FIXED_SHIPPING_FEE)}
                </span>
              </div>

              <div className="pt-3 border-t border-zinc-200 flex justify-between items-baseline">
                <div>
                  <span className="font-bold text-zinc-950 block">
                    Tổng thanh toán
                  </span>
                  <span className="text-[11px] text-zinc-400">
                    Đã bao gồm VAT và cước vận chuyển
                  </span>
                </div>
                <span className="text-xl font-extrabold text-zinc-950">
                  {formatVND(finalTotal)}
                </span>
              </div>
            </div>

            {/* Coupon input */}
            <form
              onSubmit={handleApplyCoupon}
              className="pt-3 border-t border-zinc-200"
            >
              <label className="block text-xs font-semibold text-zinc-800 uppercase tracking-wider mb-2">
                Áp dụng mã ưu đãi
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Vd: SUMMER10, WELCOME20, FREESHIP"
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                  className="flex-1 px-3 py-2 text-xs uppercase font-medium bg-white border border-zinc-300 rounded focus:outline-none focus:ring-1 focus:ring-zinc-900"
                />
                <button
                  type="submit"
                  disabled={actionLoading || !couponCode.trim()}
                  className="px-4 py-2 bg-zinc-900 text-white text-xs font-bold uppercase rounded hover:bg-zinc-800 transition-colors disabled:opacity-50"
                >
                  Áp dụng
                </button>
              </div>
              {couponError && (
                <p className="text-xs text-red-600 mt-2">{couponError}</p>
              )}
            </form>

            {/* Checkout CTA */}
            <Link
              href="/checkout"
              aria-disabled={stockIssues.length > 0}
              className={`w-full py-3.5 text-white font-bold text-xs uppercase tracking-wider rounded shadow-md transition-colors flex items-center justify-center gap-2 ${
                stockIssues.length > 0
                  ? "bg-zinc-400 pointer-events-none"
                  : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              <ShieldCheck className="w-4 h-4" />{" "}
              {stockIssues.length > 0
                ? "Vui lòng xử lý sản phẩm hết hàng"
                : "Tiến hành đặt hàng"}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
