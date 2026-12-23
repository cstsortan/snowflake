// The triangular lattice in axial coordinates (x, y), with the third cube coordinate
// z = -x - y. Site (x, y) sits at x * (1, 0) + y * (1/2, sqrt(3)/2) in the plane.

export const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, -1], [-1, 1]] as const;

/** Steps between a site and the origin. */
export const hexDistance = (x: number, y: number): number =>
  Math.max(Math.abs(x), Math.abs(y), Math.abs(x + y));

/**
 * Fold a site onto the wedge x >= y >= 0, one twelfth of the plane, using the crystal's
 * symmetry (six rotations and their mirror images). The simulation only stores the wedge.
 */
export function fold(x: number, y: number): [number, number] {
  const z = -x - y;
  const hi = Math.max(x, y, z), lo = Math.min(x, y, z), mid = -hi - lo;
  return mid >= 0 ? [hi, mid] : [-lo, -mid];
}

/** Texture size that holds the wedge of a hexagonal box of the given radius. */
export const wedgeSize = (radius: number): [number, number] => [radius + 1, (radius >> 1) + 1];
