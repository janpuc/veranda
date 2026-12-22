import { resolveApiUrl, resolveProtectedImageUrl } from "./api";
import { isExtensionContext } from "./storage";

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function monogramDataUrl(label: string): string {
  const ch = (label.trim().charAt(0) || "V").toUpperCase().replace(/[^A-Z0-9]/g, "V");
  let hash = 0;
  for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="hsl(${hue} 24% 26%)"/><text x="32" y="42" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="30" font-weight="600" fill="rgba(248,250,252,0.92)">${ch}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function applyIconSrc(img: HTMLImageElement, iconUrl: string, fallbackLabel: string): void {
  const fallback = monogramDataUrl(fallbackLabel);
  img.onerror = () => {
    img.onerror = null;
    img.src = fallback;
  };
  if (!iconUrl) {
    img.src = fallback;
    return;
  }
  if (!isExtensionContext() || !iconUrl.startsWith("/api/")) {
    img.src = resolveApiUrl(iconUrl);
    return;
  }
  void resolveProtectedImageUrl(iconUrl).then((resolved) => {
    img.src = resolved || fallback;
  });
}

export function makeRowMeta(title: string, subtitle?: string): HTMLElement {
  const meta = el("div", "row-meta");
  meta.append(el("span", "row-title", title));
  if (subtitle) meta.append(el("span", "row-sub", subtitle));
  return meta;
}

export function makePaneHeader(title: string, desc: string): HTMLElement {
  const head = el("div", "settings-pane-head");
  head.append(el("h3", "settings-pane-title", title), el("p", "settings-pane-desc", desc));
  return head;
}

export function makeSettingsCard(rows: HTMLElement[]): HTMLElement {
  const card = el("div", "settings-card");
  card.append(...rows);
  return card;
}

export function makeSegmented<T extends string>(
  label: string,
  current: T,
  options: Array<{ id: T; label: string }>,
  onChange: (val: T) => void,
  subtitle?: string
): HTMLElement {
  const row = el("div", "toggle-row");
  const seg = el("div", "segmented");
  for (const opt of options) {
    const b = el("button", current === opt.id ? "segmented-btn active" : "segmented-btn", opt.label);
    b.type = "button";
    b.addEventListener("click", () => onChange(opt.id));
    seg.append(b);
  }
  row.append(makeRowMeta(label, subtitle), seg);
  return row;
}

export function makeSlider(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  fmt: (v: number) => string,
  onChange: (v: number) => void,
  subtitle?: string
): HTMLElement {
  const row = el("div", "toggle-row");
  const wrap = el("div", "slider-wrap");
  const input = el("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const valEl = el("span", "slider-val", fmt(value));
  input.addEventListener("input", () => {
    const n = Number(input.value);
    valEl.textContent = fmt(n);
    onChange(n);
  });
  wrap.append(input, valEl);
  row.append(makeRowMeta(label, subtitle), wrap);
  return row;
}

export function makeToggle(
  label: string,
  checked: boolean,
  onChange: (v: boolean) => void,
  subtitle?: string
): HTMLElement {
  const row = el("label", "toggle-row");
  const sw = el("span", "switch");
  const input = el("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  sw.append(input, el("span", "switch-track"));
  row.append(makeRowMeta(label, subtitle), sw);
  return row;
}
