"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import {
  Bell,
  CheckCircle2,
  XCircle,
  Clock,
  X,
  User,
  LogOut,
  Wifi,
  WifiOff,
  ShoppingBag,
} from "lucide-react";
import { useNotifications } from "@/hooks/use-notifications";
import {
  loginUser,
  registerUser,
  setStoredAuth,
  NotificationItem,
} from "@/lib/api-client";

function getNotificationVisual(type: string) {
  const normalized = type.toLowerCase();
  if (normalized.includes("confirmed")) {
    return {
      icon: CheckCircle2,
      iconClass: "text-emerald-600",
      borderClass: "border-emerald-500",
      bgBadge: "bg-emerald-50 text-emerald-700",
      label: "Đã xác nhận",
    };
  }
  if (normalized.includes("cancelled") || normalized.includes("failed")) {
    return {
      icon: XCircle,
      iconClass: "text-red-600",
      borderClass: "border-red-500",
      bgBadge: "bg-red-50 text-red-700",
      label: "Đã hủy",
    };
  }
  return {
    icon: Clock,
    iconClass: "text-amber-600",
    borderClass: "border-amber-500",
    bgBadge: "bg-amber-50 text-amber-700",
    label: "Đang xử lý",
  };
}

export default function RealtimeNotificationCenter() {
  const {
    authSession,
    status,
    notifications,
    unreadCount,
    activePopup,
    dismissPopup,
    markAsRead,
  } = useNotifications();

  const [bellOpen, setBellOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setBellOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      if (authMode === "login") {
        await loginUser(email.trim(), password);
      } else {
        await registerUser(fullName.trim(), email.trim(), password);
      }
      setAuthModalOpen(false);
      setPassword("");
    } catch (err: unknown) {
      setAuthError(
        err instanceof Error ? err.message : "Thao tác xác thực thất bại"
      );
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleLogout() {
    setStoredAuth(null);
    setBellOpen(false);
  }

  return (
    <>
      {/* Header Action Icons: SignalR Status + Notification Bell + User + Cart */}
      <div className="flex items-center gap-2 sm:gap-3" ref={dropdownRef}>
        {/* SignalR Live Status Pill */}
        <button
          type="button"
          onClick={() => {
            if (!authSession) setAuthModalOpen(true);
            else setBellOpen((o) => !o);
          }}
          title={
            status === "connected"
              ? "SignalR Realtime: Đã kết nối tới /hubs/notification"
              : authSession
              ? `SignalR Realtime: ${status}`
              : "Đăng nhập để kết nối SignalR Realtime với notification-service"
          }
          className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
            status === "connected"
              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
              : status === "connecting" || status === "reconnecting"
              ? "bg-amber-50 text-amber-700 border-amber-200"
              : "bg-zinc-100 text-zinc-600 border-zinc-200 hover:bg-zinc-200"
          }`}
        >
          {status === "connected" ? (
            <>
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <Wifi className="w-3 h-3" />
              <span>SignalR Live</span>
            </>
          ) : (
            <>
              <WifiOff className="w-3 h-3" />
              <span>
                {!authSession
                  ? "Realtime"
                  : status === "connecting" || status === "reconnecting"
                  ? "Đang kết nối…"
                  : "Mất kết nối"}
              </span>
            </>
          )}
        </button>

        {/* Notification Bell */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setBellOpen((o) => !o)}
            aria-label="Thông báo đơn hàng"
            className="relative p-2 text-zinc-700 hover:text-zinc-950 transition-colors"
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 bg-rose-600 text-white text-[10px] font-bold rounded-full flex items-center justify-center">
                {unreadCount > 9 ? "9+" : unreadCount}
              </span>
            )}
          </button>

          {/* Notification Dropdown Panel */}
          {bellOpen && (
            <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-zinc-200 rounded-2xl shadow-xl z-50 overflow-hidden">
              <div className="px-4 py-3 bg-zinc-50 border-b border-zinc-100 flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-900">
                    Thông báo Realtime
                  </h3>
                  <p className="text-[11px] text-zinc-500">
                    {status === "connected"
                      ? "Đang nhận thông báo trực tiếp qua SignalR"
                      : authSession
                      ? "Chế độ chờ kết nối SignalR Hub"
                      : "Đăng nhập tài khoản để đồng bộ SignalR"}
                  </p>
                </div>
                {!authSession && (
                  <button
                    type="button"
                    onClick={() => {
                      setBellOpen(false);
                      setAuthModalOpen(true);
                    }}
                    className="text-xs font-semibold text-rose-600 hover:underline"
                  >
                    Đăng nhập
                  </button>
                )}
              </div>

              <div className="max-h-80 overflow-y-auto divide-y divide-zinc-100">
                {notifications.length === 0 ? (
                  <div className="p-6 text-center text-xs text-zinc-500">
                    Chưa có thông báo đơn hàng mới.
                  </div>
                ) : (
                  notifications.map((item) => (
                    <NotificationRow
                      key={item.id}
                      item={item}
                      onRead={() => markAsRead(item.id)}
                    />
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* User Auth Trigger */}
        {authSession ? (
          <div className="flex items-center gap-1.5">
            <span className="hidden lg:inline text-xs font-medium text-zinc-700 max-w-[130px] truncate">
              {authSession.fullName || authSession.email}
            </span>
            <button
              type="button"
              onClick={handleLogout}
              title="Đăng xuất"
              aria-label="Đăng xuất"
              className="p-2 text-zinc-600 hover:text-rose-600 transition-colors"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            aria-label="Đăng nhập / Đăng ký"
            title="Đăng nhập / Đăng ký tài khoản"
            className="p-2 text-zinc-700 hover:text-zinc-950 transition-colors"
          >
            <User className="w-5 h-5" />
          </button>
        )}

        {/* Cart Link */}
        <Link
          href="/cart"
          className="relative p-2 text-zinc-950 hover:opacity-80 transition-opacity"
          aria-label="Xem giỏ hàng"
        >
          <ShoppingBag className="w-6 h-6" />
          <span className="absolute top-1 right-1 w-2.5 h-2.5 bg-rose-600 rounded-full ring-2 ring-white" />
        </Link>
      </div>

      {/* Floating Realtime Popup Toast */}
      {activePopup && (
        <RealtimeToastPopup item={activePopup} onClose={dismissPopup} />
      )}

      {/* Quick Login / Register Modal */}
      {authModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 relative">
            <button
              type="button"
              onClick={() => setAuthModalOpen(false)}
              className="absolute top-4 right-4 p-1.5 text-zinc-400 hover:text-zinc-700"
              aria-label="Đóng"
            >
              <X className="w-5 h-5" />
            </button>

            <h2 className="text-xl font-bold text-zinc-900 mb-1">
              {authMode === "login"
                ? "Đăng nhập tài khoản"
                : "Tạo tài khoản mới"}
            </h2>
            <p className="text-xs text-zinc-500 mb-5">
              Xác thực JWT qua API Gateway để kết nối SignalR Realtime với{" "}
              <code className="font-mono text-zinc-700">
                notification-service
              </code>
              .
            </p>

            <div className="grid grid-cols-2 gap-2 p-1 bg-zinc-100 rounded-xl mb-5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError(null);
                }}
                className={`py-2 rounded-lg transition-colors ${
                  authMode === "login"
                    ? "bg-white text-zinc-900 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-900"
                }`}
              >
                Đăng nhập
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode("register");
                  setAuthError(null);
                }}
                className={`py-2 rounded-lg transition-colors ${
                  authMode === "register"
                    ? "bg-white text-zinc-900 shadow-xs"
                    : "text-zinc-500 hover:text-zinc-900"
                }`}
              >
                Đăng ký
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {authMode === "register" && (
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">
                    Họ và tên
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Nguyễn Văn An"
                    className="w-full px-3 py-2.5 border border-zinc-200 rounded-xl text-sm outline-none focus:border-zinc-900"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="customer@malefashion.vn"
                  className="w-full px-3 py-2.5 border border-zinc-200 rounded-xl text-sm outline-none focus:border-zinc-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Mật khẩu
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3 py-2.5 border border-zinc-200 rounded-xl text-sm outline-none focus:border-zinc-900"
                />
              </div>

              {authError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full py-3 bg-zinc-900 text-white text-sm font-semibold rounded-xl hover:bg-zinc-800 disabled:opacity-60 transition-colors"
              >
                {authSubmitting
                  ? "Đang xử lý…"
                  : authMode === "login"
                  ? "Đăng nhập & Kết nối SignalR"
                  : "Đăng ký & Kết nối SignalR"}
              </button>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

function NotificationRow({
  item,
  onRead,
}: {
  item: NotificationItem;
  onRead: () => void;
}) {
  const visual = getNotificationVisual(item.type);
  const Icon = visual.icon;

  return (
    <button
      type="button"
      onClick={onRead}
      className={`w-full text-left px-4 py-3 hover:bg-zinc-50 transition-colors flex gap-3 items-start ${
        item.isRead ? "opacity-75" : "bg-rose-50/30"
      }`}
    >
      <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${visual.iconClass}`} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-bold text-zinc-900 truncate">
            {item.title}
          </p>
          {!item.isRead && (
            <span className="w-2 h-2 rounded-full bg-rose-600 shrink-0" />
          )}
        </div>
        <p className="text-xs text-zinc-600 mt-0.5 line-clamp-2">
          {item.message}
        </p>
        <p className="text-[10px] text-zinc-400 mt-1">
          {new Date(item.createdAt).toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          })}
        </p>
      </div>
    </button>
  );
}

function RealtimeToastPopup({
  item,
  onClose,
}: {
  item: NotificationItem;
  onClose: () => void;
}) {
  const visual = getNotificationVisual(item.type);
  const Icon = visual.icon;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed bottom-5 right-5 z-50 max-w-sm w-[calc(100vw-2.5rem)] bg-white rounded-2xl shadow-2xl border-l-4 ${visual.borderClass} border border-zinc-200 p-4 flex items-start gap-3 animate-in fade-in slide-in-from-bottom-4 duration-300`}
    >
      <Icon className={`w-6 h-6 shrink-0 mt-0.5 ${visual.iconClass}`} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <span
            className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${visual.bgBadge}`}
          >
            {visual.label}
          </span>
          <span className="text-[10px] text-zinc-400">SignalR Realtime</span>
        </div>
        <p className="text-sm font-bold text-zinc-950">{item.title}</p>
        <p className="text-xs text-zinc-600 mt-1 leading-relaxed">
          {item.message}
        </p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Đóng thông báo"
        className="p-1 text-zinc-400 hover:text-zinc-700 transition-colors"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
