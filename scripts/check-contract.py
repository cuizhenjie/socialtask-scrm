#!/usr/bin/env python3
"""Static deployment checks; real route/DB behavior is covered by test-next-runtime.mjs."""
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
def read(file):
    return (root / file).read_text()

api = root / 'apps/web/src/lib/api'
next_paths = [(m, re.sub(r':\w+', ':parameter', p)) for f in api.glob('routes*.ts')
              for m, p in re.findall(r'method: "(\w+)", path: "([^"]+)"', f.read_text())]
expected = [
    tuple(line.split(maxsplit=1))
    for line in read('scripts/next-route-contract.txt').splitlines()
    if line.strip() and not line.startswith('#')
]
missing = set(expected) - set(next_paths)
extra = set(next_paths) - set(expected)
for method, path in sorted(missing):
    print(f'MISSING {method} {path}')
for method, path in sorted(extra):
    print(f'UNEXPECTED {method} {path}')
compose = read('infra/compose.yaml')
ci = read('.github/workflows/ci.yml')
nginx = read('infra/nginx.example.conf')
checks = {
    'exact Next API route manifest, without duplicates': not missing and not extra
        and len(next_paths) == len(set(next_paths)) == len(expected) == len(set(expected)),
    'no legacy server directory': not (root / 'services/api').exists(),
    'no legacy HTTP endpoint in deployment': '8080' not in nginx and 'API_INTERNAL_URL' not in compose,
    'callback routes to Next': '/api/v1/wecom/callback' in nginx and '127.0.0.1:3000' in nginx,
    'same service uses external Supabase config': 'env_file: ${SOCIALTASK_ENV_FILE:-.env}' in compose and 'PGRST_DB_URI' not in compose,
    'private bucket migration': "'socialtask-attachments',false" in read('supabase/storage.sql'),
    'service credential is only read from a private env name': 'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY' not in read('apps/web/src/lib/api/supabase.ts'),
    'CI runs Next runtime integration': 'test-next-runtime.mjs' in ci and 'setup-java' not in ci,
}
for name, ok in checks.items():
    print(('PASS ' if ok else 'FAIL ') + name)
assert all(checks.values())
