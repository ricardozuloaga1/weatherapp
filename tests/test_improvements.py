import io
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from PIL import Image

from pilot import create_app
from weather_live import CATALOG, WeatherClient, recommend
from test_fashn import Client, image
from test_weather_live import forecast


class ImprovementTests(unittest.TestCase):
    def setUp(self):
        self.client = Client()
        self.client.submit_tryon = Mock(return_value='tryon-imp-1')
        self.app = create_app(store_path=':memory:', fashn_client=self.client, fashn_autostart=False)
        self.c = self.app.test_client()
        self.c.get('/')
        with self.c.session_transaction() as s:
            self.owner = s['owner']
            self.h = {'X-CSRF-Token': s['csrf']}
        self.jobs = self.app.extensions['fashn']
        self.base = self.jobs.import_studio(self.owner, image())
        self.jobs.approve(self.owner, self.base)

    def tearDown(self):
        self.app.extensions['pilot_pool'].shutdown()
        self.app.extensions['pilot_store'].db.close()

    def test_delete_pilot_commits_profile_and_avatar_deletes_on_disk(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_file = Path(tmp) / 'pilot.sqlite3'
            app = create_app(store_path=str(db_file), fashn_autostart=False)
            c = app.test_client()
            c.get('/')
            with c.session_transaction() as s:
                owner = s['owner']
                headers = {'X-CSRF-Token': s['csrf']}
            base = app.extensions['fashn'].import_studio(owner, image())
            c.post('/api/setup/approve', headers=headers, json={'id': base, 'approved': True, 'name': 'Test'})
            c.post(
                '/api/weather/profile',
                headers=headers,
                json={'location': {'label': 'NYC', 'latitude': 40.71, 'longitude': -74.01}},
            )
            self.assertEqual(c.delete('/api/pilot', headers=headers).status_code, 200)
            app.extensions['pilot_pool'].shutdown()
            app.extensions['pilot_store'].db.close()

            # Re-open a fresh SQLite connection to confirm deletes were actually committed.
            with sqlite3.connect(db_file) as conn:
                self.assertEqual(conn.execute('SELECT COUNT(*) FROM weather_profiles WHERE owner=?', (owner,)).fetchone()[0], 0)
                self.assertEqual(conn.execute('SELECT COUNT(*) FROM avatar_profiles WHERE owner=?', (owner,)).fetchone()[0], 0)

    def test_personalization_units_saved_locations_and_swing_advice(self):
        path = '/api/weather/profile'
        r = self.c.post(
            path,
            headers=self.h,
            json={
                'location': {'label': 'New York, New York, United States', 'latitude': 40.71, 'longitude': -74.01},
                'units': 'imperial',
                'comfort': 'cold',
                'activity': 'walking',
                'window': 'afternoon',
            },
        )
        self.assertEqual(r.status_code, 200)
        p = self.c.get(path).json['profile']
        self.assertEqual(p['units'], 'imperial')
        self.assertEqual(p['comfort'], 'cold')
        self.assertEqual(p['activity'], 'walking')
        self.assertEqual(p['window'], 'afternoon')
        self.assertEqual(len(p['saved_locations']), 1)

        # Add a second city and then remove the first
        self.c.post(path, headers=self.h, json={'location': {'label': 'London, UK', 'latitude': 51.51, 'longitude': -0.13}})
        p2 = self.c.get(path).json['profile']
        self.assertEqual(len(p2['saved_locations']), 2)
        self.c.post(path, headers=self.h, json={'remove_location': {'latitude': 40.71, 'longitude': -74.01}})
        self.assertEqual(len(self.c.get(path).json['profile']['saved_locations']), 1)

        # Invalid preferences rejected
        self.assertEqual(self.c.post(path, headers=self.h, json={'units': 'kelvin'}).status_code, 400)
        self.assertEqual(self.c.post(path, headers=self.h, json={'comfort': 'freezing'}).status_code, 400)
        self.assertEqual(self.c.post(path, headers=self.h, json={'window': 'midnight'}).status_code, 400)

        # Recommendation respects comfort offset, wet 20C warmrain band, and wide diurnal swing
        data = forecast(temp=21, wet=1, wind=5)
        self.assertEqual(recommend(data)['scenario'], 'warmrain')
        self.assertEqual(recommend(data, {'comfort': 'cold'})['scenario'], 'rain')
        swing_data = forecast(temp=12, wet=0, wind=5)
        swing_data['hourly']['apparent_temperature'] = [12, 14, 17, 21, 22, 20, 18]
        out = recommend(swing_data)
        self.assertGreaterEqual(out['swing'], 8)
        self.assertIn('Wide temperature swing', out['reason'])

    def test_garment_delete_cleans_wardrobe_and_enforces_ownership(self):
        r = self.c.post(
            '/api/garments',
            headers=self.h,
            data={'name': 'My coat', 'category': 'outfit', 'photo': (io.BytesIO(image()), 'coat.png')},
        )
        gid = r.json['id']
        choices = {k: [{'kind': 'garment', 'id': gid}, {'kind': 'starter', 'id': 'linen'}] for k in CATALOG}
        self.assertEqual(self.c.post('/api/setup/wardrobe', headers=self.h, json={'choices': choices}).status_code, 200)

        other = self.app.test_client()
        other.get('/')
        with other.session_transaction() as s:
            oh = {'X-CSRF-Token': s['csrf']}
        self.assertEqual(other.delete(f'/api/garments/{gid}', headers=oh).status_code, 404)
        self.assertEqual(self.c.delete(f'/api/garments/{gid}').status_code, 403)
        self.assertEqual(self.c.delete(f'/api/garments/{gid}', headers=self.h).status_code, 200)
        self.assertEqual(self.c.get('/api/garments').json['items'], [])
        # Fallback choice promoted cleanly after garment deletion
        p = self.app.extensions['weather_profile'](self.owner)
        self.assertEqual(p['weather_outfits']['sun'], {'kind': 'starter', 'id': 'linen'})

    def test_profile_rename_and_delete_non_active_only(self):
        b_buf = io.BytesIO()
        Image.new('RGB', (640, 960), 'green').save(b_buf, 'PNG')
        b_id = self.jobs.import_studio(self.owner, b_buf.getvalue())
        self.c.post('/api/setup/approve', headers=self.h, json={'id': b_id, 'approved': True, 'name': 'Second'})
        self.assertEqual(self.c.patch(f'/api/setup/profiles/{b_id}', headers=self.h, json={'name': 'Travel'}).status_code, 200)
        profiles = self.c.get('/api/setup').json['profiles']
        self.assertEqual(next(p for p in profiles if p['avatar'] == b_id)['name'], 'Travel')
        # Cannot delete currently active profile
        self.assertEqual(self.c.delete(f'/api/setup/profiles/{b_id}', headers=self.h).status_code, 409)
        # Can delete non-active profile
        self.assertEqual(self.c.delete(f'/api/setup/profiles/{self.base}', headers=self.h).status_code, 200)
        self.assertEqual(len(self.c.get('/api/setup').json['profiles']), 1)

    def test_discard_preview_job_and_fashn_credit_metrics(self):
        status = self.c.get('/api/fashn').json
        self.assertIn('credits_used', status)
        self.assertIn('global_credits_used', status)
        # Upload garment and run try-on preview
        gid = self.c.post(
            '/api/garments',
            headers=self.h,
            data={'name': 'Shirt', 'category': 'top', 'photo': (io.BytesIO(image()), 's.png')},
        ).json['id']
        jid = self.c.post(
            '/api/garments/try-on',
            headers=self.h,
            json={'garment_id': gid, 'look_id': self.base, 'scenario': 'mild', 'consent': True},
        ).json['id']
        self.jobs.tick()
        self.jobs.tick()
        # Cannot delete active avatar
        self.assertEqual(self.c.delete(f'/api/fashn/jobs/{self.base}', headers=self.h).status_code, 409)
        # Can discard unaccepted preview
        self.assertEqual(self.c.delete(f'/api/fashn/jobs/{jid}', headers=self.h).status_code, 200)
        self.assertFalse(any(j['id'] == jid for j in self.c.get('/api/fashn').json['jobs']))

    def test_encrypted_dns_is_opt_in_by_default(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('WEATHERAVATAR_DNS_MODE', None)
            os.environ.pop('FASHN_DNS_MODE', None)
            wc = WeatherClient()
            self.assertNotIn('https://api.open-meteo.com/', wc.http.adapters)
        with patch.dict(os.environ, {'WEATHERAVATAR_DNS_MODE': 'encrypted'}):
            wc2 = WeatherClient()
            self.assertIn('https://api.open-meteo.com/', wc2.http.adapters)

    def test_avatar_cutout_endpoint_removes_studio_background_and_scopes_owner(self):
        from PIL import ImageDraw
        from avatar_pipeline import remove_studio_background

        studio = Image.new('RGB', (300, 400), (242, 242, 240))
        ImageDraw.Draw(studio).rectangle((95, 50, 205, 360), fill=(44, 62, 86))
        buf = io.BytesIO()
        studio.save(buf, format='PNG')
        cutout_bytes = remove_studio_background(buf.getvalue())
        cutout = Image.open(io.BytesIO(cutout_bytes))
        self.assertEqual(cutout.mode, 'RGBA')
        self.assertEqual(cutout.getpixel((0, 0))[3], 0)
        self.assertEqual(cutout.getpixel((cutout.width // 2, cutout.height // 2))[3], 255)

        res = self.c.get(f'/api/fashn/images/{self.base}/cutout')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.mimetype, 'image/png')
        other = self.app.test_client()
        other.get('/pilot')
        self.assertEqual(other.get(f'/api/fashn/images/{self.base}/cutout').status_code, 404)

