#!/usr/bin/env python3
"""Cache-busting: stamp ?v=<ver> on every relative JS module import, the CSS/JS/three links in the HTML pages,
and (via ASSET_Q in config.js) on every model/texture/audio/map fetch. Usage: stamp_version.py cp6"""
import re, sys, pathlib
ver = sys.argv[1]
root = pathlib.Path(__file__).resolve().parent.parent
q = '?v=' + ver
for f in (root / 'js').glob('*.js'):
    s = f.read_text()
    s2 = re.sub(r"(from\s+'\./[\w\-]+\.js)(\?v=[\w\.\-]+)?'", lambda m: m.group(1) + q + "'", s)
    s2 = re.sub(r"export const ASSET_Q = '[^']*';", f"export const ASSET_Q = '{q}';", s2)
    if s2 != s: f.write_text(s2)
for f in list(root.glob('build-*.html')) + [root / 'index.html']:
    s = f.read_text()
    s2 = re.sub(r'href="css/style\.css(\?v=[\w\.\-]+)?"', f'href="css/style.css{q}"', s)
    s2 = re.sub(r'src="js/main\.js(\?v=[\w\.\-]+)?"', f'src="js/main.js{q}"', s2)
    s2 = re.sub(r'"three": "\./vendor/three\.module\.js(\?v=[\w\.\-]+)?"', f'"three": "./vendor/three.module.js{q}"', s2)
    if s2 != s: f.write_text(s2)
print('stamped', q)
