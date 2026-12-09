SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
Printf("start") > "%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B9r1/workspace/elmer/output/sphere-b9-thermal-fine/bodies.txt";
b0() = ShapeFromFile("%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B9r1/workspace/freecad/output/sphere-b9/sphere.step");
bb0() = BoundingBox Volume{b0()};
Printf("body 0 %g %g %g %g %g %g %g", #b0(), bb0(0), bb0(1), bb0(2), bb0(3), bb0(4), bb0(5)) >> "%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B9r1/workspace/elmer/output/sphere-b9-thermal-fine/bodies.txt";
