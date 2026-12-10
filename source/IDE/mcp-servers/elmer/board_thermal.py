"""Read what a thermal model needs from a KiCAD board, with KiCAD's own
Python (the only one that imports pcbnew). Run by the IDE's Elmer server:

    python.exe board_thermal.py <board.kicad_pcb> <out.json>

Writes one JSON object (phase 4):

  file             the board file
  frame            how board coordinates were made: x right, y up, origin at
                   the outline's lower-left corner; `kicad_origin` and `y_flip`
                   map back to KiCAD's own (y down) coordinates
  outline          the board edge as a polygon in board mm, simplified to 0.2 mm
  holes            inner cut-outs, each either {"circle": [cx, cy, r]} for a round
                   hole (a mounting hole) or {"polygon": [[x, y], ...]}
  thickness_mm     the stackup's board thickness
  copper_layers    one per copper layer: name, thickness in µm (35 when the
                   stackup does not say) and the share of the board area that
                   is copper (filled zones, tracks and pads, unioned)
  components       one per footprint with pads: ref, value, footprint name,
                   side, centre and size of the pads' bounding box in board mm,
                   and the power in W when the footprint carries a `Power`,
                   `Dissipation`, `Pd` or `Thermal Power` field (else null)
  skipped          footprints left out (no pads: mounting holes, logos, fiducials)

Nothing here is invented: the power field is read only when present, and the
caller (the agent) supplies the rest.
"""

import json
import math
import re
import sys

import pcbnew

MM = 1.0e6  # KiCAD internal units per mm
POWER_FIELDS = ("Power", "Dissipation", "Pd", "Thermal Power", "power", "P_diss")


def parse_power(text):
    """'1.2W', '350 mW', '0.5' -> watts; None when it is not a number."""
    if not text:
        return None
    m = re.match(r"^\s*([0-9]*\.?[0-9]+)\s*([mMkKuµ]?)\s*[wW]?\s*$", str(text))
    if not m:
        return None
    value = float(m.group(1))
    scale = {"m": 1e-3, "M": 1e-3, "k": 1e3, "K": 1e3, "u": 1e-6, "µ": 1e-6}.get(m.group(2), 1.0)
    return value * scale


def simplify(points, tol):
    """Douglas-Peucker on a closed polygon given as [[x, y], ...]."""
    if len(points) < 5:
        return points

    def dp(pts):
        if len(pts) < 3:
            return pts
        (x1, y1), (x2, y2) = pts[0], pts[-1]
        dx, dy = x2 - x1, y2 - y1
        norm = math.hypot(dx, dy) or 1e-12
        idx, dmax = 0, 0.0
        for i in range(1, len(pts) - 1):
            d = abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / norm
            if d > dmax:
                idx, dmax = i, d
        if dmax > tol:
            return dp(pts[: idx + 1])[:-1] + dp(pts[idx:])
        return [pts[0], pts[-1]]

    # Split at the farthest point from the first so the closed ring has two open halves.
    far = max(range(len(points)), key=lambda i: (points[i][0] - points[0][0]) ** 2 + (points[i][1] - points[0][1]) ** 2)
    a = dp(points[: far + 1])
    b = dp(points[far:] + [points[0]])
    out = a[:-1] + b[:-1]
    return out if len(out) >= 3 else points


def ring_points(outline, hole=None):
    ring = outline.Outline(0) if hole is None else outline.Hole(0, hole)
    pts = []
    for i in range(ring.PointCount()):
        p = ring.CPoint(i)
        pts.append([p.x / MM, p.y / MM])
    return pts


def area_of(points):
    s = 0.0
    for i in range(len(points)):
        x1, y1 = points[i]
        x2, y2 = points[(i + 1) % len(points)]
        s += x1 * y2 - x2 * y1
    return abs(s) / 2.0


def copper_coverage(board, layer, board_area_mm2):
    """Union of filled zones, tracks and pads on one copper layer, as a share of the board area."""
    poly = pcbnew.SHAPE_POLY_SET()
    max_error = int(0.01 * MM)
    for zone in board.Zones():
        if not zone.IsOnLayer(layer):
            continue
        try:
            filled = zone.GetFilledPolysList(layer)
            if filled.OutlineCount():
                poly.Append(filled)
        except Exception:
            pass
    for track in board.GetTracks():
        if not track.IsOnLayer(layer):
            continue
        try:
            track.TransformShapeToPolygon(poly, layer, 0, max_error, pcbnew.ERROR_INSIDE)
        except Exception:
            try:
                track.TransformShapeToPolygon(poly, layer, 0, max_error, pcbnew.ERROR_INSIDE, False)
            except Exception:
                pass
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            if not pad.IsOnLayer(layer):
                continue
            try:
                pad.TransformShapeToPolygon(poly, layer, 0, max_error, pcbnew.ERROR_INSIDE)
            except Exception:
                try:
                    pad.TransformShapeToPolygon(poly, layer, 0, max_error, pcbnew.ERROR_INSIDE, True)
                except Exception:
                    pass
    try:
        poly.Simplify()
    except Exception:
        try:
            poly.Simplify(pcbnew.SHAPE_POLY_SET.PM_FAST)
        except Exception:
            pass
    area = poly.Area() / (MM * MM) if poly.OutlineCount() else 0.0
    if board_area_mm2 <= 0:
        return 0.0
    return max(0.0, min(1.0, area / board_area_mm2))


def copper_thicknesses(board, layer_ids):
    """Copper thickness per layer from the stackup, in µm; 35 when the stackup does not say."""
    out = {lid: 35.0 for lid in layer_ids}
    try:
        stackup = board.GetDesignSettings().GetStackupDescriptor()
        for item in stackup.GetList():
            try:
                if item.GetType() != pcbnew.BS_ITEM_TYPE_COPPER:
                    continue
                lid = item.GetBrdLayerId()
                if lid in out:
                    out[lid] = item.GetThickness() / 1000.0  # nm? no: internal units -> mm, then µm
                    out[lid] = item.GetThickness() / MM * 1000.0
            except Exception:
                continue
    except Exception:
        pass
    return out


def main():
    src, dst = sys.argv[1], sys.argv[2]
    board = pcbnew.LoadBoard(src)
    outline = pcbnew.SHAPE_POLY_SET()
    ok = False
    for args in (([outline, True]), ([outline],)):
        try:
            ok = board.GetBoardPolygonOutlines(*args)
            break
        except TypeError:
            continue
    if not ok or outline.OutlineCount() == 0:
        # No closed edge: fall back to the bounding box of everything on the board.
        bb = board.GetBoardEdgesBoundingBox()
        if bb.GetWidth() == 0:
            bb = board.ComputeBoundingBox(False)
        x0, y0, x1, y1 = bb.GetX() / MM, bb.GetY() / MM, bb.GetRight() / MM, bb.GetBottom() / MM
        raw_outline = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
        raw_holes = []
        note = "no closed board edge; the bounding box of the board is used as the outline"
    else:
        # The largest outline is the board; smaller separate outlines (rails, test coupons) are left out.
        best, best_area = 0, -1.0
        for i in range(outline.OutlineCount()):
            a = abs(outline.Outline(i).Area()) / (MM * MM)
            if a > best_area:
                best, best_area = i, a
        if best != 0:
            keep = pcbnew.SHAPE_POLY_SET()
            keep.AddOutline(outline.Outline(best))
            for h in range(outline.HoleCount(best)):
                keep.AddHole(outline.Hole(best, h), 0)
            outline = keep
        raw_outline = ring_points(outline)
        raw_holes = [ring_points(outline, h) for h in range(outline.HoleCount(0))]
        note = None

    # Board frame: x right, y up, origin at the outline's lower-left corner.
    xs = [p[0] for p in raw_outline]
    ys = [p[1] for p in raw_outline]
    kx, ky_max = min(xs), max(ys)

    def to_board(p):
        return [round(p[0] - kx, 4), round(ky_max - p[1], 4)]

    outline_pts = simplify([to_board(p) for p in raw_outline], 0.2)
    holes = []
    for h in raw_holes:
        pts = [to_board(p) for p in h]
        hx = [p[0] for p in pts]
        hy = [p[1] for p in pts]
        w, hh = max(hx) - min(hx), max(hy) - min(hy)
        # A round-looking small cut-out is a hole for a screw: keep it as a circle so the mesher sees one curve, not forty.
        if w < 8.0 and hh < 8.0 and abs(w - hh) < 0.15 * max(w, hh):
            holes.append({"circle": [round((max(hx) + min(hx)) / 2, 4), round((max(hy) + min(hy)) / 2, 4), round((w + hh) / 4, 4)]})
        else:
            holes.append({"polygon": simplify(pts, 0.2)})
    board_area = area_of(outline_pts) - sum(math.pi * h["circle"][2] ** 2 if "circle" in h else area_of(h["polygon"]) for h in holes)

    thickness = board.GetDesignSettings().GetBoardThickness() / MM
    layer_ids = []
    seq = board.GetEnabledLayers().CuStack()
    for lid in seq:
        layer_ids.append(lid)
    thick = copper_thicknesses(board, layer_ids)
    layers = []
    for lid in layer_ids:
        layers.append({"id": int(lid), "name": board.GetLayerName(lid), "thickness_um": round(thick[lid], 1), "coverage": round(copper_coverage(board, lid, board_area), 4)})

    components, skipped = [], []
    for fp in board.GetFootprints():
        pads = list(fp.Pads())
        name = str(fp.GetFPID().GetLibItemName())
        if not pads or "MountingHole" in name or "Fiducial" in name or "Logo" in name:
            skipped.append({"ref": fp.GetReference(), "footprint": name, "why": "no pads" if not pads else "not a part"})
            continue
        x0 = y0 = float("inf")
        x1 = y1 = float("-inf")
        for pad in pads:
            pb = pad.GetBoundingBox()
            x0, y0 = min(x0, pb.GetX()), min(y0, pb.GetY())
            x1, y1 = max(x1, pb.GetRight()), max(y1, pb.GetBottom())
        cx, cy = to_board([(x0 + x1) / 2.0 / MM, (y0 + y1) / 2.0 / MM])
        width, height = (x1 - x0) / MM, (y1 - y0) / MM
        power = None
        for key in POWER_FIELDS:
            try:
                if fp.HasFieldByName(key):
                    power = parse_power(fp.GetFieldByName(key).GetText())
                    if power is not None:
                        break
            except Exception:
                continue
        components.append(
            {
                "ref": fp.GetReference(),
                "value": fp.GetValue(),
                "footprint": name,
                "side": "top" if fp.GetLayer() == pcbnew.F_Cu else "bottom",
                "x": cx,
                "y": cy,
                "w": round(width, 3),
                "h": round(height, 3),
                "pads": len(pads),
                "power_W": power,
            }
        )
    components.sort(key=lambda c: c["ref"])

    result = {
        "file": src,
        "frame": {"kicad_origin": [round(kx, 4), round(ky_max, 4)], "y_flip": True, "note": "x right, y up, origin at the outline's lower-left corner; KiCAD y = kicad_origin[1] - y"},
        "outline": outline_pts,
        "holes": holes,
        "bbox_mm": [round(max(p[0] for p in outline_pts), 3), round(max(p[1] for p in outline_pts), 3)],
        "area_mm2": round(board_area, 2),
        "thickness_mm": round(thickness, 3),
        "copper_layers": layers,
        "components": components,
        "skipped": skipped,
        "kicad_version": pcbnew.GetBuildVersion(),
    }
    if note:
        result["note"] = note
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=1)
    sys.stdout.write("BOARD_THERMAL_OK %d components, %d layers\n" % (len(components), len(layers)))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # the server reads this line
        import traceback

        sys.stdout.write("BOARD_THERMAL_ERROR %s: %s\n" % (type(exc).__name__, exc))
        sys.stdout.write(traceback.format_exc())
        sys.exit(1)
