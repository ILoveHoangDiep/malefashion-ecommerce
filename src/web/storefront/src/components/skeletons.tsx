export function HomeCatalogSkeleton() {
  return (
    <div className="animate-pulse">
      {/* Hero Skeleton */}
      <div className="bg-zinc-900 py-24 md:py-32">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-5">
          <div className="h-6 w-52 bg-zinc-800 rounded-full" />
          <div className="h-12 sm:h-14 w-full max-w-xl bg-zinc-800 rounded-lg" />
          <div className="h-12 sm:h-14 w-3/4 max-w-md bg-zinc-800 rounded-lg" />
          <div className="h-5 w-full max-w-lg bg-zinc-800 rounded" />
          <div className="flex gap-4 pt-2">
            <div className="h-12 w-44 bg-zinc-700 rounded-md" />
            <div className="h-12 w-40 bg-zinc-800 rounded-md" />
          </div>
        </div>
      </div>

      {/* Product Grid Skeleton */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-4">
          <div className="space-y-2">
            <div className="h-8 w-64 bg-zinc-200 rounded" />
            <div className="h-4 w-48 bg-zinc-100 rounded" />
          </div>
          <div className="flex gap-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-8 w-20 bg-zinc-200 rounded-full" />
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="border border-zinc-100 rounded-lg overflow-hidden bg-white"
            >
              <div className="aspect-[3/4] bg-zinc-200" />
              <div className="p-4 space-y-3">
                <div className="h-4 w-3/4 bg-zinc-200 rounded" />
                <div className="h-3 w-1/2 bg-zinc-100 rounded" />
                <div className="pt-3 border-t border-zinc-50 flex items-center justify-between">
                  <div className="h-5 w-24 bg-zinc-200 rounded" />
                  <div className="h-8 w-24 bg-zinc-200 rounded" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ProductDetailSkeleton() {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 animate-pulse">
      <div className="h-4 w-48 bg-zinc-200 rounded mb-8" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-12 items-start">
        <div className="aspect-[3/4] bg-zinc-200 rounded-lg" />
        <div className="space-y-5">
          <div className="h-4 w-28 bg-zinc-200 rounded" />
          <div className="h-9 w-3/4 bg-zinc-200 rounded" />
          <div className="h-8 w-40 bg-zinc-200 rounded" />
          <div className="space-y-2 py-4 border-y border-zinc-100">
            <div className="h-4 w-full bg-zinc-100 rounded" />
            <div className="h-4 w-5/6 bg-zinc-100 rounded" />
            <div className="h-4 w-2/3 bg-zinc-100 rounded" />
          </div>
          <div className="space-y-3">
            <div className="h-4 w-24 bg-zinc-200 rounded" />
            <div className="flex gap-2">
              <div className="h-11 w-12 bg-zinc-200 rounded" />
              <div className="h-11 w-12 bg-zinc-200 rounded" />
              <div className="h-11 w-12 bg-zinc-200 rounded" />
            </div>
          </div>
          <div className="space-y-3">
            <div className="h-4 w-24 bg-zinc-200 rounded" />
            <div className="flex gap-2">
              <div className="h-11 w-20 bg-zinc-200 rounded" />
              <div className="h-11 w-20 bg-zinc-200 rounded" />
            </div>
          </div>
          <div className="h-12 w-full bg-zinc-200 rounded" />
        </div>
      </div>
    </div>
  );
}

export function CartPageSkeleton() {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 animate-pulse">
      <div className="h-4 w-36 bg-zinc-200 rounded mb-6" />
      <div className="h-9 w-64 bg-zinc-200 rounded mb-8" />
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-10 items-start">
        <div className="lg:col-span-2 divide-y divide-zinc-100 border-y border-zinc-100">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="py-6 flex gap-6 items-center">
              <div className="w-20 h-24 bg-zinc-200 rounded shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-48 bg-zinc-200 rounded" />
                <div className="h-3 w-32 bg-zinc-100 rounded" />
                <div className="h-4 w-24 bg-zinc-200 rounded" />
              </div>
              <div className="h-9 w-24 bg-zinc-200 rounded" />
              <div className="h-5 w-20 bg-zinc-200 rounded" />
            </div>
          ))}
        </div>
        <div className="bg-zinc-50 border border-zinc-200/80 rounded-lg p-6 space-y-5">
          <div className="h-5 w-44 bg-zinc-200 rounded" />
          <div className="space-y-3">
            <div className="h-4 w-full bg-zinc-200 rounded" />
            <div className="h-4 w-full bg-zinc-200 rounded" />
            <div className="h-6 w-full bg-zinc-200 rounded" />
          </div>
          <div className="h-10 w-full bg-zinc-200 rounded" />
          <div className="h-12 w-full bg-zinc-300 rounded" />
        </div>
      </div>
    </div>
  );
}

export function CheckoutPageSkeleton() {
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-6xl mx-auto px-4 py-10 animate-pulse">
        <div className="h-4 w-36 bg-gray-200 rounded mb-4" />
        <div className="h-9 w-72 bg-gray-200 rounded mb-8" />
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4">
              <div className="h-6 w-48 bg-gray-200 rounded" />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="h-11 bg-gray-100 rounded-xl sm:col-span-2" />
                <div className="h-11 bg-gray-100 rounded-xl" />
                <div className="h-11 bg-gray-100 rounded-xl" />
                <div className="h-11 bg-gray-100 rounded-xl" />
                <div className="h-11 bg-gray-100 rounded-xl" />
                <div className="h-11 bg-gray-100 rounded-xl sm:col-span-2" />
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-3">
              <div className="h-6 w-56 bg-gray-200 rounded" />
              <div className="h-16 bg-gray-100 rounded-xl" />
              <div className="h-16 bg-gray-100 rounded-xl" />
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-gray-100 p-6 space-y-4 h-fit">
            <div className="h-6 w-40 bg-gray-200 rounded" />
            <div className="h-16 bg-gray-100 rounded-lg" />
            <div className="h-16 bg-gray-100 rounded-lg" />
            <div className="h-10 bg-gray-100 rounded-xl" />
            <div className="h-12 bg-gray-200 rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
