import { bendDistance, firstBoneOffset, rotatePoint } from "./rig-math.mjs";

// The cutout character's skeleton, in set units (a character is about 0.33 tall, feet on y = 0, y down). The web
// puppet draws with these same numbers, so what the solver plans is what is drawn.
export const RIG = {
  hipY: -0.155,
  shoulderY: -0.252,
  headY: -0.296,
  headR: 0.036,
  upperArm: 0.062,
  forearm: 0.058,
  thigh: 0.08,
  shin: 0.078,
  // leg origins on the hip, back and front (x, facing +x)
  legBackX: -0.012,
  legFrontX: 0.014,
  // shoulder origins in the leaned upper-body frame, relative to the hip
  armBackX: -0.026,
  armFrontX: 0.028,
} as const;
export const LEG = RIG.thigh + RIG.shin;
export const ARM = RIG.upperArm + RIG.forearm;
// The shoulder sits lower under a painted costume, inside its armhole.
export const shoulderDrop = (painted: boolean) => (painted ? 0.02 : 0.01);

export type Vec = readonly [number, number];
export type Limb = readonly [number, number];

// Forward kinematics of a two-bone limb whose angles are measured from straight down, the second relative to the first.
export function limbEnd(ox: number, oy: number, [a1, a2]: Limb, l1: number, l2: number): { readonly elbow: Vec; readonly end: Vec } {
  const ex = ox + Math.sin(a1) * l1, ey = oy + Math.cos(a1) * l1;
  return { elbow: [ex, ey], end: [ex + Math.sin(a1 + a2) * l2, ey + Math.cos(a1 + a2) * l2] };
}

// Analytic two-bone IK from (ox, oy) to (tx, ty). bend +1 puts the middle joint towards +x (a knee), -1 towards -x
// (an elbow hanging back). An unreachable target is reached as far as the limb allows, in its direction.
export function ik2(ox: number, oy: number, tx: number, ty: number, l1: number, l2: number, bend: 1 | -1): Limb {
  const dx = tx - ox, dy = ty - oy;
  const d = bendDistance(Math.hypot(dx, dy), l1, l2, 1e-6);
  const theta = Math.atan2(dx, dy);
  const alpha = firstBoneOffset(d, l1, l2);
  const a1 = theta + bend * alpha;
  const ex = ox + Math.sin(a1) * l1, ey = oy + Math.cos(a1) * l1;
  const a2 = Math.atan2(tx - ex, ty - ey) - a1;
  return [a1, wrap(a2)];
}
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// A point in the hip-centred, leaned upper-body frame (canvas rotate(lean) is clockwise on screen) and back.
export const toLeaned = ([x, y]: Vec, lean: number): Vec => [x * Math.cos(lean) + y * Math.sin(lean), -x * Math.sin(lean) + y * Math.cos(lean)];
export const fromLeaned = rotatePoint;

// Every joint of a posed figure, from one place for the solver and every drawing style: hip-centred (y down, facing +x),
// legs from the hip, arms and head in the leaned upper body, the head turned on the neck by `headTilt`.
export type LimbJoints = { readonly root: Vec; readonly joint: Vec; readonly end: Vec };
export type Skeleton = { readonly legBack: LimbJoints; readonly legFront: LimbJoints; readonly armBack: LimbJoints; readonly armFront: LimbJoints; readonly neck: Vec; readonly head: Vec };
export type SkeletonPose = { readonly lean: number; readonly headTilt: number; readonly armBack: Limb; readonly armFront: Limb; readonly legBack: Limb; readonly legFront: Limb };
export function skeleton(pose: SkeletonPose, painted: boolean): Skeleton {
  const sy = RIG.shoulderY - RIG.hipY + shoulderDrop(painted);
  const leg = (ox: number, limb: Limb): LimbJoints => {
    const { elbow, end } = limbEnd(ox, 0, limb, RIG.thigh, RIG.shin);
    return { root: [ox, 0], joint: elbow, end };
  };
  const arm = (ox: number, limb: Limb): LimbJoints => {
    const { elbow, end } = limbEnd(ox, sy, limb, RIG.upperArm, RIG.forearm);
    return { root: fromLeaned([ox, sy], pose.lean), joint: fromLeaned(elbow, pose.lean), end: fromLeaned(end, pose.lean) };
  };
  const neckY = sy - 0.004, hy = RIG.headY - RIG.shoulderY;
  return {
    legBack: leg(RIG.legBackX, pose.legBack),
    legFront: leg(RIG.legFrontX, pose.legFront),
    armBack: arm(RIG.armBackX, pose.armBack),
    armFront: arm(RIG.armFrontX, pose.armFront),
    neck: fromLeaned([0, neckY], pose.lean),
    head: fromLeaned([-Math.sin(pose.headTilt) * hy, neckY + Math.cos(pose.headTilt) * hy], pose.lean),
  };
}

// Furniture the solver acts on and the renderer draws, in set units from the prop's x on the ground (y = 0, up is -).
// One source, so a sitter's hip lands on the drawn seat and a hand meets the drawn handle.
export const FURNITURE = {
  chair: { seatY: -0.085, seatHalf: 0.045, backTop: -0.19 },
  table: { topY: -0.11, half: 0.085 },
  door: { width: 0.13, height: 0.37, handle: [0.11, -0.15] as Vec },
} as const;
