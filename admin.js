const WEBP_QUALITY = 0.8;
const JPEG_QUALITY = 0.88;
const PRODUCT_CARD_RESIZE_MAX = 768;
const BUCKET = (window.LIOR_SUPABASE_CONFIG && window.LIOR_SUPABASE_CONFIG.STORAGE_BUCKET) || "site-images";
const PRODUCT_SERIES_OPTIONS = [
  { value: "series_1", label: "סדרה 1", tabLabel: "סדרה ראשונה" },
  { value: "series_2", label: "סדרה 2", tabLabel: "סדרה שנייה" },
  { value: "series_3", label: "סדרה 3", tabLabel: "סדרה שלישית" },
  { value: "none", label: "ללא סדרה", tabLabel: "ללא סדרה" }
];
const PRODUCT_SERIES_VALUES = PRODUCT_SERIES_OPTIONS.map((option) => option.value);

let adminProductsCache = [];

const ADMIN_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ADMIN_LAST_ACTIVITY_KEY = "liorAdminLastActivity";
const ADMIN_IDLE_LOCK_MESSAGE = "האדמין ננעל לאחר 15 דקות ללא פעילות. יש להתחבר מחדש.";
const ADMIN_ACTIVITY_MOUSEMOVE_THROTTLE_MS = 1000;
const ADMIN_ACTIVITY_SCROLL_THROTTLE_MS = 2000;

const ADMIN_ACTIVITY_EVENT_OPTS = { capture: true, passive: true };

const DEFAULT_ADMIN_USERS = [
  { username: "lior", email: "lior.patisserie@outlook.com" },
  { username: "tomer", email: "tomer@lior-patisserie.com" }
];

function normalizeAdminUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizeAdminEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function configuredAdminUsers() {
  const configured = window.LIOR_SUPABASE_CONFIG && Array.isArray(window.LIOR_SUPABASE_CONFIG.ADMIN_USERS)
    ? window.LIOR_SUPABASE_CONFIG.ADMIN_USERS
    : DEFAULT_ADMIN_USERS;

  return configured
    .map((user) => ({
      username: normalizeAdminUsername(user && user.username),
      email: normalizeAdminEmail(user && user.email)
    }))
    .filter((user) => user.username && user.email);
}

function adminEmailForUsername(username) {
  const normalizedUsername = normalizeAdminUsername(username);
  const user = configuredAdminUsers().find((candidate) => candidate.username === normalizedUsername);
  return user ? user.email : "";
}

function isAllowedAdminEmail(email) {
  const normalizedEmail = normalizeAdminEmail(email);
  return Boolean(normalizedEmail && configuredAdminUsers().some((user) => user.email === normalizedEmail));
}

let adminIdleTimeoutId = null;
let adminIdleListenersAttached = false;
let adminIdleTracking = false;
let adminIdleMouseThrottleAt = 0;
let adminIdleScrollThrottleAt = 0;
let adminIdleLocking = false;

function onAdminWindowActivity(event) {
  if (!adminIdleTracking || adminIdleLocking) return;
  if (event && event.type === "mousemove") {
    const now = Date.now();
    if (now - adminIdleMouseThrottleAt < ADMIN_ACTIVITY_MOUSEMOVE_THROTTLE_MS) return;
    adminIdleMouseThrottleAt = now;
  }
  if (event && event.type === "scroll") {
    const now = Date.now();
    if (now - adminIdleScrollThrottleAt < ADMIN_ACTIVITY_SCROLL_THROTTLE_MS) return;
    adminIdleScrollThrottleAt = now;
  }
  resetAdminIdleTimer();
}

function attachAdminIdleListeners() {
  if (adminIdleListenersAttached) return;
  const types = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"];
  types.forEach((type) => {
    window.addEventListener(type, onAdminWindowActivity, ADMIN_ACTIVITY_EVENT_OPTS);
  });
  adminIdleListenersAttached = true;
}

function detachAdminIdleListeners() {
  if (!adminIdleListenersAttached) return;
  const types = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"];
  types.forEach((type) => {
    window.removeEventListener(type, onAdminWindowActivity, ADMIN_ACTIVITY_EVENT_OPTS);
  });
  adminIdleListenersAttached = false;
}

function clearAdminPasswordField() {
  const input = document.getElementById("adminPassword");
  if (input) input.value = "";
}

function resetAdminIdleTimer() {
  if (!adminIdleTracking || adminIdleLocking) return;
  sessionStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()));
  if (adminIdleTimeoutId !== null) {
    clearTimeout(adminIdleTimeoutId);
    adminIdleTimeoutId = null;
  }
  adminIdleTimeoutId = window.setTimeout(() => {
    adminIdleTimeoutId = null;
    lockAdminDueToInactivity();
  }, ADMIN_IDLE_TIMEOUT_MS);
}

function startAdminIdleTimer() {
  adminIdleTracking = true;
  adminIdleLocking = false;
  attachAdminIdleListeners();
  resetAdminIdleTimer();
}

function stopAdminIdleTimer() {
  adminIdleTracking = false;
  if (adminIdleTimeoutId !== null) {
    clearTimeout(adminIdleTimeoutId);
    adminIdleTimeoutId = null;
  }
  detachAdminIdleListeners();
}

async function lockAdminDueToInactivity() {
  if (adminIdleLocking) return;
  adminIdleLocking = true;
  stopAdminIdleTimer();

  try {
    await client().auth.signOut();
  } catch {
  }

  sessionStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY);
  clearAdminPasswordField();
  closeProductDrawer();
  const logoutBtn = document.getElementById("logoutButton");
  if (logoutBtn) logoutBtn.classList.add("hidden");
  showLoginScreen();
  showLoginError(ADMIN_IDLE_LOCK_MESSAGE);
  adminIdleLocking = false;
}

function client() {
  const supabaseClient = window.getLiorSupabaseClient ? window.getLiorSupabaseClient() : null;
  if (!supabaseClient) throw new Error("חסרים SUPABASE_URL או SUPABASE_ANON_KEY בקובץ supabase-config.js");
  return supabaseClient;
}

/** Resolve admin/public display URL without falling back to deleted local product folders. */
function adminMediaPreviewUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (typeof window.normalizeImagePath === "function") return window.normalizeImagePath(s);
  if (/^https?:\/\//i.test(s) || s.startsWith("//") || s.startsWith("/")) return s;
  if (/^(assets|images|attached_assets)\//i.test(s)) return s;
  return "";
}

/**
 * Resolve image refs for admin previews (normalizeImagePath via adminMediaPreviewUrl).
 * Full Supabase/https URLs pass through; local filenames and paths are normalized.
 * @param {string} url - raw DB value
 * @param {{ whenEmpty?: string }} [opts] - default whenEmpty is assets/logo.png (settings); use "" for product/grid shells (text placeholder only).
 */
function adminPreviewSrc(url, opts) {
  const whenEmpty =
    opts && typeof opts === "object" && opts.whenEmpty !== undefined ? opts.whenEmpty : "assets/logo.png";
  const raw = String(url || "").trim();
  if (!raw) return whenEmpty;
  const resolved = adminMediaPreviewUrl(raw);
  return resolved || whenEmpty;
}

function getAdminPreviewShellRaw(shell) {
  if (!shell) return "";
  const row = shell.closest(".product-row, .feature-row, .product-drawer-form");
  if (shell.dataset.previewField) {
    const tools = shell.closest(".image-tools");
    const primary = tools?.querySelector(`[data-field="${shell.dataset.previewField}"]`);
    let raw = primary ? primary.value.trim() : "";
    if (!raw && shell.dataset.previewFallbackField) {
      const fb = row?.querySelector(`[data-field="${shell.dataset.previewFallbackField}"]`);
      if (fb) raw = fb.value.trim();
    }
    return raw;
  }
  if (shell.dataset.settingPreview) {
    const input = shell.closest("label")?.querySelector(`[data-setting="${shell.dataset.settingPreview}"]`);
    return input ? input.value.trim() : "";
  }
  return "";
}


function productStorageSegmentForField(field) {
  if (field === "image_url") return "products/full/";
  if (field === "card_image_url") return "products/cards/";
  return "";
}

function isAllowedProductStorageUrl(value, field) {
  const raw = String(value || "").trim().replace(/\\/g, "/");
  if (!raw) return true;
  const segment = productStorageSegmentForField(field);
  if (!segment) return true;
  const lower = raw.toLowerCase();
  const normalizedSegment = segment.toLowerCase();
  if (lower.startsWith(normalizedSegment)) return true;
  if (/^https?:\/\//i.test(raw) || raw.startsWith("//")) {
    return lower.includes(`/storage/v1/object/public/${BUCKET.toLowerCase()}/${normalizedSegment}`);
  }
  return false;
}

function sanitizeProductImagePayload(payload) {
  ["image_url", "card_image_url"].forEach((field) => {
    const value = String(payload[field] || "").trim();
    payload[field] = isAllowedProductStorageUrl(value, field) ? value : "";
  });
  return payload;
}

function syncImageToolState(tools) {
  if (!tools) return;
  const hasImage = Boolean(
    String(tools.querySelector('[data-field="image_url"]')?.value || "").trim() ||
    String(tools.querySelector('[data-field="card_image_url"]')?.value || "").trim()
  );
  tools.classList.toggle("has-managed-image", hasImage);
  tools.querySelectorAll("[data-remove-product-image]").forEach((btn) => {
    btn.hidden = !hasImage;
  });
}

function showImageToolStatus(tools, message = "", ok = true) {
  if (!tools) return;
  const status = tools.querySelector("[data-image-status]");
  if (!status) return;
  status.textContent = message;
  status.className = `admin-image-status${message ? " is-visible" : ""} ${ok ? "ok" : "error"}`;
}

function syncAdminPreviewShell(shell) {
  if (!shell) return;
  const img = shell.querySelector(".preview");
  const ph = shell.querySelector(".admin-preview-placeholder");
  if (!img || !ph) return;

  const raw = getAdminPreviewShellRaw(shell);
  const url = adminPreviewSrc(raw, { whenEmpty: "" });
  const tools = shell.closest(".image-tools");
  syncImageToolState(tools);

  img.loading = img.loading || "lazy";
  img.decoding = img.decoding || "async";
  img.onload = null;
  img.onerror = null;

  if (!url) {
    img.removeAttribute("src");
    img.alt = "";
    shell.classList.remove("has-image", "is-loading");
    ph.hidden = false;
    return;
  }

  img.onload = function () {
    shell.classList.remove("is-loading");
    if (img.naturalWidth > 0) {
      shell.classList.add("has-image");
      ph.hidden = true;
    }
  };
  img.onerror = function () {
    img.removeAttribute("src");
    shell.classList.remove("has-image", "is-loading");
    ph.hidden = false;
  };

  ph.hidden = true;

  if (img.getAttribute("src") === url) {
    shell.classList.toggle("is-loading", !img.complete);
    shell.classList.add("has-image");
    return;
  }

  shell.classList.add("has-image", "is-loading");
  img.src = url;
}

function initAdminPreviewShells(root) {
  const el = root && root.querySelectorAll ? root : document;
  el.querySelectorAll(".admin-preview-shell").forEach(syncAdminPreviewShell);
  el.querySelectorAll(".image-tools").forEach(syncImageToolState);
}

function showNotice(scope, message, ok = true) {
  document.querySelectorAll(`[data-notice="${scope}"]`).forEach((el) => {
    el.textContent = message;
    el.className = `notice is-visible ${ok ? "ok" : "error"}`;
  });
}

const PRODUCT_DUPLICATE_NAME_MESSAGE = "כבר קיים מוצר בשם הזה";

function isDuplicateProductNameError(error) {
  if (!error) return false;
  const code = String(error.code || "");
  const message = String(error.message || "").toLowerCase();
  const details = String(error.details || "").toLowerCase();
  const hint = String(error.hint || "").toLowerCase();
  const combined = `${message} ${details} ${hint}`;
  return (
    code === "23505" ||
    (combined.includes("duplicate key") &&
      (combined.includes("products_name_unique") || combined.includes("products_name_key") || combined.includes("name")))
  );
}

function friendlyProductSaveError(error) {
  if (isDuplicateProductNameError(error)) return new Error(PRODUCT_DUPLICATE_NAME_MESSAGE);
  return error;
}

function showUploadMessage(message, ok = false) {
  const visibleNotice = Array.from(document.querySelectorAll(".notice")).find((el) => el.classList.contains("is-visible"));
  if (visibleNotice) {
    visibleNotice.textContent = message;
    visibleNotice.className = `notice is-visible ${ok ? "ok" : "error"}`;
    return;
  }
  const loginNotice = document.getElementById("loginNotice");
  if (loginNotice) {
    loginNotice.textContent = message;
    loginNotice.className = `notice admin-login-notice is-visible ${ok ? "ok" : "error"}`;
  }
}

function showLoginError(message) {
  const notice = document.getElementById("loginNotice");
  if (!notice) return;
  notice.textContent = message;
  notice.className = "notice admin-login-notice is-visible error";
}

function showAdminApp() {
  document.getElementById("loginCard").classList.add("hidden");
  document.getElementById("adminApp").classList.remove("hidden");
  closeAdminSectionPanels();
}


function closeAdminSectionPanels() {
  document.querySelectorAll(".admin-section-panel").forEach((panel) => {
    panel.hidden = true;
    panel.classList.remove("is-active");
  });
  document.querySelectorAll("[data-admin-section-card]").forEach((card) => {
    card.setAttribute("aria-expanded", "false");
  });
}

function openAdminSectionPanel(panelId) {
  const panel = document.getElementById(panelId);
  if (!panel) return;
  closeProductDrawer();
  closeAdminSectionPanels();
  panel.hidden = false;
  panel.classList.add("is-active");
  document.querySelector(`[data-admin-section-card="${CSS.escape(panelId)}"]`)?.setAttribute("aria-expanded", "true");
  panel.scrollIntoView({ block: "start", behavior: "smooth" });
}

function resetAdminSectionMenu() {
  closeAdminSectionPanels();
  document.querySelector(".admin-domain-menu")?.scrollIntoView({ block: "start", behavior: "smooth" });
}

function showLoginScreen() {
  closeAdminSectionPanels();
  document.getElementById("adminApp").classList.add("hidden");
  document.getElementById("loginCard").classList.remove("hidden");
  const logoutBtn = document.getElementById("logoutButton");
  if (logoutBtn) logoutBtn.classList.add("hidden");
  const notice = document.getElementById("loginNotice");
  if (notice) notice.className = "notice admin-login-notice error";
}

function cleanFileName(name) {
  const base = String(name || "image")
    .toLowerCase()
    .replace(/\.[^.]+$/, "")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "image";
  return `${base}-${new Date().toISOString().replace(/[^0-9]/g, "")}.webp`;
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("לא ניתן לקרוא את קובץ התמונה"));
    img.src = URL.createObjectURL(file);
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

async function imageToWebPBlob(image, maxWidth) {
  const naturalW = image.naturalWidth || image.width;
  const naturalH = image.naturalHeight || image.height;
  if (!naturalW) return null;
  const w = Math.min(naturalW, Number(maxWidth) || naturalW);
  const h = Math.round(naturalH * (w / naturalW));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(image, 0, 0, w, h);

  const webpBlob = await canvasToBlob(canvas, "image/webp", WEBP_QUALITY);
  if (!webpBlob || webpBlob.type !== "image/webp") return null;
  return webpBlob;
}

async function imageToJpegBlob(image, maxWidth) {
  const naturalW = image.naturalWidth || image.width;
  const naturalH = image.naturalHeight || image.height;
  if (!naturalW) return null;
  const w = Math.min(naturalW, Number(maxWidth) || naturalW);
  const h = Math.round(naturalH * (w / naturalW));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(image, 0, 0, w, h);
  return canvasToBlob(canvas, "image/jpeg", JPEG_QUALITY);
}


async function convertImageToWebP(file, maxWidth) {
  const image = await readImage(file);
  const webpBlob = await imageToWebPBlob(image, maxWidth);
  URL.revokeObjectURL(image.src);

  if (!webpBlob) {
    showUploadMessage("הדפדפן לא תומך בהמרה ל־WebP. הקובץ המקורי יועלה כגיבוי בלבד.", false);
    return { blob: file, extension: file.name.split(".").pop() || "image", contentType: file.type || "application/octet-stream" };
  }

  return { blob: webpBlob, extension: "webp", contentType: "image/webp" };
}

async function uploadBlobToBucket(path, blob, contentType) {
  const { error } = await client().storage.from(BUCKET).upload(path, blob, {
    contentType,
    cacheControl: "31536000",
    upsert: false
  });
  if (error) throw error;
  const { data } = client().storage.from(BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/** Full-size and card product JPGs saved in the Supabase product folders. */
async function uploadProductImagesToSupabase(file, fullMaxWidth) {
  if (!file) return { fullUrl: "", cardUrl: "" };
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || "")) {
    throw new Error("ניתן להעלות רק PNG, JPG, JPEG או WEBP");
  }

  const image = await readImage(file);
  const maxFull = Number(fullMaxWidth) || 1280;
  const fullBlob = await imageToJpegBlob(image, maxFull);
  const cardBlob = await imageToJpegBlob(image, PRODUCT_CARD_RESIZE_MAX);
  URL.revokeObjectURL(image.src);

  if (!fullBlob || !cardBlob) throw new Error("לא ניתן לעבד את קובץ התמונה");

  const base = String(file.name || "product")
    .toLowerCase()
    .replace(/\.[^.]+$/i, "")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "product";
  const stamp = Date.now();
  const fileName = `${base}-${stamp}.jpg`;

  const fullUrl = await uploadBlobToBucket(`products/full/${fileName}`, fullBlob, "image/jpeg");
  const cardUrl = await uploadBlobToBucket(`products/cards/${fileName}`, cardBlob, "image/jpeg");
  return { fullUrl, cardUrl };
}

async function uploadImageAsWebP(file, folder, maxWidth) {
  if (!file) return "";
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || "")) {
    throw new Error("ניתן להעלות רק PNG, JPG, JPEG או WEBP");
  }

  const converted = await convertImageToWebP(file, maxWidth);
  const finalName = converted.extension === "webp" ? cleanFileName(file.name) : `${cleanFileName(file.name).replace(/\.webp$/, "")}.${converted.extension}`;
  const path = `${folder || "uploads"}/${finalName}`;
  const { error } = await client().storage.from(BUCKET).upload(path, converted.blob, {
    contentType: converted.contentType,
    cacheControl: "31536000",
    upsert: false
  });
  if (error) throw error;

  const { data } = client().storage.from(BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

function currentHandmadeMode(root = document) {
  const selected = root.querySelector('[data-setting="handmade_content_mode"]:checked');
  return selected && selected.value === "general" ? "general" : "personal";
}

function syncHandmadeAdminFields(root = document) {
  const panel = root.querySelector ? root : document;
  const mode = currentHandmadeMode(panel);
  panel.querySelectorAll("[data-handmade-fields]").forEach((section) => {
    section.hidden = section.dataset.handmadeFields !== mode;
  });
  panel.querySelectorAll(".admin-choice-option").forEach((option) => {
    const radio = option.querySelector('[data-setting="handmade_content_mode"]');
    option.classList.toggle("is-active", Boolean(radio && radio.checked));
  });
}

async function loadSettings() {
  const { data, error } = await client().from("site_settings").select("key,value");
  if (error) throw error;

  const settings = (data || []).reduce((acc, row) => {
    if (row && row.key) acc[row.key] = row.value || "";
    return acc;
  }, {});

  document.querySelectorAll("[data-setting]").forEach((input) => {
    const primaryValue = settings[input.dataset.setting] || "";
    if (input.type === "radio") {
      input.checked = input.value === (primaryValue || "personal");
      return;
    }
    const mergedKey = input.dataset.mergedSetting;
    const mergedValue = mergedKey ? settings[mergedKey] || "" : "";
    input.value = [primaryValue, mergedValue].filter((value) => value.trim()).join("\n\n");
  });
  syncHandmadeAdminFields();
  document.querySelectorAll(".admin-preview-shell[data-setting-preview]").forEach(syncAdminPreviewShell);
}

const CMS_IMAGE_SETTING_KEYS = new Set(["hero_image", "hero_logo_image", "handmade_image"]);

async function saveSettings(scope = "hero-settings", root = document) {
  const inputs = Array.from(root.querySelectorAll("[data-setting]")).filter((input) => input.type !== "radio" || input.checked);
  const now = new Date().toISOString();
  const rows = inputs.flatMap((input) => {
    let value = input.value.trim();
    if (CMS_IMAGE_SETTING_KEYS.has(input.dataset.setting) && value) {
      const resolved = adminMediaPreviewUrl(value);
      if (!resolved) {
        showNotice(
          scope,
          "כתובת תמונה לא תקינה — יש להזין קישור מלא ל-Supabase Storage או להעלות תמונה מהמחשב.",
          false
        );
        return [];
      }
      value = resolved;
    }
    const row = {
      key: input.dataset.setting,
      value,
      updated_at: now
    };
    if (!input.dataset.mergedSetting) return [row];
    return [row, { key: input.dataset.mergedSetting, value: "", updated_at: now }];
  });
  if (!rows.length) return;
  const { error } = await client().from("site_settings").upsert(rows, { onConflict: "key" });
  if (error) throw error;
  showNotice(scope, "ההגדרות נשמרו בהצלחה");
}


function seriesRange(seriesIndex) {
  const index = Number(seriesIndex) || 1;
  const start = index === 1 ? 1 : index === 2 ? 10 : 19;
  const end = index === 1 ? 9 : index === 2 ? 18 : 27;
  return { start, end };
}

function legacyProductSeriesValue(product) {
  const order = Number(product && product.display_order) || 0;
  if (order >= 10 && order <= 18) return "series_2";
  if (order >= 19) return "series_3";
  if (order > 0) return "series_1";
  return "none";
}

function normalizeProductSeriesValue(value, product) {
  const raw = String(value || "").trim();
  if (PRODUCT_SERIES_VALUES.includes(raw)) return raw;
  return product ? legacyProductSeriesValue(product) : "none";
}

function getProductSeriesIndex(product) {
  const seriesValue = normalizeProductSeriesValue(product && product.product_series, product);
  if (seriesValue === "series_2") return 2;
  if (seriesValue === "series_3") return 3;
  if (seriesValue === "none") return 0;
  return 1;
}

function productSeriesLabel(product) {
  const value = normalizeProductSeriesValue(product && product.product_series, product);
  return PRODUCT_SERIES_OPTIONS.find((option) => option.value === value)?.label || "ללא סדרה";
}

function productsForSeries(seriesIndex) {
  const targetValue = seriesIndex === "none" || Number(seriesIndex) === 0 ? "none" : `series_${Number(seriesIndex) || 1}`;
  return adminProductsCache
    .filter((product) => normalizeProductSeriesValue(product && product.product_series, product) === targetValue)
    .sort((a, b) => (Number(a.display_order) || 0) - (Number(b.display_order) || 0));
}

function nextDisplayOrderForSeries(seriesIndex) {
  const { start, end } = seriesRange(seriesIndex);
  const orders = productsForSeries(seriesIndex).map((product) => Number(product.display_order) || 0);
  if (!orders.length) return start;
  const nextOrder = Math.max(...orders) + 1;
  return seriesIndex === 3 ? nextOrder : Math.min(nextOrder, end);
}

function productNoticeScopeForRoot(root) {
  const seriesValue = root?.querySelector?.('[data-field="product_series"]')?.value || root?.dataset?.productSeries || "";
  const seriesIndex = seriesValue === "none" ? 0 : (root?.dataset?.seriesIndex || getProductSeriesIndex({ product_series: seriesValue, display_order: root?.dataset?.displayOrder }));
  return seriesIndex === 0 ? "series-none-settings" : `series-${seriesIndex}-settings`;
}

function productGridCardTemplate(product) {
  const id = product.id;
  const isActive = product.is_active !== false;
  const nameRaw = String(product.name || "").trim() || "ללא שם";
  const name = escapeHtml(nameRaw);
  const priceRaw = product.price != null ? String(product.price).trim() : "";
  const priceHtml = priceRaw ? `<span class="product-grid-card-price">${escapeHtml(priceRaw)}</span>` : "";
  const hiddenBadge = isActive ? "" : `<span class="product-grid-card-badge">מוסתר</span>`;
  const seriesBadge = `<span class="product-grid-card-series">${escapeHtml(productSeriesLabel(product))}</span>`;
  return `<button type="button" class="product-grid-card${isActive ? "" : " product-grid-card--inactive"}" data-product-id="${escapeHtml(String(id))}" aria-label="עריכה: ${name}">
    <div class="product-grid-card-visual">
      <img class="product-grid-card-img" alt="" loading="lazy" decoding="async">
      <span class="product-grid-card-noimg" hidden>אין תמונה</span>
    </div>
    <div class="product-grid-card-meta">
      <span class="product-grid-card-name">${name}</span>
      ${priceHtml}
      ${seriesBadge}
      ${hiddenBadge}
    </div>
  </button>`;
}

/**
 * Tries to load a product card image with cascading fallback:
 *   card_image_url → image_url → show placeholder
 */
function loadProductCardImg(img, ph, altText, product) {
  const urls = [product.card_image_url, product.image_url]
    .map((u) => adminPreviewSrc(String(u || "").trim(), { whenEmpty: "" }))
    .filter(Boolean);

  function showPlaceholder() {
    img.onload = null;
    img.onerror = null;
    img.removeAttribute("src");
    img.classList.add("is-hidden");
    ph.hidden = false;
  }

  function tryNext(remaining) {
    if (!remaining.length) { showPlaceholder(); return; }
    const [url, ...rest] = remaining;
    if (img.getAttribute("src") === url && img.complete && img.naturalWidth > 0) {
      ph.hidden = true;
      img.classList.remove("is-hidden");
      return;
    }
    img.onload = null;
    img.onerror = null;
    img.onload = function () {
      if (img.naturalWidth > 0) {
        ph.hidden = true;
        img.classList.remove("is-hidden");
      } else {
        tryNext(rest);
      }
    };
    img.onerror = function () { tryNext(rest); };
    ph.hidden = true;
    img.classList.remove("is-hidden");
    img.alt = altText;
    img.src = url;
  }

  if (!urls.length) { showPlaceholder(); return; }
  img.alt = altText;
  tryNext(urls);
}

function hydrateProductGridCards(container) {
  container.querySelectorAll(".product-grid-card").forEach((card) => {
    const id = card.dataset.productId;
    const product = adminProductsCache.find((p) => String(p.id) === String(id));
    const img = card.querySelector(".product-grid-card-img");
    const ph = card.querySelector(".product-grid-card-noimg");
    if (!img || !ph) return;
    if (!product) {
      img.onload = null;
      img.onerror = null;
      img.removeAttribute("src");
      img.classList.add("is-hidden");
      ph.hidden = false;
      return;
    }
    loadProductCardImg(img, ph, String(product.name || ""), product);
  });
}

function refreshProductDrawerFormIfOpen() {
  const drawer = document.getElementById("productDrawer");
  if (!drawer || !drawer.classList.contains("is-open")) return;
  const form = document.getElementById("productDrawerForm");
  const id = form && form.dataset.productId;
  if (!id) return;
  const fresh = adminProductsCache.find((p) => String(p.id) === String(id));
  if (!fresh) return;
  const body = document.getElementById("productDrawerBody");
  const title = document.getElementById("productDrawerTitle");
  if (title) title.textContent = "עריכת מוצר";
  if (body) {
    body.innerHTML = productDrawerFormTemplate(fresh);
    initAdminPreviewShells(body);
  }
}

function openProductDrawer(product, seriesIndex) {
  const drawer = document.getElementById("productDrawer");
  const backdrop = document.getElementById("productDrawerBackdrop");
  const title = document.getElementById("productDrawerTitle");
  const body = document.getElementById("productDrawerBody");
  if (!drawer || !backdrop || !body || !title) return;

  let p;
  let heading;
  if (!product) {
    p = {
      id: crypto.randomUUID(),
      name: "",
      description: "",
      price: "",
      image_url: "",
      card_image_url: "",
      product_series: "none",
      display_order: 0,
      is_active: true,
      __seriesIndex: 0
    };
    heading = "מוצר חדש";
  } else {
    p = { ...product, product_series: normalizeProductSeriesValue(product.product_series, product), __seriesIndex: getProductSeriesIndex(product) };
    heading = adminProductsCache.some((x) => String(x.id) === String(product.id)) ? "עריכת מוצר" : "מוצר חדש";
  }

  title.textContent = heading;
  body.innerHTML = productDrawerFormTemplate(p);

  backdrop.hidden = false;
  drawer.hidden = false;
  backdrop.setAttribute("aria-hidden", "false");
  drawer.setAttribute("aria-hidden", "false");
  document.body.classList.add("has-product-drawer");
  requestAnimationFrame(() => {
    backdrop.classList.add("is-open");
    drawer.classList.add("is-open");
  });

  requestAnimationFrame(() => initAdminPreviewShells(body));
  setTimeout(() => body.querySelector('[data-field="name"]')?.focus(), 0);
}

function closeProductDrawer() {
  const drawer = document.getElementById("productDrawer");
  const backdrop = document.getElementById("productDrawerBackdrop");
  const body = document.getElementById("productDrawerBody");
  if (!drawer || !backdrop) return;
  backdrop.classList.remove("is-open");
  drawer.classList.remove("is-open");
  backdrop.setAttribute("aria-hidden", "true");
  drawer.setAttribute("aria-hidden", "true");
  document.body.classList.remove("has-product-drawer");
  setTimeout(() => {
    backdrop.hidden = true;
    drawer.hidden = true;
    if (body) body.innerHTML = "";
  }, 210);
}

function productDrawerFormTemplate(product = {}) {
  const id = product.id || crypto.randomUUID();
  const isActive = product.is_active !== false;
  const priceVal = product.price != null ? String(product.price) : "";
  const seriesVal = normalizeProductSeriesValue(product.product_series, product);
  const seriesOptionsHtml = PRODUCT_SERIES_OPTIONS.map((option) =>
    `<option value="${option.value}" ${seriesVal === option.value ? "selected" : ""}>${option.label}</option>`
  ).join("");
  return `<form id="productDrawerForm" class="product-drawer-form" data-product-id="${escapeHtml(String(id))}" data-display-order="${Number(product.display_order) || 0}" data-product-series="${escapeHtml(seriesVal)}" data-series-index="${Number(product.__seriesIndex) || getProductSeriesIndex(product)}" data-is-active="${isActive}">
    <div class="product-drawer-fields">
      <label class="field-label">שם הטעם <input data-field="name" value="${escapeHtml(product.name || "")}"></label>
      <label class="field-label">מחיר (אופציונלי) <input data-field="price" type="text" value="${escapeHtml(priceVal)}" placeholder="למשל 28 או ₪28"></label>
      <label class="field-label">שיוך לסדרה <select data-field="product_series">${seriesOptionsHtml}</select></label>
      <label class="field-label">מוצג באתר <select data-field="is_active"><option value="true" ${isActive ? "selected" : ""}>כן</option><option value="false" ${!isActive ? "selected" : ""}>לא</option></select></label>
      <label class="field-label wide">תיאור <textarea data-field="description" rows="4">${escapeHtml(product.description || "")}</textarea></label>
      <div class="field-label wide product-image-manager">
        <span class="field-title">תמונת מוצר</span>
        <div class="image-tools product-drawer-image-tools admin-simple-image-tools">
          <div class="admin-preview-shell" data-preview-field="card_image_url" data-preview-fallback-field="image_url">
            <img class="preview" alt="תמונה נוכחית" loading="lazy" decoding="async">
            <span class="admin-preview-placeholder">אין תמונה</span>
          </div>
          <div class="admin-image-controls">
            <div class="admin-image-actions">
              <label class="admin-button secondary admin-file-button">העלאת תמונה
                <input data-product-upload data-max-width="1280" type="file" accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp">
              </label>
              <button class="admin-button muted admin-remove-image" type="button" data-remove-product-image hidden>הסרת תמונה</button>
            </div>
            <div class="admin-image-status" data-image-status aria-live="polite"></div>
            <input type="hidden" data-field="image_url" value="${escapeHtml(product.image_url || "")}">
            <input type="hidden" data-field="card_image_url" value="${escapeHtml(product.card_image_url || "")}">
          </div>
        </div>
      </div>
    </div>
    <div class="product-drawer-actions">
      <button class="admin-button" type="button" data-save-product-drawer>שמירת מוצר</button>
    </div>
  </form>`;
}

function buildAdminSeriesProductsHtml(products, seriesIndex) {
  const isNone = seriesIndex === "none" || Number(seriesIndex) === 0;
  const label = isNone ? "ללא סדרה" : (["", "סדרה ראשונה", "סדרה שנייה", "סדרה שלישית"][Number(seriesIndex)] || "סדרה");
  const emptyText = isNone ? "אין מוצרים במאגר ללא סדרה." : "אין מוצרים בסדרה זו.";
  return `
    <div class="admin-category-group" data-category-index="${isNone ? "none" : Number(seriesIndex)}">
      <div class="admin-category-group-head">
        <span class="admin-category-group-label">${label}</span>
        <span class="admin-category-group-count">${products.length} מוצרים</span>
      </div>
      <div class="products-admin-grid admin-category-cards">
        ${products.length ? products.map(productGridCardTemplate).join("") : `<p class="hint admin-empty-hint">${emptyText}</p>`}
      </div>
    </div>
  `;
}

function renderProductsBySeries() {
  [1, 2, 3, "none"].forEach((seriesIndex) => {
    const containerId = seriesIndex === "none" ? "productsAdminNone" : `productsAdmin${seriesIndex}`;
    const container = document.getElementById(containerId);
    if (!container) return;
    const products = productsForSeries(seriesIndex);
    container.innerHTML = buildAdminSeriesProductsHtml(products, seriesIndex);
    container.querySelectorAll(".admin-category-cards").forEach(hydrateProductGridCards);
  });
  refreshProductDrawerFormIfOpen();
}

async function loadProducts() {
  const { data, error } = await client().from("products").select("*").order("display_order", { ascending: true });
  if (error) {
    showNotice("products", "שגיאה בטעינת המוצרים: " + error.message, false);
    return;
  }

  const supabaseProducts = data || [];
  adminProductsCache = supabaseProducts;
  renderProductsBySeries();
}

function updateProductInCache(payload) {
  const idx = adminProductsCache.findIndex((p) => String(p.id) === String(payload.id));
  if (idx >= 0) {
    adminProductsCache[idx] = { ...adminProductsCache[idx], ...payload };
  } else {
    adminProductsCache.push(payload);
  }
}

function rerenderProductGrid() {
  renderProductsBySeries();
}

/**
 * Update a single product card in the admin grid without rebuilding the whole DOM.
 * Returns true if the card was found and updated in place, false if a full rebuild is needed.
 */
function tryUpdateProductCardInPlace(productId) {
  const product = adminProductsCache.find((p) => String(p.id) === String(productId));
  if (!product) return false;

  const card = document.querySelector(`.product-grid-card[data-product-id="${CSS.escape(String(productId))}"]`);
  if (!card) return false;

  const isActive = product.is_active !== false;
  const nameRaw = String(product.name || "").trim() || "ללא שם";

  // Active state + aria-label
  card.classList.toggle("product-grid-card--inactive", !isActive);
  card.setAttribute("aria-label", `עריכה: ${escapeHtml(nameRaw)}`);

  // Name
  const nameEl = card.querySelector(".product-grid-card-name");
  if (nameEl) nameEl.textContent = nameRaw;

  // Price
  const priceRaw = product.price != null ? String(product.price).trim() : "";
  let priceEl = card.querySelector(".product-grid-card-price");
  if (priceRaw) {
    if (!priceEl) {
      priceEl = document.createElement("span");
      priceEl.className = "product-grid-card-price";
      const meta = card.querySelector(".product-grid-card-meta");
      if (meta) meta.insertBefore(priceEl, nameEl ? nameEl.nextSibling : null);
    }
    priceEl.textContent = priceRaw;
  } else if (priceEl) {
    priceEl.remove();
  }

  // Active badge
  let badgeEl = card.querySelector(".product-grid-card-badge");
  if (!isActive) {
    if (!badgeEl) {
      badgeEl = document.createElement("span");
      badgeEl.className = "product-grid-card-badge";
      badgeEl.textContent = "מוסתר";
      const meta = card.querySelector(".product-grid-card-meta");
      if (meta) meta.appendChild(badgeEl);
    }
  } else if (badgeEl) {
    badgeEl.remove();
    badgeEl = null;
  }

  // Series badge
  let seriesEl = card.querySelector(".product-grid-card-series");
  if (!seriesEl) {
    seriesEl = document.createElement("span");
    seriesEl.className = "product-grid-card-series";
    const meta = card.querySelector(".product-grid-card-meta");
    if (meta) meta.insertBefore(seriesEl, badgeEl || null);
  }
  seriesEl.textContent = productSeriesLabel(product);

  // Image — cascading fallback: card_image_url → image_url → placeholder
  const img = card.querySelector(".product-grid-card-img");
  const ph = card.querySelector(".product-grid-card-noimg");
  if (img && ph) {
    loadProductCardImg(img, ph, nameRaw, product);
  }

  return true;
}

async function ensureUniqueProductName(payload) {
  const name = String(payload.name || "").trim();
  if (!name) return;

  const cachedDuplicate = adminProductsCache.some(
    (product) => String(product.id) !== String(payload.id) && String(product.name || "").trim() === name
  );
  if (cachedDuplicate) throw new Error(PRODUCT_DUPLICATE_NAME_MESSAGE);

  const { data, error } = await client()
    .from("products")
    .select("id")
    .eq("name", name)
    .neq("id", payload.id)
    .limit(1);

  if (error) throw friendlyProductSaveError(error);
  if (Array.isArray(data) && data.length > 0) throw new Error(PRODUCT_DUPLICATE_NAME_MESSAGE);
}

async function saveProduct(root) {
  const existingProduct = adminProductsCache.find((product) => String(product.id) === String(root.dataset.productId));
  const previousSeries = existingProduct ? normalizeProductSeriesValue(existingProduct.product_series, existingProduct) : "none";
  const payload = rowPayload(root, "product");
  payload.name = String(payload.name || "").trim();
  payload.product_series = normalizeProductSeriesValue(payload.product_series);

  if (payload.product_series === "none") {
    payload.display_order = Number(payload.display_order) || 0;
  } else if (!existingProduct || previousSeries !== payload.product_series || !(Number(payload.display_order) > 0)) {
    payload.display_order = nextDisplayOrderForSeries(Number(payload.product_series.replace("series_", "")));
  }

  await ensureUniqueProductName(payload);

  const { error } = await client().from("products").upsert(payload, { onConflict: "id" });
  if (error) throw friendlyProductSaveError(error);
  updateProductInCache(payload);
  if (previousSeries !== payload.product_series || !tryUpdateProductCardInPlace(payload.id)) {
    rerenderProductGrid();
  }
  showNotice(productNoticeScopeForRoot(root), "המוצר נשמר בהצלחה");
}

async function toggleProductActive(root) {
  const id = root.dataset.productId;
  const btn = root.querySelector("[data-toggle-product]");
  const select = root.querySelector('[data-field="is_active"]');
  const currentActive = btn.dataset.active === "true";
  const newActive = !currentActive;
  const now = new Date().toISOString();

  const { error } = await client()
    .from("products")
    .update({ is_active: newActive, updated_at: now })
    .eq("id", id);
  if (error) throw error;

  btn.dataset.active = String(newActive);
  btn.textContent = newActive ? "מוסתר באתר" : "הצג באתר";
  btn.className = `admin-button ${newActive ? "muted" : "secondary"}`;
  if (select) select.value = String(newActive);
  updateProductInCache({ id, is_active: newActive, updated_at: now });
  if (!tryUpdateProductCardInPlace(id)) {
    rerenderProductGrid();
  }
  showNotice(productNoticeScopeForRoot(root), newActive ? "המוצר מוצג באתר" : "המוצר הוסתר מהאתר");
}


function rowPayload(row, type) {
  const payload = {
    id: row.dataset.productId || row.dataset.featureId,
    updated_at: new Date().toISOString()
  };
  row.querySelectorAll("[data-field]").forEach((input) => {
    let value = input.value.trim();
    if (input.dataset.field === "is_active") value = value === "true";
    if (input.dataset.field === "display_order") value = Number(value || 0);
    payload[input.dataset.field] = value;
  });
  if (payload.display_order === undefined) payload.display_order = Number(row.dataset.displayOrder) || 0;
  if (payload.is_active === undefined && row.dataset.isActive !== undefined) {
    payload.is_active = row.dataset.isActive === "true";
  }
  if (type === "product") {
    payload.name ||= "";
    payload.description ||= "";
    payload.image_url ||= "";
    payload.card_image_url ||= "";
    payload.product_series = normalizeProductSeriesValue(payload.product_series);
    sanitizeProductImagePayload(payload);
    if (payload.price === undefined || payload.price === null) payload.price = "";
    else payload.price = String(payload.price).trim();
  }
  return payload;
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

async function initAdmin() {
  await loadSettings();
  await loadProducts();
}

function setupEvents() {
  document.getElementById("loginButton").addEventListener("click", async () => {
    const username = normalizeAdminUsername(document.getElementById("adminUsername").value);
    const password = document.getElementById("adminPassword").value || "";

    if (!username || !password) {
      showLoginError("שם המשתמש או הסיסמה שגויים");
      return;
    }

    const email = adminEmailForUsername(username);
    if (!email) {
      showLoginError("שם המשתמש או הסיסמה שגויים");
      return;
    }

    const btn = document.getElementById("loginButton");
    btn.disabled = true;
    btn.textContent = "מתחבר...";

    try {
      const { data, error } = await client().auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (!isAllowedAdminEmail(data && data.user && data.user.email)) throw new Error("Unauthorized admin user");
      sessionStorage.setItem(ADMIN_LAST_ACTIVITY_KEY, String(Date.now()));
      document.getElementById("logoutButton").classList.remove("hidden");
      showAdminApp();
      await initAdmin();
      startAdminIdleTimer();
    } catch {
      showLoginError("שם המשתמש או הסיסמה שגויים");
    } finally {
      btn.disabled = false;
      btn.textContent = "כניסה לניהול";
    }
  });

  const logoutBtn = document.getElementById("logoutButton");
  if (logoutBtn) {
    logoutBtn.addEventListener("click", async () => {
      stopAdminIdleTimer();
      sessionStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY);
      clearAdminPasswordField();
      closeProductDrawer();
      try {
        await client().auth.signOut();
      } catch {
      }
      const notice = document.getElementById("loginNotice");
      if (notice) {
        notice.textContent = "";
        notice.className = "notice admin-login-notice";
      }
      showLoginScreen();
    });
  }

  document.getElementById("adminUsername").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("adminPassword").focus();
  });
  document.getElementById("adminPassword").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("loginButton").click();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const d = document.getElementById("productDrawer");
    if (!d || !d.classList.contains("is-open")) return;
    e.preventDefault();
    e.stopPropagation();
    closeProductDrawer();
  }, true);

  const productDrawerBackdrop = document.getElementById("productDrawerBackdrop");
  const productDrawerClose = document.getElementById("productDrawerClose");
  if (productDrawerBackdrop) productDrawerBackdrop.addEventListener("click", closeProductDrawer);
  if (productDrawerClose) productDrawerClose.addEventListener("click", closeProductDrawer);

  document.addEventListener("click", async (event) => {
    const sectionCard = event.target.closest("[data-admin-section-card]");
    if (sectionCard) {
      openAdminSectionPanel(sectionCard.dataset.adminSectionCard);
      return;
    }
    if (event.target.matches("[data-close-admin-section]")) {
      resetAdminSectionMenu();
      return;
    }
    if (event.target.matches("[data-save-settings]")) {
      const scope = event.target.dataset.saveSettings || "home-settings";
      const settingsRoot = event.target.closest(".series-tab-panel") || event.target.closest(".editor-card") || document;
      try { await saveSettings(scope, settingsRoot); } catch (error) { showNotice(scope, error.message, false); }
    }
    const seriesTabBtn = event.target.closest(".series-tab-btn");
    if (seriesTabBtn) {
      const target = seriesTabBtn.dataset.seriesTabTarget;
      const panel = seriesTabBtn.closest("#productsPanel");
      if (!panel || !target) return;
      panel.querySelectorAll(".series-tab-btn").forEach((btn) => {
        btn.classList.toggle("is-active", btn === seriesTabBtn);
        btn.setAttribute("aria-selected", btn === seriesTabBtn ? "true" : "false");
      });
      panel.querySelectorAll(".series-tab-panel").forEach((pane) => {
        pane.hidden = pane.dataset.seriesTab !== target;
      });
      return;
    }
    if (event.target.matches("[data-add-product-series]")) {
      openProductDrawer(null, Number(event.target.dataset.addProductSeries) || 1);
      return;
    }
    if (event.target.id === "addProduct") {
      openProductDrawer(null, 1);
      return;
    }
    const gridCard = event.target.closest(".product-grid-card");
    if (gridCard) {
      const id = gridCard.dataset.productId;
      const product = adminProductsCache.find((p) => String(p.id) === String(id));
      if (product) openProductDrawer(product, getProductSeriesIndex(product));
      return;
    }
    if (event.target.matches("[data-save-product-drawer]")) {
      const form = document.getElementById("productDrawerForm");
      if (form) {
        try {
          await saveProduct(form);
        } catch (error) {
          showNotice(productNoticeScopeForRoot(form), friendlyProductSaveError(error).message, false);
        }
      }
    }
    if (event.target.matches("[data-toggle-product]")) {
      const form = document.getElementById("productDrawerForm");
      if (form && form.contains(event.target)) {
        try {
          await toggleProductActive(form);
        } catch (error) {
          showNotice(productNoticeScopeForRoot(form), error.message, false);
        }
      }
    }
    if (event.target.matches("[data-remove-product-image]")) {
      const tools = event.target.closest(".image-tools");
      tools?.querySelectorAll('[data-field="image_url"], [data-field="card_image_url"]').forEach((input) => {
        input.value = "";
      });
      const shell = tools?.querySelector(".admin-preview-shell");
      if (shell) syncAdminPreviewShell(shell);
      showImageToolStatus(tools, "התמונה הוסרה. לחצו שמירה לעדכון באתר.", true);
    }
  });

  document.addEventListener("input", (event) => {
    const input = event.target;
    if (input.matches("[data-field]") && ["image_url", "card_image_url"].includes(input.dataset.field)) {
      const row = input.closest(".product-row, .product-drawer-form");
      if (row) initAdminPreviewShells(row);
      return;
    }
    if (input.matches("[data-setting]") && (input.dataset.setting === "hero_image" || input.dataset.setting === "hero_logo_image")) {
      const shell = document.querySelector(`.admin-preview-shell[data-setting-preview="${input.dataset.setting}"]`);
      if (shell) syncAdminPreviewShell(shell);
    }
  });

  document.addEventListener("change", async (event) => {
    if (event.target.matches('[data-setting="handmade_content_mode"]')) {
      syncHandmadeAdminFields(event.target.closest(".editor-card") || document);
      return;
    }
    const fileInput = event.target;
    if (!fileInput.matches("[data-upload], [data-product-upload], [data-feature-upload]")) return;
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;

    const tools = fileInput.closest(".image-tools");
    const shellFromRow = tools?.querySelector(".admin-preview-shell");
    const settingKey = fileInput.dataset.upload;
    const settingImg = settingKey ? document.querySelector(`[data-preview="${settingKey}"]`) : null;
    const settingShell = settingImg?.closest(".admin-preview-shell");

    showImageToolStatus(tools, "מעלה תמונה...", true);

    const blobUrl = URL.createObjectURL(file);
    const previewImg = shellFromRow?.querySelector(".preview") || settingImg;
    if (previewImg) {
      previewImg.src = blobUrl;
      if (shellFromRow) {
        shellFromRow.classList.add("has-image");
        const ph = shellFromRow.querySelector(".admin-preview-placeholder");
        if (ph) ph.hidden = true;
      }
    }

    try {
      let url = "";
      let cardUrlExtra = "";
      if (fileInput.matches("[data-product-upload]")) {
        const pair = await uploadProductImagesToSupabase(file, fileInput.dataset.maxWidth);
        url = pair.fullUrl || "";
        cardUrlExtra = pair.cardUrl || "";
      } else {
        url = await uploadImageAsWebP(file, fileInput.dataset.folder, fileInput.dataset.maxWidth);
      }

      let targetInput = null;
      if (fileInput.dataset.upload) {
        targetInput = document.querySelector(`[data-setting="${fileInput.dataset.upload}"]`);
      } else if (fileInput.matches("[data-product-upload]")) {
        const form = fileInput.closest("#productDrawerForm");
        const fullField = form?.querySelector('[data-field="image_url"]');
        const cardField = form?.querySelector('[data-field="card_image_url"]');
        if (fullField) fullField.value = String(url || "").trim();
        if (cardField) cardField.value = String(cardUrlExtra || "").trim();
        const cardShell = form?.querySelector('.admin-preview-shell[data-preview-field="card_image_url"]');
        if (cardShell) syncAdminPreviewShell(cardShell);
      } else {
        targetInput = fileInput.parentElement.querySelector('[data-field="image_url"]');
      }
      if (targetInput) targetInput.value = String(url || "").trim();

      if (shellFromRow) {
        syncAdminPreviewShell(shellFromRow);
        showImageToolStatus(tools, "התמונה עודכנה בהצלחה", true);
      }
      else if (settingShell) syncAdminPreviewShell(settingShell);
      else if (settingImg && url) {
        settingImg.src = String(url).trim();
      }
      requestAnimationFrame(() => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
        }
      });
    } catch (error) {
      showUploadMessage(error.message || "העלאת התמונה נכשלה", false);
      showImageToolStatus(tools, error.message || "העלאת התמונה נכשלה", false);
      if (shellFromRow) syncAdminPreviewShell(shellFromRow);
      else if (settingShell) syncAdminPreviewShell(settingShell);
    }
  });
}

async function checkExistingSession() {
  try {
    const { data } = await client().auth.getSession();
    const session = data && data.session;
    if (!session) {
      showLoginScreen();
      return;
    }

    if (!isAllowedAdminEmail(session.user && session.user.email)) {
      try {
        await client().auth.signOut();
      } catch {
      }
      sessionStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY);
      clearAdminPasswordField();
      showLoginScreen();
      showLoginError("שם המשתמש או הסיסמה שגויים");
      return;
    }

    const raw = sessionStorage.getItem(ADMIN_LAST_ACTIVITY_KEY);
    const last = raw ? parseInt(raw, 10) : NaN;
    const now = Date.now();

    if (!Number.isFinite(last)) {
      try {
        await client().auth.signOut();
      } catch {
      }
      sessionStorage.removeItem(ADMIN_LAST_ACTIVITY_KEY);
      clearAdminPasswordField();
      showLoginScreen();
      showLoginError("יש להתחבר מחדש.");
      return;
    }

    if (now - last > ADMIN_IDLE_TIMEOUT_MS) {
      await lockAdminDueToInactivity();
      return;
    }

    document.getElementById("logoutButton").classList.remove("hidden");
    showAdminApp();
    await initAdmin();
    startAdminIdleTimer();
  } catch {
    showLoginScreen();
  }
}

let hiddenAdminClickCount = 0;
let hiddenAdminTimer = null;

function setupHiddenAdminEntry() {
  const trigger = document.querySelector('[data-admin-trigger="true"]');
  if (!trigger) return;
  trigger.addEventListener("click", function (event) {
    hiddenAdminClickCount += 1;
    clearTimeout(hiddenAdminTimer);
    hiddenAdminTimer = setTimeout(function () {
      hiddenAdminClickCount = 0;
    }, 3000);
    if (hiddenAdminClickCount >= 3) {
      event.preventDefault();
      hiddenAdminClickCount = 0;
      clearTimeout(hiddenAdminTimer);
      if (!window.location.pathname.endsWith("lior-admin.html")) {
        window.location.href = "lior-admin.html";
      }
    }
  });
}

window.uploadImageAsWebP = uploadImageAsWebP;
window.convertImageToWebP = convertImageToWebP;
window.saveProduct = saveProduct;
window.saveSettings = saveSettings;
window.loadSettings = loadSettings;
window.loadProducts = loadProducts;
window.startAdminIdleTimer = startAdminIdleTimer;
window.stopAdminIdleTimer = stopAdminIdleTimer;
window.resetAdminIdleTimer = resetAdminIdleTimer;
window.lockAdminDueToInactivity = lockAdminDueToInactivity;

document.addEventListener("DOMContentLoaded", async () => {
  setupEvents();
  setupHiddenAdminEntry();
  await checkExistingSession();
});
