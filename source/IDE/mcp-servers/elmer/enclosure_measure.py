"""Measure an enclosure file for the thermal model, run by FreeCADCmd with no window (phase 6).

The Elmer server runs this script with the path of a JSON spec in the
PALLAS_SPEC environment variable and reads the one line that starts with
PALLAS_RESULT. Everything else FreeCADCmd prints is noise.

Spec keys:
  file      path of the enclosure (STEP, BREP, IGES or FCStd), as FreeCAD saved it
  object    for an FCStd: the object Name or Label to use (default: every top-level solid)
  is_cavity true when the file holds the empty space, not the walls

Result: the outer size of the box (its bounding box, mm), the wall thickness
and where it came from. A hollow enclosure's cavity is found the way the
fit-check finds it (cut the enclosure out of its own bounding box and keep the
void that does not touch the outside); the wall is then half the difference
between the outer and the cavity size on each axis, and the thinnest of the
three is reported. An open box has no closed cavity, so the wall is estimated
from the solid's volume over its outer surface instead, and the result says so.
"""

import json
import os
import sys
import traceback

import FreeCAD
import Part


def emit(result):
    sys.stdout.write("PALLAS_RESULT " + json.dumps(result, default=str) + "\n")
    sys.stdout.flush()


def bbox_dict(bb):
    return {
        "x_min": round(bb.XMin, 3), "x_max": round(bb.XMax, 3),
        "y_min": round(bb.YMin, 3), "y_max": round(bb.YMax, 3),
        "z_min": round(bb.ZMin, 3), "z_max": round(bb.ZMax, 3),
        "size": [round(bb.XLength, 3), round(bb.YLength, 3), round(bb.ZLength, 3)],
    }


def load_shape(path, obj_name=None):
    """One shape for a file: the solids of a STEP/BREP/IGES, or the top-level solids of an FCStd."""
    if not os.path.exists(path):
        raise FileNotFoundError("file not found: %s" % path)
    ext = path.lower().rsplit(".", 1)[-1]
    if ext in ("step", "stp", "brep", "brp", "iges", "igs"):
        shape = Part.read(path)
        if not shape.Solids:
            raise ValueError("%s holds no solid (only faces or edges); a solid is needed" % path)
        return shape
    if ext == "fcstd":
        doc = FreeCAD.openDocument(path)
        objs = [o for o in doc.Objects if hasattr(o, "Shape") and not o.Shape.isNull() and o.Shape.Solids]
        if obj_name:
            objs = [o for o in objs if o.Name == obj_name or o.Label == obj_name]
            if not objs:
                raise ValueError("no solid object named %r in %s" % (obj_name, path))
        else:
            tops = [o for o in objs if not o.InList]
            objs = tops or objs
        if not objs:
            raise ValueError("%s holds no solid object" % path)
        shapes = [o.Shape for o in objs]
        return shapes[0] if len(shapes) == 1 else Part.makeCompound(shapes)
    raise ValueError("unsupported file type .%s (use STEP, BREP, IGES or FCStd)" % ext)


def cavity_of(enclosure):
    """The enclosed void of a hollow enclosure, or None when there is no closed cavity."""
    bb = enclosure.BoundBox
    pad = 1.0
    box = Part.makeBox(bb.XLength + 2 * pad, bb.YLength + 2 * pad, bb.ZLength + 2 * pad,
                       FreeCAD.Vector(bb.XMin - pad, bb.YMin - pad, bb.ZMin - pad))
    void = box.cut(enclosure)
    inner = []
    for s in void.Solids:
        sb = s.BoundBox
        touches_outside = (sb.XMin < bb.XMin + 1e-6 or sb.XMax > bb.XMax - 1e-6 or
                           sb.YMin < bb.YMin + 1e-6 or sb.YMax > bb.YMax - 1e-6 or
                           sb.ZMin < bb.ZMin + 1e-6 or sb.ZMax > bb.ZMax - 1e-6)
        if not touches_outside:
            inner.append(s)
    if not inner:
        return None
    return max(inner, key=lambda s: s.Volume)


def main():
    spec = json.load(open(os.environ["PALLAS_SPEC"], encoding="utf-8"))
    path = spec["file"]
    shape = load_shape(path, spec.get("object"))
    is_cavity = bool(spec.get("is_cavity", False))
    bb = shape.BoundBox
    outer = [round(bb.XLength, 3), round(bb.YLength, 3), round(bb.ZLength, 3)]
    if is_cavity:
        emit({
            "ok": True, "file": path, "outer_mm": outer, "outer_bbox": bbox_dict(bb), "cavity_bbox": bbox_dict(bb),
            "wall_mm": None, "wall_from": "none", "wall_per_axis_mm": None, "volume_mm3": round(shape.Volume, 1), "closed": None,
            "note": "the file holds the cavity, not the walls, so the outer size is the cavity's and the wall thickness is not in the file",
        })
        return
    cavity = cavity_of(shape)
    volume = shape.Volume
    area_outer = 2.0 * (bb.XLength * bb.YLength + bb.XLength * bb.ZLength + bb.YLength * bb.ZLength)
    if cavity is not None:
        cb = cavity.BoundBox
        per_axis = [
            round((bb.XLength - cb.XLength) / 2.0, 3),
            round((bb.YLength - cb.YLength) / 2.0, 3),
            round((bb.ZLength - cb.ZLength) / 2.0, 3),
        ]
        wall = round(min(v for v in per_axis if v > 0) if any(v > 0 for v in per_axis) else 0.0, 3)
        emit({
            "ok": True, "file": path, "outer_mm": outer, "outer_bbox": bbox_dict(bb), "cavity_bbox": bbox_dict(cb),
            "wall_mm": wall, "wall_from": "cavity", "wall_per_axis_mm": per_axis, "volume_mm3": round(volume, 1), "closed": True,
            "note": "closed box: the wall is half the difference between the outer and the cavity size, the thinnest axis reported",
        })
        return
    wall = round(volume / area_outer, 3) if area_outer > 0 else 0.0
    emit({
        "ok": True, "file": path, "outer_mm": outer, "outer_bbox": bbox_dict(bb), "cavity_bbox": None,
        "wall_mm": wall, "wall_from": "volume", "wall_per_axis_mm": None, "volume_mm3": round(volume, 1), "closed": False,
        "note": "no closed cavity (an open box or a lid-less shell): the wall is the solid's volume over its outer surface, which reads about 15 percent low for a five-sided box",
    })


try:
    main()
except Exception as e:  # noqa: BLE001
    emit({"ok": False, "error": "%s: %s" % (type(e).__name__, e), "traceback": traceback.format_exc()[-2000:]})
