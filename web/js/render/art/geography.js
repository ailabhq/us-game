// Where a hex cell lies on the globe: the inverse of the pipeline's Albers equal-area conic (pipeline/core/geo.py Albers
// and MapProjection.inverse). Two implementations of one formula can drift, so tests/test_js_parity.py runs both on every
// cell of the shipped grid and fails on any difference; change the formula or its constants in both places.
export const RAD = Math.PI / 180;
export const ALBERS = (() => {
  const RE = 6371.0088, p1 = 29.5 * RAD, p2 = 45.5 * RAD, p0 = 37.5 * RAD;
  const n = (Math.sin(p1) + Math.sin(p2)) / 2;
  const c = Math.cos(p1) ** 2 + 2 * n * Math.sin(p1);
  return { RE, n, c, rho0: (RE * Math.sqrt(c - 2 * n * Math.sin(p0))) / n, lon0: -96 };
})();
// The shipped grid's projection (data/interim/_world.json, MapProjection.to_dict plus the grid it was built with), used
// when world.json does not carry `projection`. That file is not committed, so these numbers are data the pipeline cannot
// regenerate here.
export const SHIPPED_PROJ = { min_x: -2350.109311515341, max_y: 1559.2228881834299, margin: 200, grid: [25, 117, 90] };

/** [lon, lat] in degrees of map km (x, y), origin top-left and y down, for projection `p` {min_x, max_y, margin}. */
export function lonLatOf(p, x, y) {
  const { RE, n, c, rho0, lon0 } = ALBERS;
  const X = x + p.min_x - p.margin, Y = p.max_y + p.margin - y;
  const dy = rho0 - Y, rho = Math.hypot(X, dy);
  const s = (c - ((rho * n) / RE) ** 2) / (2 * n);
  return [lon0 + Math.atan2(X, dy) / n / RAD, Math.asin(Math.max(-1, Math.min(1, s))) / RAD];
}

const geoTables = new WeakMap();

function geoTable(w) {
  let t = geoTables.get(w);
  if (t === undefined) {
    const raw = w.raw, g = w.grid, sp = SHIPPED_PROJ;
    const p = raw.projection
      || (raw.margin === sp.margin && g.R === sp.grid[0] && g.cols === sp.grid[1] && g.rows === sp.grid[2] ? sp : null);
    t = p ? { p, lon: new Float32Array(g.size).fill(NaN), lat: new Float32Array(g.size) } : null;
    geoTables.set(w, t);
  }
  return t;
}

/** The geo table with cell i's lon/lat filled in, or null when the world has no known projection. */
export function geo(w, i) {
  const t = geoTable(w);
  if (t && Number.isNaN(t.lon[i])) [t.lon[i], t.lat[i]] = lonLatOf(t.p, w.grid.cx(i), w.grid.cy(i));
  return t;
}
