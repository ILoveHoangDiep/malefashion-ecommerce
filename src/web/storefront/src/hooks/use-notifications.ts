"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import * as signalR from "@microsoft/signalr";
import {
  AUTH_CHANGED_EVENT,
  LOCAL_NOTIFICATION_EVENT,
  SIGNALR_ORDER_EVENT,
  AuthSession,
  NotificationItem,
  fetchMyNotifications,
  getNotificationHubUrl,
  getStoredAuth,
  markNotificationAsRead,
  normalizeNotificationPayload,
  setStoredAuth,
} from "@/lib/api-client";

export type SignalRStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting";

export function useNotifications() {
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [status, setStatus] = useState<SignalRStatus>("disconnected");
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [activePopup, setActivePopup] = useState<NotificationItem | null>(null);

  const seenKeysRef = useRef<Set<string>>(new Set());
  const popupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pushIncomingNotification = useCallback((incoming: NotificationItem) => {
    const dedupeKey = incoming.orderId
      ? `${incoming.orderId}:${incoming.type}`
      : incoming.id;

    if (seenKeysRef.current.has(incoming.id) || seenKeysRef.current.has(dedupeKey)) {
      return;
    }
    seenKeysRef.current.add(incoming.id);
    if (incoming.orderId) {
      seenKeysRef.current.add(dedupeKey);
    }

    setNotifications((prev) => [incoming, ...prev].slice(0, 50));
    setActivePopup(incoming);

    if (popupTimerRef.current) {
      clearTimeout(popupTimerRef.current);
    }
    popupTimerRef.current = setTimeout(() => {
      setActivePopup((current) =>
        current?.id === incoming.id ? null : current
      );
    }, 8000);

    if (typeof window !== "undefined" && incoming.orderId) {
      window.dispatchEvent(
        new CustomEvent<NotificationItem>(SIGNALR_ORDER_EVENT, {
          detail: incoming,
        })
      );
    }
  }, []);

  // Track auth session across tabs and components
  useEffect(() => {
    setAuthSession(getStoredAuth());

    const handleAuthChange = () => {
      setAuthSession(getStoredAuth());
    };
    window.addEventListener(AUTH_CHANGED_EVENT, handleAuthChange);
    window.addEventListener("storage", handleAuthChange);

    return () => {
      window.removeEventListener(AUTH_CHANGED_EVENT, handleAuthChange);
      window.removeEventListener("storage", handleAuthChange);
    };
  }, []);

  // Listen for local fallback notifications (e.g. demo mode without JWT)
  useEffect(() => {
    const handleLocal = (event: Event) => {
      const custom = event as CustomEvent<NotificationItem>;
      if (custom.detail) {
        pushIncomingNotification(custom.detail);
      }
    };
    window.addEventListener(LOCAL_NOTIFICATION_EVENT, handleLocal);
    return () => {
      window.removeEventListener(LOCAL_NOTIFICATION_EVENT, handleLocal);
    };
  }, [pushIncomingNotification]);

  // Connect SignalR Hub when authenticated with JWT
  useEffect(() => {
    if (!authSession?.accessToken) {
      setStatus("disconnected");
      return;
    }

    let disposed = false;

    // Fetch existing notification history from notification-service
    fetchMyNotifications().then((history) => {
      if (disposed) return;
      for (const item of history) {
        seenKeysRef.current.add(item.id);
      }
      setNotifications(history);
    });

    const hubUrl = getNotificationHubUrl();
    const connection = new signalR.HubConnectionBuilder()
      .withUrl(hubUrl, {
        accessTokenFactory: () => getStoredAuth()?.accessToken ?? "",
      })
      .withAutomaticReconnect([0, 2000, 5000, 10000, 30000])
      .configureLogging(signalR.LogLevel.Warning)
      .build();

    connection.on("ReceiveNotification", (payload: Record<string, unknown>) => {
      if (disposed || !payload) return;
      const normalized = normalizeNotificationPayload(payload);
      pushIncomingNotification(normalized);
    });

    connection.onreconnecting(() => {
      if (!disposed) setStatus("reconnecting");
    });

    connection.onreconnected(() => {
      if (!disposed) setStatus("connected");
    });

    const isUnauthorizedError = (err: unknown): boolean => {
      if (!err) return false;
      const statusCode = (err as { statusCode?: number }).statusCode;
      return statusCode === 401 || /401|unauthorized/i.test(String(err));
    };

    connection.onclose((err) => {
      if (disposed) return;
      setStatus("disconnected");
      if (isUnauthorizedError(err) || !getStoredAuth()) {
        setStoredAuth(null);
      }
    });

    setStatus("connecting");
    connection
      .start()
      .then(() => {
        if (!disposed) setStatus("connected");
      })
      .catch((err) => {
        if (disposed) return;
        setStatus("disconnected");
        if (isUnauthorizedError(err) || !getStoredAuth()) {
          setStoredAuth(null);
        }
      });

    return () => {
      disposed = true;
      connection.stop().catch(() => {});
    };
  }, [authSession?.accessToken, pushIncomingNotification]);

  const dismissPopup = useCallback(() => {
    if (popupTimerRef.current) {
      clearTimeout(popupTimerRef.current);
    }
    setActivePopup(null);
  }, []);

  const markAsRead = useCallback(async (id: string) => {
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
    );
    await markNotificationAsRead(id);
  }, []);

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  return {
    authSession,
    status,
    notifications,
    unreadCount,
    activePopup,
    dismissPopup,
    markAsRead,
  };
}
