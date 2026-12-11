"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  ShoppingBag,
  ShieldAlert,
  AlertTriangle,
  PackageCheck,
} from "lucide-react";
import {
  fetchProductById,
  fetchVariantsStockBatch,
  addItemToCart,
  getActiveUserId,
  ProductDetail,
  StockSummary,
  Variant,
} from "@/lib/api-client";
import { ProductDetailSkeleton } from "@/components/skeletons";
import { formatVND } from "@/lib/utils";

export default function ProductDetailPage({
  params,
}: {
  params: { id: string };
}) {
  const router = useRouter();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [selectedVariant, setSelectedVariant] = useState<Variant | null>(null);
  const [stockMap, setStockMap] = useState<Record<string, StockSummary>>({});
  const [quantity, setQuantity] = useState(1);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    fetchProductById(params.id)
      .then(async (data) => {
        if (cancelled) return;
        setProduct(data);

        if (data && data.variants && data.variants.length > 0) {
          const variantIds = data.variants.map((v) => v.variantId);
          const stocks = await fetchVariantsStockBatch(variantIds);
          if (cancelled) return;
          setStockMap(stocks);

          // Ưu tiên chọn variant còn hàng đầu tiên
          const firstAvailable =
            data.variants.find((v) => {
              const s = stocks[v.variantId];
              return v.active !== false && (!s || (s.inStock && s.availableQuantity > 0));
            }) || data.variants[0];

          setSelectedVariant(firstAvailable);
        }
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [params.id]);

  const currentStock = selectedVariant
    ? stockMap[selectedVariant.variantId]
    : undefined;

  const isOutOfStock = Boolean(
    selectedVariant &&
      (selectedVariant.active === false ||
        (currentStock &&
          (!currentStock.inStock || currentStock.availableQuantity <= 0)))
  );

  const isLowStock = Boolean(
    !isOutOfStock &&
      currentStock &&
      currentStock.availableQuantity > 0 &&
      currentStock.availableQuantity <= 5
  );

  const maxOrderableQty = currentStock
    ? Math.max(1, currentStock.availableQuantity)
    : 99;

  useEffect(() => {
    if (quantity > maxOrderableQty) {
      setQuantity(maxOrderableQty);
    }
  }, [maxOrderableQty, quantity]);

  const handleAddToCart = async () => {
    if (!product || !selectedVariant || isOutOfStock) return;

    setAdding(true);
    setErrorMsg(null);
    setSuccessMsg(false);

    try {
      await addItemToCart(getActiveUserId(), {
        variantId: selectedVariant.variantId,
        sku: selectedVariant.sku,
        productName: product.name,
        size: selectedVariant.attributes.size,
        color: selectedVariant.attributes.color,
        imageUrl: selectedVariant.imageUrl || undefined,
        unitPrice: parseFloat(selectedVariant.price.amount),
        quantity,
      });

      setSuccessMsg(true);
      setTimeout(() => {
        router.push("/cart");
      }, 800);
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Không thể thêm vào giỏ hàng"
      );
    } finally {
      setAdding(false);
    }
  };

  if (loading) {
    return <ProductDetailSkeleton />;
  }

  if (!product) {
    return (
      <div className="max-w-7xl mx-auto px-4 py-20 text-center">
        <h2 className="text-xl font-bold text-zinc-900 mb-2">
          Không tìm thấy sản phẩm
        </h2>
        <Link href="/" className="text-sm text-rose-600 hover:underline">
          Quay lại trang chủ
        </Link>
      </div>
    );
  }

  const sizes = Array.from(
    new Set(product.variants.map((v) => v.attributes.size))
  );
  const colors = Array.from(
    new Set(product.variants.map((v) => v.attributes.color))
  );

  function selectVariantBy(nextSize: string, nextColor: string) {
    if (!product) return;
    const exact = product.variants.find(
      (v) => v.attributes.size === nextSize && v.attributes.color === nextColor
    );
    if (exact) {
      setSelectedVariant(exact);
      return;
    }
    const fallback = product.variants.find(
      (v) => v.attributes.size === nextSize || v.attributes.color === nextColor
    );
    if (fallback) setSelectedVariant(fallback);
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
      <Link
        href="/"
        className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-500 hover:text-zinc-900 transition-colors mb-8"
      >
        <ArrowLeft className="w-4 h-4" /> Quay lại danh sách sản phẩm
      </Link>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-12 items-start">
        {/* Product Image */}
        <div className="relative aspect-[3/4] bg-zinc-100 rounded-lg overflow-hidden border border-zinc-100">
          {selectedVariant?.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={selectedVariant.imageUrl}
              alt={product.name}
              className={`w-full h-full object-cover object-center transition-opacity ${
                isOutOfStock ? "opacity-60" : ""
              }`}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-zinc-400 text-sm">
              Không có ảnh sản phẩm
            </div>
          )}

          {isOutOfStock && (
            <div className="absolute top-4 left-4 bg-red-600 text-white text-xs font-bold uppercase tracking-wider px-3 py-1.5 rounded-md shadow">
              Hết hàng
            </div>
          )}
        </div>

        {/* Product Meta & Actions */}
        <div className="flex flex-col">
          <span className="text-xs uppercase font-bold tracking-wider text-rose-600 mb-2">
            {product.categoryName}
          </span>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-zinc-950 mb-3">
            {product.name}
          </h1>

          {/* Pricing + Live Stock Badge */}
          <div className="flex flex-wrap items-center gap-3 mb-6">
            <span className="text-2xl font-bold text-zinc-900">
              {selectedVariant
                ? formatVND(selectedVariant.price.amount)
                : "Liên hệ"}
            </span>

            {isOutOfStock ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-red-100 text-red-700">
                <ShieldAlert className="w-3.5 h-3.5" /> Hết hàng
              </span>
            ) : isLowStock ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                <AlertTriangle className="w-3.5 h-3.5" /> Sắp hết – Chỉ còn{" "}
                {currentStock?.availableQuantity} sản phẩm
              </span>
            ) : currentStock ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700">
                <PackageCheck className="w-3.5 h-3.5" /> Còn hàng (
                {currentStock.availableQuantity})
              </span>
            ) : null}
          </div>

          {/* Description */}
          <p className="text-sm text-zinc-600 leading-relaxed mb-8 border-y border-zinc-100 py-4">
            {product.description ||
              "Chất liệu cao cấp, độ hoàn thiện tinh xảo từng đường may."}
          </p>

          {/* Size Selector */}
          <div className="mb-6">
            <label className="block text-xs font-bold uppercase tracking-wider text-zinc-800 mb-3">
              Kích thước: {selectedVariant?.attributes.size}
            </label>
            <div className="flex flex-wrap gap-2">
              {sizes.map((s) => {
                const isSelected = selectedVariant?.attributes.size === s;
                const matchingVariant = product.variants.find(
                  (v) =>
                    v.attributes.size === s &&
                    v.attributes.color === selectedVariant?.attributes.color
                );
                const variantStock = matchingVariant
                  ? stockMap[matchingVariant.variantId]
                  : undefined;
                const sizeSoldOut = Boolean(
                  matchingVariant &&
                    (matchingVariant.active === false ||
                      (variantStock &&
                        (!variantStock.inStock ||
                          variantStock.availableQuantity <= 0)))
                );

                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() =>
                      selectVariantBy(
                        s,
                        selectedVariant?.attributes.color || colors[0]
                      )
                    }
                    className={`min-w-[44px] h-11 px-3 text-xs font-semibold rounded border transition-colors ${
                      isSelected
                        ? "bg-zinc-900 text-white border-zinc-900"
                        : sizeSoldOut
                        ? "bg-zinc-50 text-zinc-400 border-zinc-200 line-through"
                        : "bg-white text-zinc-800 border-zinc-300 hover:border-zinc-400"
                    }`}
                  >
                    {s}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Color Selector */}
          <div className="mb-6">
            <label className="block text-xs font-bold uppercase tracking-wider text-zinc-800 mb-3">
              Màu sắc: {selectedVariant?.attributes.color}
            </label>
            <div className="flex flex-wrap gap-2">
              {colors.map((c) => {
                const isSelected = selectedVariant?.attributes.color === c;
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() =>
                      selectVariantBy(
                        selectedVariant?.attributes.size || sizes[0],
                        c
                      )
                    }
                    className={`px-4 h-11 text-xs font-semibold rounded border uppercase tracking-wider transition-colors ${
                      isSelected
                        ? "bg-zinc-900 text-white border-zinc-900"
                        : "bg-white text-zinc-800 border-zinc-300 hover:border-zinc-400"
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quantity Selector */}
          <div className="mb-6">
            <label className="block text-xs font-bold uppercase tracking-wider text-zinc-800 mb-3">
              Số lượng
            </label>
            <div className="flex items-center border border-zinc-300 rounded w-32 h-11">
              <button
                type="button"
                disabled={isOutOfStock}
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="w-10 h-full flex items-center justify-center text-zinc-600 hover:bg-zinc-100 font-bold disabled:opacity-40"
              >
                -
              </button>
              <span className="flex-1 text-center text-sm font-semibold text-zinc-900">
                {quantity}
              </span>
              <button
                type="button"
                disabled={isOutOfStock || quantity >= maxOrderableQty}
                onClick={() =>
                  setQuantity((q) => Math.min(maxOrderableQty, q + 1))
                }
                className="w-10 h-full flex items-center justify-center text-zinc-600 hover:bg-zinc-100 font-bold disabled:opacity-40"
              >
                +
              </button>
            </div>
          </div>

          {/* Out-of-Stock Alert Banner */}
          {isOutOfStock && (
            <div className="flex items-start gap-2.5 p-3.5 bg-red-50 text-red-700 text-xs rounded-lg mb-5 border border-red-200">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Phân loại này hiện đã hết hàng</p>
                <p className="mt-0.5 text-red-600">
                  Vui lòng chọn kích thước hoặc màu sắc khác còn tồn kho để đặt
                  mua.
                </p>
              </div>
            </div>
          )}

          {/* Error Message */}
          {errorMsg && (
            <div className="flex items-center gap-2 p-3 bg-red-50 text-red-700 text-xs rounded mb-4 border border-red-100">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Success Message */}
          {successMsg && (
            <div className="flex items-center gap-2 p-3 bg-emerald-50 text-emerald-700 text-xs rounded mb-4 border border-emerald-100">
              <Check className="w-4 h-4 shrink-0" />
              <span>Đã thêm vào giỏ hàng! Đang chuyển hướng...</span>
            </div>
          )}

          {/* Add To Cart Button */}
          <button
            type="button"
            onClick={handleAddToCart}
            disabled={adding || !selectedVariant || isOutOfStock}
            className={`w-full h-12 text-white text-sm font-bold uppercase tracking-wider rounded transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${
              isOutOfStock
                ? "bg-zinc-400"
                : "bg-zinc-950 hover:bg-zinc-800"
            }`}
          >
            <ShoppingBag className="w-4 h-4" />
            {isOutOfStock
              ? "Tạm hết hàng"
              : adding
              ? "Đang xử lý..."
              : "Thêm vào giỏ hàng"}
          </button>
        </div>
      </div>
    </div>
  );
}
