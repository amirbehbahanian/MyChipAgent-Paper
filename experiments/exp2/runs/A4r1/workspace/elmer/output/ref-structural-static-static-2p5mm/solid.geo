SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
lc = 2.5000;
Mesh.CharacteristicLengthExtendFromBoundary = 0;
Mesh.CharacteristicLengthFromPoints = 0;
Mesh.CharacteristicLengthFromCurvature = 0;
Mesh.CharacteristicLengthMax = 2.5000;
Mesh.CharacteristicLengthMin = 0.6250;
Mesh.ElementOrder = 2;
Mesh.SecondOrderIncomplete = 0;
Mesh.Optimize = 1;
Mesh.OptimizeNetgen = 0;
Mesh.MshFileVersion = 2.2;
General.Verbosity = 2;

// body 0: box
t = newv; Box(t) = {0.0000, 0.0000, 0.0000, 100.0000, 10.0000, 10.0000}; b0() = {t};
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
face0() = Surface In BoundingBox{-0.0100, -0.0100, -0.0100, 0.0100, 10.0100, 10.0100};
skin() -= face0();
fopen() -= face0();
fwall() -= face0();
face1() = Surface In BoundingBox{99.9900, -0.0100, -0.0100, 100.0100, 10.0100, 10.0100};
face1() -= face0();
skin() -= face1();
fopen() -= face1();
fwall() -= face1();
Physical Volume(1) = {v0()};
Physical Surface(1) = {skin()};
Physical Surface(10) = {face0()};
Physical Surface(11) = {face1()};

Field[1] = MathEval;
Field[1].F = "2.5000";
Background Field = 1;

