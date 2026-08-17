/**
 * Turns device orientation events into a single number: the compass-style
 * heading (degrees, clockwise) of the direction the back of the phone points.
 *
 * Using the "look" vector rather than raw alpha keeps the mapping correct
 * whether the phone is held upright, tilted, or in landscape — alpha alone is
 * only yaw when the phone lies flat on a table.
 */

type HeadingListener = (headingDeg: number) => void;

interface OrientationEventCtor {
  requestPermission?: () => Promise<"granted" | "denied">;
}

const DEG = Math.PI / 180;

/** Heading in [0, 360) from W3C alpha/beta/gamma (all in degrees). */
export function headingFromEuler(alpha: number, beta: number, gamma: number): number {
  const a = alpha * DEG;
  const b = beta * DEG;
  const g = gamma * DEG;
  const cA = Math.cos(a),
    sA = Math.sin(a);
  const sB = Math.sin(b);
  const cG = Math.cos(g),
    sG = Math.sin(g);

  // Third column of R = Rz(alpha)·Rx(beta)·Ry(gamma) is the device Z axis in
  // world coordinates (x east, y north, z up). The camera looks along -Z.
  const lx = -(cA * sG + cG * sA * sB);
  const ly = -(sA * sG - cA * cG * sB);

  // Screen facing the ceiling: no meaningful heading; caller ignores tiny vectors.
  const deg = Math.atan2(lx, ly) / DEG;
  return (deg + 360) % 360;
}

/** Shortest signed difference a - b, in (-180, 180]. */
export function wrapDelta(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

export type PermissionResult = "granted" | "denied" | "unsupported";

export async function requestOrientationPermission(): Promise<PermissionResult> {
  if (typeof DeviceOrientationEvent === "undefined") return "unsupported";
  const ctor = DeviceOrientationEvent as unknown as OrientationEventCtor;
  if (typeof ctor.requestPermission !== "function") return "granted";
  try {
    return await ctor.requestPermission();
  } catch {
    // Safari throws when called outside a user gesture.
    return "denied";
  }
}

export class HeadingSource {
  private listener: HeadingListener | null = null;
  private handler = (e: DeviceOrientationEvent) => {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    this.listener?.(headingFromEuler(e.alpha, e.beta, e.gamma));
  };

  start(listener: HeadingListener) {
    this.listener = listener;
    window.addEventListener("deviceorientation", this.handler, true);
  }

  stop() {
    window.removeEventListener("deviceorientation", this.handler, true);
    this.listener = null;
  }
}
