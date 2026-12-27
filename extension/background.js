const api = typeof browser !== "undefined" ? browser : chrome;

const SEARCH_CFG_KEY = "verandaSearchConfig";
const DYNAMIC_RULE_IDS = [1, 2, 3, 4];

const SAFARI_ENGINE_FILTERS = {
  ecosia: "^https://(?:www\\.)?ecosia\\.org/search\\?(?:.*&)?q=([^&]+)(?:&.*)?$",
  duckduckgo: "^https://(?:www\\.|m\\.)?duckduckgo\\.com/\\?(?:.*&)?q=([^&]+)(?:&.*)?$",
  bing: "^https://(?:www\\.|m\\.)?bing\\.com/search\\?(?:.*&)?q=([^&]+)(?:&.*)?$",
  yahoo: "^https://(?:[a-z0-9-]+\\.)?search\\.yahoo\\.com/search\\?(?:.*&)?p=([^&]+)(?:&.*)?$",
  google: "^https://(?:www\\.|m\\.)?google\\.[a-z.]+/search\\?(?:.*&)?q=([^&]+)(?:&.*)?$",
};

const AUTH_HOST_RE = /^(?:accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|auth\.|id\.|sso\.|oauth\.)/i;
const AUTH_PATH_RE = /\/(?:oauth2?|auth|login|signin|sign-in|logout|callback|sso|authorize|saml|oidc)(?:\/|$)/i;
const SENSITIVE_PARAM_RE = /^(?:token|access_token|id_token|code|state|secret|password|passwd|key|api_key|session|sid|sig|auth)$/i;

let cachedCfg = null;
const pendingVisits = new Map();
let flushTimer = null;
let historyListenerAttached = false;

api.action.onClicked.addListener(() => {
  api.tabs.create({ url: api.runtime.getURL("index.html") });
});

function isSafariRuntime() {
  try {
    return api.runtime.getURL("").startsWith("safari-web-extension:");
  } catch {
    return false;
  }
}

function escapeSub(str) {
  return String(str).replace(/\\/g, "\\\\");
}

function normalizeServerUrl(raw) {
  const cleaned = String(raw || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/i.test(cleaned)) return "";
  return cleaned;
}

function sanitizeVisitedRoot(rawUrl, rawTitle) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    if (!host || host === "localhost" || host === "127.0.0.1" || host === "[::1]") return null;
    const path = u.pathname.toLowerCase();
    const hasQ = u.searchParams.has("q") || u.searchParams.has("query") || u.searchParams.has("p");
    if (hasQ && (path === "/search" || path === "/search/" || path === "/go" || path === "/results" || host.startsWith("search.") || (host.includes("duckduckgo.com") && path === "/"))) {
      return null;
    }
    if (AUTH_HOST_RE.test(host) || AUTH_PATH_RE.test(u.pathname)) return null;
    for (const k of u.searchParams.keys()) {
      if (SENSITIVE_PARAM_RE.test(k)) return null;
    }
    const rootUrl = `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}`;
    const isRoot = !u.pathname || u.pathname === "/";
    const title = isRoot && rawTitle ? String(rawTitle).trim().slice(0, 72) : host.replace(/^www\./, "");
    return {
      url: rootUrl,
      host,
      title: title || host.replace(/^www\./, ""),
      visitCount: 1,
      lastVisitedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

async function flushPendingVisits() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingVisits.size === 0) return;
  const cfg = cachedCfg || (await api.storage.local.get(SEARCH_CFG_KEY))?.[SEARCH_CFG_KEY];
  const serverUrl = normalizeServerUrl(cfg?.serverUrl);
  if (!serverUrl || !cfg?.browserHistoryEnabled || cfg?.syncHistoryToServer === false) {
    pendingVisits.clear();
    return;
  }
  const entries = Array.from(pendingVisits.values());
  pendingVisits.clear();

  const headers = { "Content-Type": "application/json" };
  const tok = String(cfg?.token || "").trim();
  if (tok) headers["Authorization"] = `Bearer ${tok}`;
  try {
    await fetch(`${serverUrl}/api/history/sync`, {
      method: "POST",
      headers,
      credentials: "omit",
      body: JSON.stringify({ entries }),
    });
  } catch {
    // Ignore transient network errors
  }
}

function attachHistoryListener() {
  if (historyListenerAttached || !api.history?.onVisited) return;
  try {
    api.history.onVisited.addListener((item) => {
      if (api.extension?.inIncognitoContext) return;
      if (!cachedCfg?.browserHistoryEnabled || cachedCfg?.syncHistoryToServer === false) return;
      if (!normalizeServerUrl(cachedCfg?.serverUrl) || !item?.url) return;
      const entry = sanitizeVisitedRoot(item.url, item.title);
      if (!entry) return;
      const prev = pendingVisits.get(entry.url);
      entry.visitCount = Math.max(prev?.visitCount || 0, Number(item.visitCount) || 1);
      pendingVisits.set(entry.url, entry);

      if (pendingVisits.size >= 8) {
        void flushPendingVisits();
      } else if (!flushTimer) {
        flushTimer = setTimeout(() => void flushPendingVisits(), 45000);
      }
    });
    historyListenerAttached = true;
  } catch {
    // History permission not granted yet
  }
}

async function syncSearchRules(cfg) {
  cachedCfg = cfg || null;
  attachHistoryListener();
  if (!api.declarativeNetRequest?.updateDynamicRules) return;

  const serverUrl = normalizeServerUrl(cfg?.serverUrl);
  const token = String(cfg?.token || "").trim();
  const safariEngine = String(
    cfg?.safariInterceptEngine || (isSafariRuntime() ? "ecosia" : "off")
  ).toLowerCase();
  const addRules = [];

  const base = serverUrl ? escapeSub(serverUrl) : "";
  const tokenSuffix = token ? `&token=${escapeSub(encodeURIComponent(token))}` : "";
  const noTrackSuffix = api.extension?.inIncognitoContext ? "&notrack=1" : "";
  const localGo = escapeSub(api.runtime.getURL("go.html"));

  if (serverUrl) {
    // Redirect address-bar searches straight to the user's self-hosted Veranda /go endpoint
    addRules.push({
      id: 1,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          regexSubstitution: `${base}/go?\\1${tokenSuffix}${noTrackSuffix}`,
        },
      },
      condition: {
        regexFilter: "^https://getveranda\\.dev/go\\?(.*)$",
        resourceTypes: ["main_frame"],
      },
    });

    // Redirect address-bar autocomplete suggestions straight to /go/suggest
    addRules.push({
      id: 2,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          regexSubstitution: `${base}/go/suggest?\\1${tokenSuffix}`,
        },
      },
      condition: {
        regexFilter: "^https://getveranda\\.dev/go/suggest\\?(.*)$",
        resourceTypes: ["xmlhttprequest", "other", "sub_frame", "main_frame"],
      },
    });

    // Bare /go without query opens Veranda home
    addRules.push({
      id: 3,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          url: `${serverUrl}/`,
        },
      },
      condition: {
        regexFilter: "^https://getveranda\\.dev/go/?$",
        resourceTypes: ["main_frame"],
      },
    });
  } else {
    // No server configured yet: resolve bangs and default search locally in 0 ms
    addRules.push({
      id: 1,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          regexSubstitution: `${localGo}?\\1`,
        },
      },
      condition: {
        regexFilter: "^https://getveranda\\.dev/go\\?(.*)$",
        resourceTypes: ["main_frame"],
      },
    });

    addRules.push({
      id: 3,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          url: api.runtime.getURL("index.html"),
        },
      },
      condition: {
        regexFilter: "^https://getveranda\\.dev/go/?$",
        resourceTypes: ["main_frame"],
      },
    });
  }

  // Safari does not support chrome_settings_overrides.search_provider: intercept chosen built-in engine (like Kagi for Safari)
  if (safariEngine !== "off" && SAFARI_ENGINE_FILTERS[safariEngine]) {
    const targetSub = serverUrl
      ? `${base}/go?q=\\1${tokenSuffix}`
      : `${localGo}?q=\\1`;
    addRules.push({
      id: 4,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          regexSubstitution: targetSub,
        },
      },
      condition: {
        regexFilter: SAFARI_ENGINE_FILTERS[safariEngine],
        resourceTypes: ["main_frame"],
      },
    });
  }

  try {
    await api.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: DYNAMIC_RULE_IDS,
      addRules,
    });
  } catch (err) {
    console.warn("Veranda: failed updating search redirect rules", err);
  }
}

async function syncFromStorage() {
  try {
    const res = await api.storage.local.get(SEARCH_CFG_KEY);
    await syncSearchRules(res?.[SEARCH_CFG_KEY]);
  } catch {
    await syncSearchRules(null);
  }
}

api.runtime.onInstalled.addListener(() => {
  void syncFromStorage();
});

api.runtime.onStartup.addListener(() => {
  void syncFromStorage();
});

if (api.permissions?.onAdded) {
  api.permissions.onAdded.addListener(() => {
    attachHistoryListener();
  });
}

api.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[SEARCH_CFG_KEY]) {
    void syncSearchRules(changes[SEARCH_CFG_KEY].newValue);
  }
});

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "veranda:syncSearchRules") {
    void syncSearchRules(msg).then(() => sendResponse?.({ ok: true }));
    return true;
  }
  if (msg?.type === "veranda:recordVisit") {
    if (sender?.tab?.incognito || api.extension?.inIncognitoContext) {
      sendResponse?.({ ok: true });
      return false;
    }
    const serverUrl = normalizeServerUrl(msg.serverUrl);
    if (serverUrl && msg.entry) {
      const headers = { "Content-Type": "application/json" };
      const tok = String(msg.token || "").trim();
      if (tok) headers["Authorization"] = `Bearer ${tok}`;
      void fetch(`${serverUrl}/api/history`, {
        method: "POST",
        headers,
        credentials: "omit",
        body: JSON.stringify(msg.entry),
      }).catch(() => {});
    }
    sendResponse?.({ ok: true });
    return false;
  }
  return false;
});
