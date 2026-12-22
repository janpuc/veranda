try {
  const raw = localStorage.getItem("veranda.boot");
  if (raw) {
    const boot = JSON.parse(raw);
    const root = document.documentElement;
    if (boot.tone) root.dataset.tone = boot.tone;
    if (boot.clockStyle) root.dataset.clockStyle = boot.clockStyle;
    if (typeof boot.clockDepth === "boolean") root.dataset.clockDepth = String(boot.clockDepth);
    if (typeof boot.clockFade === "boolean") root.dataset.clockFade = String(boot.clockFade);
    if (boot.themeColor) {
      root.style.background = boot.themeColor;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", boot.themeColor);
    }
  }
} catch {}
