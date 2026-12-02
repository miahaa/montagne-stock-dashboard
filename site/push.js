"use strict";

(() => {
  const panel = document.querySelector("#phone-alerts");
  const form = panel.querySelector("form");
  const input = panel.querySelector("input");
  const pairField = panel.querySelector(".pair-field");
  const enable = panel.querySelector("[type=submit]");
  const test = panel.querySelector("#phone-test");
  const disable = panel.querySelector("#phone-disable");
  const help = panel.querySelector(".phone-help");
  const status = panel.querySelector("[role=status]");
  const prefsKey = "montagne-phone-push";
  const encode = new TextEncoder();
  let preferences = readStorage(prefsKey, {});
  let registration;
  let applicationServerKey;
  let pairingFingerprint;
  let verifiedCode;
  let subscription;
  let sending = false;

  function readStorage(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function save(next) {
    preferences = next;
    localStorage.setItem(prefsKey, JSON.stringify(next));
  }

  function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromBase64url(text) {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  }

  async function derive(label, secret) {
    const prefix = encode.encode(`montagne:${label}:v1:`);
    const input = new Uint8Array(prefix.length + secret.length);
    input.set(prefix);
    input.set(secret, prefix.length);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  }

  async function publish(update) {
    const secret = fromBase64url(update.code.slice(3));
    const [keyBytes, topicBytes] = await Promise.all([derive("payload", secret), derive("relay", secret)]);
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const topic = Array.from(topicBytes.subarray(0, 20), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const storedWatchlist = readStorage("montagne-stock-watchlist", []);
    const payload = encode.encode(JSON.stringify({
      device: update.device,
      revision: update.revision,
      test: update.test,
      subscription: update.enabled ? subscription?.toJSON() : null,
      watchlist: update.enabled && Array.isArray(storedWatchlist) ? storedWatchlist.slice().sort() : [],
    }));
    let content = payload;
    let format = 0;
    if ("CompressionStream" in window) {
      const reader = new Blob([payload]).stream().pipeThrough(new CompressionStream("gzip"));
      const compressed = new Uint8Array(await new Response(reader).arrayBuffer());
      if (compressed.length < payload.length) {
        content = compressed;
        format = 1;
      }
    }
    const plaintext = new Uint8Array(content.length + 1);
    plaintext[0] = format;
    plaintext.set(content, 1);
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: encode.encode("montagne-push-v1") }, key, plaintext
    ));
    const packet = base64url(new Uint8Array([...nonce, ...cipher]));
    if (packet.length > 4096) throw new Error("The watchlist is too large to sync.");
    const response = await fetch(`https://ntfy.sh/stockroom-${topic}`, {
      method: "POST", headers: { "Content-Type": "text/plain", "Firebase": "no" },
      body: packet, keepalive: true, credentials: "omit", referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error("Phone settings could not be synced.");
  }

  function syncControls() {
    const active = preferences.enabled && Boolean(subscription);
    form.hidden = !registration || active;
    pairField.hidden = Boolean(preferences.code);
    test.hidden = !active;
    disable.hidden = !active;
    document.dispatchEvent(new CustomEvent("stockwatch:phone-alerts", { detail: Boolean(active) }));
  }

  async function flush() {
    if (sending || (preferences.enabled && !subscription)) return;
    sending = true;
    try {
      while (preferences.dirty) {
        const update = preferences;
        await publish(update);
        if (preferences.revision !== update.revision) continue;
        save({ ...update, dirty: false });
        if (!update.enabled) status.textContent = "Phone alerts are off.";
        else if (update.test === update.revision) {
          status.textContent = "Test queued. It should arrive after the next cloud stock check.";
        } else {
          status.textContent = "Phone alerts are on. Watchlist changes apply at the next stock check.";
        }
      }
    } catch {
      status.textContent = "Phone settings are waiting to sync. They’ll retry when you reopen the dashboard or tap Send a test.";
    } finally {
      sending = false;
    }
  }

  function queueUpdate(sendTest = false) {
    const revision = Math.max(Date.now(), (preferences.revision || 0) + 1);
    save({ ...preferences, revision, dirty: true, test: sendTest ? revision : (preferences.test || 0) });
    status.textContent = "Syncing phone settings…";
    flush();
  }

  async function initialize() {
    const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
    if (appleMobile && !installed) {
      help.textContent = "On iPhone or iPad, use Share → Add to Home Screen, then open Stockroom from its icon.";
      return;
    }
    if (!isSecureContext || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      help.textContent = "Open the dashboard in a browser that supports phone push notifications.";
      return;
    }
    try {
      const [config] = await Promise.all([
        fetch("push-config.json").then((response) => {
          if (!response.ok) throw new Error("Phone alerts are unavailable.");
          return response.json();
        }),
        navigator.serviceWorker.register("./sw.js", { scope: "./" }),
      ]);
      applicationServerKey = fromBase64url(config.applicationServerKey);
      pairingFingerprint = config.pairingFingerprint;
      registration = await navigator.serviceWorker.ready;
      subscription = await registration.pushManager.getSubscription();
      syncControls();
      status.textContent = preferences.enabled && subscription ? "Phone alerts are on." : "";
      flush();
    } catch {
      help.textContent = "Phone alerts couldn’t load. Refresh the dashboard to try again.";
    }
  }

  input.addEventListener("input", async () => {
    const code = input.value.trim();
    verifiedCode = undefined;
    if (!/^SW-[A-Za-z0-9_-]{22}$/.test(code)) return;
    const fingerprint = base64url(await derive("verify", fromBase64url(code.slice(3))));
    if (input.value.trim() === code && fingerprint === pairingFingerprint) verifiedCode = code;
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = preferences.code || input.value.trim();
    if (!preferences.code && (!verifiedCode || verifiedCode !== code)) {
      status.textContent = "Enter the pairing code for this Stockroom.";
      return;
    }
    enable.disabled = true;
    try {
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      save({ ...preferences, code, enabled: true, device: preferences.device || crypto.randomUUID() });
      input.value = "";
      syncControls();
      queueUpdate(true);
    } catch {
      status.textContent = "Couldn’t enable phone alerts. Check notification permissions for Stockroom and try again.";
    } finally {
      enable.disabled = false;
    }
  });
  test.addEventListener("click", () => queueUpdate(true));
  disable.addEventListener("click", async () => {
    disable.disabled = true;
    try {
      await subscription.unsubscribe();
      subscription = null;
      save({ ...preferences, enabled: false });
      syncControls();
      queueUpdate();
    } catch {
      status.textContent = "Couldn’t turn off phone alerts. Try again or disable notifications in your browser settings.";
    } finally {
      disable.disabled = false;
    }
  });
  document.addEventListener("stockwatch:watchlist", () => {
    if (preferences.enabled && subscription) queueUpdate();
  });
  window.addEventListener("online", flush);
  window.addEventListener("hashchange", () => { panel.hidden = location.hash !== "#watchlist"; });
  panel.hidden = location.hash !== "#watchlist";
  initialize();
})();
