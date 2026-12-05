// Pure geometry and easing for the timeline and the Node-compatible paper rig.
export const ease = {
  linear: (t) => t,
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  outCubic: (t) => 1 - (1 - t) ** 3,
  // Overshoots a little past 1 before coming back for the settle beat.
  outBack: (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
};

// Keep the triangle off its singular limits. Clearance is in the caller's own units.
export function bendDistance(distance, firstLength, secondLength, clearance) {
  return Math.min(Math.max(distance, Math.abs(firstLength - secondLength) + clearance), firstLength + secondLength - clearance);
}

// Angle from the target direction to the first bone. The caller chooses the bend side.
export function firstBoneOffset(distance, firstLength, secondLength) {
  const cosine = (firstLength * firstLength + distance * distance - secondLength * secondLength) / (2 * firstLength * distance);
  return Math.acos(Math.max(-1, Math.min(1, cosine)));
}

export const rotatePoint = ([x, y], angle) => [
  x * Math.cos(angle) - y * Math.sin(angle),
  x * Math.sin(angle) + y * Math.cos(angle),
];
