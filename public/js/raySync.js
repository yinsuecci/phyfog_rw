/** 网络同步用：精简光束数据，避免仿真扇形追踪撑爆 payload */

function downsamplePath(path, maxPts = 80) {
  if (!path?.length) return [];
  if (path.length <= maxPts) {
    return path.map((p) => ({ x: p.x, y: p.y, crit: !!p.crit }));
  }
  const step = Math.ceil(path.length / maxPts);
  const out = [];
  for (let i = 0; i < path.length; i += step) {
    out.push({ x: path[i].x, y: path[i].y, crit: !!path[i].crit });
  }
  const last = path[path.length - 1];
  const tail = out[out.length - 1];
  if (!tail || tail.x !== last.x || tail.y !== last.y) {
    out.push({ x: last.x, y: last.y, crit: !!last.crit });
  }
  return out;
}

function downsamplePolygon(poly, maxPts = 48) {
  if (!poly?.length) return null;
  if (poly.length <= maxPts) return poly.map((p) => ({ x: p.x, y: p.y }));
  const step = Math.ceil(poly.length / maxPts);
  const out = [];
  for (let i = 0; i < poly.length; i += step) {
    out.push({ x: poly[i].x, y: poly[i].y });
  }
  return out;
}

export function packRayForSync(ray) {
  if (!ray) return ray;
  const base = {
    id: ray.id,
    bandId: ray.bandId,
    energy: ray.energy,
    expireAt: ray.expireAt,
    impacts: ray.impacts ?? (ray.hits || [])
      .filter(hit => hit.key && (hit.damage > 0 || hit.blocked))
      .map(({ key, damage, crit, blocked }) => {
        const [x, y] = key.split(',').map(Number);
        return { x, y, damage, crit, blocked };
      }),
  };
  if (ray.simulation) {
    return {
      ...base,
      simulation: true,
      beamPolygon: downsamplePolygon(ray.beamPolygon),
      avgAttenuation: ray.avgAttenuation ?? 1,
      beamSpreadDeg: ray.beamSpreadDeg,
    };
  }
  return {
    ...base,
    path: downsamplePath(ray.path),
  };
}
