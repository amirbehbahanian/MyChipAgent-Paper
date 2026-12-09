SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
lc = 1.0000;
Mesh.CharacteristicLengthExtendFromBoundary = 0;
Mesh.CharacteristicLengthFromPoints = 0;
Mesh.CharacteristicLengthFromCurvature = 0;
Mesh.CharacteristicLengthMax = 1.0000;
Mesh.CharacteristicLengthMin = 0.2500;
Mesh.ElementOrder = 2;
Mesh.SecondOrderIncomplete = 0;
Mesh.Optimize = 1;
Mesh.OptimizeNetgen = 0;
Mesh.MshFileVersion = 2.2;
General.Verbosity = 2;

// body 0: file
b0() = ShapeFromFile("%USERPROFILE%/Documents/Amir/SideProjects/MyChipAgent-Paper/experiments/exp2/runs/B9r1/workspace/freecad/output/sphere-b9/sphere.step");
bb0() = BoundingBox Volume{b0()};


claimed() = {};
e = 1e-3;
v0() = Volume In BoundingBox{bb0(0) - e, bb0(1) - e, bb0(2) - e, bb0(3) + e, bb0(4) + e, bb0(5) + e};
v0() -= claimed();
claimed() += v0();

outer() = CombinedBoundary{ Volume{claimed()}; };
gb() = BoundingBox Volume{claimed()};
skin() = outer();
fopen() = {};
fwall() = {};
Physical Volume(1) = {v0()};
Physical Surface(1) = {skin()};

Field[1] = MathEval;
Field[1].F = "1.0000";
Background Field = 1;

