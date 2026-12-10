"""Apply the one-line tokenizer fix to a gerber2ems source tree before the IDE installs it
(run by installers/openems.ts on the IDE's own Python). Measured 2026-09-15,
mcps/mcp experience/openems/camstepper2-trace-si/EXPERIENCE-2-success.md, lesson 1):
`.` does not match a newline, so a Gerber statement KiCAD wraps across two physical
lines (a long aperture-macro polygon) was split and misread. Not upstream yet.

    python patch_gerber2ems.py <gerber2ems source root>
"""
import sys
from pathlib import Path

root = Path(sys.argv[1])
p = root / "src" / "gerber2ems" / "gerber_io.py"
s = p.read_text(encoding="utf-8")
old = 'lines = re.findall(r".*[*][%]?\\n", file)'
new = 'lines = re.findall(r"[\\s\\S]*?[*][%]?\\n", file)'
if new in s:
    print("tokenizer already patched")
elif old in s:
    p.write_text(s.replace(old, new), encoding="utf-8")
    print("tokenizer patched")
else:
    print("TOKENIZER LINE NOT FOUND")
    sys.exit(1)

# Package data: gerber2ems reads guidelines.yml beside its code, but pyproject.toml lists only
# *.mplstyle as package data. A git checkout ships it anyway through setuptools-scm's file
# finder; an archive without .git does not (measured 2026-10-12: FileNotFoundError on the
# first solve). Name the file so an archive install carries it too.
pp = root / "pyproject.toml"
t = pp.read_text(encoding="utf-8")
old_pd = 'gerber2ems = ["*.mplstyle"]'
new_pd = 'gerber2ems = ["*.mplstyle", "*.yml"]'
if new_pd in t:
    print("package data already patched")
elif old_pd in t:
    pp.write_text(t.replace(old_pd, new_pd), encoding="utf-8")
    print("package data patched")
else:
    print("PACKAGE DATA LINE NOT FOUND")
    sys.exit(1)
