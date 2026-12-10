"""Packaging fit-check, run by FreeCADCmd with no window (phase 2, decision 4).

The IDE's plan server runs this script with the path of a JSON spec in the
PALLAS_SPEC environment variable and reads the one line that starts with
PALLAS_RESULT. Everything else FreeCADCmd prints is noise.

Spec keys:
  board            path of the board solid (STEP, BREP, IGES or FCStd)
  board_object     for an FCStd: the object Name or Label to use (default: every top-level solid)
  enclosure        path of the enclosure (same formats)
  enclosure_object as above
  enclosure_is_cavity  true when the enclosure file holds the empty space, not the walls
  clearance_mm     required distance between the board and the walls (default 1.0)
  board_offset_mm  [x, y, z] to move the board by before checking (default: auto-centre)
  auto_center      centre the board in the cavity's bounding box before checking (default: true when no offset)
  out_dir          where fit-check.FCStd, fit-check.step and fit-check-report.json are written
  name             a label for the report

Result: pass or fail with the reason, the bounding boxes, the margin to each wall
of the cavity's bounding box, the exact minimum distance to the walls, any
interference volume, and the offset applied. A hollow enclosure's cavity is
found by cutting the enclosure out of its own bounding box and keeping the void
that does not touch the outside; an open box has no closed cavity, so then only
the distance and interference checks apply.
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
        return shape, None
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
        shape = shapes[0] if len(shapes) == 1 else Part.makeCompound(shapes)
        return shape, doc
    raise ValueError("unsupported file type .%s (use STEP, BREP, IGES or FCStd)" % ext)


def cavity_of(enclosure, is_cavity):
    """The enclosed void of a hollow enclosure, or None when there is no closed cavity."""
    if is_cavity:
        return enclosure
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
    clearance = float(spec.get("clearance_mm", 1.0))
    out_dir = spec.get("out_dir")
    name = spec.get("name") or "fit-check"
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    board, _ = load_shape(spec["board"], spec.get("board_object"))
    enclosure, _ = load_shape(spec["enclosure"], spec.get("enclosure_object"))
    is_cavity = bool(spec.get("enclosure_is_cavity", False))
    cavity = cavity_of(enclosure, is_cavity)

    offset = spec.get("board_offset_mm")
    auto_center = spec.get("auto_center", offset is None)
    applied = [0.0, 0.0, 0.0]
    if offset:
        applied = [float(offset[0]), float(offset[1]), float(offset[2])]
    elif auto_center:
        target = (cavity or enclosure).BoundBox
        bb = board.BoundBox
        applied = [target.Center.x - bb.Center.x, target.Center.y - bb.Center.y, target.Center.z - bb.Center.z]
    if any(abs(v) > 1e-9 for v in applied):
        board = board.copy()
        board.translate(FreeCAD.Vector(*applied))

    bb = board.BoundBox
    walls = enclosure if not is_cavity else None
    reasons = []

    # 1. Interference: any shared volume between the board and the walls.
    interference = 0.0
    if walls is not None:
        try:
            common = board.common(walls)
            interference = float(common.Volume) if not common.isNull() else 0.0
        except Exception as e:  # a failed boolean is reported, not hidden
            reasons.append("interference check failed: %s" % e)
    if interference > 1e-3:
        reasons.append("the board intersects the enclosure walls (%.1f mm^3 shared)" % interference)

    # 2. Exact minimum distance between the board and the walls (or to the cavity's boundary).
    min_dist = None
    try:
        other = walls if walls is not None else cavity.Shells[0] if cavity.Shells else cavity
        d = board.distToShape(other)[0]
        min_dist = float(d)
    except Exception as e:
        reasons.append("distance check failed: %s" % e)
    if min_dist is not None and interference <= 1e-3 and min_dist + 1e-6 < clearance:
        reasons.append("the closest wall is %.2f mm away; %.2f mm clearance is required" % (min_dist, clearance))

    # 3. Margins to the cavity's bounding box, when there is a closed cavity.
    margins = None
    inside_cavity = None
    if cavity is not None:
        cb = cavity.BoundBox
        margins = {
            "x_min": round(bb.XMin - cb.XMin, 3), "x_max": round(cb.XMax - bb.XMax, 3),
            "y_min": round(bb.YMin - cb.YMin, 3), "y_max": round(cb.YMax - bb.YMax, 3),
            "z_min": round(bb.ZMin - cb.ZMin, 3), "z_max": round(cb.ZMax - bb.ZMax, 3),
        }
        inside_cavity = all(v >= -1e-6 for v in margins.values())
        if not inside_cavity:
            worst = min(margins, key=lambda k: margins[k])
            reasons.append("the board sticks out of the cavity on %s by %.2f mm" % (worst, -margins[worst]))
        else:
            short = [k for k, v in margins.items() if v + 1e-6 < clearance]
            if short and interference <= 1e-3:
                reasons.append("margin below %.2f mm on %s" % (clearance, ", ".join("%s (%.2f mm)" % (k, margins[k]) for k in short)))
    else:
        eb = enclosure.BoundBox
        if not (bb.XMin >= eb.XMin - 1e-6 and bb.XMax <= eb.XMax + 1e-6 and bb.YMin >= eb.YMin - 1e-6 and
                bb.YMax <= eb.YMax + 1e-6 and bb.ZMin >= eb.ZMin - 1e-6 and bb.ZMax <= eb.ZMax + 1e-6):
            reasons.append("the board lies outside the enclosure's bounding box")

    ok = not reasons
    files = {}
    if out_dir:
        try:
            doc = FreeCAD.newDocument("FitCheck")
            e = doc.addObject("Part::Feature", "Enclosure")
            e.Shape = enclosure
            b = doc.addObject("Part::Feature", "Board")
            b.Shape = board
            if cavity is not None and not is_cavity:
                c = doc.addObject("Part::Feature", "Cavity")
                c.Shape = cavity
            doc.recompute()
            fc = os.path.join(out_dir, "fit-check.FCStd")
            doc.saveAs(fc)
            files["fcstd"] = fc
            st = os.path.join(out_dir, "fit-check.step")
            Part.export([e, b], st)
            files["step"] = st
        except Exception as e:
            files["error"] = "could not write the assembly: %s" % e

    result = {
        "pass": ok,
        "name": name,
        "reason": "fits with the required clearance" if ok else "; ".join(reasons),
        "clearance_required_mm": clearance,
        "min_clearance_mm": None if min_dist is None else round(min_dist, 3),
        "interference_volume_mm3": round(interference, 3),
        "board_bbox": bbox_dict(bb),
        "enclosure_bbox": bbox_dict(enclosure.BoundBox),
        "cavity_bbox": bbox_dict(cavity.BoundBox) if cavity is not None else None,
        "cavity_found": cavity is not None,
        "margins_mm": margins,
        "offset_applied_mm": [round(v, 3) for v in applied],
        "files": files,
    }
    if out_dir:
        with open(os.path.join(out_dir, "fit-check-report.json"), "w", encoding="utf-8") as f:
            json.dump(result, f, indent=2)
        result["files"]["report"] = os.path.join(out_dir, "fit-check-report.json")
    emit(result)


try:
    main()
except Exception as exc:
    emit({"pass": False, "error": "%s: %s" % (type(exc).__name__, exc), "traceback": traceback.format_exc()})
