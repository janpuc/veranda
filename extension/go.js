// Local 0 ms address-bar fallback when no Veranda server URL is configured yet.
const BUILTIN_BANGS = [
  { trigger: "g", urlTemplate: "https://www.google.com/search?q={query}" },
  { trigger: "b", urlTemplate: "https://www.bing.com/search?q={query}" },
  { trigger: "gmap", aliases: ["gm", "gmaps"], urlTemplate: "https://www.google.com/maps/search/{query}" },
  { trigger: "yt", aliases: ["y"], urlTemplate: "https://www.youtube.com/results?search_query={query}" },
  { trigger: "gh", urlTemplate: "https://github.com/search?q={query}" },
  { trigger: "w", aliases: ["wiki"], urlTemplate: "https://en.wikipedia.org/w/index.php?search={query}" },
  { trigger: "m", urlTemplate: "https://maps.apple.com/?q={query}" },
  { trigger: "r", aliases: ["reddit"], urlTemplate: "https://www.reddit.com/search/?q={query}" },
  { trigger: "gi", urlTemplate: "https://www.google.com/search?tbm=isch&q={query}" },
  { trigger: "tr", urlTemplate: "https://translate.google.com/?sl=auto&tl=en&text={query}" },
  { trigger: "ddg", urlTemplate: "https://duckduckgo.com/?q={query}" },
  { trigger: "so", urlTemplate: "https://stackoverflow.com/search?q={query}" },
  { trigger: "mdn", urlTemplate: "https://developer.mozilla.org/en-US/search?q={query}" },
  { trigger: "imdb", urlTemplate: "https://www.imdb.com/find/?q={query}" },
  { trigger: "k8s", urlTemplate: "https://kubernetes.io/search/?q={query}" },
  { trigger: "arch", urlTemplate: "https://wiki.archlinux.org/index.php?search={query}" },
  { trigger: "npm", urlTemplate: "https://www.npmjs.com/search?q={query}" },
  { trigger: "pypi", urlTemplate: "https://pypi.org/search/?q={query}" },
  { trigger: "hub", urlTemplate: "https://hub.docker.com/search?q={query}" },
];

function loadLocalBangsAndSearch() {
  let searchUrl = "https://www.google.com/search?q={query}";
  const bangs = [];
  try {
    const raw = localStorage.getItem("veranda.state.v3");
    if (raw) {
      const state = JSON.parse(raw);
      if (state?.config?.searchUrl) searchUrl = state.config.searchUrl;
      if (Array.isArray(state?.bangs)) {
        for (const b of state.bangs) {
          if (b && b.trigger && b.urlTemplate) bangs.push(b);
        }
      }
    }
  } catch {
    // Use built-in defaults
  }
  const seen = new Set(bangs.map((b) => String(b.trigger).toLowerCase()));
  for (const b of BUILTIN_BANGS) {
    if (!seen.has(b.trigger)) bangs.push(b);
  }
  return { bangs, searchUrl };
}

function formatSearch(tmpl, query) {
  const encoded = encodeURIComponent(query);
  if (tmpl.includes("{query}")) return tmpl.replaceAll("{query}", encoded);
  return `${tmpl}${encoded}`;
}

function parseDirectUrl(input) {
  const q = input.trim();
  if (!q || /\s/.test(q)) return null;
  if (/^https?:\/\//i.test(q)) return q;
  if (/^(localhost|\d{1,3}(?:\.\d{1,3}){3})(:\d+)?(\/.*)?$/i.test(q)) return `http://${q}`;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(\/.*)?$/i.test(q)) return `https://${q}`;
  return null;
}

function resolveBang(q, bangs) {
  const rest = q.slice(1);
  const spaceIdx = rest.search(/\s/);
  const trigger = (spaceIdx === -1 ? rest : rest.slice(0, spaceIdx)).toLowerCase();
  const restQuery = spaceIdx === -1 ? "" : rest.slice(spaceIdx + 1).trim();
  if (!trigger) return null;

  const found = bangs.find(
    (b) =>
      String(b.trigger).toLowerCase() === trigger ||
      (Array.isArray(b.aliases) && b.aliases.some((a) => String(a).toLowerCase() === trigger))
  );
  if (!found) return null;

  if (found.urlTemplate.includes("{query}")) {
    if (!restQuery) {
      try {
        return new URL(found.urlTemplate.replace("{query}", "")).origin;
      } catch {
        return found.urlTemplate.replace("{query}", "");
      }
    }
    return formatSearch(found.urlTemplate, restQuery);
  }
  return found.urlTemplate;
}

(function run() {
  const params = new URLSearchParams(window.location.search);
  const q = (params.get("q") || "").trim();
  if (!q) {
    window.location.replace("./index.html");
    return;
  }

  if (q.startsWith("? ")) {
    const ask = q.slice(1).trim();
    if (ask) {
      window.location.replace(`./index.html?ask=${encodeURIComponent(ask)}`);
      return;
    }
  }

  const direct = parseDirectUrl(q);
  if (direct) {
    window.location.replace(direct);
    return;
  }

  const { bangs, searchUrl } = loadLocalBangsAndSearch();
  if (q.startsWith("!")) {
    const target = resolveBang(q, bangs);
    if (target) {
      window.location.replace(target);
      return;
    }
  }

  window.location.replace(formatSearch(searchUrl, q));
})();
