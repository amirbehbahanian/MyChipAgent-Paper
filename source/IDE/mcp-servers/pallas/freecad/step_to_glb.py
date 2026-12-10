"""Convert a STEP (or BREP, IGES) file to GLB for the editor's 3D viewer, with
FreeCADCmd and no window (phase 2, step 5).

Run with PALLAS_SPEC pointing at a JSON file: {"input": path, "output": path,
"deflection": 0.1}. Prints one PALLAS_RESULT line. The shape is tessellated
first: FreeCAD's glTF writer skips faces without triangulation (measured
2026-10-08, which gave a 252-byte empty file).
"""

import json
import os
import sys
import traceback

import FreeCAD
import Import
import Part


def emit(result):
    sys.stdout.write("PALLAS_RESULT " + json.dumps(result, default=str) + "\n")
    sys.stdout.flush()


def main():
    spec = json.load(open(os.environ["PALLAS_SPEC"], encoding="utf-8"))
    src = spec["input"]
    dst = spec["output"]
    deflection = float(spec.get("deflection", 0.1))
    if not os.path.exists(src):
        raise FileNotFoundError("file not found: %s" % src)
    shape = Part.read(src)
    if shape.isNull():
        raise ValueError("%s holds no geometry" % src)
    shape.tessellate(deflection)
    doc = FreeCAD.newDocument("Convert")
    obj = doc.addObject("Part::Feature", os.path.splitext(os.path.basename(src))[0] or "Shape")
    obj.Shape = shape
    doc.recompute()
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    Import.export([obj], dst)
    size = os.path.getsize(dst) if os.path.exists(dst) else 0
    if size < 400:
        raise RuntimeError("the GLB came out empty (%d bytes); the shape may have no faces" % size)
    bb = shape.BoundBox
    emit({"success": True, "output": dst, "bytes": size, "solids": len(shape.Solids), "faces": len(shape.Faces),
          "size_mm": [round(bb.XLength, 3), round(bb.YLength, 3), round(bb.ZLength, 3)]})


try:
    main()
except Exception as exc:
    emit({"success": False, "error": "%s: %s" % (type(exc).__name__, exc), "traceback": traceback.format_exc()})
