/** Pure formatting and unit conversion helpers for WeatherAvatar. */

export function toUnitTemp(celsius, units = 'metric') {
  if (!Number.isFinite(celsius)) return NaN;
  return units === 'imperial' ? (celsius * 9) / 5 + 32 : celsius;
}

export function formatTemp(celsius, units = 'metric') {
  const val = toUnitTemp(celsius, units);
  return Number.isFinite(val) ? `${Math.round(val)}°` : '—°';
}

export function formatSpeed(kmh, units = 'metric') {
  if (!Number.isFinite(kmh)) return '—';
  if (units === 'imperial') return `${Math.round(kmh * 0.621371)} mph`;
  return `${Math.round(kmh)} km/h`;
}

export function formatPrecip(mm, units = 'metric', digits = 1) {
  if (!Number.isFinite(mm)) return '—';
  if (units === 'imperial') return `${(mm / 25.4).toFixed(2)} in`;
  return `${mm.toFixed(digits)} mm`;
}

export function formatVisibility(meters, units = 'metric') {
  if (!Number.isFinite(meters)) return '—';
  if (units === 'imperial') return `${(meters / 1609.344).toFixed(1)} mi`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatNumber(n, suffix = '', digits = 0) {
  return Number.isFinite(n) ? `${n.toFixed(digits)}${suffix}` : '—';
}

const COUNTRY_ABBR = {
  'United States': 'US',
  'United Kingdom': 'UK',
  'United Arab Emirates': 'UAE',
};

export function compactLocation(label) {
  if (!label || typeof label !== 'string') return 'Your forecast';
  const rawParts = label.split(',').map((s) => s.trim()).filter(Boolean);
  const parts = [];
  for (const part of rawParts) {
    if (!parts.some((p) => p.toLowerCase() === part.toLowerCase())) {
      parts.push(COUNTRY_ABBR[part] || part);
    }
  }
  if (parts.length <= 2) return parts.join(', ');
  return `${parts[0]}, ${parts[parts.length - 1]}`;
}

export function formatTimeLabel(iso) {
  if (!iso || iso.length < 16) return '—';
  const [h, m] = iso.slice(11, 16).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '—';
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

export function formatEpochInZone(epochSeconds, timeZone) {
  if (!Number.isFinite(epochSeconds)) return '—';
  const opts = { hour: 'numeric', minute: '2-digit' };
  if (timeZone) opts.timeZone = timeZone;
  try {
    return new Date(epochSeconds * 1000).toLocaleTimeString('en-US', opts);
  } catch {
    return new Date(epochSeconds * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
}

export function formatDayLabel(dateStr) {
  if (!dateStr) return '—';
  return new Date(`${dateStr}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
}

export function formatDateHeading(iso) {
  if (!iso || iso.length < 10) return '';
  return new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

export function windCompass(degrees) {
  if (!Number.isFinite(degrees)) return '';
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(degrees / 45) % 8];
}

export function aqiLabel(aqi) {
  if (!Number.isFinite(aqi)) return 'Temporarily unavailable';
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  if (aqi <= 200) return 'Unhealthy';
  return 'Very unhealthy';
}
