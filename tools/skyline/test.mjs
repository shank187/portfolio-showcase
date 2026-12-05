// Runs the skyline generator on three synthetic footprints at the landmarks' positions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'skyline-'));
const square = (bin, [lng, lat]) => ({
  bin,
  height_roof: '1000',
  ground_elevation: '30',
  construction_year: '1931',
  the_geom: {
    type: 'Polygon',
    coordinates: [
      [
        [lng, lat],
        [lng + 0.0004, lat],
        [lng + 0.0004, lat + 0.0003],
        [lng, lat + 0.0003],
        [lng, lat],
      ],
    ],
  },
});

try {
  const input = join(dir, 'in.json');
  const output = join(dir, 'out.json');
  writeFileSync(
    input,
    JSON.stringify([
      square('1015862', [-73.98575, 40.74844]), // Empire State
      square('1087268', [-73.9845, 40.7556]), // One Bryant Park
      square('1088469', [-74.0134, 40.7127]), // One World Trade Center
    ]),
  );
  const script = fileURLToPath(new URL('build-manhattan.mjs', import.meta.url));
  execFileSync(process.execPath, [script, output, input]);
  const buildings = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(buildings.length, 3);
  assert.deepEqual(buildings.map((b) => b[3]).sort(), [1, 2, 3]); // landmark tags
  console.log('skyline test: all checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
