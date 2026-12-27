import type { AppItem, BangItem, HistoryEntry, SceneItem } from "./types";

export interface DirectURL {
  url: string;
  display: string;
}

export interface ParsedBang {
  bang: BangItem;
  query: string;
  targetUrl: string;
}

export function findBangByTrigger(trigger: string, bangs: BangItem[]): BangItem | undefined {
  const t = trigger.replace(/^!/, "").trim().toLowerCase();
  if (!t) return undefined;
  return bangs.find(
    (b) => b.trigger.toLowerCase() === t || (b.aliases || []).some((al) => al.toLowerCase() === t)
  );
}

export function isSearchableBang(bang: BangItem): boolean {
  if (typeof bang.searchable === "boolean") return bang.searchable;
  return bang.urlTemplate.includes("{query}");
}

// Extracts "!bang <rest>" ONLY for searchable bangs (those containing {query})
// Open-only app bangs should never pretend to accept a search query
export function extractLeadingBang(raw: string, bangs: BangItem[]): { bang: BangItem; rest: string } | null {
  const m = raw.match(/^!([a-z0-9_-]+)\s+(.*)$/i);
  if (!m) return null;
  const found = findBangByTrigger(m[1], bangs);
  if (!found || !isSearchableBang(found)) return null;
  return { bang: found, rest: m[2] };
}

export function parseDirectURL(input: string): DirectURL | null {
  const s = input.trim();
  if (!s || /\s/.test(s) || s.startsWith("!") || s.startsWith("?") || s.startsWith(">")) {
    return null;
  }
  if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s)) {
    try {
      const u = new URL(s);
      return { url: u.toString(), display: u.host + (u.pathname !== "/" ? u.pathname : "") };
    } catch {
      return null;
    }
  }
  if (/^(localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(\/.*)?$/i.test(s)) {
    try {
      const u = new URL("http://" + s);
      return { url: u.toString(), display: s };
    } catch {
      return null;
    }
  }
  if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{1,5})?(\/.*)?$/i.test(s)) {
    const hostPart = s.split("/")[0].split(":")[0];
    const tld = hostPart.split(".").pop() || "";
    if (tld.length < 2 || /^\d+$/.test(tld)) return null;
    const scheme = tld === "local" || tld === "lan" || tld === "internal" ? "http://" : "https://";
    try {
      const u = new URL(scheme + s);
      return { url: u.toString(), display: s };
    } catch {
      return null;
    }
  }
  return null;
}

export function buildBangURL(bang: BangItem, query: string): string {
  const q = query.trim();
  if (isSearchableBang(bang)) {
    if (q) {
      return bang.urlTemplate.replace("{query}", encodeURIComponent(q));
    }
    if (bang.openUrl) return bang.openUrl;
    try {
      return new URL(bang.urlTemplate).origin;
    } catch {
      return bang.urlTemplate.replace("{query}", "");
    }
  }
  return bang.openUrl || bang.urlTemplate;
}

export function parseBang(input: string, bangs: BangItem[]): ParsedBang | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("!")) return null;
  const spaceIdx = trimmed.search(/\s/);
  const trigger = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).toLowerCase();
  if (!trigger) return null;
  const query = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

  const found = findBangByTrigger(trigger, bangs);
  if (!found) return null;
  // Do not silently discard a query on an open-only app bang
  if (!isSearchableBang(found) && query !== "") return null;

  return { bang: found, query, targetUrl: buildBangURL(found, query) };
}

export function buildSearchURL(template: string, query: string): string {
  const safeTemplate = template || "https://www.google.com/search?q={query}";
  if (safeTemplate.includes("{query}")) {
    return safeTemplate.replace("{query}", encodeURIComponent(query));
  }
  return safeTemplate + encodeURIComponent(query);
}

export function fuzzyScore(needle: string, haystack: string): number {
  const q = needle.toLowerCase().trim();
  const h = haystack.toLowerCase();
  if (!q || !h) return 0;
  if (h === q) return 100;
  if (h.startsWith(q)) return 88;
  const idx = h.indexOf(q);
  if (idx !== -1) return 72 - Math.min(idx, 20);

  let qi = 0;
  let streak = 0;
  let score = 0;
  for (let hi = 0; hi < h.length && qi < q.length; hi++) {
    if (h[hi] === q[qi]) {
      qi++;
      streak++;
      score += 4 + streak * 2;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? Math.min(score, 54) : 0;
}

export function filterApps(query: string, apps: AppItem[]): Array<{ app: AppItem; score: number }> {
  const q = query.trim();
  if (!q) return [];
  return apps
    .filter((a) => a.search !== "exclude")
    .map((app) => {
      const base = Math.max(
        fuzzyScore(q, app.name) * 1.25,
        fuzzyScore(q, app.bang || "") * 1.15,
        fuzzyScore(q, app.category || "") * 0.65,
        fuzzyScore(q, app.description || "") * 0.75
      );
      const weightBonus = Math.max(0, 15 - app.weight / 20);
      return { app, score: base > 0 ? base + weightBonus : 0 };
    })
    .filter((item) => item.score >= 20)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}

function isRootUrlString(raw: string): boolean {
  const schemeEnd = raw.indexOf("://");
  if (schemeEnd === -1) return false;
  const slashIdx = raw.indexOf("/", schemeEnd + 3);
  return slashIdx === -1 || slashIdx === raw.length - 1;
}

export function rankHistory(query: string, entries: HistoryEntry[]): Array<{ entry: HistoryEntry; score: number }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const now = Date.now();
  const hasSlash = q.includes("/");

  return entries
    .map((entry) => {
      const cleanHost = (entry.host || "").toLowerCase().replace(/^www\./, "");
      const cleanUrl = (entry.url || "").toLowerCase().replace(/^https?:\/\/(?:www\.)?/, "");
      const hostScore = fuzzyScore(q, cleanHost);
      const titleScore = fuzzyScore(q, entry.title || "");
      const urlScore = fuzzyScore(q, cleanUrl);
      const textScore = Math.max(hostScore * 1.25, titleScore * 1.05, urlScore * 0.9);
      if (textScore < 20) return { entry, score: 0 };

      let bonus = 0;
      if (cleanHost.startsWith(q)) bonus += 28;
      else if (cleanHost.split(".").some((part) => part.startsWith(q))) bonus += 16;

      if (!hasSlash && isRootUrlString(entry.url || "")) bonus += 14;

      const ageMs = Math.max(0, now - Date.parse(entry.lastVisitedAt || ""));
      const ageDays = ageMs / 86400000;
      const recency = 22 / (1 + ageDays / 10);
      const freq = Math.min(24, Math.log2((entry.visitCount || 1) + 1) * 6);
      return { entry, score: textScore + bonus + recency + freq };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
}

export function filterScenes(query: string, scenes: SceneItem[]): SceneItem[] {
  const q = query.trim();
  if (!q) return scenes.slice(0, 6);
  return scenes
    .map((scene) => ({
      scene,
      score: Math.max(fuzzyScore(q, scene.name), fuzzyScore(q, scene.id) * 0.7),
    }))
    .filter((x) => x.score >= 12)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.scene);
}
