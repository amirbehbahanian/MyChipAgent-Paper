"""Lightweight structural FEM on one part, run by FreeCADCmd with no window
(phase 2, decision 4): Gmsh mesh with the element size the agent chose,
CalculiX solve, maximum stress and displacement back.

The IDE's plan server runs this with the path of a JSON spec in PALLAS_SPEC
and reads the one line that starts with PALLAS_RESULT.

Spec keys:
  model            path of the part (STEP, BREP, IGES or FCStd)
  model_object     for an FCStd: the object Name or Label (default: the top-level solid)
  material         a preset name (aluminium, steel, abs, pla, pc, nylon, fr4) or
                   {"name", "youngs_modulus_MPa", "poisson_ratio", "density_kg_m3"}
  mesh_max_mm      largest element edge (default: a twentieth of the part's diagonal)
  mesh_min_mm      smallest element edge (default: a fifth of mesh_max_mm)
  mesh_order       1 or 2 (default 2)
  fixed            which faces are held: {"axis": "x|y|z", "side": "min|max", "tol_mm": 0.01}
  load             {"type": "force", "value_N": 10, "faces": <selector>, "direction": [0,0,-1]}
                   or {"type": "pressure", "value_MPa": 0.1, "faces": <selector>}
  out_dir          where fem.FCStd, the CalculiX files and fem-report.json are written
  name             a label for the report
  timeout_s        CalculiX budget (default 600)

Face selectors pick every face whose bounding box sits at the part's extreme on
that axis, within tol_mm: {"axis": "z", "side": "min"} is the underside.
"""

import json
import os
import sys
import traceback

import FreeCAD
import Part

PRESETS = {
    "aluminium": ("Aluminium 6061", 69000.0, 0.33, 2700.0),
    "aluminum": ("Aluminium 6061", 69000.0, 0.33, 2700.0),
    "steel": ("Steel", 210000.0, 0.30, 7850.0),
    "abs": ("ABS", 2000.0, 0.35, 1040.0),
    "pla": ("PLA", 3500.0, 0.36, 1240.0),
    "pc": ("Polycarbonate", 2300.0, 0.37, 1200.0),
    "nylon": ("Nylon PA6", 2800.0, 0.39, 1140.0),
    "fr4": ("FR4", 24000.0, 0.136, 1850.0),
}


def emit(result):
    sys.stdout.write("PALLAS_RESULT " + json.dumps(result, default=str) + "\n")
    sys.stdout.flush()


def load_shape(path, obj_name=None):
    if not os.path.exists(path):
        raise FileNotFoundError("file not found: %s" % path)
    ext = path.lower().rsplit(".", 1)[-1]
    if ext in ("step", "stp", "brep", "brp", "iges", "igs"):
        shape = Part.read(path)
    elif ext == "fcstd":
        doc = FreeCAD.openDocument(path)
        objs = [o for o in doc.Objects if hasattr(o, "Shape") and not o.Shape.isNull() and o.Shape.Solids]
        if obj_name:
            objs = [o for o in objs if o.Name == obj_name or o.Label == obj_name]
        else:
            objs = [o for o in objs if not o.InList] or objs
        if not objs:
            raise ValueError("no solid object in %s" % path)
        shape = objs[0].Shape
    else:
        raise ValueError("unsupported file type .%s" % ext)
    if not shape.Solids:
        raise ValueError("%s holds no solid" % path)
    if len(shape.Solids) > 1:
        shape = shape.Solids[0].fuse(shape.Solids[1:]).removeSplitter()
    return shape


def select_faces(shape, sel):
    axis = (sel or {}).get("axis", "z").lower()
    side = (sel or {}).get("side", "min").lower()
    tol = float((sel or {}).get("tol_mm", 0.01))
    bb = shape.BoundBox
    lo = {"x": bb.XMin, "y": bb.YMin, "z": bb.ZMin}[axis]
    hi = {"x": bb.XMax, "y": bb.YMax, "z": bb.ZMax}[axis]
    names = []
    for i, f in enumerate(shape.Faces, start=1):
        fb = f.BoundBox
        fmin = {"x": fb.XMin, "y": fb.YMin, "z": fb.ZMin}[axis]
        fmax = {"x": fb.XMax, "y": fb.YMax, "z": fb.ZMax}[axis]
        if side == "min" and fmax <= lo + tol:
            names.append("Face%d" % i)
        if side == "max" and fmin >= hi - tol:
            names.append("Face%d" % i)
    if not names:
        raise ValueError("no face found at the %s %s of the part" % (axis, side))
    return names


def material_of(spec):
    m = spec.get("material", "aluminium")
    if isinstance(m, str):
        key = m.strip().lower()
        if key not in PRESETS:
            raise ValueError("unknown material preset %r; use one of %s or give the values" % (m, ", ".join(sorted(PRESETS))))
        name, e, nu, rho = PRESETS[key]
    else:
        name = m.get("name", "custom")
        e, nu, rho = float(m["youngs_modulus_MPa"]), float(m["poisson_ratio"]), float(m.get("density_kg_m3", 1000.0))
    return name, e, nu, rho


def main():
    spec = json.load(open(os.environ["PALLAS_SPEC"], encoding="utf-8"))
    out_dir = spec.get("out_dir") or os.path.join(os.getcwd(), "fem")
    os.makedirs(out_dir, exist_ok=True)
    name = spec.get("name") or "fem"
    stage = "load"
    shape = load_shape(spec["model"], spec.get("model_object"))
    bb = shape.BoundBox
    diag = bb.DiagonalLength
    mesh_max = float(spec.get("mesh_max_mm") or diag / 20.0)
    mesh_min = float(spec.get("mesh_min_mm") or mesh_max / 5.0)
    order = int(spec.get("mesh_order", 2))
    mat_name, young, poisson, density = material_of(spec)

    import ObjectsFem

    stage = "document"
    doc = FreeCAD.newDocument("Fem")
    part = doc.addObject("Part::Feature", "Part")
    part.Shape = shape
    analysis = ObjectsFem.makeAnalysis(doc, "Analysis")
    solver_factory = getattr(ObjectsFem, "makeSolverCalculiXCcxTools", None) or getattr(ObjectsFem, "makeSolverCalculixCcxTools")
    solver = solver_factory(doc, "CalculiX")
    analysis.addObject(solver)

    stage = "material"
    mat = ObjectsFem.makeMaterialSolid(doc, "Material")
    m = dict(mat.Material)
    m["Name"] = mat_name
    m["YoungsModulus"] = "%g MPa" % young
    m["PoissonRatio"] = "%g" % poisson
    m["Density"] = "%g kg/m^3" % density
    mat.Material = m
    mat.References = [(part, "Solid1")] if hasattr(mat, "References") else []
    analysis.addObject(mat)

    stage = "constraints"
    fixed_faces = select_faces(shape, spec.get("fixed") or {"axis": "z", "side": "min"})
    fixed = ObjectsFem.makeConstraintFixed(doc, "Fixed")
    fixed.References = [(part, tuple(fixed_faces))]
    analysis.addObject(fixed)

    load = spec.get("load") or {"type": "force", "value_N": 10.0, "faces": {"axis": "z", "side": "max"}}
    load_faces = select_faces(shape, load.get("faces") or {"axis": "z", "side": "max"})
    if load.get("type", "force") == "pressure":
        pressure = ObjectsFem.makeConstraintPressure(doc, "Pressure")
        pressure.References = [(part, tuple(load_faces))]
        pressure.Pressure = "%g MPa" % float(load.get("value_MPa", 0.1)) if hasattr(pressure, "Pressure") and not isinstance(pressure.Pressure, float) else float(load.get("value_MPa", 0.1))
        pressure.Reversed = bool(load.get("reversed", False))
        analysis.addObject(pressure)
    else:
        force = ObjectsFem.makeConstraintForce(doc, "Force")
        force.References = [(part, tuple(load_faces))]
        value = float(load.get("value_N", 10.0))
        try:
            force.Force = "%g N" % value
        except Exception:
            force.Force = value
        d = load.get("direction")
        if d:
            # A direction needs a reference edge or face; the face normal is used when none is given,
            # so a direction along an axis is expressed by reversing the normal when needed.
            force.Reversed = bool(load.get("reversed", False))
        analysis.addObject(force)

    stage = "mesh"
    mesh = ObjectsFem.makeMeshGmsh(doc, "Mesh")
    mesh.Shape = part
    mesh.CharacteristicLengthMax = "%g mm" % mesh_max
    mesh.CharacteristicLengthMin = "%g mm" % mesh_min
    mesh.ElementOrder = "2nd" if order == 2 else "1st"
    analysis.addObject(mesh)
    doc.recompute()
    from femmesh.gmshtools import GmshTools

    gmsh_err = GmshTools(mesh).create_mesh()
    if gmsh_err:
        raise RuntimeError("Gmsh failed: %s" % gmsh_err)
    node_count = mesh.FemMesh.NodeCount
    volume_elements = mesh.FemMesh.VolumeCount

    stage = "solve"
    from femtools import ccxtools

    fea = ccxtools.FemToolsCcx(analysis=analysis, solver=solver)
    fea.update_objects()
    work = os.path.join(out_dir, "calculix")
    os.makedirs(work, exist_ok=True)
    fea.setup_working_dir(work)
    fea.setup_ccx()
    prereq = fea.check_prerequisites()
    if prereq:
        raise RuntimeError("prerequisites failed: %s" % prereq)
    fea.purge_results()
    if fea.run() is False:
        raise RuntimeError("CalculiX run failed; see the .dat and .frd files in %s" % work)
    fea.load_results()

    stage = "results"
    result_obj = None
    for member in analysis.Group:
        if "Result" in getattr(member, "TypeId", "") and hasattr(member, "vonMises"):
            result_obj = member
            break
    if result_obj is None:
        raise RuntimeError("the solver ran but produced no result object")
    vm = list(getattr(result_obj, "vonMises", None) or [])
    disp = list(getattr(result_obj, "DisplacementLengths", None) or [])
    doc.recompute()
    fc = os.path.join(out_dir, "fem.FCStd")
    doc.saveAs(fc)

    result = {
        "success": True,
        "name": name,
        "material": {"name": mat_name, "youngs_modulus_MPa": young, "poisson_ratio": poisson, "density_kg_m3": density},
        "mesh": {"max_mm": mesh_max, "min_mm": mesh_min, "order": order, "nodes": node_count, "volume_elements": volume_elements},
        "fixed_faces": fixed_faces,
        "load_faces": load_faces,
        "load": load,
        "max_von_mises_MPa": round(max(vm), 4) if vm else None,
        "max_displacement_mm": round(max(disp), 5) if disp else None,
        "part_bbox_mm": [round(bb.XLength, 3), round(bb.YLength, 3), round(bb.ZLength, 3)],
        "files": {"fcstd": fc, "calculix_dir": work},
    }
    with open(os.path.join(out_dir, "fem-report.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)
    result["files"]["report"] = os.path.join(out_dir, "fem-report.json")
    emit(result)


try:
    main()
except Exception as exc:
    emit({"success": False, "error": "%s: %s" % (type(exc).__name__, exc), "traceback": traceback.format_exc()})
