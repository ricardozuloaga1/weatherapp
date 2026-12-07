/** Unit-aware 24-hour temperature and precipitation SVG chart for translucent atmospheric glass. */
import { formatTimeLabel, toUnitTemp } from './formatters.mjs';

export function renderTemperatureChart(target, rows, units = 'metric') {
  target.replaceChildren();
  const valid = (rows || []).filter((x) => Number.isFinite(x.temperature_2m));
  if (!valid.length) return;

  const temps = valid.map((x) => toUnitTemp(x.temperature_2m, units));
  const lo = Math.floor(Math.min(...temps)) - 1;
  const hi = Math.ceil(Math.max(...temps)) + 1;
  const ns = 'http://www.w3.org/2000/svg';

  const node = (tag, attrs, text) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const svg = node('svg', {
    viewBox: '0 0 340 132',
    role: 'img',
    'aria-label': 'Next 24 hours: temperature line and rain probability bars',
  });

  const defs = node('defs', {});
  const grad = node('linearGradient', { id: 'temp-area-grad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.append(
    node('stop', { offset: '0%', 'stop-color': '#ffffff', 'stop-opacity': '0.24' }),
    node('stop', { offset: '100%', 'stop-color': '#ffffff', 'stop-opacity': '0.0' })
  );
  defs.append(grad);
  svg.append(defs);

  for (let i = 0; i < 4; i++) {
    const y = 14 + i * 27;
    svg.append(
      node('path', { d: `M26 ${y}H310`, class: 'chart-grid' }),
      node('text', { x: 0, y: y + 3, class: 'chart-axis' }, `${Math.round(hi - (i * (hi - lo)) / 3)}°`),
      node('text', { x: 315, y: y + 3, class: 'chart-axis chart-axis-right' }, `${Math.round(100 - (i * 100) / 3)}%`)
    );
  }

  const pts = valid.map((h, i) => [
    28 + (i / (valid.length - 1 || 1)) * 278,
    95 - ((temps[i] - lo) / Math.max(1, hi - lo)) * 81,
  ]);

  for (const [i, h] of valid.entries()) {
    const prob = Math.max(0, Math.min(100, h.precipitation_probability || 0));
    const height = prob * 0.44;
    if (height < 1) continue;
    svg.append(
      node('rect', {
        x: pts[i][0] - 2.2,
        y: 100 - height,
        width: 4.4,
        height,
        rx: 2,
        class: 'chart-rain-bar',
      })
    );
  }

  svg.append(
    node('path', {
      d: `M${pts[0][0]} 100 L${pts.map((p) => p.join(' ')).join(' L')} L${pts.at(-1)[0]} 100 Z`,
      fill: 'url(#temp-area-grad)',
    }),
    node('polyline', {
      points: pts.map((p) => p.join(',')).join(' '),
      class: 'temperature-line',
    })
  );

  const ticks = [
    ...new Set([
      0,
      Math.round((valid.length - 1) / 3),
      Math.round(((valid.length - 1) * 2) / 3),
      valid.length - 1,
    ]),
  ];
  for (const i of ticks) {
    svg.append(
      node('circle', {
        cx: pts[i][0],
        cy: pts[i][1],
        r: 2.2,
        class: 'chart-dot',
      }),
      node(
        'text',
        { x: pts[i][0], y: 118, 'text-anchor': 'middle', class: 'chart-axis' },
        i === 0 ? 'Now' : formatTimeLabel(valid[i].time)
      )
    );
  }

  target.append(svg);
}
