import { el } from "../dom";
import type { WeatherInfo } from "../types";

export function weatherIconSVG(icon: string): string {
  switch (icon) {
    case "sun":
      return `<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="4.5" fill="#f5c451"/><g stroke="#f5c451" stroke-width="1.8" stroke-linecap="round"><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/></g></svg>`;
    case "partly":
      return `<svg viewBox="0 0 24 24" fill="none"><circle cx="9.5" cy="9.5" r="3.6" fill="#f5c451"/><path d="M9.5 3.6v1.4M3.6 9.5H5M5.3 5.3l1 1M13.7 5.3l-1 1" stroke="#f5c451" stroke-width="1.6" stroke-linecap="round"/><path d="M9 18.5h8.2a3.3 3.3 0 0 0 .4-6.58A4.6 4.6 0 0 0 8.8 11a3.6 3.6 0 0 0 .2 7.5Z" fill="rgba(226,236,248,0.92)"/></svg>`;
    case "cloud":
      return `<svg viewBox="0 0 24 24" fill="none"><path d="M7.5 18.2h9.5a3.7 3.7 0 0 0 .5-7.36A5.2 5.2 0 0 0 7.4 9.7a4.2 4.2 0 0 0 .1 8.5Z" fill="rgba(218,230,244,0.86)"/></svg>`;
    case "fog":
      return `<svg viewBox="0 0 24 24" fill="none"><path d="M7.2 14h9.8a3.2 3.2 0 0 0 .4-6.38A4.6 4.6 0 0 0 8.2 6.8a3.6 3.6 0 0 0-1 7.2Z" fill="rgba(210,224,238,0.8)"/><path d="M4.5 17.2h15M6.5 20h11" stroke="rgba(196,214,232,0.75)" stroke-width="1.8" stroke-linecap="round"/></svg>`;
    case "rain":
      return `<svg viewBox="0 0 24 24" fill="none"><path d="M7.2 14.5h9.8a3.3 3.3 0 0 0 .4-6.58A4.7 4.7 0 0 0 8 7.1a3.7 3.7 0 0 0-.8 7.4Z" fill="rgba(218,230,244,0.88)"/><path d="M9 17.2l-1.1 3M13 17.2l-1.1 3M17 17.2l-1.1 3" stroke="#78b7f5" stroke-width="1.9" stroke-linecap="round"/></svg>`;
    case "snow":
      return `<svg viewBox="0 0 24 24" fill="none"><path d="M7.2 14.2h9.8a3.3 3.3 0 0 0 .4-6.58A4.7 4.7 0 0 0 8 6.8a3.7 3.7 0 0 0-.8 7.4Z" fill="rgba(222,234,248,0.9)"/><circle cx="8.8" cy="18.2" r="1.2" fill="#cde6ff"/><circle cx="12.5" cy="19.6" r="1.2" fill="#cde6ff"/><circle cx="16.2" cy="18.2" r="1.2" fill="#cde6ff"/></svg>`;
    case "storm":
      return `<svg viewBox="0 0 24 24" fill="none"><path d="M7.2 14.2h9.8a3.3 3.3 0 0 0 .4-6.58A4.7 4.7 0 0 0 8 6.8a3.7 3.7 0 0 0-.8 7.4Z" fill="rgba(206,218,234,0.86)"/><path d="M13 14.5 9.8 18.8h2.6l-1 3.4 4.2-4.8h-2.6l1-2.9Z" fill="#f6c953"/></svg>`;
    default:
      return `<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="4" fill="rgba(218,230,244,0.8)"/></svg>`;
  }
}

function buildHourlySparklineSVG(hourly: Array<{ tempC: number }>): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "weather-sparkline");
  svg.setAttribute("viewBox", "0 0 600 32");
  svg.setAttribute("preserveAspectRatio", "none");

  const n = hourly.length;
  if (n < 2) return svg;

  const minT = Math.min(...hourly.map((h) => h.tempC));
  const maxT = Math.max(...hourly.map((h) => h.tempC));
  const range = Math.max(1, maxT - minT);

  const pts: Array<[number, number]> = hourly.map((h, i) => [
    ((i + 0.5) / n) * 600,
    24 - ((h.tempC - minT) / range) * 16,
  ]);

  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    d += ` Q ${x0.toFixed(1)} ${y0.toFixed(1)} ${((x0 + x1) / 2).toFixed(1)} ${((y0 + y1) / 2).toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;

  const defs = document.createElementNS(ns, "defs");
  const grad = document.createElementNS(ns, "linearGradient");
  grad.setAttribute("id", "veranda-temp-fill");
  grad.setAttribute("x1", "0");
  grad.setAttribute("y1", "0");
  grad.setAttribute("x2", "0");
  grad.setAttribute("y2", "1");
  for (const [offset, opacity] of [["0%", "0.26"], ["100%", "0"]]) {
    const stop = document.createElementNS(ns, "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", "#8cc4f8");
    stop.setAttribute("stop-opacity", opacity);
    grad.append(stop);
  }
  defs.append(grad);

  const area = document.createElementNS(ns, "path");
  area.setAttribute("d", `${d} L ${last[0].toFixed(1)} 32 L ${pts[0][0].toFixed(1)} 32 Z`);
  area.setAttribute("fill", "url(#veranda-temp-fill)");

  const line = document.createElementNS(ns, "path");
  line.setAttribute("d", d);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "rgba(149, 198, 245, 0.72)");
  line.setAttribute("stroke-width", "2");
  line.setAttribute("stroke-linecap", "round");

  svg.append(defs, area, line);
  return svg;
}

export function renderWeatherSheet(titleEl: HTMLElement, bodyEl: HTMLElement, w: WeatherInfo): void {
  titleEl.textContent = w.location ? `Weather · ${w.location}` : "Weather";
  bodyEl.innerHTML = "";

  const hero = el("div", "weather-hero");
  const heroMain = el("div", "weather-hero-main");
  const heroIcon = el("span", "weather-hero-icon");
  heroIcon.innerHTML = weatherIconSVG(w.icon);
  const left = el("div");
  left.append(
    el("div", "weather-temp-lg", `${w.tempC}°C`),
    el("div", "weather-cond-lg", `${w.condition} · Feels like ${w.feelsLikeC}°C`)
  );
  heroMain.append(heroIcon, left);
  hero.append(heroMain);
  bodyEl.append(hero);

  const stats = el("div", "weather-stats");
  const addStat = (label: string, val: string) => {
    const box = el("div", "weather-stat");
    box.append(el("span", "weather-stat-label", label), el("span", "weather-stat-val", val));
    stats.append(box);
  };
  if (w.humidity) addStat("Humidity", `${w.humidity}%`);
  if (w.windKmh !== undefined) addStat("Wind", `${w.windKmh} km/h`);
  if (w.precipProb !== undefined) addStat("Precipitation", `${w.precipProb}%`);
  if (w.sunrise && w.sunset) addStat("Daylight", `${w.sunrise} / ${w.sunset}`);
  if (stats.childElementCount > 0) bodyEl.append(stats);

  if (w.hourly && w.hourly.length > 0) {
    const blk = el("div", "settings-block");
    const card = el("div", "weather-hourly-card");
    const scroller = el("div", "weather-hourly-scroll");
    const inner = el("div", "weather-hourly-inner");
    const track = el("div", "weather-hourly-track");

    w.hourly.forEach((h, idx) => {
      const col = el("div", idx === 0 ? "weather-hour-col now" : "weather-hour-col");
      const ic = el("span", "weather-icon-svg");
      ic.innerHTML = weatherIconSVG(h.icon);
      col.append(
        el("span", "weather-hour-time", idx === 0 ? "Now" : h.time.slice(0, 2)),
        ic,
        el("span", "weather-hour-precip", h.precipProb >= 20 ? `${h.precipProb}%` : ""),
        el("span", "weather-hour-temp", `${h.tempC}°`)
      );
      track.append(col);
    });

    inner.append(track, buildHourlySparklineSVG(w.hourly));
    scroller.append(inner);
    card.append(scroller);
    blk.append(el("div", "settings-label", "Next 12 hours"), card);
    bodyEl.append(blk);
  }

  if (w.daily && w.daily.length > 0) {
    const blk = el("div", "settings-block");
    const list = el("div", "weather-daily");

    const globalMin = Math.min(...w.daily.map((d) => d.minC));
    const globalMax = Math.max(...w.daily.map((d) => d.maxC));
    const span = Math.max(1, globalMax - globalMin);

    w.daily.forEach((d, idx) => {
      const row = el("div", "weather-day-row");
      const day = el("span", undefined, idx === 0 ? "Today" : d.day);
      day.style.fontWeight = idx === 0 ? "600" : "500";

      const iconCell = el("span", "weather-day-icon-cell");
      const ic = el("span", "weather-icon-svg");
      ic.innerHTML = weatherIconSVG(d.icon);
      iconCell.append(ic);
      if (d.precipProb >= 20) iconCell.append(el("span", "weather-day-precip", `${d.precipProb}%`));

      const lo = el("span", undefined, `${d.minC}°`);
      lo.style.color = "var(--text-muted)";
      lo.style.textAlign = "right";

      const track = el("div", "weather-bar-track");
      const fill = el("div", "weather-bar-fill");
      const leftPct = ((d.minC - globalMin) / span) * 100;
      const widthPct = Math.max(14, ((d.maxC - d.minC) / span) * 100);
      fill.style.left = `${leftPct}%`;
      fill.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
      track.append(fill);

      const hi = el("strong", undefined, `${d.maxC}°`);
      hi.style.textAlign = "right";

      row.append(day, iconCell, lo, track, hi);
      list.append(row);
    });
    blk.append(el("div", "settings-label", "5-day forecast"), list);
    bodyEl.append(blk);
  }
}
