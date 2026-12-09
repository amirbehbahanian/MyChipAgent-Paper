SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
v() = ShapeFromFile("%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B6/workspace/freecad/output/wr90-b6/wr90.step");
bb() = BoundingBox Volume{v()};
Printf("body %g %g %g %g %g %g %g", #v(), bb(0), bb(1), bb(2), bb(3), bb(4), bb(5)) > "%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B6/workspace/openems/output/wr90-b6-zref/body_0.bbox.txt";
Mesh.Binary = 1;
