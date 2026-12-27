import { applyIconSrc, el } from "../dom";
import type { AppItem, AppOverride, DockPolicy, Profile, SearchPolicy } from "../types";

export interface AppsSheetState {
  editMode: boolean;
  filterQuery: string;
  editingAppId: string | null;
}

export interface AppsSheetDeps {
  titleEl: HTMLElement;
  headerActionsEl: HTMLElement;
  bodyEl: HTMLElement;
  sheetState: AppsSheetState;
  profile: Profile;
  profileCount: number;
  apps: AppItem[];
  onTrackLaunch: (info: { url: string; appId: string; title: string; iconUrl: string }) => void;
  onNavigateStart: (triggerEl: HTMLElement) => void;
  onWarmOrigin: (url: string) => void;
  onSetOverride: (appId: string, patch: Partial<AppOverride>) => void;
  onResetOverride: (appId: string) => void;
  onRerender: () => void;
}

function makeMiniSelectRow<T extends string>(
  label: string,
  current: T,
  options: Array<[T, string]>,
  onChange: (val: T) => void
): HTMLElement {
  const row = el("div", "app-editor-row");
  const sel = el("select", "mini-select");
  for (const [val, text] of options) {
    const o = el("option", undefined, text);
    o.value = val;
    o.selected = current === val;
    sel.append(o);
  }
  sel.addEventListener("change", () => onChange(sel.value as T));
  row.append(el("span", undefined, label), sel);
  return row;
}

function renderAppOverrideEditor(app: AppItem, deps: AppsSheetDeps): HTMLElement {
  const ed = el("div", "app-editor");

  const catRow = el("div", "app-editor-row");
  const catIn = el("input", "mini-input");
  catIn.type = "text";
  catIn.style.width = "120px";
  catIn.value = app.category || "";
  catIn.addEventListener("change", () => {
    deps.onSetOverride(app.id, { category: catIn.value.trim() });
    deps.onRerender();
  });
  catRow.append(el("span", undefined, "Category"), catIn);

  const dockRow = makeMiniSelectRow<DockPolicy>(
    "Dock",
    app.dock,
    [["auto", "Auto"], ["include", "Pin"], ["exclude", "Exclude"]],
    (dock) => {
      deps.onSetOverride(app.id, { dock });
      deps.onRerender();
    }
  );

  const searchRow = makeMiniSelectRow<SearchPolicy>(
    "Search",
    app.search,
    [["include", "Include"], ["exclude", "Exclude"]],
    (search) => {
      deps.onSetOverride(app.id, { search });
      deps.onRerender();
    }
  );

  const weightRow = el("div", "app-editor-row");
  const weightIn = el("input", "mini-input");
  weightIn.type = "number";
  weightIn.style.width = "76px";
  weightIn.value = String(app.weight);
  weightIn.addEventListener("change", () => {
    const w = Number.parseInt(weightIn.value, 10);
    if (!Number.isNaN(w)) {
      deps.onSetOverride(app.id, { weight: w });
      deps.onRerender();
    }
  });
  weightRow.append(el("span", undefined, "Weight"), weightIn);

  const resetRow = el("div", "app-editor-row");
  const resetBtn = el("button", "btn", "Reset override");
  resetBtn.type = "button";
  resetBtn.style.minHeight = "30px";
  resetBtn.style.padding = "4px 10px";
  resetBtn.addEventListener("click", () => {
    deps.onResetOverride(app.id);
    deps.onRerender();
  });
  resetRow.append(resetBtn);

  ed.append(catRow, dockRow, searchRow, weightRow, resetRow);
  return ed;
}

function renderAppsList(container: HTMLElement, deps: AppsSheetDeps): void {
  container.innerHTML = "";
  const { sheetState, apps } = deps;
  const q = sheetState.filterQuery.trim().toLowerCase();
  const filtered = q
    ? apps.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          (a.category || "").toLowerCase().includes(q) ||
          (a.bang || "").toLowerCase().includes(q) ||
          (a.description || "").toLowerCase().includes(q)
      )
    : apps;

  if (filtered.length === 0) {
    const p = el("p", undefined, "No matching apps.");
    p.style.color = "var(--text-muted)";
    container.append(p);
    return;
  }

  const groups = new Map<string, AppItem[]>();
  for (const app of filtered) {
    const cat = app.category || "Apps";
    const list = groups.get(cat) || [];
    list.push(app);
    groups.set(cat, list);
  }

  for (const [catName, catApps] of groups) {
    const section = el("section", "group-section");
    const grid = el("div", "apps-grid");

    for (const app of catApps) {
      const wrap = el("div", "app-card-wrap");
      const card = el("a", "app-card");
      card.href = app.url;
      card.addEventListener("pointerenter", () => deps.onWarmOrigin(app.url));
      card.addEventListener("click", (ev) => {
        if (sheetState.editMode) {
          ev.preventDefault();
          sheetState.editingAppId = sheetState.editingAppId === app.id ? null : app.id;
          renderAppsList(container, deps);
          return;
        }
        deps.onTrackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
        if (ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
          deps.onNavigateStart(card);
        }
      });
      card.addEventListener("auxclick", (ev) => {
        if (ev.button === 1 && !sheetState.editMode) {
          deps.onTrackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
        }
      });

      const img = el("img", "dock-icon");
      img.alt = "";
      applyIconSrc(img, app.iconUrl, app.name);

      const info = el("div", "app-card-info");
      info.append(el("span", "app-card-name", app.name));

      if (app.description || sheetState.editMode) {
        let metaText = app.description || "";
        if (sheetState.editMode) {
          const tags: string[] = [];
          if (app.dock === "include") tags.push("pinned");
          if (app.dock === "exclude") tags.push("hidden dock");
          if (app.search === "exclude") tags.push("hidden search");
          tags.push(`w:${app.weight}`);
          metaText = tags.join(" · ");
        }
        if (metaText) info.append(el("span", "app-card-meta", metaText));
      }

      card.append(img, info);

      if (!sheetState.editMode && app.bang) {
        card.append(el("span", "app-bang-pill", `!${app.bang}`));
      }

      if (sheetState.editMode) {
        const isPinned = app.dock === "include";
        const pin = el("button", isPinned ? "card-action-btn pinned" : "card-action-btn", isPinned ? "★" : "☆");
        pin.type = "button";
        pin.title = isPinned ? "Remove dock pin" : "Pin to dock";
        pin.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          deps.onSetOverride(app.id, { dock: isPinned ? "auto" : "include" });
          deps.onRerender();
        });
        card.append(pin);
      }

      if (app.status === "degraded" || app.status === "down") {
        card.append(el("span", `status-dot ${app.status}`));
      }
      wrap.append(card);

      if (sheetState.editMode && sheetState.editingAppId === app.id) {
        wrap.append(renderAppOverrideEditor(app, deps));
      }
      grid.append(wrap);
    }

    section.append(el("h3", "group-heading", catName), grid);
    container.append(section);
  }
}

export function renderAppsSheet(deps: AppsSheetDeps): void {
  deps.titleEl.textContent = deps.profileCount > 1 ? `Apps (${deps.profile.name})` : "All apps";

  deps.headerActionsEl.innerHTML = "";
  const editToggle = el("button", deps.sheetState.editMode ? "btn active" : "btn", deps.sheetState.editMode ? "Done" : "Edit");
  editToggle.type = "button";
  editToggle.addEventListener("click", () => {
    deps.sheetState.editMode = !deps.sheetState.editMode;
    if (!deps.sheetState.editMode) deps.sheetState.editingAppId = null;
    renderAppsSheet(deps);
  });
  deps.headerActionsEl.append(editToggle);

  deps.bodyEl.innerHTML = "";
  if (deps.apps.length === 0) {
    const p = el("p", undefined, "No services discovered yet. Configure Kubernetes, VerandaEntry CRDs, Docker, or static apps in veranda.yaml.");
    p.style.color = "var(--text-secondary)";
    deps.bodyEl.append(p);
    return;
  }

  const filterIn = el("input", "sheet-filter");
  filterIn.type = "search";
  filterIn.placeholder = "Filter apps by name, category, or bang";
  filterIn.value = deps.sheetState.filterQuery;

  const listContainer = el("div");
  listContainer.style.display = "flex";
  listContainer.style.flexDirection = "column";
  listContainer.style.gap = "18px";

  filterIn.addEventListener("input", () => {
    deps.sheetState.filterQuery = filterIn.value;
    renderAppsList(listContainer, deps);
  });

  deps.bodyEl.append(filterIn, listContainer);
  renderAppsList(listContainer, deps);
}
