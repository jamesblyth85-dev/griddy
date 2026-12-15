"""Rebuild ../index.html (Griddy) from the sources in this folder:  python3 build.py [iteration]
The page is one self-contained file: nothing fetched (LibreDWG for DWG files is bundled from vendor_dwg.html) (only the optional Queensland aerial needs a connection)."""
import os, sys
here = os.path.dirname(os.path.abspath(__file__))
rd = lambda p: open(os.path.join(here, p), encoding='utf-8').read()
it = sys.argv[1] if len(sys.argv) > 1 else '1'
MARK = ('<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="12" fill="#a4532c"/><g fill="#f6ead2"><rect x="17" y="17" width="7" height="7" rx="1.2"/><rect x="28.5" y="28.5" width="7" height="7" rx="1.2"/><rect x="40" y="40" width="7" height="7" rx="1.2"/></g>'
        '<g fill="none" stroke="#f6ead2" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><rect x="14" y="14" width="36" height="36" rx="3.5"/><path d="M26 14v36M38 14v36M14 26h36M14 38h36"/></g></svg>')
page, core, view, maps, site, app = rd('page.html'), rd('core.js'), rd('view.js'), rd('maps.js'), rd('site.js'), rd('app.js')
dwg = rd('vendor_dwg.html')
kit = rd('vendor_dwgkit.html')   # acadrust (MPL-2.0) as WebAssembly, with its loader: writes the DWG export and reads Civil 3D surfaces out of a DWG
ml = rd('vendor_ml.html')   # MapLibre GL JS (BSD-3-Clause): the street map at the start, as Groundwork's locality plan   # LibreDWG (libredwg-web, WebAssembly, GPL-3.0): reads a DWG in the page, as Groundwork does
for s in (core, view, maps, site, app): assert '</script' not in s.lower()
app = app.replace('/*__ITERN__*/1', it)
out = page.replace('<!--__DWG__-->', dwg).replace('<!--__DWGKIT__-->', kit).replace('<!--__ML__-->', ml).replace('/*__MARK__*/', MARK).replace('/*__ITER__*/', it).replace('/*__CORE__*/', core).replace('/*__UI__*/', view + '\n' + maps + '\n' + site + '\n' + app)
assert '/*__' not in out
for name in ('index.html',):
    open(os.path.join(here, '..', name), 'w', encoding='utf-8').write(out)
print(f'index.html written, iteration {it}, {len(out) / 1e3:.0f} kB')
