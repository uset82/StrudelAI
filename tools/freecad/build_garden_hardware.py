"""Run with FreeCAD's Python. Write editable revolved profiles, STEP and local STL masters."""
import json
import math
from pathlib import Path
import sys

sys.path.append(str(Path(sys.executable).parent))
import FreeCAD as App
import Part
import Sketcher
import MeshPart

ROOT = Path(__file__).resolve().parents[2]
spec = json.loads((ROOT / "docs/design/garden-3d/parts.json").read_text())
parts = {part["name"]: part for part in spec["parts"]}
mm = spec["units"]["metresPerUnit"] * 1000
output = ROOT / "docs/design/garden-3d/cad"
meshes = ROOT / "scratch/garden-reference/hardware"
output.mkdir(exist_ok=True, parents=True)
meshes.mkdir(exist_ok=True, parents=True)
doc = App.newDocument("GardenHardware")
table = doc.addObject("Spreadsheet::Sheet", "Dimensions")
table.set("A1", "Stock scale (mm per Garden unit)")
table.set("B1", str(mm) + " mm")
table.setAlias("B1", "UnitLength")
doc.recompute()


def turned(name, points):
    sketch = doc.addObject("Sketcher::SketchObject", name + "_Profile")
    sketch.Placement.Rotation = App.Rotation(App.Vector(1, 0, 0), 90)
    count = len(points)
    for i, (r, z) in enumerate(points):
        next_r, next_z = points[(i + 1) % count]
        sketch.addGeometry(Part.LineSegment(App.Vector(r * mm, z * mm, 0),
                                            App.Vector(next_r * mm, next_z * mm, 0)), False)
    for i in range(count):
        sketch.addConstraint(Sketcher.Constraint("Coincident", i, 2, (i + 1) % count, 1))
    for i, (r, z) in enumerate(points):
        for axis, coordinate in [("X", r), ("Y", z)]:
            if coordinate == 0:
                sketch.addConstraint(Sketcher.Constraint("PointOnObject", i, 1, -2 if axis == "X" else -1))
            else:
                c = sketch.addConstraint(Sketcher.Constraint("Distance" + axis, i, 1, float(coordinate * mm)))
                sketch.setExpression("Constraints[%d]" % c, "Dimensions.UnitLength * (%.7f)" % coordinate)
    rev = doc.addObject("Part::Revolution", name)
    rev.Source = sketch
    rev.Base = App.Vector()
    rev.Axis = App.Vector(0, 0, 1)
    rev.Angle = 360
    rev.Solid = True
    doc.recompute()
    assert len(rev.Shape.Solids) == 1 and rev.Shape.isValid(), name
    sketch.Visibility = False
    mesh = MeshPart.meshFromShape(Shape=rev.Shape, LinearDeflection=0.08,
                                  AngularDeflection=math.radians(8), Relative=False)
    mesh.write(str(meshes / (name + ".stl")))
    return rev


def bezel(name):
    r0, r1 = parts[name]["radius"]
    z0, z1 = parts[name]["z"]
    # Turned lip, shallow score, bright front shoulder and a recessed inside bevel.
    profile = [(0, .12), (.12, 0), (.89, 0), (1, .24), (1, .68), (.92, .93),
               (.79, 1), (.72, .95), (.67, .97), (.20, .70), (.04, .49), (0, .39)]
    return turned(name, [(r0 + r * (r1 - r0), z0 + z * (z1 - z0)) for r, z in profile])


outer = bezel("Brass_Rim")
inner = bezel("Inner_Brass_Ring")
knob = parts["Knob_<Control>"]
r, h, base = knob["cap"]["radius"], knob["cap"]["dome"], knob["skirt"]["height"]
cap = turned("Knob_Cap", [(r * a, base + h * b) for a, b in
             [(0, 0), (.92, 0), (.99, .14), (1, .30), (.985, .49), (.94, .60),
              (.905, .58), (.88, .68), (.65, .83), (.33, .96), (0, 1)]])
# Move the master to its tuning position and place the remaining four axes.
ring_radius = parts["Brass_Rim"]["radius"][1] * mm
positions = list(knob["centresInRingRadii"].items())
def placement(xy):
    return App.Placement(App.Vector(xy[0] * ring_radius, xy[1] * ring_radius, 0), App.Rotation())
cap.Placement = placement(positions[0][1])
assembly = [outer, inner, cap]
for name, xy in positions[1:]:
    link = doc.addObject("App::Link", "Cap_" + name)
    link.LinkedObject = cap
    link.LinkPlacement = placement(xy)
    assembly.append(link)
doc.recompute()
assert abs(outer.Shape.BoundBox.XLength - 2 * ring_radius) < .001
# Exercise the shared parametric scale before saving the editable master.
table.set("B1", str(mm * 1.02) + " mm")
doc.recompute()
assert abs(outer.Shape.BoundBox.XLength - 2 * ring_radius * 1.02) < .001
table.set("B1", str(mm) + " mm")
doc.recompute()
App.ParamGet("User parameter:BaseApp/Preferences/Document").SetInt("CountBackupFiles", 0)
doc.saveAs(str(output / "garden-hardware.FCStd"))
# The exchange file contains independent solids for every mounted control.
step = output / "garden-hardware.step"
Part.makeCompound([o.Shape for o in assembly]).exportStep(str(step))
restored = Part.read(str(step))
assert restored.isValid() and len(restored.Solids) == len(assembly)
print("Verified native scale, seven STEP solids and three local mesh masters.")
