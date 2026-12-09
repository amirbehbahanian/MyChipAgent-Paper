SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
v() = ShapeFromFile("%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B9r1/workspace/freecad/output/sphere-b9/sphere.step");
bb() = BoundingBox Volume{v()};
Printf("body %g %g %g %g %g %g %g", #v(), bb(0), bb(1), bb(2), bb(3), bb(4), bb(5)) > "%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B9r1/workspace/openems/output/sphere-b9-sar/body_0.bbox.txt";
Mesh.Binary = 1;
