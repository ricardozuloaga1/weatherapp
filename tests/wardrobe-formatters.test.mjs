import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aqiLabel,
  compactLocation,
  formatEpochInZone,
  formatPrecip,
  formatSpeed,
  formatTemp,
  formatTimeLabel,
  formatVisibility,
  windCompass,
} from '../static/js/wardrobe/formatters.mjs';
import { buildHash, parseHash } from '../static/js/wardrobe/router.mjs';

test('temperature, wind, precipitation, and visibility convert cleanly between metric and imperial', () => {
  assert.equal(formatTemp(0, 'metric'), '0°');
  assert.equal(formatTemp(0, 'imperial'), '32°');
  assert.equal(formatTemp(20, 'imperial'), '68°');
  assert.equal(formatTemp(NaN, 'metric'), '—°');

  assert.equal(formatSpeed(100, 'metric'), '100 km/h');
  assert.equal(formatSpeed(100, 'imperial'), '62 mph');

  assert.equal(formatPrecip(25.4, 'metric'), '25.4 mm');
  assert.equal(formatPrecip(25.4, 'imperial'), '1.00 in');

  assert.equal(formatVisibility(16093.44, 'metric'), '16.1 km');
  assert.equal(formatVisibility(16093.44, 'imperial'), '10.0 mi');
});

test('compactLocation deduplicates repeated city/region parts and shortens common countries', () => {
  assert.equal(compactLocation('New York, New York, United States'), 'New York, US');
  assert.equal(compactLocation('London, England, United Kingdom'), 'London, UK');
  assert.equal(compactLocation('Caracas, Capital District, Venezuela'), 'Caracas, Venezuela');
  assert.equal(compactLocation('Tokyo, Japan'), 'Tokyo, Japan');
  assert.equal(compactLocation(''), 'Your forecast');
});

test('time, timezone, wind compass, and AQI formatting handle valid and missing inputs', () => {
  assert.equal(formatTimeLabel('2026-12-06T20:00'), '8 PM');
  assert.equal(formatTimeLabel('2026-12-06T00:15'), '12:15 AM');
  assert.equal(formatTimeLabel(''), '—');

  // 2026-12-07T01:00:00Z is 8:00 PM in America/New_York (EST, UTC-5)
  const est = formatEpochInZone(1796605200, 'America/New_York');
  assert.match(est, /8:00\s*PM/i);

  assert.equal(windCompass(0), 'N');
  assert.equal(windCompass(135), 'SE');
  assert.equal(aqiLabel(42), 'Good');
  assert.equal(aqiLabel(125), 'Unhealthy for sensitive groups');
  assert.equal(aqiLabel(undefined), 'Temporarily unavailable');
});

test('router parses and builds valid hashes safely', () => {
  assert.deepEqual(parseHash(''), { page: 'today', param: null });
  assert.deepEqual(parseHash('#forecast'), { page: 'forecast', param: null });
  assert.deepEqual(parseHash('#detail/abc123'), { page: 'detail', param: 'abc123' });
  assert.deepEqual(parseHash('#unknown-page'), { page: 'today', param: null });

  assert.equal(buildHash('wardrobe'), '#wardrobe');
  assert.equal(buildHash('detail', 'job-9'), '#detail/job-9');
  assert.equal(buildHash('invalid'), '#today');
});
