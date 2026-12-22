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

async function syncSearchRules(cfg) {
  if (!api.declarativeNetRequest?.updateDynamicRules) return;

  const serverUrl = normalizeServerUrl(cfg?.serverUrl);
  const token = String(cfg?.token || "").trim();
  const safariEngine = String(
    cfg?.safariInterceptEngine || (isSafariRuntime() ? "ecosia" : "off")
  ).toLowerCase();
  const addRules = [];

  const base = serverUrl ? escapeSub(serverUrl) : "";
  const tokenSuffix = token ? `&token=${escapeSub(encodeURIComponent(token))}` : "";
  const localGo = escapeSub(api.runtime.getURL("go.html"));

  if (serverUrl) {
    // Redirect address-bar searches straight to the user's self-hosted Veranda /go endpoint
    addRules.push({
      id: 1,
      priority: 2,
      action: {
        type: "redirect",
        redirect: {
          regexSubstitution: `${base}/go?\\1${tokenSuffix}`,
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

api.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[SEARCH_CFG_KEY]) {
    void syncSearchRules(changes[SEARCH_CFG_KEY].newValue);
  }
});

api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "veranda:syncSearchRules") {
    void syncSearchRules(msg).then(() => sendResponse?.({ ok: true }));
    return true;
  }
  if (msg?.type === "veranda:recordVisit") {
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
