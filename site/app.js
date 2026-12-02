"use strict";

const $ = (selector) => document.querySelector(selector);
const views = {
  catalog: "Fragrance catalog",
  watchlist: "Your watchlist",
  history: "Stock history",
  rarity: "Hardest to catch",
  fastest: "Fastest sellouts",
};
const rankingViews = new Set(["rarity", "fastest"]);
const selloutHistory = JSON.parse($("#sellout-history")?.textContent ?? '{"products":{},"examples":{}}');
const pageSize = 16;
const watchKey = "montagne-stock-watchlist";
const watchlistSortKey = "montagne-watchlist-sort";
const noticeKey = "montagne-browser-alerts";
const sort = $("#sort");

function readPreference(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function savePreference(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Continue to work in memory if this browser blocks local storage.
  }
}

const storedWatchlist = readPreference(watchKey, []);
const watched = new Set(Array.isArray(storedWatchlist) ? storedWatchlist : []);
let alerts = readPreference(noticeKey, false);
let watchlistSort = readPreference(watchlistSortKey, "availability");
let catalogSort = "availability";
let snapshot = null;
let stockFilter = "all";
let view = "catalog";
let limit = pageSize;
let loading = false;
let phoneAlertsActive = false;
const results = $("#results");
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});

function titleCase(value) {
  if (value !== value.toUpperCase()) return value;
  return value.toLocaleLowerCase().replace(/(^|[\s(/-])(\p{L}+)/gu, (_, prefix, word) => {
    if (["bdk", "edp", "lv", "mfk", "ysl", "xxv"].includes(word)) return prefix + word.toUpperCase();
    return prefix + word[0].toLocaleUpperCase() + word.slice(1);
  });
}

function normalized(term) {
  return term.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function shopLink(url) {
  const target = new URL(url);
  if (target.origin !== "https://www.montagneparfums.com" || !target.pathname.startsWith("/fragrance/")) {
    throw new Error("Invalid storefront link");
  }
  return target.href;
}

function setBadge(badge, available, timeline = false) {
  badge.textContent = available ? (timeline ? "Restocked" : "In stock") : "Sold out";
  badge.classList.toggle("available", available);
}

function formatSelloutDuration(seconds) {
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded} sec`;
  if (rounded < 600 && rounded % 60) {
    return `${Math.floor(rounded / 60)} min ${rounded % 60} sec`;
  }
  const minutes = Math.round(seconds / 60);
  return [
    [Math.floor(minutes / 1440), "d"],
    [Math.floor(minutes / 60) % 24, "h"],
    [minutes % 60, "min"],
  ].filter(([value]) => value > 0).map(([value, unit]) => `${value} ${unit}`).join(" ");
}

function fastestSellout(id) {
  return Math.min(
    selloutHistory.products[id]?.fastestSeconds ?? Infinity,
    selloutHistory.examples[id]?.seconds ?? Infinity,
  );
}

function renderWatchSellout(card, id) {
  const panel = card.querySelector(".watch-sellout");
  if (!panel) return;
  const summary = panel.querySelector(".watch-sellout-summary");
  const history = selloutHistory.products[id];
  const example = selloutHistory.examples[id];
  panel.hidden = false;
  if (history) {
    const { medianSeconds, fastestSeconds, count } = history;
    const median = formatSelloutDuration(medianSeconds);
    summary.textContent = count === 1 ? `Observed ${median} · 1 restock` : `Median ${median} · ${count} restocks`;
    if (count > 1) {
      const fastest = panel.querySelector(".watch-sellout-fastest");
      fastest.textContent = `Fastest in Monty Filters · ${formatSelloutDuration(fastestSeconds)}`;
      fastest.hidden = false;
    }
  } else {
    summary.textContent = "No median available";
  }
  if (example) {
    const detail = panel.querySelector(".watch-sellout-example");
    const source = detail.querySelector("a");
    source.href = `https://www.scent-alert.com/fragrance/${example.sourceId}`;
    source.textContent = `${formatSelloutDuration(example.seconds)} on ${example.date} · ScentAlert`;
    detail.hidden = false;
  }
}

function renderOverview() {
  if (!snapshot) return;
  const total = snapshot.products.length;
  const available = snapshot.products.filter((product) => product.available).length;
  const checked = new Date(snapshot.checked_at);
  const age = Math.max(0, Math.floor((Date.now() - checked.getTime()) / 60000));
  const stale = age >= 75;
  $("#in-stock").textContent = available;
  $("#sold-out").textContent = total - available;
  $("#total").textContent = total;
  $("#meter-fill").style.width = `${(available / total) * 100}%`;
  $("#signal-label").textContent = stale ? "Older snapshot" : "Snapshot ready";
  $(".signal").classList.toggle("stale", stale);
  $("#checked").textContent = `Last checked ${dateFormat.format(checked)}`;
}

function renderEmpty(message) {
  const empty = document.createElement("p");
  empty.className = "empty";
  empty.textContent = message;
  results.append(empty);
}

function updateWatchButton(button, id, name) {
  const saved = watched.has(id);
  button.setAttribute("aria-pressed", String(saved));
  button.setAttribute("aria-label", `Watch ${name}`);
  button.title = saved ? "Remove from watchlist" : "Add to watchlist";
  button.firstElementChild.textContent = saved ? "★" : "☆";
}

function productCard(product) {
  const card = $("#product-template").content.cloneNode(true);
  const name = titleCase(product.name);
  const url = shopLink(product.url);
  const link = card.querySelector(".product-link");
  const imageLink = card.querySelector(".product-image");
  const image = imageLink.querySelector("img");
  const inspiration = card.querySelector(".inspiration");
  link.href = url;
  link.textContent = name;
  imageLink.href = url;
  imageLink.setAttribute("aria-label", `View ${name} at Montagne`);
  if (product.image) {
    const source = new URL(product.image);
    if (source.origin === "https://images.squarespace-cdn.com") {
      source.searchParams.set("format", "300w");
      image.src = source.href;
      image.addEventListener("error", () => { image.hidden = true; });
    }
  }
  image.hidden = !image.hasAttribute("src");
  card.querySelector(".price").textContent = product.price;
  inspiration.textContent = product.inspired_by ? `Inspired by ${titleCase(product.inspired_by)}` : "";
  inspiration.hidden = !product.inspired_by;
  if (view === "watchlist") renderWatchSellout(card, product.id);
  setBadge(card.querySelector(".badge"), product.available);
  const button = card.querySelector(".watch");
  button.dataset.productId = product.id;
  updateWatchButton(button, product.id, name);
  button.addEventListener("click", () => {
    if (watched.has(product.id)) watched.delete(product.id);
    else watched.add(product.id);
    savePreference(watchKey, Array.from(watched));
    document.dispatchEvent(new Event("stockwatch:watchlist"));
    if (view === "watchlist") {
      const nearby = Array.from(results.querySelectorAll(".watch"));
      const next = nearby[nearby.indexOf(button) + 1] || nearby[nearby.indexOf(button) - 1];
      renderResults();
      if (next) {
        results.querySelector(`[data-product-id="${CSS.escape(next.dataset.productId)}"]`)?.focus();
      } else {
        $("#search").focus();
      }
    } else {
      updateWatchButton(button, product.id, name);
      $("#watch-count").textContent = watched.size;
    }
  });
  return card;
}

function renderProducts(products) {
  const terms = normalized($("#search").value.trim()).split(/\s+/).filter(Boolean);
  const formatPrice = (price) => Number(price.replace(/[^\d.]/g, ""));
  const compareName = (first, second) => first.name.localeCompare(second.name);
  const sorted = {
    availability: (first, second) => Number(second.available) - Number(first.available) || compareName(first, second),
    name: compareName,
    price: (first, second) => formatPrice(first.price) - formatPrice(second.price) || compareName(first, second),
    sellout: (first, second) => {
      const firstTime = fastestSellout(first.id);
      const secondTime = fastestSellout(second.id);
      return firstTime === secondTime ? compareName(first, second) : firstTime - secondTime;
    },
  };
  const matching = products.filter((product) =>
    (view !== "watchlist" || watched.has(product.id)) &&
    (stockFilter === "all" || product.available === (stockFilter === "available")) &&
    terms.every((term) => normalized(product.title).includes(term))
  ).sort(sorted[sort.value]);
  if (!matching.length) {
    renderEmpty(view === "watchlist" && !watched.size
      ? "Your watchlist is empty. Use the star on a catalog card to save a fragrance."
      : "No fragrances match these filters.");
  }
  results.append(...matching.slice(0, limit).map(productCard));
  return matching.length;
}

function renderHistory(events) {
  const matching = events.filter((event) => !$("#only-watched").checked || watched.has(event.id));
  if (!matching.length) {
    renderEmpty($("#only-watched").checked
      ? "No stock changes recorded for your watchlist yet."
      : "No stock changes recorded yet. Check back after the tracker observes a restock or sellout.");
    return 0;
  }
  const list = document.createElement("ul");
  for (const event of matching.slice(0, limit)) {
    const row = document.createElement("li");
    const badge = document.createElement("span");
    badge.className = "badge";
    setBadge(badge, event.available, true);
    const link = document.createElement("a");
    link.href = shopLink(event.url);
    link.textContent = titleCase(event.name);
    link.target = "_blank";
    link.rel = "noopener";
    const time = document.createElement("time");
    time.dateTime = event.at;
    time.textContent = dateFormat.format(new Date(event.at));
    row.append(badge, link, time);
    list.append(row);
  }
  results.append(list);
  return matching.length;
}

function renderResults() {
  const focused = document.activeElement?.dataset.productId;
  $("#watch-count").textContent = watched.size;
  const selloutNote = $("#watchlist-sellout-note");
  if (selloutNote) selloutNote.hidden = view !== "watchlist" || !watched.size;
  const selloutSortNote = $("#sellout-sort-note");
  if (selloutSortNote) selloutSortNote.hidden = sort.value !== "sellout";
  results.replaceChildren();
  results.classList.toggle("timeline", view === "history");
  $("#show-more").hidden = true;
  $("#result-count").textContent = "";
  if (rankingViews.has(view)) return;
  if (!snapshot) {
    renderEmpty("The catalog will appear after the first successful stock check.");
    return;
  }
  const history = view === "history";
  const count = history ? renderHistory(snapshot.events) : renderProducts(snapshot.products);
  const noun = history ? "stock change" : "fragrance";
  $("#result-count").textContent = count > limit
    ? `Showing ${limit} of ${count} ${noun}s`
    : `${count} ${noun}${count === 1 ? "" : "s"}`;
  $("#show-more").hidden = count <= limit;
  if (focused) results.querySelector(`[data-product-id="${CSS.escape(focused)}"]`)?.focus();
}

function syncAlertsButton() {
  const supported = "Notification" in window;
  $("#notifications").hidden = view !== "watchlist" || !supported || phoneAlertsActive;
  $("#notifications").textContent = alerts && supported && Notification.permission === "granted"
    ? "Turn off browser alerts" : "Enable browser alerts";
}

function changeView() {
  view = Object.hasOwn(views, location.hash.slice(1)) ? location.hash.slice(1) : "catalog";
  const ranking = rankingViews.has(view);
  const restocks = view === "history" || ranking;
  const isWatchlist = view === "watchlist";
  const selloutOption = sort.querySelector('option[value="sellout"]');
  if (selloutOption) {
    selloutOption.hidden = !isWatchlist;
    selloutOption.disabled = !isWatchlist;
  }
  sort.value = isWatchlist ? watchlistSort : catalogSort;
  if (!sort.value) sort.value = "availability";
  limit = pageSize;
  stockFilter = "all";
  $("#search").value = "";
  for (const tab of document.querySelectorAll("[data-view]")) {
    if (tab.dataset.view === (restocks ? "history" : view)) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  for (const link of document.querySelectorAll("[data-history-view]")) {
    if (link.dataset.historyView === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  for (const filter of document.querySelectorAll("[data-stock]")) {
    filter.setAttribute("aria-pressed", String(filter.dataset.stock === "all"));
  }
  $("#collection-title").textContent = views[view];
  $("#catalog-tools").hidden = restocks;
  $("#history-views").hidden = !restocks;
  $("#rarity-panel").hidden = view !== "rarity";
  $("#fastest-panel").hidden = view !== "fastest";
  $("#history-tools").hidden = view !== "history";
  $("#result-count").hidden = ranking;
  results.hidden = ranking;
  $("#notification-status").hidden = true;
  syncAlertsButton();
  renderResults();
}

function notifyRestocks(next) {
  if (!snapshot || !alerts || phoneAlertsActive || !("Notification" in window) || Notification.permission !== "granted") return;
  for (const event of next.events) {
    if (!event.available || !watched.has(event.id) || new Date(event.at) <= new Date(snapshot.checked_at)) continue;
    try {
      const notification = new Notification(`${titleCase(event.name)} is back in stock`, {
        body: "View the fragrance at Montagne Parfums.",
        tag: `montagne-${event.id}-${event.at}`,
      });
      notification.onclick = () => {
        window.open(shopLink(event.url), "_blank", "noopener");
        notification.close();
      };
    } catch {
      // Some mobile browsers require a service worker to show notifications.
      return;
    }
  }
}

async function readSnapshot() {
  if (loading) return;
  loading = true;
  const notice = $("#data-notice");
  try {
    const response = await fetch("stock.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`);
    const next = await response.json();
    if (!next.products?.length || !Array.isArray(next.events) || !Number.isFinite(Date.parse(next.checked_at))) {
      throw new Error("Invalid snapshot");
    }
    const changed = !snapshot || next.checked_at !== snapshot.checked_at;
    if (changed) {
      notifyRestocks(next);
      snapshot = next;
      renderResults();
    }
    renderOverview();
    notice.hidden = true;
  } catch {
    notice.textContent = snapshot
      ? "Couldn’t load a newer snapshot. Showing the last successful check."
      : "The stock snapshot is unavailable. The dashboard will try again shortly.";
    notice.hidden = false;
    if (!snapshot) $("#signal-label").textContent = "Unavailable";
  } finally {
    loading = false;
  }
}

for (const filter of document.querySelectorAll("[data-stock]")) {
  filter.addEventListener("click", () => {
    stockFilter = filter.dataset.stock;
    document.querySelector("[data-stock][aria-pressed=true]").setAttribute("aria-pressed", "false");
    filter.setAttribute("aria-pressed", "true");
    limit = pageSize;
    renderResults();
  });
}
sort.addEventListener("change", () => {
  if (view === "watchlist") {
    watchlistSort = sort.value;
    savePreference(watchlistSortKey, watchlistSort);
  } else {
    catalogSort = sort.value;
  }
  limit = pageSize;
  renderResults();
});
for (const field of ["#search", "#only-watched"]) {
  $(field).addEventListener(field === "#search" ? "input" : "change", () => {
    limit = pageSize;
    renderResults();
  });
}
$("#show-more").addEventListener("click", () => {
  const nextIndex = limit;
  limit += pageSize;
  renderResults();
  results.querySelectorAll(view === "history" ? "li a" : ".product-link")[nextIndex]?.focus();
});
$("#notifications").addEventListener("click", async () => {
  const status = $("#notification-status");
  try {
    if (alerts && Notification.permission === "granted") {
      alerts = false;
      status.textContent = "Browser alerts are off.";
    } else {
      alerts = await Notification.requestPermission() === "granted";
      status.textContent = alerts
        ? "You’ll get restock alerts for saved fragrances while this dashboard is open."
        : "Allow notifications for this site in your browser to receive restock alerts.";
    }
    savePreference(noticeKey, alerts);
    syncAlertsButton();
  } catch {
    status.textContent = "This browser couldn’t enable alerts.";
  }
  status.hidden = false;
});

window.addEventListener("hashchange", changeView);
document.addEventListener("stockwatch:phone-alerts", (event) => {
  phoneAlertsActive = event.detail;
  syncAlertsButton();
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) readSnapshot(); });
changeView();
readSnapshot();
setInterval(readSnapshot, 30000);
