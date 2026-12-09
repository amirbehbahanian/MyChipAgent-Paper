SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
v() = ShapeFromFile("%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B8/workspace/freecad/output/regulator-b8-enclosure/regulator-b8-enclosure.step");
bb() = BoundingBox Volume{v()};
Printf("body %g %g %g %g %g %g %g", #v(), bb(0), bb(1), bb(2), bb(3), bb(4), bb(5)) > "%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B8/workspace/openems/output/b8-tx-enclosure-fine/body_1.bbox.txt";
Mesh.Binary = 1;
