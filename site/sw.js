"use strict";

const app = new URL("./#watchlist", self.registration.scope);

function safeLink(value) {
  try {
    const url = new URL(value);
    if (url.origin === "https://www.montagneparfums.com" && url.pathname.startsWith("/fragrance/")) {
      return url.href;
    }
  } catch {
    // Open the watchlist when the notification has no product URL.
  }
  return app.href;
}

self.addEventListener("push", (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    payload = null;
  }
  event.waitUntil(self.registration.showNotification(payload?.title || "Montagne Stock Watch", {
    body: payload?.body || "Open your watchlist to see the latest stock.",
    icon: new URL("icon-192.png", app).href,
    data: { url: safeLink(payload?.url) },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(safeLink(event.notification.data?.url)));
});
