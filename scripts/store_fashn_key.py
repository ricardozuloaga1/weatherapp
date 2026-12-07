"""Receive a key on stdin and store it using a configured Codex Secrets broker."""
import getpass
import os
import sys
from datetime import datetime, timezone

broker_dir = os.environ.get('CODEX_SECRETS_DIR')
if not broker_dir or not os.path.isdir(broker_dir):
    raise SystemExit('Set CODEX_SECRETS_DIR to your local secrets broker directory first.')

sys.path.insert(0, broker_dir)
import codex_secrets as broker

key = getpass.getpass('FASHN key (hidden): ').strip() if sys.stdin.isatty() else sys.stdin.read().strip()
if not key or any(c.isspace() for c in key):
    raise SystemExit('Invalid credential input')
try:
    broker.keychain_store('FASHN_API_KEY', key)
    manifest = broker.load_manifest()
    manifest['secrets']['FASHN_API_KEY'] = {
        'source': 'FASHN dashboard',
        'imported_at': datetime.now(timezone.utc).isoformat(),
    }
    broker.save_manifest(manifest)
except Exception as exc:
    raise SystemExit('Secure storage failed (' + type(exc).__name__ + '); credential not displayed')
print('FASHN_API_KEY saved in Keychain')
