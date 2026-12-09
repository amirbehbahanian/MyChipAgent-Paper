SetFactory("OpenCASCADE");
Geometry.OCCTargetUnit = "MM";
lc = 2.0000;
Mesh.CharacteristicLengthExtendFromBoundary = 0;
Mesh.CharacteristicLengthFromPoints = 0;
Mesh.CharacteristicLengthFromCurvature = 0;
Mesh.CharacteristicLengthMax = 2.0000;
Mesh.CharacteristicLengthMin = 0.2500;
Mesh.ElementOrder = 2;
Mesh.SecondOrderIncomplete = 0;
Mesh.Optimize = 1;
Mesh.OptimizeNetgen = 0;
Mesh.MshFileVersion = 2.2;
General.Verbosity = 2;

// body 0: box
t = newv; Box(t) = {0.0000, 0.0000, 0.0000, 40.0000, 40.0000, 1.6000}; b0() = {t};
bb0() = BoundingBox Volume{b0()};

// body 1: box
t = newv; Box(t) = {15.0000, 15.0000, 1.6000, 10.0000, 10.0000, 1.0000}; b1() = {t};
bb1() = BoundingBox Volume{b1()};

frag() = BooleanFragments{ Volume{b0(), b1()}; Delete; }{};

claimed() = {};
e = 1e-3;
v1() = Volume In BoundingBox{bb1(0) - e, bb1(1) - e, bb1(2) - e, bb1(3) + e, bb1(4) + e, bb1(5) + e};
v1() -= claimed();
claimed() += v1();
v0() = Volume In BoundingBox{bb0(0) - e, bb0(1) - e, bb0(2) - e, bb0(3) + e, bb0(4) + e, bb0(5) + e};
v0() -= claimed();
claimed() += v0();

outer() = CombinedBoundary{ Volume{claimed()}; };
gb() = BoundingBox Volume{claimed()};
skin() = outer();
fopen() = {};
fwall() = {};
Physical Volume(1) = {v0()};
Physical Volume(2) = {v1()};
Physical Surface(1) = {skin()};

Field[1] = Box;
Field[1].VIn = 1.0000;
Field[1].VOut = lc;
Field[1].XMin = bb1(0) - 1.0000; Field[1].XMax = bb1(3) + 1.0000;
Field[1].YMin = bb1(1) - 1.0000; Field[1].YMax = bb1(4) + 1.0000;
Field[1].ZMin = bb1(2) - 1.0000; Field[1].ZMax = bb1(5) + 1.0000;
Field[1].Thickness = 2.0000;
Field[2] = Min;
Field[2].FieldsList = {1};
Background Field = 2;

