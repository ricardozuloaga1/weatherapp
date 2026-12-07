/** Clean outline SVG pictograms for weather conditions and navigation. */

const PATHS = {
  cloud: 'M6 18h12a4 4 0 0 0 .2-8 6 6 0 0 0-11.5-1.3A4.7 4.7 0 0 0 6 18Z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon: 'M18 16A8 8 0 0 1 8 5a8 8 0 1 0 10 11Z',
  rain: 'M6 15h12a3.5 3.5 0 0 0 0-7 5.5 5.5 0 0 0-10.5-1A4 4 0 0 0 6 15Zm1 3-1 3m6-3-1 3m6-3-1 3',
  snow: 'M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3',
  storm: 'M6 15H5a4 4 0 0 1 0-8 6 6 0 0 1 11-1 4 4 0 0 1 2 8h-2M12 12l-4 6h4l-1 4 6-7h-5l1-3',
  fog: 'M4 8h16M2 12h20M5 16h14M7 20h10',
  chart: 'M5 18V11m5 7V5m5 13V8m5 10V3',
  hanger: 'M10 6a2 2 0 1 1 3 1.7V10l8 7a1 1 0 0 1-.7 1.8H3.7A1 1 0 0 1 3 17l9-7',
};

export function pictogram(name, className = '') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  path.setAttribute('d', PATHS[name] || PATHS.cloud);
  svg.append(path);
  return svg;
}

export function iconNameForCode(code, isDay = true) {
  if (code === 0) return isDay ? 'sun' : 'moon';
  if (code <= 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 95) return 'storm';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  return 'rain';
}

export function weatherIcon(code, isDay = true) {
  const span = document.createElement('span');
  span.className = 'weather-icon';
  span.append(pictogram(iconNameForCode(code, isDay)));
  if (code === 0) span.style.color = isDay ? '#e8a123' : '#49769b';
  if (code >= 51) span.style.color = '#2689dc';
  return span;
}
