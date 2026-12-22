try {
  const raw = localStorage.getItem("veranda.boot");
  if (raw) {
    const boot = JSON.parse(raw);
    if (boot.tone) document.documentElement.dataset.tone = boot.tone;
    if (boot.clockStyle) document.documentElement.dataset.clockStyle = boot.clockStyle;
    if (boot.themeColor) {
      document.documentElement.style.background = boot.themeColor;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", boot.themeColor);
    }
  }
} catch {}
