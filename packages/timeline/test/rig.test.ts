import { describe, expect, it } from "vitest";
import { ARM, fromLeaned, ik2, limbEnd, RIG, toLeaned } from "../src/rig";

const tol = 1e-9;
const reach = (ox: number, oy: number, tx: number, ty: number, l1: number, l2: number, bend: 1 | -1) =>
  limbEnd(ox, oy, ik2(ox, oy, tx, ty, l1, l2, bend), l1, l2).end;

describe("ik2", () => {
  it("reaches a reachable target within 1e-9", () => {
    // multiple targets all within the arm's circle
    const cases: [number, number][] = [
      [0.08, -0.05],
      [-0.06, -0.09],
      [0.0, -0.1],
      [0.1, 0.0],
    ];
    for (const [tx, ty] of cases) {
      const end = reach(RIG.armFrontX, RIG.shoulderY - RIG.hipY + 0.01, tx, ty, RIG.upperArm, RIG.forearm, -1);
      expect(Math.hypot(end[0] - tx, end[1] - ty), `target ${tx},${ty}`).toBeLessThanOrEqual(tol);
    }
  });

  it("clamps an unreachable target in the direction of the target", () => {
    // target at distance 0.4 from origin, arm = 0.12; should land near (0.12, 0)
    const l1 = RIG.upperArm, l2 = RIG.forearm; // 0.062 + 0.058 = 0.12
    const end = reach(0, 0, 0.4, 0, l1, l2, -1);
    // end must be in the +x direction at ~ARM length from origin
    expect(end[0]).toBeGreaterThan(ARM * 0.98);
    expect(Math.abs(end[1])).toBeLessThan(0.001);
  });

  it("bend +1 puts the elbow toward +x, bend -1 toward -x", () => {
    const ox = 0, oy = 0, tx = 0, ty = 0.1;
    const l1 = 0.08, l2 = 0.08;
    const elbowPos = (bend: 1 | -1) => limbEnd(ox, oy, ik2(ox, oy, tx, ty, l1, l2, bend), l1, l2).elbow;
    expect(elbowPos(1)[0]).toBeGreaterThan(0.01);   // elbow right of centre
    expect(elbowPos(-1)[0]).toBeLessThan(-0.01);    // elbow left of centre
  });
});

describe("toLeaned / fromLeaned", () => {
  const pts: [number, number][] = [[0.08, -0.05], [-0.03, 0.09], [0, 0], [0.1, 0.1]];
  const leans = [0, 0.1, 0.4, -0.3, Math.PI / 8];

  it("fromLeaned(toLeaned(p, l), l) equals p within 1e-12", () => {
    for (const p of pts) for (const l of leans) {
      const rt = fromLeaned(toLeaned(p, l), l);
      expect(Math.hypot(rt[0] - p[0], rt[1] - p[1])).toBeLessThan(1e-12);
    }
  });

  it("toLeaned(fromLeaned(p, l), l) equals p within 1e-12", () => {
    for (const p of pts) for (const l of leans) {
      const rt = toLeaned(fromLeaned(p, l), l);
      expect(Math.hypot(rt[0] - p[0], rt[1] - p[1])).toBeLessThan(1e-12);
    }
  });
});
