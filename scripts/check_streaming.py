from PIL import Image
from pathlib import Path
import json

dir = Path('models/converted/2819d9bb-5f5c-40e8-9d3b-87082216030d')
if not dir.exists():
    print('DIR_NOT_FOUND:', dir)
    exit(1)

meta = json.loads((dir/'meta.json').read_text())
print('count:', meta.get('count'))
print('version:', meta.get('version'))
print('texture size:', meta.get('texture', {}).get('size'))
print('asset:', meta.get('asset'))
print('keys:', list(meta.keys()))

for f in dir.glob('*.webp'):
    try:
        im = Image.open(f)
        print(f.name, im.size, im.format, im.mode)
    except Exception as e:
        print(f.name, 'ERROR', e)
