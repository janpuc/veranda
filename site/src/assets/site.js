const SCENES = [
  {
    id: "alpine",
    img: "./assets/images/alpine-dusk.webp",
    alt: "Veranda Alpine Dusk depth scene",
    caption: "Alpine Dusk with depth-layered clock, weather pill, icon-only macOS dock, and hover tooltip.",
  },
  {
    id: "misty",
    img: "./assets/images/misty-pines.webp",
    alt: "Veranda Misty Pines light depth scene",
    caption: "Misty Pines with automatic light contrast and Editorial serif typography tucked behind pines.",
  },
  {
    id: "mesa",
    img: "./assets/images/golden-mesa.webp",
    alt: "Veranda Golden Mesa with YouTube bang chip",
    caption: "Golden Mesa showing zero-shift inline bang search (!y) and floating suggestions.",
  },
  {
    id: "settings",
    img: "./assets/images/settings-coastal.webp",
    alt: "Veranda Settings wallpaper gallery",
    caption: "Frosted two-column Settings panel with curated depth scenes, clock controls, and sync tokens.",
  },
];

const INSTALLS = {
  helm: `helm install veranda oci://ghcr.io/janpuc/charts/veranda \\
  --namespace veranda --create-namespace \\
  --set config.server.publicUrl="https://veranda.example.com" \\
  --set route.enabled=true \\
  --set route.hostnames[0]="veranda.example.com"`,
  docker: `docker run -d --name veranda \\
  -p 8080:8080 \\
  -v $(pwd)/veranda.yaml:/config/veranda.yaml:ro \\
  -v veranda_data:/data \\
  -e VERANDA_CONFIG=/config/veranda.yaml \\
  ghcr.io/janpuc/veranda:latest`,
  demo: `git clone https://github.com/janpuc/veranda.git
cd veranda && make build
VERANDA_DEMO_APPS=true VERANDA_DATA_DIR=./data ./bin/veranda`,
};

document.addEventListener("DOMContentLoaded", () => {
  const screenImg = document.getElementById("showcase-img");
  const captionEl = document.getElementById("showcase-caption");
  const pills = document.querySelectorAll("[data-scene]");

  pills.forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-scene");
      const found = SCENES.find((s) => s.id === id);
      if (!found || !screenImg || !captionEl) return;
      pills.forEach((p) => p.classList.toggle("active", p === btn));
      screenImg.setAttribute("src", found.img);
      screenImg.setAttribute("alt", found.alt);
      captionEl.textContent = found.caption;
    });
  });

  const codeEl = document.getElementById("install-code");
  const tabBtns = document.querySelectorAll("[data-install]");
  const copyBtn = document.getElementById("install-copy");

  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-install");
      if (!key || !INSTALLS[key] || !codeEl) return;
      tabBtns.forEach((b) => b.classList.toggle("active", b === btn));
      codeEl.textContent = INSTALLS[key];
    });
  });

  if (copyBtn && codeEl) {
    copyBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(codeEl.textContent || "");
      copyBtn.textContent = "Copied";
      setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1500);
    });
  }
});
