"""The structure half of a general openEMS field run (phase 4′′′): the
materials and the bodies of a `field_spec.json`, written by field.mjs, turned
into CSXCAD properties and primitives; the same bodies tessellated for the
preview model; and the shortest wavelength each material allows.

Every call here is openEMS's own API (CSXCAD); nothing is computed in its
place. Lengths in the spec are millimetres (the grid's delta unit is 1e-3),
frequencies in hertz, everything else SI.
"""

import json
import math
import struct

AXES = "xyz"


def axis_index(a):
    if isinstance(a, int):
        return a
    s = str(a).lower()
    if s not in AXES:
        raise ValueError("axis must be x, y or z, not %r" % a)
    return AXES.index(s)


# ---------------------------------------------------------------- materials


def add_materials(csx, spec, notes):
    """One CSXCAD property per material id. Returns {id: property}."""
    props = {}
    for mid, m in spec["materials"].items():
        kind = m.get("kind", "dielectric")
        if kind == "pec":
            p = csx.AddMetal(mid)
        elif kind == "sheet":
            p = csx.AddConductingSheet(mid, conductivity=float(m["conductivity"]), thickness=float(m["thickness_m"]))
        elif kind == "dielectric":
            kw = {"epsilon": float(m.get("epsilon", 1.0)), "mue": float(m.get("mue", 1.0)), "kappa": float(m.get("kappa", 0.0)), "sigma": float(m.get("sigma", 0.0))}
            if m.get("density") is not None:
                kw["density"] = float(m["density"])
            p = csx.AddMaterial(mid, **kw)
        elif kind in ("debye", "lorentz"):
            p = add_dispersive(csx, mid, m, kind)
        elif kind == "voxel":
            p = csx.AddDiscMaterial(mid, filename=m["file"], scale=float(m.get("scale", 1.0)))
            if m.get("use_db_background") is not None:
                p.SetUseDataBaseForBackground(bool(m["use_db_background"]))
        else:
            raise ValueError("material %s: unknown kind %r" % (mid, kind))
        props[mid] = p
    return props


def add_dispersive(csx, mid, m, kind):
    """A Debye or Lorentz material by its poles, through CSXCAD's own property classes."""
    from CSXCAD import CSProperties

    poles = m.get("poles") or []
    if not poles:
        raise ValueError("material %s: a %s material needs at least one pole" % (mid, kind))
    type_str = "LorentzMaterial" if kind == "lorentz" else "DebyeMaterial"
    p = CSProperties.CSProperties.fromTypeName(type_str, csx.GetParameterSet(), order=len(poles))
    p.SetName(mid)
    p.SetMaterialProperty(epsilon=float(m.get("epsilon", 1.0)), mue=float(m.get("mue", 1.0)), kappa=float(m.get("kappa", 0.0)), sigma=float(m.get("sigma", 0.0)))
    for i, pole in enumerate(poles):
        if kind == "lorentz":
            p.SetDispersiveMaterialProperty(i, eps_plasma=float(pole["eps_plasma_Hz"]), eps_pole_freq=float(pole.get("pole_Hz", 0.0)), eps_relax=float(pole.get("relax_s", 0.0)))
        else:
            p.SetDispersiveMaterialProperty(i, eps_delta=float(pole["eps_delta"]), eps_relax=float(pole["relax_s"]))
    csx.AddProperty(p)
    return p


# ---------------------------------------------------------------- bodies


def _pts2(points):
    """[[x...],[y...]] as CSXCAD wants a polygon's points."""
    return [list(map(float, points[0])), list(map(float, points[1]))]


def add_bodies(csx, spec, props, notes):
    """Every body as a primitive on its material's property. Returns {name: primitive}."""
    prims = {}
    for b in spec["bodies"]:
        p = props[b["material"]]
        sh = b["shape"]
        pr = int(b.get("priority", 0))
        k = sh["kind"]
        if k == "box":
            prim = p.AddBox(sh["start"], sh["stop"], priority=pr)
        elif k == "cylinder":
            prim = p.AddCylinder(sh["start"], sh["stop"], float(sh["radius"]), priority=pr)
        elif k == "cylindrical_shell":
            prim = p.AddCylindricalShell(sh["start"], sh["stop"], float(sh["radius"]), float(sh["shell_width"]), priority=pr)
        elif k == "sphere":
            prim = p.AddSphere(sh["center"], float(sh["radius"]), priority=pr)
        elif k == "spherical_shell":
            prim = p.AddSphericalShell(sh["center"], float(sh["radius"]), float(sh["shell_width"]), priority=pr)
        elif k == "polygon":
            prim = p.AddPolygon(_pts2(sh["points"]), axis_index(sh.get("norm_dir", "z")), float(sh.get("elevation", 0.0)), priority=pr)
        elif k == "linpoly":
            prim = p.AddLinPoly(_pts2(sh["points"]), axis_index(sh.get("norm_dir", "z")), float(sh.get("elevation", 0.0)), float(sh["length"]), priority=pr)
        elif k == "rotpoly":
            ang = sh.get("angle_deg", [0, 360])
            prim = p.AddRotPoly(_pts2(sh["points"]), axis_index(sh.get("norm_dir", "z")), float(sh.get("elevation", 0.0)), axis_index(sh.get("rot_axis", "z")), [math.radians(ang[0]), math.radians(ang[1])], priority=pr)
        elif k == "wire":
            # CSXCAD takes a curve's points as three lists (all x, all y, all z), not one list per point.
            pts = [[float(c[a]) for c in sh["points"]] for a in range(3)]
            prim = p.AddWire(pts, float(sh["radius"]), priority=pr)
        elif k == "curve":
            pts = [[float(c[a]) for c in sh["points"]] for a in range(3)]
            prim = p.AddCurve(pts, priority=pr)
        elif k == "stl":
            prim = p.AddPolyhedronReader(sh["file"], priority=pr)
            # The reader holds no faces until ReadFile() is called (0.1.3: without it a STEP body
            # never reached the grid, so a dielectric STEP absorbed nothing). It raises if the
            # file cannot be read.
            prim.ReadFile()
            # The STL is in millimetres already (Gmsh wrote it in the drawing unit); the reader reads raw coordinates.
        elif k == "copper":
            # A board's copper on one or more layers: every ring is one extruded polygon, holes cut by priority with the body's own dielectric when given.
            prim = None
            n = 0
            for layer in sh["layers"]:
                z0 = float(layer["z"])
                t = float(layer.get("thickness", 0.035))
                for ring in layer["rings"]:
                    xs = [float(q[0]) for q in ring]
                    ys = [float(q[1]) for q in ring]
                    if t > 0:
                        prim = p.AddLinPoly([xs, ys], 2, z0, t, priority=pr)
                    else:
                        prim = p.AddPolygon([xs, ys], 2, z0, priority=pr)
                    n += 1
                for hole in layer.get("holes", []):
                    hp = props.get(sh.get("hole_material") or "")
                    if hp is None:
                        continue
                    xs = [float(q[0]) for q in hole]
                    ys = [float(q[1]) for q in hole]
                    hp.AddLinPoly([xs, ys], 2, z0 - 0.001, t + 0.002, priority=pr + 1)
            notes.append("body %s: %d copper polygons as extrusions" % (b["name"], n))
        else:
            raise ValueError("body %s: unknown shape kind %r" % (b["name"], k))
        if prim is not None:
            for t in b.get("transform", []) or []:
                tr = prim.GetTransform()
                op = t["op"]
                args = t.get("args", [])
                if op == "RotateAxis":
                    tr.AddTransform("RotateAxis", str(args[0]), float(args[1]))
                elif op in ("Scale", "Translate"):
                    tr.AddTransform(op, [float(v) for v in args])
                elif op == "RotateOrigin":
                    tr.AddTransform("RotateOrigin", [float(v) for v in args])
                else:
                    raise ValueError("body %s: unknown transform %r" % (b["name"], op))
        prims[b["name"]] = prim
    return prims


# ---------------------------------------------------------------- wavelengths


def wavelength_report(spec, c0):
    """The shortest wavelength each material allows at the sweep's top, in mm; the mesh is sized from the smallest."""
    f_stop = float(spec["frequency"]["stop_Hz"])
    used = {b["material"] for b in spec["bodies"]}
    out = {}
    for mid in used:
        m = spec["materials"][mid]
        if m.get("kind") in ("pec", "sheet"):
            continue
        n = math.sqrt(max(1.0, float(m.get("epsilon", 1.0)) * float(m.get("mue", 1.0))))
        out[mid] = {"epsilon": float(m.get("epsilon", 1.0)), "wavelength_mm": c0 / f_stop / n * 1e3}
    out["air"] = {"epsilon": 1.0, "wavelength_mm": c0 / f_stop * 1e3}
    return out


# ---------------------------------------------------------------- the preview


def _box_tris(start, stop):
    x0, y0, z0 = start
    x1, y1, z1 = stop
    v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]
    f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
    return v, f


def _sphere_tris(c, r, n=12):
    v, f = [], []
    for i in range(n + 1):
        th = math.pi * i / n
        for j in range(2 * n):
            ph = 2 * math.pi * j / (2 * n)
            v.append([c[0] + r * math.sin(th) * math.cos(ph), c[1] + r * math.sin(th) * math.sin(ph), c[2] + r * math.cos(th)])
    w = 2 * n
    for i in range(n):
        for j in range(w):
            a = i * w + j
            b = i * w + (j + 1) % w
            cc = (i + 1) * w + j
            d = (i + 1) * w + (j + 1) % w
            f.append([a, cc, b])
            f.append([b, cc, d])
    return v, f


def _cylinder_tris(start, stop, r, n=24):
    import numpy as np

    s = np.array(start, float)
    e = np.array(stop, float)
    ax = e - s
    L = np.linalg.norm(ax)
    if L == 0:
        return [], []
    ax /= L
    u = np.cross(ax, [1, 0, 0])
    if np.linalg.norm(u) < 1e-6:
        u = np.cross(ax, [0, 1, 0])
    u /= np.linalg.norm(u)
    w = np.cross(ax, u)
    v = []
    for base in (s, e):
        for j in range(n):
            ph = 2 * math.pi * j / n
            v.append(list(base + r * (math.cos(ph) * u + math.sin(ph) * w)))
    v.append(list(s))
    v.append(list(e))
    f = []
    for j in range(n):
        a, b = j, (j + 1) % n
        f.append([a, b, n + a])
        f.append([b, n + b, n + a])
        f.append([2 * n, b, a])
        f.append([2 * n + 1, n + a, n + b])
    return v, f


def _poly_prism(points, norm, elevation, length):
    xs, ys = points
    m = len(xs)
    v = []
    for h in (elevation, elevation + length):
        for i in range(m):
            q = [0.0, 0.0, 0.0]
            others = [a for a in range(3) if a != norm]
            q[others[0]] = float(xs[i])
            q[others[1]] = float(ys[i])
            q[norm] = float(h)
            v.append(q)
    f = []
    for i in range(m):
        j = (i + 1) % m
        f.append([i, j, m + i])
        f.append([j, m + j, m + i])
    for i in range(1, m - 1):
        f.append([0, i + 1, i])
        f.append([m, m + i, m + i + 1])
    return v, f


def read_stl(path):
    """Vertices and triangles of a binary or ASCII STL (millimetres)."""
    with open(path, "rb") as fh:
        head = fh.read(84)
        if len(head) < 84 or head[:5] == b"solid" and b"facet" in fh.read(400):
            fh.seek(0)
            text = fh.read().decode("ascii", errors="replace")
            v, f = [], []
            cur = []
            for line in text.splitlines():
                t = line.strip().split()
                if len(t) == 4 and t[0] == "vertex":
                    cur.append([float(t[1]), float(t[2]), float(t[3])])
                    if len(cur) == 3:
                        base = len(v)
                        v.extend(cur)
                        f.append([base, base + 1, base + 2])
                        cur = []
            return v, f
        n = struct.unpack("<I", head[80:84])[0]
        fh.seek(84)
        v, f = [], []
        for i in range(n):
            rec = fh.read(50)
            if len(rec) < 50:
                break
            vals = struct.unpack("<12fH", rec)
            base = len(v)
            v.append(list(vals[3:6]))
            v.append(list(vals[6:9]))
            v.append(list(vals[9:12]))
            f.append([base, base + 1, base + 2])
        return v, f


def tessellate(spec, max_tris_per_body=20000):
    """The bodies as a triangle soup for the preview GLB: nodes, tris with the body index as id."""
    nodes = []
    tris = []
    ids = []
    for bi, b in enumerate(spec["bodies"]):
        sh = b["shape"]
        k = sh["kind"]
        v, f = [], []
        if k == "box":
            v, f = _box_tris(sh["start"], sh["stop"])
        elif k in ("sphere", "spherical_shell"):
            v, f = _sphere_tris(sh["center"], float(sh["radius"]))
        elif k in ("cylinder", "cylindrical_shell"):
            v, f = _cylinder_tris(sh["start"], sh["stop"], float(sh["radius"]))
        elif k == "polygon":
            v, f = _poly_prism(sh["points"], axis_index(sh.get("norm_dir", "z")), float(sh.get("elevation", 0.0)), 0.0)
        elif k == "linpoly":
            v, f = _poly_prism(sh["points"], axis_index(sh.get("norm_dir", "z")), float(sh.get("elevation", 0.0)), float(sh["length"]))
        elif k == "stl":
            v, f = read_stl(sh["file"])
            if len(f) > max_tris_per_body:
                step = int(math.ceil(len(f) / max_tris_per_body))
                f = f[::step]
        elif k == "copper":
            for layer in sh["layers"]:
                for ring in layer["rings"]:
                    xs = [float(q[0]) for q in ring]
                    ys = [float(q[1]) for q in ring]
                    vv, ff = _poly_prism([xs, ys], 2, float(layer["z"]), float(layer.get("thickness", 0.035)) or 0.01)
                    base = len(v)
                    v.extend(vv)
                    f.extend([[a + base, b2 + base, c + base] for a, b2, c in ff])
        elif k in ("wire", "curve"):
            pts = sh["points"]
            r = float(sh.get("radius", 0.2))
            for i in range(len(pts) - 1):
                vv, ff = _cylinder_tris(pts[i], pts[i + 1], r, 8)
                base = len(v)
                v.extend(vv)
                f.extend([[a + base, b2 + base, c + base] for a, b2, c in ff])
        elif k == "rotpoly":
            # The outline's bounding box as a stand-in; the solver meshes the true shape.
            xs, ys = sh["points"]
            norm = axis_index(sh.get("norm_dir", "z"))
            rax = axis_index(sh.get("rot_axis", "z"))
            rmax = max(abs(float(q)) for q in xs + ys)
            lo = [-rmax] * 3
            hi = [rmax] * 3
            lo[rax] = min(map(float, ys if norm != rax else xs))
            hi[rax] = max(map(float, ys if norm != rax else xs))
            v, f = _box_tris(lo, hi)
        base = len(nodes)
        for t in b.get("transform", []) or []:
            v = _apply_transform(v, t)
        nodes.extend(v)
        for a, b2, c in f:
            tris.append([a + base, b2 + base, c + base, bi])
            ids.append(bi)
    return {"nodes": nodes, "tris": tris}


def _apply_transform(v, t):
    import numpy as np

    op = t["op"]
    args = t.get("args", [])
    arr = np.array(v, float) if v else np.zeros((0, 3))
    if op == "Scale":
        arr = arr * np.array(args, float)
    elif op == "Translate":
        arr = arr + np.array(args, float)
    elif op == "RotateAxis":
        ax = axis_index(args[0])
        a = math.radians(float(args[1]))
        c, s = math.cos(a), math.sin(a)
        i, j = [k for k in range(3) if k != ax]
        x, y = arr[:, i].copy(), arr[:, j].copy()
        arr[:, i] = c * x - s * y
        arr[:, j] = s * x + c * y
    return arr.tolist()


def bbox_of(spec):
    """The bodies' overall bounding box in mm, from the bboxes field.mjs computed."""
    lo = [math.inf] * 3
    hi = [-math.inf] * 3
    for b in spec["bodies"]:
        bb = b.get("bbox")
        if not bb:
            continue
        for a in range(3):
            lo[a] = min(lo[a], float(bb[a]))
            hi[a] = max(hi[a], float(bb[a + 3]))
    if any(math.isinf(x) for x in lo + hi):
        raise ValueError("no body carries a bounding box")
    return lo, hi
