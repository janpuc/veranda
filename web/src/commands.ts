import type { AppItem, BangItem, SceneItem } from "./types";

export interface ParsedBang {
  bang: BangItem;
  query: string;
  targetUrl: string;
}

export function isDirectURL(input: string): boolean {
  const s = input.trim();
  return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s);
}

export function parseBang(input: string, bangs: BangItem[]): ParsedBang | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("!")) return null;
  const spaceIdx = trimmed.search(/\s/);
  const trigger = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).toLowerCase();
  if (!trigger) return null;
  const query = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1).trim();

  const found = bangs.find((b) => b.trigger.toLowerCase() === trigger);
  if (!found) return null;

  let targetUrl = found.urlTemplate;
  if (targetUrl.includes("{query}")) {
    if (query) {
      targetUrl = targetUrl.replace("{query}", encodeURIComponent(query));
    } else {
      try {
        targetUrl = new URL(targetUrl).origin;
      } catch {
        targetUrl = targetUrl.replace("{query}", "");
      }
    }
  }
  return { bang: found, query, targetUrl };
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
  if (!q) return 0;
  if (h === q) return 100;
  if (h.startsWith(q)) return 85;
  const idx = h.indexOf(q);
  if (idx !== -1) return 70 - Math.min(idx, 20);

  // Ordered subsequence match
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
  return qi === q.length ? Math.min(score, 55) : 0;
}

export function filterApps(query: string, apps: AppItem[]): AppItem[] {
  const q = query.trim();
  if (!q) return [];
  return apps
    .map((app) => {
      const s = Math.max(
        fuzzyScore(q, app.name) * 1.2,
        fuzzyScore(q, app.bang || ""),
        fuzzyScore(q, app.group) * 0.7,
        fuzzyScore(q, app.description || "") * 0.8
      );
      return { app, score: s };
    })
    .filter((item) => item.score >= 16)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((item) => item.app);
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
