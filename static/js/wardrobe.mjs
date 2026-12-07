import { weatherScene } from './weather-scene.mjs';
import { createApiClient } from './wardrobe/api.mjs';
import { renderTemperatureChart } from './wardrobe/chart.mjs';
import {
  aqiLabel,
  compactLocation,
  formatDateHeading,
  formatDayLabel,
  formatEpochInZone,
  formatNumber,
  formatPrecip,
  formatSpeed,
  formatTemp,
  formatTimeLabel,
  formatVisibility,
  windCompass,
} from './wardrobe/formatters.mjs';
import { pictogram, weatherIcon } from './wardrobe/icons.mjs';
import { PARENT_PAGE, buildHash, parseHash } from './wardrobe/router.mjs';

const $ = (s) => document.querySelector(s);
const csrf = $('meta[name=csrf-token]').content;
const api = createApiClient(csrf);

const TITLES = {
  sun: 'Warm days',
  mild: 'Everyday layers',
  rain: 'Rain ready',
  warmrain: 'Warm & rainy',
  cold: 'Cold mornings',
  coldrain: 'Winter weather',
};

const ADVICE = {
  sun: 'Keep it light.',
  mild: 'Light layers now.',
  rain: 'Waterproof and comfortable.',
  warmrain: 'Lightweight. Rain ready.',
  cold: 'Warm layers today.',
  coldrain: 'Cold & wet.',
};

const WEATHER_NOTES = {
  sun: 'Breathable clothes for warm, dry days.',
  mild: 'A light layer for cool temperatures and breezes.',
  rain: 'Choose a waterproof outer layer and suitable shoes.',
  warmrain: 'Light, breathable rain protection.',
  cold: 'Choose insulation, warm trousers and boots.',
  coldrain: 'Choose waterproof insulation and warm, weatherproof footwear.',
};

const WARDROBE_MODE_PAGES = new Set([
  'welcome',
  'wardrobe',
  'detail',
  'change',
  'upload',
  'settings',
  'photo-preview',
  'setup',
]);

let state = null;
let weather = null;
let air = null;
let garments = [];
let page = 'today';
let filter = 'all';
let detailId = null;
let productId = null;
let previewId = null;
let busy = false;
let radar = null;
let radarTimer = null;
let weatherLoading = false;
let autoAttempt = '';
let previewWeather = '';
let setupData = { profiles: [], choices: [] };
let setupChoices = {};
let setupWeather = 'sun';
let setupStyle = 'All styles';
let setupUploading = false;
let cameraFile = null;
let finishAfterLocation = false;
let photoPreviewId = null;
let photoObjectURL = null;

const active = (j) => ['queued', 'submitting', 'polling', 'reviewing', 'checking'].includes(j.status);
const available = (j) => j.status === 'done' && (!j.preview || j.accepted);
const imgURL = (j) => '/api/fashn/images/' + j.id;
const outfitScenario = () => previewWeather || weather?.scenario;
const job = (id) => state?.jobs.find((j) => j.id === id);
const units = () => (state?.profile?.units === 'imperial' ? 'imperial' : 'metric');

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

function button(text, fn, cls) {
  const b = el('button', text, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}

function photo(src, alt, cls) {
  const im = el('img', undefined, cls);
  im.src = src;
  im.alt = alt;
  im.loading = 'lazy';
  return im;
}

function status(text) {
  $('#status').textContent = text || '';
}

function confirmAction(title, body, confirmLabel = 'Delete') {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  $('#confirm-ok').textContent = confirmLabel;
  return new Promise((resolve) => {
    const cleanup = (answer) => {
      $('#confirm-ok').onclick = null;
      $('#confirm-cancel').onclick = null;
      dialog.oncancel = null;
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    $('#confirm-ok').onclick = () => cleanup(true);
    $('#confirm-cancel').onclick = () => cleanup(false);
    dialog.oncancel = (e) => {
      e.preventDefault();
      cleanup(false);
    };
    dialog.showModal();
  });
}

// Replace placeholder text icons in bottom nav with crisp SVGs.
for (const [name, type] of [['today', 'cloud'], ['forecast', 'chart'], ['wardrobe', 'hanger']]) {
  const b = document.querySelector(`[data-page="${name}"]`);
  b.firstChild.remove();
  b.prepend(pictogram(type, 'nav-icon'));
}

function matching(j, k) {
  if (state.profile.weather_outfits?.[k]) {
    return j.id === state.weather_matches?.[k] && j.avatar_id === state.avatar && available(j);
  }
  const choices = state.profile.wardrobe?.[k] || [0, 0, 0];
  const selection = state.profile.weather_outfits?.[k];
  const expected = selection
    ? `${k}:photo:${selection.kind}:${selection.id}`
    : `${k}:${choices.join(',')}`;
  return (
    j.kind === 'outfit' &&
    j.avatar_id === state.avatar &&
    available(j) &&
    ((selection?.kind === 'look' && selection.id === j.id) ||
      (j.scenario === k &&
        (j.wardrobe_signature
          ? j.wardrobe_signature === expected
          : !selection && choices.every((x) => x === 0))))
  );
}

function closestLook() {
  if (!weather) return null;
  const fallback = {
    cold: 'mild',
    coldrain: 'rain',
    warmrain: 'rain',
    rain: 'mild',
    mild: 'rain',
    sun: 'mild',
  }[outfitScenario()];
  return state.jobs.find((j) => matching(j, fallback));
}

function dailyLook() {
  if (!weather) return null;
  const preferred = job(state.profile.preferred_looks?.[outfitScenario()]);
  return preferred && matching(preferred, outfitScenario())
    ? preferred
    : state.jobs.find((j) => matching(j, outfitScenario()));
}

function updateHeaderVisibility() {
  const hasAvatar = Boolean(state?.avatar);
  const hideNav = !hasAvatar || ['welcome', 'setup', 'photo-preview'].includes(page);
  document.body.classList.toggle('onboarding-mode', hideNav);
  document.body.classList.toggle('welcome-mode', page === 'welcome');
  $('#try-photo').hidden = !hasAvatar || ['welcome', 'photo-preview', 'setup', 'settings', 'upload'].includes(page);
  $('#unit-toggle').textContent = units() === 'imperial' ? '°F' : '°C';
  $('#unit-toggle').title = units() === 'imperial' ? 'Switch to Celsius (°C)' : 'Switch to Fahrenheit (°F)';
}

function navigate(next, { push = true, param = null } = {}) {
  if (!state?.avatar && ['today', 'forecast', 'wardrobe'].includes(next)) {
    next = 'welcome';
  }
  page = next;
  if (push) {
    const targetHash = buildHash(next, param);
    if (window.location.hash !== targetHash) {
      history.pushState(null, '', targetHash);
    }
  }
  $('#onboarding').hidden = Boolean(state?.avatar) || next !== 'today';
  document.body.classList.toggle('wardrobe-mode', WARDROBE_MODE_PAGES.has(next));
  updateHeaderVisibility();

  for (const p of document.querySelectorAll('.page')) {
    p.hidden = p.id !== `${next}-page`;
  }
  for (const b of document.querySelectorAll('[data-page]')) {
    const isCurrent =
      b.dataset.page === next ||
      (['detail', 'change', 'upload'].includes(next) && b.dataset.page === 'wardrobe') ||
      (next === 'rain' && b.dataset.page === 'forecast');
    b.setAttribute('aria-current', isCurrent ? 'page' : 'false');
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
  status('');
  if (next === 'wardrobe') renderLibrary();
  if (next === 'rain') loadRadar();
  if (next === 'settings') renderSettings();
  if (next !== 'rain' && radarTimer) {
    clearInterval(radarTimer);
    radarTimer = null;
    $('#radar-play').textContent = 'Play';
  }
}

function renderHours(target, rows) {
  target.replaceChildren();
  const u = units();
  for (const h of rows) {
    const d = el('div', undefined, 'hour');
    d.append(
      el('span', formatTimeLabel(h.time)),
      weatherIcon(h.weather_code, h.is_day !== 0),
      el('b', formatTemp(h.temperature_2m, u)),
      el('small', formatNumber(h.precipitation_probability, '%'), 'rain-chance')
    );
    target.append(d);
  }
}

function addMetric(target, label, value, note) {
  const c = el('article', undefined, 'panel metric');
  c.append(el('span', label), el('strong', value));
  if (note) c.append(el('small', note));
  target.append(c);
}

function renderWeather() {
  if (!weather) return;
  const u = units();
  const c = weather.current;
  const d = weather.days?.[0];
  const h = weather.hours?.[0];

  document.body.dataset.weatherScene = weatherScene(weather.code, weather.is_day);
  document.body.dataset.period = weather.is_day === false || weather.is_day === 0 ? 'night' : 'day';

  const shortCity = compactLocation(weather.location);
  $('#city-label').textContent = shortCity;
  $('#location-button').title = weather.location;
  $('#wardrobe-weather').textContent = `${shortCity} · ${formatTemp(weather.temperature, u)} · ${weather.condition}`;

  $('#severe-alert').hidden = !weather.severe;
  $('#forecast-severe').hidden = !weather.severe;

  $('#date-label').textContent = formatDateHeading(weather.observed_at);
  $('#temperature').textContent = formatTemp(weather.temperature, u);
  $('#condition').textContent = weather.condition;
  $('#high-low').textContent = `H: ${formatTemp(d?.temperature_2m_max, u)}  L: ${formatTemp(d?.temperature_2m_min, u)}  ·  Feels like ${formatTemp(weather.feels_like, u)}`;
  $('#rain-summary').textContent = `☂︎  ${weather.rain_message}  ›`;

  renderHours($('#today-hours'), weather.hours || []);
  renderHours($('#forecast-hours'), weather.hours || []);
  renderTemperatureChart($('#temperature-chart'), weather.hours || [], u);

  // Window chips active state
  const activeWindow = state?.profile?.window || weather.window || '6h';
  for (const b of document.querySelectorAll('#window-chips button')) {
    b.setAttribute('aria-pressed', String(b.dataset.window === activeWindow));
  }

  // 7-day forecast
  $('#week').replaceChildren();
  const days = weather.days || [];
  const lo = Math.min(...days.map((x) => x.temperature_2m_min));
  const hi = Math.max(...days.map((x) => x.temperature_2m_max));
  for (const [i, x] of days.entries()) {
    const r = el('div', undefined, 'day-row');
    const range = el('span', undefined, 'temp-range');
    const bar = el('i');
    bar.style.marginLeft = `${((x.temperature_2m_min - lo) / Math.max(1, hi - lo)) * 100}%`;
    bar.style.width = `${((x.temperature_2m_max - x.temperature_2m_min) / Math.max(1, hi - lo)) * 100}%`;
    range.append(bar);
    r.append(
      el('b', i === 0 ? 'Today' : formatDayLabel(x.time)),
      weatherIcon(x.weather_code),
      el('small', formatNumber(x.precipitation_probability_max, '%'), 'rain-chance'),
      el('span', formatTemp(x.temperature_2m_min, u)),
      range,
      el('b', formatTemp(x.temperature_2m_max, u))
    );
    $('#week').append(r);
  }

  // Metrics
  for (const id of ['today-metrics', 'all-metrics', 'rain-metrics']) {
    $('#' + id).replaceChildren();
  }
  const direction = windCompass(c.wind_direction_10m);
  const aqi = air?.us_aqi;
  const specs = [
    ['Wind', formatSpeed(c.wind_speed_10m, u), `${direction} · Gusts ${formatSpeed(c.wind_gusts_10m, u)}`],
    ['Humidity', formatNumber(c.relative_humidity_2m, '%'), 'Relative humidity'],
    ['UV index', formatNumber(h?.uv_index, '', 1), `Current forecast · peak ${formatNumber(d?.uv_index_max, '', 1)}`],
    ['Air quality', formatNumber(aqi), `${aqiLabel(aqi)} · US AQI`],
    ['Visibility', formatVisibility(h?.visibility, u), 'Hourly forecast'],
    ['Pressure', formatNumber(c.surface_pressure, ' hPa'), 'Surface pressure'],
    ['Precipitation', formatPrecip(d?.precipitation_sum, u), 'Today’s forecast total'],
    ['Feels like', formatTemp(weather.feels_like, u), 'Accounts for wind & humidity'],
  ];
  specs.forEach((x, i) => {
    addMetric($('#all-metrics'), ...x);
    if (i < 4) addMetric($('#today-metrics'), ...x);
    if ([0, 4, 5, 6].includes(i)) addMetric($('#rain-metrics'), ...x);
  });

  $('#sunrise').textContent = formatTimeLabel(d?.sunrise);
  $('#sunset').textContent = formatTimeLabel(d?.sunset);
  const refreshedInZone = formatEpochInZone(weather.fetched_at, weather.timezone);
  $('#weather-updated').textContent = `Forecast observed ${formatTimeLabel(weather.observed_at)} · ${weather.timezone || 'Local'} · refreshed ${refreshedInZone}`;

  $('#rain-explanation').textContent = weather.rain_message;
  $('#rain-temperature').textContent = formatTemp(weather.temperature, u);
  $('#rain-condition').textContent = weather.condition;
  $('#rain-feels').textContent = `Feels like ${formatTemp(weather.feels_like, u)}`;

  const rainLook = state.jobs.find((j) => matching(j, 'rain'));
  $('#rain-look').hidden = !rainLook;
  if (rainLook) {
    $('#rain-look-image').src = imgURL(rainLook);
    $('#rain-look').onclick = () => openDetail(rainLook.id);
  }

  $('#rain-bars').replaceChildren();
  const intervals = weather.rain_intervals || [];
  const maxPrecip = Math.max(0.5, ...intervals.map((x) => x.precipitation || 0));
  for (const x of intervals) {
    const col = el('div', undefined, 'rain-column');
    const bar = el('i');
    bar.style.height = `${Math.max(2, ((x.precipitation || 0) / maxPrecip) * 70)}px`;
    const val = u === 'imperial' ? ((x.precipitation || 0) / 25.4).toFixed(2) : formatNumber(x.precipitation, '', 1);
    col.append(el('small', val), bar, el('span', formatTimeLabel(x.time)));
    $('#rain-bars').append(col);
  }
  $('#rain-empty').textContent = intervals.length
    ? `Amounts in ${u === 'imperial' ? 'inches' : 'mm'} per 15 minutes. Model forecast, not minute-by-minute radar.`
    : 'Short-interval rain forecast unavailable for this location.';

  renderDaily();
}

function renderDaily() {
  if (!state) return;
  const scenario = outfitScenario();
  const selected = state.profile.weather_outfits?.[scenario];
  const reference = setupData.choices.find((c) => c.kind === selected?.kind && c.id === selected?.id);

  $('#weather-preview-note').textContent = previewWeather
    ? `Outfit test: ${state.catalog[previewWeather].label}. Forecast above remains live.`
    : 'Outfit follows the live forecast.';
  $('#outfit-reference').hidden = !reference;
  if (reference) {
    $('#outfit-reference-image').src = reference.image;
    $('#outfit-reference-name').textContent = reference.name;
  }

  $('#another-weather-look').hidden = !weather || (state.profile.weather_options?.[scenario]?.length || 0) < 2;
  $('#another-weather-look').disabled = busy || state.jobs.some(active);

  const base = job(state.avatar);
  const look = dailyLook();
  const closest = closestLook();
  const shown = look || closest || base;

  $('#onboarding').hidden = Boolean(base) || page !== 'today';
  $('#today-look').hidden = !base;

  if (shown) {
    const avatarEl = $('#today-avatar');
    avatarEl.hidden = false;
    avatarEl.onerror = () => {
      avatarEl.onerror = null;
      avatarEl.src = imgURL(shown);
    };
    avatarEl.src = `${imgURL(shown)}/cutout`;
    avatarEl.onclick = () => openDetail(shown.id);
    $('#today-piece').hidden = false;
    $('#today-piece-image').src = `${imgURL(shown)}/detail/top`;
    $('#today-piece').onclick = () => openDetail(shown.id);
  }

  $('#outfit-advice').textContent =
    look && reference ? reference.name : weather ? ADVICE[scenario] : 'Your saved wardrobe';

  let reasonText = 'Choose a location to match your wardrobe to the weather.';
  if (weather) {
    if (previewWeather) {
      reasonText = look
        ? `${state.catalog[previewWeather].label} · preview`
        : 'Preview outfit not generated yet · showing saved fallback.';
    } else if (look && reference) {
      reasonText = state.catalog[scenario].label;
      if (weather.swing >= 8) {
        reasonText += ' · wide swing, bring a layer';
      }
    } else if (!look && closest) {
      reasonText = scenario.startsWith('cold')
        ? 'Add a warmer outer layer'
        : 'Adjust your layer for these conditions';
    } else {
      reasonText = weather.wet ? 'Water-resistant layers' : 'Comfortable layers for the hours ahead';
    }
  }
  $('#outfit-reason').textContent = reasonText;
  $('#outfit-reason').title = weather?.reason || '';

  $('#saved-badge').hidden = Boolean(look);
  $('#saved-badge').textContent = look ? '' : closest ? 'Closest look' : 'Original avatar';
  $('#open-look').hidden = !shown;
  $('#open-look').onclick = () => openDetail(shown.id);

  const pending = job(state.weather_pending?.[scenario]);
  $('#create-weather-look').hidden = !weather || Boolean(look);
  $('#create-weather-look').disabled = busy || !state.ready || Boolean(pending && pending.status !== 'done');
  $('#create-weather-look').textContent = pending
    ? active(pending)
      ? pending.quality_state === 'repairing'
        ? 'Refining clothes…'
        : pending.quality_state === 'checking'
          ? 'Checking your outfit…'
          : 'Creating your look…'
      : 'Preview needs review'
    : 'Create this weather look';
  $('#generation-price').hidden = !weather || Boolean(look);
  if (pending?.error) status(pending.error);
  if (pending?.quality_note) status(pending.quality_note);

  const candidate = [...state.jobs].reverse().find((j) => j.kind === 'base' && !j.rejected);
  $('#create-avatar').hidden = Boolean(candidate);
  $('#create-avatar').disabled = busy || !state.photo || !state.ready;
  $('#candidate').hidden = candidate?.status !== 'done';
  $('#approve-avatar').hidden = candidate?.status !== 'done';
  $('#reject-avatar').hidden = candidate?.status !== 'done';
  if (candidate?.status === 'done') $('#candidate').src = imgURL(candidate);
  if (!base && candidate?.error) status(candidate.error);
}

function renderLibrary() {
  if (!state) return;
  const order = ['mild', 'rain', 'sun', 'cold', 'warmrain', 'coldrain'];
  const list = state.jobs
    .filter((j) => j.kind === 'outfit' && available(j) && j.avatar_id === state.avatar)
    .sort((a, b) => order.indexOf(a.scenario) - order.indexOf(b.scenario));

  $('#look-filters').replaceChildren();
  for (const [key, name] of [['all', 'All'], ['mild', 'Light layers'], ['rain', 'Rain'], ['sun', 'Warm'], ['cold', 'Cold']]) {
    const b = button(name, () => {
      filter = key;
      renderLibrary();
    });
    b.setAttribute('aria-pressed', String(filter === key));
    $('#look-filters').append(b);
  }

  $('#look-grid').replaceChildren();
  const visible = list.filter(
    (j) =>
      filter === 'all' ||
      j.scenario === filter ||
      (filter === 'rain' && j.scenario === 'warmrain') ||
      (filter === 'cold' && j.scenario === 'coldrain')
  );
  for (const j of visible) {
    const isToday = j.id === dailyLook()?.id;
    const b = button('', () => openDetail(j.id), 'look-card');
    const media = el('div', undefined, 'look-card-media');
    media.append(photo(imgURL(j), TITLES[j.scenario] || 'Saved outfit'));
    if (isToday) media.append(el('span', 'Today', 'look-card-tag'));
    b.append(
      media,
      el('strong', TITLES[j.scenario] || 'Saved look'),
      el('small', state.catalog[j.scenario]?.label || 'Saved')
    );
    if (isToday) b.classList.add('recommended');
    $('#look-grid').append(b);
  }
  if (!$('#look-grid').children.length) {
    $('#look-grid').append(el('p', 'No saved looks in this category yet.', 'fine'));
  }

  // Unsaved preview drafts with Discard button
  const drafts = state.jobs.filter((j) => j.preview && !j.accepted && j.avatar_id === state.avatar);
  $('#drafts-panel').hidden = !drafts.length;
  $('#drafts').replaceChildren();
  for (const j of drafts) {
    const wrap = el('div', undefined, 'look-card-wrap');
    const b = button(
      '',
      () => {
        previewId = j.id;
        detailId = j.parent_look_id || state.avatar;
        productId = Object.values(j.garment_ids || {})[0] || null;
        $('#change-image').src = imgURL(j.status === 'done' ? j : job(detailId));
        $('#preview-badge').textContent = j.status === 'done' ? 'Preview · not saved' : j.status;
        $('#save-preview').hidden = j.status !== 'done';
        $('#discard-preview').hidden = active(j);
        $('#try-on').hidden = true;
        navigate('change');
        if (j.error) status(j.error);
      },
      'look-card'
    );
    if (j.status === 'done') b.append(photo(imgURL(j), 'Unsaved garment preview'));
    b.append(
      el('strong', j.full_outfit ? 'Outfit preview' : 'Garment preview'),
      el(
        'small',
        j.status === 'done'
          ? 'Review & save'
          : j.quality_state === 'repairing'
            ? 'Refining clothes'
            : j.status
      )
    );
    wrap.append(b);
    if (!active(j)) {
      const actions = el('div', undefined, 'card-mini-actions');
      actions.append(
        button(
          'Discard',
          () =>
            act(async () => {
              await api.del(`/api/fashn/jobs/${j.id}`);
              await refresh();
              status('Preview discarded.');
            }),
          'card-mini-btn danger'
        )
      );
      wrap.append(actions);
    }
    $('#drafts').append(wrap);
  }

  // Garment photographs with delete option in library view
  for (const target of ['garment-library', 'change-products']) {
    const grid = $('#' + target);
    grid.replaceChildren();
    if (!garments.length && target === 'garment-library') {
      grid.append(el('p', 'No garment photos uploaded yet.', 'fine'));
      continue;
    }
    for (const g of garments) {
      const wrap = el('div', undefined, 'look-card-wrap');
      const b = button(
        '',
        () => {
          if (target === 'change-products') {
            productId = g.id;
            renderProducts();
          } else {
            status('Open a saved look, then choose “Change a piece” to try on this garment.');
          }
        },
        'product'
      );
      b.dataset.product = g.id;
      b.append(photo(g.image, g.name), el('span', g.name));
      if (g.source.startsWith('https://')) {
        const a = el('a', 'Product source');
        a.href = g.source;
        a.target = '_blank';
        a.rel = 'noopener';
        a.onclick = (e) => e.stopPropagation();
        b.append(a);
      } else {
        b.append(el('small', g.source));
      }
      wrap.append(b);
      if (target === 'garment-library') {
        const mini = el('div', undefined, 'card-mini-actions');
        mini.append(
          button(
            'Remove',
            async () => {
              const ok = await confirmAction(
                'Remove garment photo?',
                `Delete “${g.name}” from your garment library? Saved avatar looks already generated stay intact.`
              );
              if (!ok) return;
              await act(async () => {
                await api.del(`/api/garments/${g.id}`);
                garments = (await api.get('/api/garments')).items;
                await refresh();
                await loadSetup();
                renderLibrary();
                status('Garment photo removed.');
              });
            },
            'card-mini-btn danger'
          )
        );
        wrap.append(mini);
      }
      grid.append(wrap);
    }
  }
  renderProducts();
}

function renderProducts() {
  for (const b of document.querySelectorAll('#change-products button.product')) {
    b.setAttribute('aria-pressed', String(b.dataset.product === productId));
  }
  $('#try-on').disabled = busy || !productId || Boolean(previewId && active(job(previewId) || {}));
}

function renderSettings() {
  if (!state) return;
  const p = state.profile || {};
  $('#pref-units').value = units();
  $('#pref-comfort').value = p.comfort || 'balanced';
  $('#pref-activity').value = p.activity || 'everyday';
  $('#auto-create').checked = Boolean(p.auto_generation);

  // Saved cities chips
  const container = $('#saved-cities');
  container.replaceChildren();
  const saved = p.saved_locations?.length ? p.saved_locations : p.location ? [p.location] : [];
  for (const loc of saved) {
    const isCurrent =
      p.location && loc.latitude === p.location.latitude && loc.longitude === p.location.longitude;
    const chip = el('div', undefined, 'city-chip' + (isCurrent ? ' active' : ''));
    chip.append(
      button(compactLocation(loc.label), () => act(() => setLocation(loc)))
    );
    if (saved.length > 1) {
      const rem = button(
        '×',
        () =>
          act(async () => {
            await api.post('/api/weather/profile', { remove_location: loc });
            await refresh();
            renderSettings();
          }),
        'city-chip-remove'
      );
      rem.setAttribute('aria-label', `Remove ${loc.label}`);
      chip.append(rem);
    }
    container.append(chip);
  }

  // Credit allowance meter
  const used = Number(state.credits_used ?? 0);
  const limit = Number(state.user_credit_limit ?? 12);
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  $('#credit-summary').textContent = `${used} / ${limit} credits`;
  $('#credit-bar-fill').style.width = `${pct}%`;
  const remaining = Math.max(0, limit - used);
  $('#credit-global-note').textContent = `${remaining} credits remaining in this session’s local allowance (global pilot cap: ${state.global_credits_used ?? used} / ${state.global_credit_limit ?? 24}).`;
}

function openDetail(id, { push = true } = {}) {
  const j = job(id);
  if (!j || j.status !== 'done') return;
  detailId = id;
  $('#detail-title').textContent = j.kind === 'base' ? 'Your approved avatar' : TITLES[j.scenario] || 'Your look';
  $('#detail-image').src = imgURL(j);
  $('#detail-badge').textContent = j.preview && !j.accepted ? 'Preview' : '✓ Saved';
  $('#detail-pieces').replaceChildren();
  for (const [i, part] of ['top', 'bottom', 'shoes'].entries()) {
    const g = garments.find((x) => x.id === j.garment_ids?.[part]);
    const card = el('article', undefined, 'product');
    card.append(
      photo(g ? g.image : `${imgURL(j)}/detail/${part}`, g?.name || ['Top & layer', 'Trousers', 'Shoes'][i]),
      el('span', g?.name || ['Top & layer', 'Trousers', 'Shoes'][i]),
      el('small', g ? 'Source garment photo' : 'As worn · saved image')
    );
    $('#detail-pieces').append(card);
  }
  $('#wear-look').hidden = j.kind === 'base';
  $('#change-piece').hidden = !state.avatar;
  navigate('detail', { push, param: id });
}

async function refresh() {
  const wasCreating = state?.jobs.some(active);
  state = await api.get('/api/fashn');
  if (wasCreating && !state.jobs.some(active) && dailyLook()) {
    status('Your selected outfit is ready.');
  }
  updateHeaderVisibility();
  renderDaily();
  renderPhotoPreview();
  if (page === 'wardrobe') renderLibrary();
  if (page === 'settings') renderSettings();
  if (page === 'change' && previewId) {
    const j = job(previewId);
    if (j?.status === 'done') {
      $('#change-image').src = imgURL(j);
      $('#preview-badge').textContent = 'Preview · not saved';
      $('#save-preview').hidden = false;
      $('#discard-preview').hidden = false;
      $('#try-on').hidden = true;
    } else if (j?.error) {
      status(j.error);
    } else {
      $('#preview-badge').textContent = 'Creating your preview…';
    }
  }
}

async function act(fn) {
  if (busy) return;
  busy = true;
  renderProducts();
  try {
    await fn();
  } catch (e) {
    status(e.message);
  } finally {
    busy = false;
    renderDaily();
    renderProducts();
    renderPhotoPreview();
    if (page === 'setup') renderSetup();
  }
}

async function loadWeather() {
  if (weatherLoading || !state) return;
  if (!state.profile.location) {
    $('#condition').textContent = 'Choose your city';
    $('#rain-summary').textContent = 'Set a location to get a live forecast';
    return;
  }
  weatherLoading = true;
  $('#refresh').disabled = true;
  try {
    weather = await api.get('/api/weather/today');
    $('#weather-error').hidden = true;
    renderWeather();
    api
      .get('/api/weather/air')
      .then((d) => {
        air = d;
        renderWeather();
      })
      .catch(() => {
        air = null;
        renderWeather();
      });
    if (
      !previewWeather &&
      state.profile.auto_generation &&
      !dailyLook() &&
      state.avatar &&
      !state.jobs.some(active) &&
      autoAttempt !== outfitScenario()
    ) {
      autoAttempt = outfitScenario();
      await createWeatherLook();
    }
  } catch (e) {
    $('#weather-error').hidden = false;
    $('#weather-error').textContent =
      e.message + (weather ? ' Showing the last successful forecast; refresh to try again.' : '');
    if (!weather) $('#condition').textContent = 'Forecast unavailable';
  } finally {
    weatherLoading = false;
    $('#refresh').disabled = false;
  }
}

async function createWeatherLook() {
  if (!weather) return;
  const draft = job(state.weather_pending?.[outfitScenario()]);
  if (draft?.status === 'done') {
    openDetail(draft.id);
    status(draft.quality_note || 'Review this outfit before saving.');
    return;
  }
  await act(async () => {
    const result = await api.post('/api/fashn/dress', { scenario: outfitScenario(), consent: true });
    await refresh();
    status(
      result.reused
        ? 'Using your saved outfit. No new generation charge.'
        : 'Creating and checking your outfit. Only missing pieces are repaired; up to 9 FASHN credits total.'
    );
  });
}

async function loadRadar() {
  if (radar) return;
  $('#radar-status').textContent = 'Loading recent radar…';
  try {
    radar = await api.get('/api/weather/radar');
    $('#radar-slider').max = radar.frames.length - 1;
    $('#radar-slider').value = radar.frames.length - 1;
    $('#radar-slider').disabled = false;
    $('#radar-play').disabled = false;
    showRadar();
  } catch (e) {
    $('#radar-status').textContent = e.message;
  }
}

function showRadar() {
  const f = radar?.frames[$('#radar-slider').value];
  if (!f) return;
  $('#radar-status').hidden = false;
  $('#radar-status').textContent = 'Loading radar image…';
  $('#radar-image').hidden = true;
  $('#radar-pin').hidden = true;
  $('#radar-image').onload = () => {
    $('#radar-status').hidden = true;
    $('#radar-image').hidden = false;
    $('#radar-pin').hidden = false;
  };
  $('#radar-image').onerror = () => {
    $('#radar-status').textContent = 'Radar tiles are temporarily unavailable.';
  };
  $('#radar-image').src = f.image;
  $('#radar-time').textContent = `${formatEpochInZone(f.time, weather?.timezone)} · past observation`;
}

function renderPhotoPreview() {
  if (!state) return;
  $('#photo-preview-back').textContent = state.avatar ? '‹ Today' : '‹ How it works';
  $('#photo-heading').textContent = state.avatar ? 'Photo & profiles' : 'Your day. Already dressed.';
  const candidates =
    state.jobs.filter(
      (j) =>
        j.kind === 'base' &&
        j.id !== state.avatar &&
        !j.rejected &&
        !setupData.profiles.some((p) => p.avatar === j.id)
    ) || [];

  $('#avatar-preview-list').replaceChildren();
  for (const j of candidates) {
    const wrap = el('div', undefined, 'look-card-wrap');
    const b = button(
      j.status === 'done' ? 'View preview' : j.status,
      () => {
        photoPreviewId = j.id;
        renderPhotoPreview();
      },
      'look-card'
    );
    if (j.status === 'done') b.prepend(photo(imgURL(j), 'Avatar preview'));
    wrap.append(b);
    if (!active(j)) {
      const mini = el('div', undefined, 'card-mini-actions');
      mini.append(
        button(
          'Discard',
          () =>
            act(async () => {
              await api.del(`/api/fashn/jobs/${j.id}`);
              if (photoPreviewId === j.id) photoPreviewId = null;
              await refresh();
              status('Preview discarded.');
            }),
          'card-mini-btn danger'
        )
      );
      wrap.append(mini);
    }
    $('#avatar-preview-list').append(wrap);
  }

  const current = job(photoPreviewId);
  $('#new-avatar-preview').hidden = current?.status !== 'done';
  $('#avatar-approval').hidden = current?.status !== 'done' || Boolean(current?.rejected);
  if (current?.status === 'done') $('#new-avatar-preview').src = imgURL(current);
  $('#photo-preview-status').textContent =
    current?.error ||
    (current?.status === 'done'
      ? 'Preview ready. Approve it to choose your weather wardrobe.'
      : current && active(current)
        ? 'Creating your avatar preview…'
        : '');
  $('#generate-photo-preview').disabled =
    busy ||
    !state.ready ||
    !($('#preview-photo').files.length || cameraFile) ||
    Boolean(current && active(current));
}

async function loadSetup() {
  setupData = await api.get('/api/setup');
  renderDaily();
  $('#avatar-profiles').replaceChildren();
  for (const p of setupData.profiles) {
    const wrap = el('div', undefined, 'look-card-wrap');
    const b = button(
      '',
      () =>
        act(async () => {
          await api.post('/api/setup/switch', { id: p.avatar });
          await refresh();
          await loadSetup();
          if (state.profile.wardrobe_complete) {
            navigate('today');
            await loadWeather();
          } else {
            await openSetup();
          }
        }),
      'look-card'
    );
    b.append(
      photo('/api/fashn/images/' + p.avatar, p.name),
      el('strong', p.name),
      el('small', p.avatar === state.avatar ? 'Active profile' : 'Switch profile')
    );
    wrap.append(b);

    const mini = el('div', undefined, 'card-mini-actions');
    mini.append(
      button(
        'Rename',
        async () => {
          const nextName = window.prompt('Profile name:', p.name);
          if (!nextName || !nextName.trim()) return;
          await act(async () => {
            await api.patch(`/api/setup/profiles/${p.avatar}`, { name: nextName.trim() });
            await loadSetup();
            status('Profile renamed.');
          });
        },
        'card-mini-btn'
      )
    );
    if (p.avatar !== state.avatar) {
      mini.append(
        button(
          'Delete',
          async () => {
            const ok = await confirmAction(
              'Delete profile?',
              `Remove profile “${p.name}” and its wardrobe selections?`
            );
            if (!ok) return;
            await act(async () => {
              await api.del(`/api/setup/profiles/${p.avatar}`);
              await loadSetup();
              status('Profile deleted.');
            });
          },
          'card-mini-btn danger'
        )
      );
    }
    wrap.append(mini);
    $('#avatar-profiles').append(wrap);
  }
}

async function openSetup() {
  await loadSetup();
  setupChoices = structuredClone(
    state.profile.weather_options ||
      Object.fromEntries(Object.entries(state.profile.weather_outfits || {}).map(([k, v]) => [k, [v]]))
  );
  setupStyle = 'All styles';
  setupWeather = Object.keys(state.catalog).find((k) => !setupChoices[k]?.length) || 'sun';
  renderSetup();
  navigate('setup');
}

function renderSetup() {
  if (!state) return;
  $('#setup-avatar').replaceChildren(
    photo('/api/fashn/images/' + state.avatar, 'Your approved avatar'),
    el('span', 'Active avatar')
  );

  $('#setup-weather-tabs').replaceChildren();
  for (const [key, c] of Object.entries(state.catalog)) {
    const hasPick = Boolean(setupChoices[key]?.length);
    const b = button(c.label, () => {
      setupWeather = key;
      setupStyle = 'All styles';
      renderSetup();
    });
    b.setAttribute('aria-pressed', String(key === setupWeather));
    if (hasPick) b.classList.add('has-pick');
    $('#setup-weather-tabs').append(b);
  }
  $('#setup-weather-tabs button[aria-pressed="true"]')?.scrollIntoView({
    inline: 'nearest',
    block: 'nearest',
  });

  const filledCount = Object.values(setupChoices).filter((v) => v.length).length;
  const totalSelected = Object.values(setupChoices).reduce((n, v) => n + v.length, 0);
  $('#setup-weather-title').textContent = state.catalog[setupWeather].label;
  $('#setup-count').textContent = `${filledCount}/6 bands · ${totalSelected} looks`;
  $('#setup-sticky-status').textContent =
    filledCount === 6
      ? `All 6 weather types ready · ${totalSelected} looks`
      : `Select at least 1 look for ${6 - filledCount} more weather ${6 - filledCount === 1 ? 'band' : 'bands'}`;
  $('#setup-weather-note').textContent = WEATHER_NOTES[setupWeather];

  const weatherChoices = setupData.choices
    .filter(
      (c) =>
        !c.weather ||
        c.weather.includes(setupWeather) ||
        (setupChoices[setupWeather] || []).some((v) => v.id === c.id && v.kind === c.kind)
    )
    .sort((a, b) => (b.kind === 'starter') - (a.kind === 'starter'));

  const styles = ['All styles', ...new Set(weatherChoices.map((c) => c.style || 'My looks'))];
  $('#setup-style-tabs').replaceChildren();
  for (const style of styles) {
    const btn = button(style, () => {
      setupStyle = style;
      renderSetup();
    });
    btn.setAttribute('aria-pressed', String(setupStyle === style));
    $('#setup-style-tabs').append(btn);
  }

  $('#setup-choices').replaceChildren();
  for (const c of weatherChoices.filter(
    (c) => setupStyle === 'All styles' || (c.style || 'My looks') === setupStyle
  )) {
    const selected = (setupChoices[setupWeather] || []).some((v) => v.id === c.id && v.kind === c.kind);
    const b = button(
      '',
      () => {
        const choices = setupChoices[setupWeather] || [];
        setupChoices[setupWeather] = selected
          ? choices.filter((v) => v.id !== c.id || v.kind !== c.kind)
          : [...choices, { kind: c.kind, id: c.id }];
        renderSetup();
      },
      'look-card'
    );
    b.setAttribute('aria-pressed', String(selected));
    const media = el('div', undefined, 'look-card-media');
    media.append(photo(c.image, c.name));
    if (selected) media.append(el('span', '✓', 'look-card-check'));
    b.append(
      media,
      el('strong', c.name),
      el('small', c.style || 'My looks')
    );
    if (c.coverage) b.append(el('small', c.coverage));
    const card = el('div', undefined, 'setup-option');
    card.append(b);
    if (c.source_url) {
      const a = el('a', 'UNIQLO source');
      a.href = c.source_url;
      a.target = '_blank';
      a.rel = 'noopener';
      card.append(a);
    }
    $('#setup-choices').append(card);
  }

  if (!$('#setup-choices').children.length) {
    $('#setup-choices').append(el('p', 'No looks in this filter. Choose All styles or add your own photo.', 'fine'));
  }

  $('#setup-summary').replaceChildren();
  for (const [key, c] of Object.entries(state.catalog)) {
    const choices = setupChoices[key] || [];
    const selected = setupData.choices.filter((x) => choices.some((v) => v.id === x.id && v.kind === x.kind));
    const b = button(
      `${c.label} · ${selected.length ? `${selected.length} ${selected.length === 1 ? 'look' : 'looks'} selected` : 'Choose at least one'}`,
      () => {
        setupWeather = key;
        setupStyle = 'All styles';
        renderSetup();
      },
      'setup-summary-row'
    );
    for (const item of selected.slice(0, 3)) b.prepend(photo(item.image, item.name));
    $('#setup-summary').append(b);
  }

  $('#finish-setup').disabled = busy || Object.keys(state.catalog).some((k) => !setupChoices[k]?.length);
}

async function setLocation(loc) {
  await api.post('/api/weather/profile', { location: loc, welcome_seen: true });
  weather = null;
  air = null;
  radar = null;
  await refresh();
  if (!state.avatar) navigate('photo-preview');
  else if (!state.profile.wardrobe_complete) await openSetup();
  else navigate('today');
  await loadWeather();
  if (finishAfterLocation && weather) {
    finishAfterLocation = false;
    await finishToday();
  }
}

async function finishToday() {
  if (!dailyLook()) {
    await api.post('/api/fashn/dress', { scenario: outfitScenario(), consent: true });
    await refresh();
    status('Wardrobe saved. Creating today’s outfit from your selected photograph…');
  } else {
    status('Wardrobe saved. Your matching look is ready.');
  }
}

// Event wiring
for (const b of document.querySelectorAll('[data-page]')) {
  b.onclick = () => navigate(b.dataset.page);
}

for (const b of document.querySelectorAll('#window-chips button')) {
  b.onclick = () =>
    act(async () => {
      await api.post('/api/weather/profile', { window: b.dataset.window });
      await refresh();
      await loadWeather();
    });
}

$('#unit-toggle').onclick = () =>
  act(async () => {
    const nextUnits = units() === 'imperial' ? 'metric' : 'imperial';
    await api.post('/api/weather/profile', { units: nextUnits });
    await refresh();
    if (weather) renderWeather();
  });

$('#weather-preview').onchange = () => {
  previewWeather = $('#weather-preview').value;
  renderDaily();
  status('');
};

$('#refresh').onclick = () => {
  radar = null;
  loadWeather();
  if (page === 'rain') loadRadar();
};

$('#location-button').onclick = () => navigate('settings');
$('#settings-back').onclick = () => navigate('today');
$('#see-forecast').onclick = $('#more-weather').onclick = () => navigate('forecast');
$('#rain-summary').onclick = $('#open-radar').onclick = () => navigate('rain');
$('#rain-back').onclick = () => navigate('forecast');
$('#detail-back').onclick = () => navigate('wardrobe');
$('#create-weather-look').onclick = createWeatherLook;
$('#view-original').onclick = () => openDetail(state.avatar);

$('#change-piece').onclick = () => {
  previewId = null;
  productId = null;
  $('#change-image').src = imgURL(job(detailId));
  $('#preview-badge').textContent = 'Choose a garment below';
  $('#save-preview').hidden = true;
  $('#discard-preview').hidden = true;
  $('#try-on').hidden = false;
  renderLibrary();
  navigate('change');
};

$('#change-back').onclick = $('#cancel-preview').onclick = () => openDetail(detailId);

$('#try-on').onclick = () =>
  act(async () => {
    const parent = job(detailId);
    const d = await api.post('/api/garments/try-on', {
      garment_id: productId,
      look_id: detailId,
      scenario: parent.scenario || outfitScenario() || 'mild',
      consent: true,
    });
    previewId = d.id;
    await refresh();
  });

$('#save-preview').onclick = () =>
  act(async () => {
    await api.post('/api/garments/accept', { id: previewId });
    await refresh();
    openDetail(previewId);
  });

$('#discard-preview').onclick = () =>
  act(async () => {
    if (!previewId) return;
    await api.del(`/api/fashn/jobs/${previewId}`);
    previewId = null;
    await refresh();
    openDetail(detailId);
    status('Preview discarded.');
  });

$('#wear-look').onclick = () =>
  act(async () => {
    await api.post('/api/garments/accept', { id: detailId });
    await refresh();
    navigate('today');
    status(
      job(detailId).scenario === outfitScenario()
        ? 'Saved as your preferred look for this weather.'
        : 'Saved as your preferred look for that weather. Today still follows the current forecast.'
    );
  });

$('#add-garment').onclick = $('#upload-another').onclick = () => navigate('upload');
$('#upload-back').onclick = () => navigate(setupUploading ? 'setup' : 'wardrobe');
$('#setup-back').onclick = () => navigate(state?.avatar ? 'wardrobe' : 'welcome');

$('#save-garment').onclick = () =>
  act(async () => {
    const f = $('#garment-file').files[0];
    if (!f) throw new Error('Choose a garment photo first');
    const body = new FormData();
    body.append('photo', f);
    body.append('name', $('#garment-name').value);
    body.append('category', $('#garment-category').value);
    await api.post('/api/garments', body);
    garments = (await api.get('/api/garments')).items;
    if (setupUploading) {
      setupUploading = false;
      await loadSetup();
      renderSetup();
      navigate('setup');
    } else {
      navigate('wardrobe');
    }
  });

$('#city-search-form').onsubmit = (e) => {
  e.preventDefault();
  act(async () => {
    const d = await api.get('/api/weather/search?q=' + encodeURIComponent($('#city-search').value));
    $('#city-results').replaceChildren();
    $('#location-status').textContent = '';
    for (const loc of d.results) {
      $('#city-results').append(button(loc.label, () => act(() => setLocation(loc)), 'city-result'));
    }
    if (!d.results.length) {
      $('#location-status').textContent = 'No matching cities. Try a city and country.';
    }
  });
};

$('#locate').onclick = () => {
  if (!navigator.geolocation) {
    $('#location-status').textContent = 'Location unavailable. Search for a city instead.';
    return;
  }
  $('#location-status').textContent = 'Waiting for location…';
  navigator.geolocation.getCurrentPosition(
    (p) => act(() => setLocation({ label: 'Near me', latitude: p.coords.latitude, longitude: p.coords.longitude })),
    () => {
      $('#location-status').textContent = 'Location unavailable or declined. Search for a city instead.';
    },
    { timeout: 10000, enableHighAccuracy: false }
  );
};

$('#save-options').onclick = () =>
  act(async () => {
    await api.post('/api/weather/profile', {
      units: $('#pref-units').value,
      comfort: $('#pref-comfort').value,
      activity: $('#pref-activity').value,
      auto_generation: $('#auto-create').checked,
    });
    await refresh();
    await loadWeather();
    status('Preferences saved.');
  });

$('#delete-library').onclick = async () => {
  const ok = await confirmAction(
    'Delete local library?',
    'This deletes your uploaded photos, avatars, saved looks, and preferences from this device. Cumulative local credit counts remain recorded.',
    'Delete local data'
  );
  if (!ok) return;
  await act(async () => {
    await api.del('/api/pilot');
    weather = null;
    air = null;
    radar = null;
    garments = [];
    setupData = { profiles: [], choices: [] };
    await refresh();
    navigate('welcome');
    status('Local library deleted.');
  });
};

$('#radar-slider').oninput = showRadar;
$('#radar-play').onclick = () => {
  if (radarTimer) {
    clearInterval(radarTimer);
    radarTimer = null;
    $('#radar-play').textContent = 'Play';
  } else {
    $('#radar-play').textContent = 'Pause';
    radarTimer = setInterval(() => {
      $('#radar-slider').value = (Number($('#radar-slider').value) + 1) % radar.frames.length;
      showRadar();
    }, 1800);
  }
};

$('#selfie').onchange = () =>
  act(async () => {
    const f = $('#selfie').files[0];
    if (!f) return;
    const body = new FormData();
    body.append('photo', f);
    await api.post('/api/pilot/photo', body);
    await refresh();
  });

$('#create-avatar').onclick = () =>
  act(async () => {
    await api.post('/api/fashn/base', { consent: true });
    await refresh();
    status('Creating your avatar…');
  });

$('#approve-avatar').onclick = () =>
  act(async () => {
    const j = [...state.jobs].reverse().find((x) => x.kind === 'base' && x.status === 'done' && !x.rejected);
    await api.post('/api/fashn/approve', { job_id: j.id, approved: true });
    await refresh();
    await openSetup();
  });

$('#reject-avatar').onclick = () =>
  act(async () => {
    const j = [...state.jobs].reverse().find((x) => x.kind === 'base' && x.status === 'done' && !x.rejected);
    await api.post('/api/fashn/reject', { job_id: j.id });
    await refresh();
  });

$('#try-photo').onclick = () =>
  act(async () => {
    await loadSetup();
    photoPreviewId =
      [...state.jobs]
        .reverse()
        .find(
          (j) =>
            j.kind === 'base' &&
            j.id !== state.avatar &&
            !j.rejected &&
            !setupData.profiles.some((p) => p.avatar === j.id)
        )?.id || null;
    navigate('photo-preview');
    renderPhotoPreview();
  });

$('#start-setup').onclick = () => {
  navigate('photo-preview');
  renderPhotoPreview();
};

$('#photo-preview-back').onclick = () => navigate(state.avatar ? 'today' : 'welcome');

$('#preview-photo').onchange = () => {
  cameraFile = null;
  if (photoObjectURL) URL.revokeObjectURL(photoObjectURL);
  const f = $('#preview-photo').files[0];
  $('#preview-source').hidden = !f;
  if (f) {
    photoObjectURL = URL.createObjectURL(f);
    $('#preview-source').src = photoObjectURL;
  }
  photoPreviewId = null;
  renderPhotoPreview();
};

$('#generate-photo-preview').onclick = async () => {
  await act(async () => {
    const f = cameraFile || $('#preview-photo').files[0];
    if (!f) throw new Error('Choose a photo first.');
    $('#generate-photo-preview').disabled = true;
    const body = new FormData();
    body.append('photo', f);
    body.append('consent', 'true');
    const result = await api.post('/api/fashn/photo-preview', body);
    photoPreviewId = result.id;
    await refresh();
  });
  renderPhotoPreview();
};

$('#take-selfie').onclick = () => $('#camera-photo').click();
$('#camera-photo').onchange = () => {
  cameraFile = $('#camera-photo').files[0] || null;
  if (photoObjectURL) URL.revokeObjectURL(photoObjectURL);
  $('#preview-source').hidden = !cameraFile;
  if (cameraFile) {
    photoObjectURL = URL.createObjectURL(cameraFile);
    $('#preview-source').src = photoObjectURL;
  }
  photoPreviewId = null;
  renderPhotoPreview();
};

$('#use-preview').onclick = () =>
  act(async () => {
    if (!photoPreviewId) throw new Error('Choose a completed preview.');
    await api.post('/api/setup/approve', {
      id: photoPreviewId,
      approved: true,
      name: $('#avatar-profile-name').value.trim() || 'My avatar',
    });
    await refresh();
    await openSetup();
  });

$('#redo-preview').onclick = () => {
  photoPreviewId = null;
  $('#new-avatar-preview').hidden = true;
  $('#preview-photo').value = '';
  cameraFile = null;
  $('#preview-source').hidden = true;
  renderPhotoPreview();
  $('#preview-photo').click();
};

$('#edit-weather-wardrobe').onclick = () => act(openSetup);
$('#setup-upload').onclick = () => {
  setupUploading = true;
  $('#garment-category').value = 'outfit';
  navigate('upload');
};

$('#another-weather-look').onclick = () =>
  act(async () => {
    const result = await api.post('/api/setup/another', { scenario: outfitScenario(), consent: true });
    await refresh();
    status(result.reused ? 'Another saved look is ready.' : 'Creating and checking another selected look · up to 9 credits.');
  });

$('#finish-setup').onclick = () =>
  act(async () => {
    await api.post('/api/setup/wardrobe', { choices: setupChoices });
    await refresh();
    await loadSetup();
    if (!state.profile.location) {
      finishAfterLocation = true;
      navigate('settings');
      status('Wardrobe saved. Choose your city to finish.');
      return;
    }
    navigate('today');
    await loadWeather();
    if (!weather) {
      status('Wardrobe saved. Live weather is unavailable; refresh to create the matching outfit.');
      return;
    }
    await finishToday();
  });

for (const [id, expanded] of [['forecast-overview', false], ['forecast-details', true]]) {
  $('#' + id).onclick = () => {
    $('#forecast-page').classList.toggle('expanded', expanded);
    $('#forecast-overview').setAttribute('aria-pressed', String(!expanded));
    $('#forecast-details').setAttribute('aria-pressed', String(expanded));
  };
}

// Keyboard Escape navigates back from subviews; browser Back/Forward syncs via hash.
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#confirm-dialog').open && PARENT_PAGE[page]) {
    if (page === 'photo-preview' && !state?.avatar) {
      navigate('welcome');
    } else if (page === 'change' && detailId) {
      openDetail(detailId);
    } else {
      navigate(PARENT_PAGE[page]);
    }
  }
});

window.addEventListener('popstate', () => {
  if (!state) return;
  const route = parseHash(window.location.hash);
  if (route.page === 'detail' && route.param) {
    openDetail(route.param, { push: false });
  } else {
    navigate(route.page, { push: false });
  }
});

// Initial bootstrap
try {
  await refresh();
  await loadSetup();
  garments = (await api.get('/api/garments')).items;
  renderLibrary();
  if (!state.avatar) {
    const pending = [...state.jobs].reverse().find((j) => j.kind === 'base' && !j.rejected);
    photoPreviewId = pending?.id || null;
    navigate(pending ? 'photo-preview' : 'welcome', { push: false });
    renderPhotoPreview();
  } else if (!state.profile.wardrobe_complete) {
    await openSetup();
  } else {
    const initial = parseHash(window.location.hash);
    if (initial.page === 'detail' && initial.param && job(initial.param)) {
      openDetail(initial.param, { push: false });
    } else if (initial.page !== 'welcome') {
      navigate(initial.page, { push: false });
    } else {
      navigate('today', { push: false });
    }
  }
  await loadWeather();
} catch (e) {
  status(e.message);
}

setInterval(() => {
  if (state?.jobs.some(active)) {
    refresh().catch((e) => status(e.message));
  }
}, 3000);

setInterval(() => {
  if (!document.hidden) loadWeather();
}, 600000);
