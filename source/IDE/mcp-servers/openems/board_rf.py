"""KiCAD-side half of the IDE's openEMS pipeline (phase 5), run by the IDE's own
openEMS server on KiCAD's own Python (the only one that imports pcbnew):

    python.exe board_rf.py inspect  <board.kicad_pcb> <out.json>
    python.exe board_rf.py slice    <board.kicad_pcb> <run_dir> <spec.json>
    python.exe board_rf.py polygons <board.kicad_pcb> <out.json> [--region x0 y0 x1 y1] [--layers F.Cu,B.Cu] [--min-segment-um 25]

`polygons` (phase 4′′′) writes the copper of each layer as polygon rings (holes listed
separately) in the board frame at the stackup's heights, the dielectric layers with their
permittivity, and the outline: the input of a general 3D field run, where the solver
extrudes each ring itself.

`inspect` writes what the agent needs to choose ports: the board frame (x right,
y up, origin at the outline's lower-left corner), the copper layers in stackup
order, the dielectrics (from the board's stackup when it has one, else a stated
default), every net that has tracks with its length per layer and its ends, and
any `Simulation_Port` footprints already on the board.

`slice` builds everything gerber2ems needs in `<run_dir>/fab/` from a region of
the board (the "slice" the simulation runs on), without gerbv:

  - a copy of the board cut to the region (tracks clipped, parts and zones
    outside removed, the edge replaced by the region rectangle, the aux origin at
    the region's lower-left corner), saved as `slice.kicad_pcb`;
  - the copper gerbers, the edge-cuts gerber and the plated drill file, exported
    from that copy with kicad-cli (the grid generator and the via list read them);
  - one PNG per copper layer, rasterised here from the copper polygons (filled
    zones, tracks, pads and vias unioned) at the requested pixel size, in the
    colours gerber2ems expects from gerbv (copper green on black);
  - `stackup.json`, `<name>-pos.csv` with the ports in the region frame, and a
    `slice.json` summary with per-port checks (copper under the port on its
    layer, copper under it on its reference plane).

spec.json:
  {
    "name": "run",
    "kicad_cli": "...kicad-cli.exe",
    "pixel_um": 25,
    "region_mm": [x0, y0, x1, y1] | null (null = the whole board),
    "ports": [{"name": "SP1", "x": mm, "y": mm, "rot": 0|90|180|270,
               "layer": 0, "plane": 1, "width_um": 250, "length_um": 1000}]
  }
All coordinates in the spec are in the board frame (mm, y up).
"""

import json
import math
import os
import re
import subprocess
import sys

import pcbnew

MM = 1.0e6  # KiCAD internal units per mm
MAX_ERROR = int(0.005 * MM)


# ---------------------------------------------------------------- stackup

def parse_stackup_text(text):
    """The (stackup ...) block of a .kicad_pcb as a list of layers, or None."""
    m = re.search(r"\(stackup\b", text)
    if not m:
        return None
    # Find the matching close paren.
    i, depth = m.start(), 0
    for j in range(i, len(text)):
        c = text[j]
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0:
                block = text[i : j + 1]
                break
    else:
        return None
    layers = []
    for lm in re.finditer(r'\(layer\s+"([^"]+)"((?:[^()]|\([^()]*\))*)\)', block):
        name, body = lm.group(1), lm.group(2)
        def num(key):
            mm = re.search(r"\(%s\s+([-\d.eE+]+)\)" % key, body)
            return float(mm.group(1)) if mm else None
        def word(key):
            mm = re.search(r'\(%s\s+"([^"]*)"\)' % key, body)
            return mm.group(1) if mm else None
        layers.append({"name": name, "type": word("type"), "thickness": num("thickness"), "material": word("material"), "epsilon": num("epsilon_r"), "lossTangent": num("loss_tangent")})
    return layers


def stackup_for(board, text, copper_names):
    """gerber2ems's stackup.json layers: copper and dielectrics in order, top first."""
    notes = []
    parsed = parse_stackup_text(text) or []
    copper = {l["name"]: l for l in parsed if l["type"] == "copper"}
    dielectrics = [l for l in parsed if l["type"] in ("core", "prepreg")]
    thickness = board.GetDesignSettings().GetBoardThickness() / MM
    gaps = len(copper_names) - 1
    out = []
    if parsed and len(dielectrics) >= gaps and all(l["thickness"] for l in dielectrics[:gaps]):
        # Walk the stackup in order, keeping copper and dielectric layers.
        for l in parsed:
            if l["type"] == "copper" and l["name"] in copper_names:
                out.append({"name": l["name"], "type": "copper", "color": None, "thickness": l["thickness"] or 0.035, "material": l["material"], "epsilon": None, "lossTangent": None, "user-name": l["name"].replace(".", "_")})
            elif l["type"] in ("core", "prepreg"):
                eps = l["epsilon"] if l["epsilon"] else 4.5
                if not l["epsilon"]:
                    notes.append("dielectric '%s' has no permittivity in the stackup; 4.5 (FR4) assumed" % l["name"])
                out.append({"name": l["name"], "type": l["type"], "color": None, "thickness": l["thickness"], "material": l["material"] or "FR4", "epsilon": eps, "lossTangent": l["lossTangent"] if l["lossTangent"] is not None else 0.02, "user-name": l["name"]})
        source = "the board's stackup"
    else:
        cu = 0.035
        core = (thickness - cu * len(copper_names)) / gaps if gaps > 0 else thickness
        notes.append("the board has no stackup definition; %d copper layers of 35 um and %d dielectric gap(s) of %.3f mm FR4 (epsilon 4.5, loss tangent 0.02) assumed from the %.2f mm board thickness" % (len(copper_names), gaps, core, thickness))
        for i, name in enumerate(copper_names):
            out.append({"name": name, "type": "copper", "color": None, "thickness": cu, "material": None, "epsilon": None, "lossTangent": None, "user-name": name.replace(".", "_")})
            if i < gaps:
                out.append({"name": "dielectric %d" % (i + 1), "type": "core", "color": None, "thickness": round(core, 4), "material": "FR4", "epsilon": 4.5, "lossTangent": 0.02, "user-name": "dielectric %d" % (i + 1)})
        source = "a default built from the board thickness"
    return {"layers": out, "format_version": "1.0"}, source, notes


# ---------------------------------------------------------------- geometry helpers

def board_outline(board):
    outline = pcbnew.SHAPE_POLY_SET()
    ok = False
    for args in (([outline, True]), ([outline],)):
        try:
            ok = board.GetBoardPolygonOutlines(*args)
            break
        except TypeError:
            continue
    if ok and outline.OutlineCount():
        best, best_area = 0, -1.0
        for i in range(outline.OutlineCount()):
            a = abs(outline.Outline(i).Area())
            if a > best_area:
                best, best_area = i, a
        bb = outline.Outline(best).BBox()
        return bb.GetX() / MM, bb.GetY() / MM, bb.GetRight() / MM, bb.GetBottom() / MM, True
    bb = board.GetBoardEdgesBoundingBox()
    if bb.GetWidth() == 0:
        bb = board.ComputeBoundingBox(False)
    return bb.GetX() / MM, bb.GetY() / MM, bb.GetRight() / MM, bb.GetBottom() / MM, False


class Frame:
    """Board frame: x right, y up, origin at the outline's lower-left corner."""

    def __init__(self, kx0, ky0, kx1, ky1):
        self.kx0, self.ky0, self.kx1, self.ky1 = kx0, ky0, kx1, ky1

    def to_board(self, kx, ky):
        return kx - self.kx0, self.ky1 - ky

    def to_kicad(self, x, y):
        return x + self.kx0, self.ky1 - y

    @property
    def width(self):
        return self.kx1 - self.kx0

    @property
    def height(self):
        return self.ky1 - self.ky0


def layer_polygons(board, layer):
    """Union of filled zones, tracks, vias and pads on one copper layer."""
    poly = pcbnew.SHAPE_POLY_SET()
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
        for args in ((poly, layer, 0, MAX_ERROR, pcbnew.ERROR_INSIDE), (poly, layer, 0, MAX_ERROR, pcbnew.ERROR_INSIDE, False)):
            try:
                track.TransformShapeToPolygon(*args)
                break
            except Exception:
                continue
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            if not pad.IsOnLayer(layer):
                continue
            # A plain mounting hole (no plating) has no copper, although KiCAD lists it on every copper layer.
            try:
                if pad.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH:
                    sz, dr = pad.GetSize(), pad.GetDrillSize()
                    if sz.x <= dr.x + 10 and sz.y <= dr.y + 10:
                        continue
            except Exception:
                pass
            for args in ((poly, layer, 0, MAX_ERROR, pcbnew.ERROR_INSIDE), (poly, layer, 0, MAX_ERROR, pcbnew.ERROR_INSIDE, True)):
                try:
                    pad.TransformShapeToPolygon(*args)
                    break
                except Exception:
                    continue
    try:
        poly.Simplify()
    except Exception:
        try:
            poly.Simplify(pcbnew.SHAPE_POLY_SET.PM_FAST)
        except Exception:
            pass
    return poly


def ring_pts(ring, fx):
    return [fx(ring.CPoint(i).x, ring.CPoint(i).y) for i in range(ring.PointCount())]


def rasterise(poly, frame_k, px_mm, path):
    """Copper green on black, like gerbv's render, one pixel per px_mm, row 0 at the top (min KiCAD y)."""
    from PIL import Image, ImageDraw

    kx0, ky0, kx1, ky1 = frame_k
    w = max(1, int(round((kx1 - kx0) / px_mm)))
    h = max(1, int(round((ky1 - ky0) / px_mm)))
    img = Image.new("RGB", (w, h), (0, 0, 0))
    draw = ImageDraw.Draw(img)

    def fx(x, y):
        return ((x / MM - kx0) / px_mm, (y / MM - ky0) / px_mm)

    # Largest outlines first, each followed by its holes, so an island inside a hole is drawn after the hole.
    order = sorted(range(poly.OutlineCount()), key=lambda i: -abs(poly.Outline(i).Area()))
    for i in order:
        pts = ring_pts(poly.Outline(i), fx)
        if len(pts) >= 3:
            draw.polygon(pts, fill=(0, 255, 0), outline=(0, 255, 0))
        for hidx in range(poly.HoleCount(i)):
            hp = ring_pts(poly.Hole(i, hidx), fx)
            if len(hp) >= 3:
                draw.polygon(hp, fill=(0, 0, 0), outline=(0, 0, 0))
    # The outermost pixel ring is left empty: copper that touches the image edge makes
    # nanomesh's contour step (gerber2ems's PNG-to-polygon conversion) drop part of the
    # layer or crash (measured 2026-10-12: a ground plane filling the slice triangulated to
    # 11 triangles as is, and to the full area with a one-pixel margin).
    draw.rectangle([0, 0, w - 1, h - 1], outline=(0, 0, 0))
    img.save(path)
    return w, h, img


def copper_fraction(img, x0, y0, x1, y1):
    """Share of green pixels inside an image-space box."""
    w, h = img.size
    ax0, ay0 = max(0, int(math.floor(min(x0, x1)))), max(0, int(math.floor(min(y0, y1))))
    ax1, ay1 = min(w, int(math.ceil(max(x0, x1)))), min(h, int(math.ceil(max(y0, y1))))
    if ax1 <= ax0 or ay1 <= ay0:
        return 0.0, 0
    crop = img.crop((ax0, ay0, ax1, ay1)).getchannel("G")
    hist = crop.histogram()
    n = (ax1 - ax0) * (ay1 - ay0)
    return sum(hist[230:]) / float(n), n


# ---------------------------------------------------------------- inspect

def seg_len(t):
    return math.hypot(t.GetEnd().x - t.GetStart().x, t.GetEnd().y - t.GetStart().y) / MM


def inspect(src, dst):
    board = pcbnew.LoadBoard(src)
    text = open(src, "r", encoding="utf-8", errors="replace").read()
    kx0, ky0, kx1, ky1, closed = board_outline(board)
    frame = Frame(kx0, ky0, kx1, ky1)
    cu_ids = list(board.GetEnabledLayers().CuStack())
    cu_names = [board.GetLayerName(l) for l in cu_ids]
    stackup, source, notes = stackup_for(board, text, cu_names)
    if not closed:
        notes.append("the board has no closed edge; its bounding box is used as the outline")

    # Pads by position, for naming what a track end touches.
    pads = []
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            pads.append((fp.GetReference(), pad.GetName(), pad, pad.GetNetname()))

    nets = {}
    for t in board.GetTracks():
        cls = t.GetClass()
        net = t.GetNetname()
        if cls == "PCB_VIA":
            nets.setdefault(net, {"length_mm": {}, "segments": 0, "vias": 0, "ends": {}})["vias"] += 1
            continue
        d = nets.setdefault(net, {"length_mm": {}, "segments": 0, "vias": 0, "ends": {}})
        lname = board.GetLayerName(t.GetLayer())
        d["length_mm"][lname] = d["length_mm"].get(lname, 0.0) + seg_len(t)
        d["segments"] += 1
        for p in (t.GetStart(), t.GetEnd()):
            key = (round(p.x / MM, 3), round(p.y / MM, 3), lname)
            e = d["ends"].setdefault(key, {"count": 0, "width": t.GetWidth() / MM, "other": None})
            e["count"] += 1
            other = t.GetEnd() if p == t.GetStart() else t.GetStart()
            e["other"] = (other.x, other.y)

    net_list = []
    for net, d in nets.items():
        if not net or d["segments"] == 0:
            continue
        ends = []
        for (x, y, lname), e in d["ends"].items():
            if e["count"] != 1:
                continue
            kx, ky = x * MM, y * MM
            on_pad = None
            for ref, pname, pad, pnet in pads:
                try:
                    if pad.HitTest(pcbnew.VECTOR2I(int(kx), int(ky))):
                        on_pad = "%s.%s" % (ref, pname)
                        break
                except Exception:
                    continue
            bx, by = frame.to_board(x, y)
            # The direction the track leaves this end, as the gerber2ems rotation that points a port along it.
            ox, oy = e["other"]
            dx, dy = ox / MM - x, -(oy / MM - y)  # board frame (y up)
            ang = math.degrees(math.atan2(dy, dx)) % 360
            rot = int(round(((ang - 90) % 360) / 90.0) * 90) % 360
            ends.append({"x": round(bx, 4), "y": round(by, 4), "layer": lname, "width_mm": round(e["width"], 4), "pad": on_pad, "port_rot_along_track": rot})
        ends.sort(key=lambda s: (s["layer"], s["x"], s["y"]))
        net_list.append({"net": net, "length_mm": {k: round(v, 3) for k, v in d["length_mm"].items()}, "segments": d["segments"], "vias": d["vias"], "ends": ends[:12], "ends_total": len(ends)})
    net_list.sort(key=lambda n: -sum(n["length_mm"].values()))

    ports = []
    for fp in board.GetFootprints():
        name = str(fp.GetFPID().GetLibItemName())
        if "Simulation_Port" in name or "Simulation-Port" in name or fp.GetReference().startswith("SP"):
            bx, by = frame.to_board(fp.GetPosition().x / MM, fp.GetPosition().y / MM)
            ports.append({"ref": fp.GetReference(), "x": round(bx, 4), "y": round(by, 4), "rot": int(round(fp.GetOrientationDegrees())) % 360, "side": "top" if fp.GetLayer() == pcbnew.F_Cu else "bottom"})

    result = {
        "file": src,
        "frame": {"kicad_origin": [round(kx0, 4), round(ky1, 4)], "note": "x right, y up, origin at the outline's lower-left corner; KiCAD x = x + kicad_origin[0], KiCAD y = kicad_origin[1] - y"},
        "bbox_mm": [round(frame.width, 3), round(frame.height, 3)],
        "thickness_mm": round(board.GetDesignSettings().GetBoardThickness() / MM, 3),
        "copper_layers": cu_names,
        "stackup": stackup["layers"],
        "stackup_source": source,
        "nets": net_list[:60],
        "nets_total": len(net_list),
        "simulation_ports": ports,
        "zones": len(list(board.Zones())),
        "notes": notes,
        "kicad_version": pcbnew.GetBuildVersion(),
    }
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=1)
    sys.stdout.write("BOARD_RF_OK inspect %d nets, %d copper layers\n" % (len(net_list), len(cu_names)))


# ---------------------------------------------------------------- slice

def clip_segment(x0, y0, x1, y1, rx0, ry0, rx1, ry1):
    """Liang-Barsky: the part of the segment inside the rectangle, or None."""
    dx, dy = x1 - x0, y1 - y0
    t0, t1 = 0.0, 1.0
    for p, q in ((-dx, x0 - rx0), (dx, rx1 - x0), (-dy, y0 - ry0), (dy, ry1 - y0)):
        if p == 0:
            if q < 0:
                return None
            continue
        r = q / float(p)
        if p < 0:
            if r > t1:
                return None
            if r > t0:
                t0 = r
        else:
            if r < t0:
                return None
            if r < t1:
                t1 = r
    return (x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy)


def bbox_hits(bb, rx0, ry0, rx1, ry1):
    return not (bb.GetRight() < rx0 or bb.GetX() > rx1 or bb.GetBottom() < ry0 or bb.GetY() > ry1)


def run(cmd, cwd):
    p = subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return p.returncode, p.stdout


def slice_board(src, run_dir, spec_path):
    import sexpdata
    from sexpdata import Symbol

    run_dir = os.path.abspath(run_dir)
    spec = json.load(open(spec_path, "r", encoding="utf-8"))
    name = spec.get("name", "slice")
    px_um = float(spec.get("pixel_um", 25))
    px_mm = px_um / 1000.0
    board = pcbnew.LoadBoard(src)
    text = open(src, "r", encoding="utf-8", errors="replace").read()
    kx0, ky0, kx1, ky1, closed = board_outline(board)
    frame = Frame(kx0, ky0, kx1, ky1)
    cu_ids = list(board.GetEnabledLayers().CuStack())
    cu_names = [board.GetLayerName(l) for l in cu_ids]
    stackup, source, notes = stackup_for(board, text, cu_names)

    region = spec.get("region_mm")
    if region:
        bx0, by0, bx1, by1 = [float(v) for v in region]
        bx0, bx1 = max(0.0, min(bx0, bx1)), min(frame.width, max(bx0, bx1))
        by0, by1 = max(0.0, min(by0, by1)), min(frame.height, max(by0, by1))
    else:
        bx0, by0, bx1, by1 = 0.0, 0.0, frame.width, frame.height
    # The region in KiCAD coordinates (y down).
    rkx0, rky1 = frame.to_kicad(bx0, by0)
    rkx1, rky0 = frame.to_kicad(bx1, by1)
    rkx0_i, rky0_i, rkx1_i, rky1_i = int(round(rkx0 * MM)), int(round(rky0 * MM)), int(round(rkx1 * MM)), int(round(rky1 * MM))

    # Zone fills must exist (a board saved unfilled has none); filling only touches the fill cache.
    try:
        zones = list(board.Zones())
        if any(z.GetFilledPolysList(z.GetFirstLayer()).OutlineCount() == 0 for z in zones):
            pcbnew.ZONE_FILLER(board).Fill(board.Zones())
            notes.append("zones were filled before rasterising (the board file had no fill)")
    except Exception as exc:
        notes.append("zone fill could not be refreshed: %s" % exc)

    # Rasters, one per copper layer, from the whole board onto the region window (the window clips).
    fab = os.path.join(run_dir, "fab")
    os.makedirs(fab, exist_ok=True)
    rasters, images, coverage = {}, {}, {}
    for lid, lname in zip(cu_ids, cu_names):
        poly = layer_polygons(board, lid)
        file = lname.replace(".", "_") + ".png"
        w, h, img = rasterise(poly, (rkx0, rky0, rkx1, rky1), px_mm, os.path.join(fab, file))
        rasters[lname] = {"file": file, "size": [w, h]}
        images[lname] = img
        coverage[lname] = round(copper_fraction(img, 0, 0, w, h)[0], 4)

    # What the cut board keeps, decided with KiCAD's geometry (read only) and applied to the file as text.
    removed = {"tracks": 0, "vias": 0, "footprints": 0, "zones": 0, "clipped_tracks": 0}
    keep = set()
    clipped = {}
    if region:
        for t in board.GetTracks():
            uid = t.m_Uuid.AsString()
            cls = t.GetClass()
            if cls == "PCB_VIA":
                p = t.GetPosition()
                if rkx0_i <= p.x <= rkx1_i and rky0_i <= p.y <= rky1_i:
                    keep.add(uid)
                else:
                    removed["vias"] += 1
                continue
            if cls == "PCB_ARC":
                if bbox_hits(t.GetBoundingBox(), rkx0_i, rky0_i, rkx1_i, rky1_i):
                    keep.add(uid)
                else:
                    removed["tracks"] += 1
                continue
            s, e = t.GetStart(), t.GetEnd()
            c = clip_segment(s.x, s.y, e.x, e.y, rkx0_i, rky0_i, rkx1_i, rky1_i)
            if c is None or (abs(c[2] - c[0]) < 10 and abs(c[3] - c[1]) < 10):
                removed["tracks"] += 1
                continue
            keep.add(uid)
            nx0, ny0, nx1, ny1 = [int(round(v)) for v in c]
            if (nx0, ny0, nx1, ny1) != (s.x, s.y, e.x, e.y):
                clipped[uid] = (nx0 / MM, ny0 / MM, nx1 / MM, ny1 / MM)
                removed["clipped_tracks"] += 1
        for fp in board.GetFootprints():
            if any(bbox_hits(pad.GetBoundingBox(), rkx0_i, rky0_i, rkx1_i, rky1_i) for pad in fp.Pads()):
                keep.add(fp.m_Uuid.AsString())
            else:
                removed["footprints"] += 1
        for z in board.Zones():
            if bbox_hits(z.GetBoundingBox(), rkx0_i, rky0_i, rkx1_i, rky1_i):
                keep.add(z.m_Uuid.AsString())
            else:
                removed["zones"] += 1

    def uuid_of(item):
        for x in item[1:]:
            if isinstance(x, list) and x and str(x[0]) == "uuid":
                return str(x[1])
        return None

    def layer_of(item):
        for x in item[1:]:
            if isinstance(x, list) and x and str(x[0]) == "layer":
                return str(x[1])
        return None

    tree = sexpdata.loads(text)
    out = [tree[0]]
    cut_kinds = {"segment", "via", "arc", "footprint", "zone"}
    edge_kinds = {"gr_line", "gr_arc", "gr_rect", "gr_circle", "gr_poly", "gr_curve"}
    for item in tree[1:]:
        if not isinstance(item, list) or not item:
            out.append(item)
            continue
        kind = str(item[0])
        if region and kind in cut_kinds:
            uid = uuid_of(item)
            if uid not in keep:
                continue
            if kind == "segment" and uid in clipped:
                x0, y0, x1, y1 = clipped[uid]
                for x in item[1:]:
                    if isinstance(x, list) and str(x[0]) == "start":
                        x[1], x[2] = round(x0, 4), round(y0, 4)
                    elif isinstance(x, list) and str(x[0]) == "end":
                        x[1], x[2] = round(x1, 4), round(y1, 4)
        if region and kind in edge_kinds and layer_of(item) == "Edge.Cuts":
            continue
        if kind == "setup":
            item = [x for x in item if not (isinstance(x, list) and x and str(x[0]) == "aux_axis_origin")]
            # The aux origin at the region's lower-left corner: drill coordinates then come out in the region frame.
            item.insert(1, [Symbol("aux_axis_origin"), round(rkx0, 4), round(rky1, 4)])
        out.append(item)
    if region:
        out.append([Symbol("gr_rect"), [Symbol("start"), round(rkx0, 4), round(rky0, 4)], [Symbol("end"), round(rkx1, 4), round(rky1, 4)], [Symbol("stroke"), [Symbol("width"), 0.05], [Symbol("type"), Symbol("default")]], [Symbol("fill"), Symbol("no")], [Symbol("layer"), "Edge.Cuts"], [Symbol("uuid"), "00000000-0000-0000-0000-00000000c0de"]])
    slice_path = os.path.join(run_dir, "slice.kicad_pcb")
    with open(slice_path, "w", encoding="utf-8") as f:
        f.write(sexpdata.dumps(out))

    # Ports: given in the board frame, written in the region frame.
    ports_out, checks = [], []
    rows = ["Ref,Val,Package,PosX,PosY,Rot,Side"]
    for i, p in enumerate(spec.get("ports", [])):
        px_, py_ = float(p["x"]) - bx0, float(p["y"]) - by0
        rot = int(round(float(p.get("rot", 0)))) % 360
        pname = p.get("name") or "SP%d" % (i + 1)
        rows.append('"%s","Simulation_Port","Simulation_Port",%.6f,%.6f,%.6f,top' % (pname, px_, py_, rot))
        width = float(p.get("width_um", 250)) / 1000.0
        length = float(p.get("length_um", 1000)) / 1000.0
        # The port box in the region frame (gerber2ems README): rot 0 extends +y, 90 -x, 180 -y, 270 +x.
        if rot == 0:
            box = (px_ - width / 2, py_, px_ + width / 2, py_ + length)
        elif rot == 90:
            box = (px_ - length, py_ - width / 2, px_, py_ + width / 2)
        elif rot == 180:
            box = (px_ - width / 2, py_ - length, px_ + width / 2, py_)
        else:
            box = (px_, py_ - width / 2, px_ + length, py_ + width / 2)
        inside = 0 <= box[0] and 0 <= box[1] and box[2] <= (bx1 - bx0) + 1e-6 and box[3] <= (by1 - by0) + 1e-6
        layer_i, plane_i = int(p.get("layer", 0)), int(p.get("plane", 1))

        def frac_on(idx):
            if idx < 0 or idx >= len(cu_names):
                return None
            img = images[cu_names[idx]]
            w, h = img.size
            ix0, ix1 = box[0] / px_mm, box[2] / px_mm
            iy0, iy1 = h - box[3] / px_mm, h - box[1] / px_mm
            return round(copper_fraction(img, ix0, iy0, ix1, iy1)[0], 3)

        on_layer, on_plane = frac_on(layer_i), frac_on(plane_i)
        # The trace ends at the port: whatever copper of its own width continues behind the port
        # on the port's layer is removed from the raster (a lumped port is the end of the line, as a
        # connector pin would be; copper left behind it is an open stub that is not on the board).
        if spec.get("cut_behind_ports", True) and 0 <= layer_i < len(cu_names):
            img = images[cu_names[layer_i]]
            w_img, h_img = img.size
            band = width * 1.0
            # One pixel is kept at the port itself so the port's element touches the trace.
            if rot == 270:
                bx_ = (0, py_ - band, px_ - 1.5 * px_mm, py_ + band)
            elif rot == 90:
                bx_ = (px_ + 1.5 * px_mm, py_ - band, bx1 - bx0, py_ + band)
            elif rot == 0:
                bx_ = (px_ - band, 0, px_ + band, py_ - 1.5 * px_mm)
            else:
                bx_ = (px_ - band, py_ + 1.5 * px_mm, px_ + band, by1 - by0)
            from PIL import ImageDraw

            ImageDraw.Draw(img).rectangle([bx_[0] / px_mm, h_img - bx_[3] / px_mm, bx_[2] / px_mm, h_img - bx_[1] / px_mm], fill=(0, 0, 0))
            img.save(os.path.join(fab, rasters[cu_names[layer_i]]["file"]))
        problems = []
        if not inside:
            problems.append("the port box leaves the region")
        if on_layer is not None and on_layer < 0.5:
            problems.append("little or no copper under the port on its own layer %s (%.0f%%): the port is not on a trace" % (cu_names[layer_i] if layer_i < len(cu_names) else "?", (on_layer or 0) * 100))
        if on_plane is not None and on_plane < 0.9:
            problems.append("no solid reference plane under the port on layer %s (%.0f%% copper): a microstrip port needs a ground plane there" % (cu_names[plane_i] if plane_i < len(cu_names) else "?", (on_plane or 0) * 100))
        ports_out.append({"name": pname, "x": round(px_, 4), "y": round(py_, 4), "rot": rot, "layer": layer_i, "plane": plane_i, "width_um": width * 1000, "length_um": length * 1000})
        checks.append({"name": pname, "inside_region": inside, "copper_on_layer": on_layer, "copper_on_plane": on_plane, "problems": problems})
    with open(os.path.join(fab, "%s-pos.csv" % name), "w", encoding="utf-8") as f:
        f.write("\n".join(rows) + "\n")
    with open(os.path.join(fab, "stackup.json"), "w", encoding="utf-8") as f:
        json.dump(stackup, f, indent=4)

    # Gerbers and the plated drill file from the cut board, through kicad-cli.
    cli = spec.get("kicad_cli")
    exports = {}
    if cli:
        layers = ",".join(cu_names + ["Edge.Cuts"])
        code, out_text = run([cli, "pcb", "export", "gerbers", "--layers", layers, "--use-drill-file-origin", "--no-protel-ext", "-o", fab, slice_path], run_dir)
        exports["gerbers"] = {"code": code, "output": out_text[-1500:]}
        code, out_text = run([cli, "pcb", "export", "drill", "--format", "excellon", "--excellon-separate-th", "--excellon-units", "mm", "--drill-origin", "plot", "-o", fab + os.sep, slice_path], run_dir)
        exports["drill"] = {"code": code, "output": out_text[-1500:]}
        have = sorted(os.listdir(fab))
        exports["files"] = have
        missing = [n for n in ["Edge_Cuts.gbr", "-PTH.drl"] if not any(f.endswith(n) for f in have)]
        if missing:
            notes.append("kicad-cli did not produce: %s" % ", ".join(missing))

    summary = {
        "name": name,
        "board": src,
        "slice": slice_path,
        "fab": fab,
        "board_bbox_mm": [round(frame.width, 3), round(frame.height, 3)],
        "region_mm": [round(bx0, 4), round(by0, 4), round(bx1, 4), round(by1, 4)],
        "region_size_mm": [round(bx1 - bx0, 4), round(by1 - by0, 4)],
        "pixel_um": px_um,
        "copper_layers": cu_names,
        "rasters": rasters,
        "copper_coverage": coverage,
        "stackup_source": source,
        "removed": removed,
        "ports": ports_out,
        "port_checks": checks,
        "exports": exports,
        "notes": notes,
        "kicad_version": pcbnew.GetBuildVersion(),
    }
    with open(os.path.join(run_dir, "slice.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=1)
    sys.stdout.write("BOARD_RF_OK slice %s\n" % json.dumps({"region_size_mm": summary["region_size_mm"], "rasters": {k: v["size"] for k, v in rasters.items()}, "problems": sum(len(c["problems"]) for c in checks)}))


# ---------------------------------------------------------------- polygons (phase 4′′′)


def thin_ring(pts, min_mm):
    """Drop vertices closer than min_mm to the last kept one; the ring keeps its shape to that tolerance."""
    if min_mm <= 0 or len(pts) < 4:
        return pts
    out = [pts[0]]
    for p in pts[1:]:
        q = out[-1]
        if math.hypot(p[0] - q[0], p[1] - q[1]) >= min_mm:
            out.append(p)
    if len(out) > 1 and math.hypot(out[-1][0] - out[0][0], out[-1][1] - out[0][1]) < min_mm:
        out.pop()
    return out if len(out) >= 3 else pts


def polyset_rings(poly, frame, min_mm):
    """Every outline of a polygon set with its holes, in the board frame (mm, y up)."""
    def fx(x, y):
        bx, by = frame.to_board(x / MM, y / MM)
        return (round(bx, 4), round(by, 4))

    rings = []
    for i in range(poly.OutlineCount()):
        outer = thin_ring(ring_pts(poly.Outline(i), fx), min_mm)
        holes = []
        for h in range(poly.HoleCount(i)):
            hp = thin_ring(ring_pts(poly.Hole(i, h), fx), min_mm)
            if len(hp) >= 3:
                holes.append(hp)
        if len(outer) >= 3:
            rings.append({"outline": outer, "holes": holes})
    return rings


def polygons(src, dst, region=None, layers=None, min_segment_um=25.0):
    """The board's copper as polygons per layer with their z, the dielectrics and the outline: the input of a 3D field run."""
    board = pcbnew.LoadBoard(src)
    text = open(src, "r", encoding="utf-8", errors="replace").read()
    kx0, ky0, kx1, ky1, closed = board_outline(board)
    frame = Frame(kx0, ky0, kx1, ky1)
    cu_ids = list(board.GetEnabledLayers().CuStack())
    cu_names = [board.GetLayerName(l) for l in cu_ids]
    stackup, source, notes = stackup_for(board, text, cu_names)
    thickness = board.GetDesignSettings().GetBoardThickness() / MM
    min_mm = float(min_segment_um) / 1000.0
    try:
        zones = list(board.Zones())
        if any(z.GetFilledPolysList(z.GetFirstLayer()).OutlineCount() == 0 for z in zones):
            pcbnew.ZONE_FILLER(board).Fill(board.Zones())
            notes.append("zones were filled before reading the copper (the board file had no fill)")
    except Exception as exc:
        notes.append("zone fill could not be refreshed: %s" % exc)
    # z from the stackup, the board's bottom at 0 and its top at the board thickness, top layer first.
    z = thickness
    layer_z = {}
    dielectrics = []
    total = sum(float(l.get("thickness") or 0) for l in stackup["layers"])
    scale = thickness / total if total > 0 and abs(total - thickness) > 0.01 else 1.0
    if scale != 1.0:
        notes.append("the stackup's layers add up to %.3f mm against a board thickness of %.3f mm; the layer thicknesses are scaled to fit" % (total, thickness))
    for l in stackup["layers"]:
        t = float(l.get("thickness") or 0) * scale
        if l["type"] == "copper":
            layer_z[l["name"]] = (round(z - t, 5), round(t, 5))
        else:
            dielectrics.append({"name": l["name"], "z0": round(z - t, 5), "z1": round(z, 5), "epsilon": l.get("epsilon") or 4.5, "loss_tangent": l.get("lossTangent") if l.get("lossTangent") is not None else 0.02, "material": l.get("material") or "FR4"})
        z -= t
    clip = None
    if region:
        bx0, by0, bx1, by1 = [float(v) for v in region]
        rkx0, rky1 = frame.to_kicad(bx0, by0)
        rkx1, rky0 = frame.to_kicad(bx1, by1)
        clip = pcbnew.SHAPE_POLY_SET()
        clip.NewOutline()
        for px, py in ((rkx0, rky0), (rkx1, rky0), (rkx1, rky1), (rkx0, rky1)):
            clip.Append(int(round(px * MM)), int(round(py * MM)))
    out_layers = []
    wanted = set(layers) if layers else None
    for lid, name in zip(cu_ids, cu_names):
        if wanted and name not in wanted:
            continue
        poly = layer_polygons(board, lid)
        if clip is not None:
            for args in ((clip, pcbnew.SHAPE_POLY_SET.PM_FAST), (clip,)):
                try:
                    poly.BooleanIntersection(*args)
                    break
                except TypeError:
                    continue
        try:
            poly.Fracture(pcbnew.SHAPE_POLY_SET.PM_FAST)
            fractured = True
        except Exception:
            try:
                poly.Fracture()
                fractured = True
            except Exception:
                fractured = False
        rings = polyset_rings(poly, frame, min_mm)
        zl = layer_z.get(name, (None, 0.035))
        out_layers.append({"name": name, "z": zl[0], "thickness": zl[1], "rings": [r["outline"] for r in rings], "holes": [h for r in rings for h in r["holes"]], "fractured": fractured, "vertices": sum(len(r["outline"]) for r in rings)})
    # The outline, for the dielectric slab.
    outline_rings = []
    try:
        op = pcbnew.SHAPE_POLY_SET()
        ok = False
        for args in (([op, True]), ([op],)):
            try:
                ok = board.GetBoardPolygonOutlines(*args)
                break
            except TypeError:
                continue
        if ok and op.OutlineCount():
            outline_rings = polyset_rings(op, frame, min_mm)
    except Exception as exc:
        notes.append("the outline could not be read as a polygon: %s" % exc)
    if not outline_rings:
        outline_rings = [{"outline": [(0.0, 0.0), (round(frame.width, 4), 0.0), (round(frame.width, 4), round(frame.height, 4)), (0.0, round(frame.height, 4))], "holes": []}]
        if closed:
            notes.append("the outline polygon could not be read; its bounding box stands in")
    result = {
        "file": src,
        "frame": {"kicad_origin": [round(kx0, 4), round(ky1, 4)], "note": "x right, y up, origin at the outline's lower-left corner; z up from the board's bottom face"},
        "bbox_mm": [round(frame.width, 3), round(frame.height, 3)],
        "thickness_mm": round(thickness, 4),
        "region_mm": [float(v) for v in region] if region else None,
        "layers": out_layers,
        "dielectrics": dielectrics,
        "stackup_source": source,
        "outline": outline_rings[0]["outline"],
        "outline_holes": outline_rings[0]["holes"],
        "notes": notes,
    }
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(result, f)
    sys.stdout.write("BOARD_RF_OK polygons %s\n" % json.dumps({l["name"]: {"rings": len(l["rings"]), "vertices": l["vertices"]} for l in out_layers}))


if __name__ == "__main__":
    try:
        mode = sys.argv[1]
        if mode == "inspect":
            inspect(sys.argv[2], sys.argv[3])
        elif mode == "slice":
            slice_board(sys.argv[2], sys.argv[3], sys.argv[4])
        elif mode == "polygons":
            region = None
            layers = None
            min_seg = 25.0
            args = sys.argv[4:]
            i = 0
            while i < len(args):
                if args[i] == "--region":
                    region = args[i + 1 : i + 5]
                    i += 5
                elif args[i] == "--layers":
                    layers = args[i + 1].split(",")
                    i += 2
                elif args[i] == "--min-segment-um":
                    min_seg = float(args[i + 1])
                    i += 2
                else:
                    i += 1
            polygons(sys.argv[2], sys.argv[3], region, layers, min_seg)
        else:
            raise SystemExit("usage: board_rf.py inspect <board> <out.json> | slice <board> <run_dir> <spec.json> | polygons <board> <out.json> [--region x0 y0 x1 y1] [--layers F.Cu,B.Cu]")
    except SystemExit:
        raise
    except Exception as exc:  # the server reads this line
        import traceback

        sys.stdout.write("BOARD_RF_ERROR %s: %s\n" % (type(exc).__name__, exc))
        sys.stdout.write(traceback.format_exc())
        sys.exit(1)
