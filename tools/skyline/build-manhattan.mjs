import { readFile, writeFile } from 'node:fs/promises';
import { ShapeUtils, Vector2 } from 'three';

// Use the BUILDING dataset (5zhs-2jue). Heights and ground elevations are in feet.
// Outputs compact coordinates in centimetres in the portfolio's exterior scene.
const streets = process.argv[2] === '--streets';
const water = process.argv[2] === '--water';
const [destination, ...sources] = process.argv.slice(streets || water ? 3 : 2);
if (!destination || !sources.length) {
  throw new Error(
    'Usage: node build-manhattan.mjs [--streets | --water] <output.json> <source.json> [<source.json>...]',
  );
}

const origin = [-73.97867, 40.75862];
const empire = [-73.98575, 40.74844];
const toMeters = [111_055 * Math.cos((origin[1] * Math.PI) / 180), 111_050];
const forward = empire.map((value, axis) => (value - origin[axis]) * toMeters[axis]);
const length = Math.hypot(...forward);
const [east, north] = forward.map((value) => value / length);
const skylineYear = 2020;
const landmark = new Map([
  ['1015862', 1], // Empire State
  ['1087268', 2], // One Bryant Park
  ['1088469', 3], // One World Trade Center
]);
const rounded = (value) => Math.round(value * 100);

function project([lng, lat]) {
  const x = (lng - origin[0]) * toMeters[0];
  const y = (lat - origin[1]) * toMeters[1];
  return [x * north - y * east, x * east + y * north];
}

function depthScale(distance) {
  return distance < 2400 ? 1 : (2400 + (distance - 2400) * 0.27) / distance;
}

// Crop triangles against the exterior scene bounds. Clipping after triangulation
// preserves islands and allows concave coastlines to split into separate pieces.
function crop(polygon, axis, boundary, sign) {
  const clipped = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const aInside = sign * (a[axis] - boundary) >= 0;
    const bInside = sign * (b[axis] - boundary) >= 0;
    if (aInside) clipped.push(a);
    if (aInside !== bInside) {
      const t = (boundary - a[axis]) / (b[axis] - a[axis]);
      clipped.push(a.map((value, j) => value + (b[j] - value) * t));
    }
  }
  return clipped;
}

const shoreDepths = [-6410, -5950, -5530, -5110, -4670, -4228, -238];

function waterTriangles(collections) {
  const names = new Set([
    'East Riv',
    'Harlem Riv',
    'Hudson Riv',
    'Kill Van Kull',
    'New York Bay',
    'Upper New York Bay',
    'Wallabout Bay',
  ]);
  const positions = [];
  for (const { features } of collections) {
    if (!Array.isArray(features)) throw new Error('Expected a GeoJSON FeatureCollection.');
    for (const { geometry, properties } of features) {
      if (!geometry || !names.has(properties.NAME)) continue;
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
      for (const polygon of polygons) {
        const rings = polygon.map((ring) =>
          ring.slice(0, -1).map((p) => new Vector2(...project(p))),
        );
        const [outer, ...holes] = rings;
        const faces = ShapeUtils.triangulateShape(outer, holes);
        const points = [outer, ...holes].flat();
        for (const face of faces) {
          const cell = face.map((i) => points[i].toArray());
          const clipped = [
            [0, -5600, 1],
            [0, 5600, -1],
            [1, 120, 1],
            [1, 6800, -1],
          ].reduce((outline, [axis, boundary, sign]) => crop(outline, axis, boundary, sign), cell);
          const world = clipped.map(([right, depth]) => {
            const scale = 0.0175 * depthScale(depth);
            return [rounded(-1.09 + right * scale), rounded(-0.28 - depth * scale)];
          });
          for (let band = 1; band < shoreDepths.length; band++) {
            const patch = crop(
              crop(world, 1, shoreDepths[band - 1], 1),
              1,
              shoreDepths[band],
              -1,
            ).map((p) => p.map(Math.round));
            for (let i = 1; i < patch.length - 1; i++) {
              const [a, b, c] = [patch[0], patch[i], patch[i + 1]];
              const up = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
              if (up > 0) positions.push(...a, ...b, ...c);
              if (up < 0) positions.push(...a, ...c, ...b);
            }
          }
        }
      }
    }
  }
  return positions;
}

function area(points) {
  return (
    points.reduce((sum, [x, y], i) => {
      const [nextX, nextY] = points[(i + 1) % points.length];
      return sum + x * nextY - y * nextX;
    }, 0) / 2
  );
}

function simplify(points, tolerance) {
  const result = points.slice();
  // Remove low-area vertices first. Preserve the significant bends of the footprint.
  while (result.length > 4) {
    let best = -1;
    let smallest = Infinity;
    for (let i = 0; i < result.length; i++) {
      const a = result[(i + result.length - 1) % result.length];
      const b = result[i];
      const c = result[(i + 1) % result.length];
      const dx = c[0] - a[0],
        dy = c[1] - a[1];
      const distance =
        Math.abs(dx * (a[1] - b[1]) - dy * (a[0] - b[0])) / Math.max(0.01, Math.hypot(dx, dy));
      if (distance < smallest) {
        smallest = distance;
        best = i;
      }
    }
    if (smallest > tolerance && result.length <= 16) break;
    result.splice(best, 1);
  }
  return result;
}

const rows = (
  await Promise.all(sources.map(async (path) => JSON.parse(await readFile(path, 'utf8'))))
).flat();
if (water) {
  const triangles = waterTriangles(rows);
  if (!triangles.length) throw new Error('No visible river or harbor geometry found.');
  await writeFile(destination, JSON.stringify({ depths: shoreDepths, triangles }));
  console.log(`Packed ${triangles.length / 6} New York Harbor water triangles.`);
} else if (streets) {
  const routes = rows.flatMap((row) => {
    const direction = { FT: 1, TF: -1, TW: 0 }[row.trafdir];
    if (direction === undefined) return [];
    const lines =
      row.the_geom.type === 'LineString' ? [row.the_geom.coordinates] : row.the_geom.coordinates;
    return lines.flatMap((line) => {
      const world = line.map((p) => {
        const [right, depth] = project(p);
        return [-1.09 + right * 0.0175, -0.28 - depth * 0.0175];
      });
      return world.slice(1).flatMap(([x, z], i) => {
        const [u, v] = world[i];
        const depth = -(v + z) / 2;
        if (Math.max(v, z) > -2.75 || depth > 25 || Math.abs((x + u) / 2 + 1.09) > depth * 0.99)
          return [];
        if (Math.hypot(x - u, z - v) < 0.23) return [];
        return [[rounded(u), rounded(v), rounded(x), rounded(z), direction]];
      });
    });
  });
  if (!routes.length) throw new Error('No drivable Midtown street segments found.');
  await writeFile(destination, JSON.stringify(routes));
  console.log(`Packed ${routes.length} Midtown street segments.`);
} else {
  const candidates = rows.flatMap((row) => {
    const height = Number(row.height_roof) * 0.3048;
    const elevation = Number(row.ground_elevation ?? 0) * 0.3048;
    const tag = landmark.get(String(row.bin)) ?? 0;
    const year = Number(row.construction_year) || 0;
    if (!Number.isFinite(height) || height <= 0 || (year > skylineYear && !tag)) return [];
    const polygons =
      row.the_geom.type === 'Polygon' ? [row.the_geom.coordinates] : row.the_geom.coordinates;
    const points = polygons
      .map(([ring]) => ring.slice(0, -1).map(project))
      .sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))[0];
    if (!points || points.length < 3) return [];
    const squareMeters = Math.abs(area(points));
    const center = points.reduce(
      ([x, y], [px, py]) => [x + px / points.length, y + py / points.length],
      [0, 0],
    );
    const [right, distance] = center;
    const direct = Math.abs(right) <= distance * 0.98 + 60 && (distance >= 165 || tag);
    const side =
      !direct &&
      right < -190 &&
      distance >= 50 &&
      right > -(distance * 3.2 + 400) &&
      points.every(([x]) => x < -150);
    if ((!direct && !side) || squareMeters < 45) return [];
    const band = distance < 570 ? 0 : distance < 1300 ? 1 : distance < 2450 ? 2 : 3;
    const rank = (Math.sqrt(squareMeters) * height) / distance ** 1.28;
    return [
      {
        points,
        height,
        elevation,
        tag,
        band,
        side,
        distance,
        squareMeters,
        rank,
        year,
      },
    ];
  });

  // Per-distance-band budgets. Raised from 105/265/260/205 so the shorter Midtown blocks
  // between the towers come through and the view reaches the density of skyline photos.
  const budgets = [250, 640, 620, 410];
  const sideBudgets = [96, 110, 84, 30];
  const landmarks = new Set();
  const buildings = [budgets, sideBudgets].flatMap((limits, side) =>
    limits.flatMap((count, band) =>
      candidates
        .filter((building) => building.band === band && Number(building.side) === side)
        .sort((a, b) => Boolean(b.tag) - Boolean(a.tag) || b.rank - a.rank)
        .slice(0, count)
        .flatMap(({ points, height, elevation, tag, distance, year }) => {
          if (tag && landmarks.has(tag)) return [];
          if (tag) landmarks.add(tag);
          const relative = depthScale(distance);
          const ground = 1.75 + (elevation - 211) * 0.0184 * relative;
          const ring = simplify(points, Math.max(1.2, distance / 850)).flatMap(
            ([right, forward]) => [
              rounded(-1.09 + right * 0.0175 * relative),
              rounded(-0.28 - forward * 0.0175 * relative),
            ],
          );
          return [[rounded(ground), rounded(height * 0.0184 * relative), year, tag, ...ring]];
        }),
    ),
  );
  if (landmarks.size !== landmark.size)
    throw new Error('The source data did not include all three landmark footprints.');
  await writeFile(destination, JSON.stringify(buildings));
  console.log(`Packed ${buildings.length} NYC building footprints.`);
}
