// Station polygon vertices on a directed road trace in local metric coordinates.
export function measureWorkGeometry(polygon, road) {
  if (polygon.length < 3 || road.length < 2) return null;
  const origin = road[0];
  const north = Math.PI * 6371008.8 / 180;
  const east = north * Math.cos(origin.lat * Math.PI / 180);
  const xy = p => [(p.lng - origin.lng) * east, (p.lat - origin.lat) * north];
  const vertices = polygon.map(xy);
  const area = vertices.reduce((sum, [x, y], i) => {
    const next = vertices[(i + 1) % vertices.length];
    return sum + x * next[1] - y * next[0];
  }, 0);
  if (Math.abs(area) < 0.01) return null;
  const segments = [];
  let station = 0;
  for (let i = 1; i < road.length; i++) {
    const [x, y] = xy(road[i - 1]);
    const [endX, endY] = xy(road[i]);
    const dx = endX - x, dy = endY - y;
    const length = Math.hypot(dx, dy);
    if (!length) return null;
    segments.push({ x, y, dx, dy, station, length });
    station += length;
  }
  const stations = vertices.map(([x, y]) => {
    let nearest = Infinity, result = 0;
    for (const s of segments) {
      const t = Math.max(0, Math.min(1, ((x-s.x)*s.dx + (y-s.y)*s.dy) / s.length**2));
      const distance = Math.hypot(x-s.x-t*s.dx, y-s.y-t*s.dy);
      if (distance < nearest) {
        nearest = distance;
        result = s.station + t*s.length;
      }
    }
    return result;
  });
  const start = Math.min(...stations), end = Math.max(...stations);
  if (start <= 0.001 || end >= station - 0.001 || end-start < 0.1) return null;
  const at = distance => {
    const s = segments.find(segment => distance <= segment.station + segment.length) || segments.at(-1);
    const t = (distance - s.station) / s.length;
    return {lat: origin.lat + (s.y+t*s.dy)/north, lng: origin.lng + (s.x+t*s.dx)/east};
  };
  const path = [at(start), ...road.filter((_,i) => segments[i]?.station > start && segments[i]?.station < end), at(end)];
  const mid = (start+end)/2;
  const local = segments.find(s => s.station+s.length >= mid);
  return { lengthM: end-start, center: at(mid), bearing: (Math.atan2(local.dx, local.dy)*180/Math.PI+360)%360, path };
}
