// Builds data/map.json: the Western Front, Paris to the Ruhr (Channel coast to the Vosges).
// Everything is placed by real longitude/latitude, then snapped to hexes: the sea, the five countries
// (France, Germany, Belgium, the Netherlands, Luxembourg), terrain (forest, hills, mountains, marsh),
// rivers and cities. Run: node tools/genmap.mjs [--ascii]
import { writeFileSync } from 'node:fs';
import { distance } from '../js/hex.js';

const COLS = 25;
const ROWS = 26;
const HEX_KM = 20; // distance between neighbouring hex centres
const KM_PER_LAT = 111;
const KM_PER_LON = 70.9; // at about 50.4 N
const ROW_KM = (HEX_KM * Math.sqrt(3)) / 2;
// Hex (0,0) is the map's north-west corner: the old frame (52.4 N, 1.0 E) with its top three rows cut off.
// Three rows is an odd number, so the row parity flips and the origin also moves half a hex east.
const CUT_ROWS = 3;
const LON0 = 1.0 + (HEX_KM * 0.5 * (CUT_ROWS & 1)) / KM_PER_LON;
const LAT0 = 52.4 - (ROW_KM * CUT_ROWS) / KM_PER_LAT;

const lonLat = (col, row) => ({
  lon: LON0 + (HEX_KM * (col + 0.5 * (row & 1))) / KM_PER_LON,
  lat: LAT0 - (ROW_KM * row) / KM_PER_LAT,
});
// Hex units: u counts hex widths east, v counts rows south. The renderer turns these into pixels.
const toUV = ([lon, lat]) => [((lon - LON0) * KM_PER_LON) / HEX_KM, ((LAT0 - lat) * KM_PER_LAT) / ROW_KM];
const round = ([u, v]) => [Math.round(u * 100) / 100, Math.round(v * 100) / 100];

// Pointy-top, odd-r offset: the hex containing a point given in hex units.
function hexAt([u, v]) {
  const x = u * Math.sqrt(3);
  const y = v * 1.5;
  const q = (Math.sqrt(3) / 3) * x - y / 3;
  const r = (2 / 3) * y;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(-q - r);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs + q + r);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { col: rq + (rr - (rr & 1)) / 2, row: rr };
}

function inPolygon({ lon, lat }, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const inCircle = ({ lon, lat }, [cx, cy, km]) =>
  Math.hypot((lon - cx) * KM_PER_LON, (lat - cy) * KM_PER_LAT) <= km;

// ---------------------------------------------------------------- sea
// The Channel and North Sea: everything north-west of the coast.
const SEA = [
  [0.5, 49.8], [0.9, 49.8], [1.08, 49.93], [1.37, 50.06], [1.5, 50.2], [1.58, 50.4], [1.6, 50.73], [1.58, 50.87],
  [1.85, 50.97], [2.37, 51.06], [2.75, 51.15], [2.92, 51.24], [3.2, 51.34], [3.37, 51.38], [3.5, 51.45],
  [3.45, 51.55], [3.7, 51.68], [3.95, 51.78], [4.1, 51.95], [4.3, 52.1], [4.55, 52.4], [4.7, 52.7],
  [4.7, 53.5], [0.5, 53.5],
];

// ---------------------------------------------------------------- countries (borders as of 1914)
// Each border is a chain shared by two countries; the polygons below are built from them.
const FB = [ // France-Belgium, from the coast to the tripoint with Luxembourg
  [2.545, 51.089], [2.62, 51.06], [2.6, 50.98], [2.65, 50.85], [2.9, 50.72], [3.1, 50.76], [3.27, 50.7], [3.28, 50.56],
  [3.6, 50.47], [3.68, 50.4], [3.85, 50.35], [4.05, 50.32], [4.22, 50.18], [4.3, 50.0], [4.5, 49.97], [4.72, 50.05],
  [4.88, 50.13], [4.85, 49.98], [5.05, 49.9], [5.14, 49.7], [5.4, 49.52], [5.5, 49.55], [5.82, 49.55],
];
const FL = [[5.82, 49.55], [5.94, 49.48]]; // France-Luxembourg
// France-Germany: Germany held Alsace and German Lorraine (Metz, Thionville) until 1918.
const FG = [
  [5.94, 49.48], [5.95, 49.2], [6.02, 48.98], [6.3, 48.85], [6.5, 48.75], [6.72, 48.65], [6.9, 48.55], [7.1, 48.45],
  [7.05, 48.3], [7.0, 47.5],
];
const LB = [ // Luxembourg-Belgium, south to north
  [5.82, 49.55], [5.73, 49.7], [5.74, 49.83], [5.81, 49.97], [5.97, 50.1], [6.03, 50.18],
];
const LG = [ // Luxembourg-Germany
  [5.94, 49.48], [6.15, 49.46], [6.37, 49.47], [6.5, 49.72], [6.42, 49.81], [6.3, 49.85], [6.14, 49.95],
  [6.13, 50.13], [6.03, 50.18],
];
const BG = [[6.03, 50.18], [5.97, 50.3], [5.95, 50.5], [6.0, 50.65], [6.02, 50.75]]; // Belgium-Germany
const BN = [ // Belgium-Netherlands, from the coast
  [3.37, 51.38], [3.6, 51.3], [3.8, 51.27], [4.1, 51.25], [4.25, 51.38], [4.4, 51.43], [4.6, 51.43], [4.8, 51.47],
  [5.0, 51.47], [5.1, 51.4], [5.25, 51.3], [5.5, 51.3], [5.55, 51.2], [5.7, 51.0], [5.75, 50.85], [5.7, 50.77],
  [5.85, 50.75], [6.02, 50.75],
];
const NG = [ // Netherlands-Germany, south to north
  [6.02, 50.75], [6.07, 50.9], [6.1, 51.05], [6.2, 51.2], [6.2, 51.4], [6.05, 51.6], [5.95, 51.75], [6.15, 51.83],
  [6.4, 51.85], [6.75, 51.95], [7.05, 52.2], [7.1, 52.4], [7.2, 53.0],
];
const rev = (chain) => [...chain].reverse();

const COUNTRIES = {
  F: { name: 'France', polygon: [[0, 45], [0, 51.3], ...FB, ...FL, ...FG, [7.0, 45]], label: [1.9, 49.3] },
  E: { name: 'Belgium', polygon: [[2.545, 51.089], [2.4, 51.3], [3.2, 51.5], ...BN, ...rev(BG), ...rev(LB), ...rev(FB)], label: [4.3, 50.2] },
  L: { name: 'Luxembourg', polygon: [...LB, ...rev(LG), ...FL], label: [5.95, 49.9] },
  N: { name: 'Netherlands', polygon: [[3.37, 51.38], [3.0, 53.0], ...rev(NG), ...rev(BN)], label: [5.3, 52.05] },
  G: { name: 'Germany', polygon: [...NG, [9.5, 53.0], [9.5, 46.5], [7.0, 46.5], ...rev(FG), ...LG, ...BG], label: [7.6, 49.3] },
};
const OWNERS = { F: 'B', G: 'A' }; // Germany is Player A (moves first), France Player B; the rest is neutral ground

// ---------------------------------------------------------------- terrain areas (first match wins, top down)
const MOUNTAINS = [
  [[6.95, 48.4], [7.2, 48.4], [7.35, 48.6], [7.3, 48.8], [7.1, 48.7], [7.0, 48.55]], // Vosges crest
  [[6.9, 48.4], [7.05, 48.4], [7.2, 47.9], [7.05, 47.7], [6.9, 47.8], [6.95, 48.1]], // High Vosges (Hohneck, Grand Ballon)
];
const HILLS = [
  [[6.5, 48.3], [6.8, 48.7], [7.0, 48.9], [7.5, 49.0], [7.45, 48.6], [7.4, 48.3]], // Vosges foothills
  [[6.5, 48.3], [6.85, 48.4], [6.9, 47.8], [6.6, 47.7], [6.4, 48.0]], // western Vosges slope
  [[4.9, 48.0], [5.5, 48.2], [5.4, 47.8], [5.0, 47.7]], // Plateau de Langres
  [[6.1, 50.6], [6.9, 50.65], [7.3, 50.35], [7.2, 49.9], [6.6, 49.8], [6.2, 49.95], [6.1, 50.3]], // Eifel and Hohes Venn
  [[7.1, 49.75], [8.1, 49.75], [8.1, 50.1], [7.4, 50.05]], // Hunsruck
  [[3.2, 49.36], [3.2, 49.43], [3.9, 49.52], [3.9, 49.43]], // Chemin des Dames
  [[3.8, 49.1], [4.1, 49.22], [4.25, 49.0], [3.9, 48.95]], // Montagne de Reims
  [[5.25, 48.8], [5.55, 48.8], [5.7, 49.3], [5.4, 49.35]], // Meuse heights (Verdun, Les Eparges, St Mihiel)
  [[7.2, 50.8], [8.1, 50.8], [8.1, 51.35], [7.5, 51.25]], // Bergisches Land and Sauerland
];
const HILL_SPOTS = [
  [2.77, 50.4, 12], // Vimy ridge and Notre-Dame-de-Lorette
  [2.95, 50.82, 16], // Messines-Passchendaele ridge and the Ypres salient
  [2.55, 50.8, 9], // Monts de Flandre
  [2.82, 50.1, 10], // Albert and the Somme uplands
  [6.2, 48.78, 12], // Grand Couronne de Nancy
];
const FORESTS = [
  [[4.6, 49.9], [4.9, 50.25], [5.3, 50.35], [5.6, 50.5], [6.1, 50.55], [6.2, 50.2], [6.1, 49.9], [5.8, 49.62],
    [5.2, 49.55], [4.7, 49.65]], // Ardennes
  [[7.3, 49.15], [8.1, 49.15], [8.1, 49.5], [7.5, 49.4]], // Palatinate forest and the northern Vosges
  [[4.75, 48.95], [5.0, 48.95], [5.3, 49.4], [5.15, 49.5], [4.8, 49.3]], // Argonne
  [[4.8, 51.1], [5.5, 51.1], [5.6, 51.35], [5.0, 51.4]], // Kempen heath and pine woods
];
const FOREST_SPOTS = [
  [3.1, 49.3, 18], // Forests of Compiegne, Retz and Saint-Gobain
  [3.55, 50.2, 11], // Forest of Mormal
  [4.05, 49.95, 16], // Thierache
  [5.9, 48.7, 10], // Forest of Haye
  [4.4, 50.77, 8], // Foret de Soignes
  [1.85, 48.65, 12], // Rambouillet
  [2.65, 48.42, 12], // Fontainebleau
];
const MARSHES = [
  [[2.3, 50.85], [3.0, 50.95], [3.6, 51.2], [3.6, 51.4], [2.3, 51.2]], // Flemish polders and the Yser plain
  [[3.4, 51.4], [4.4, 51.5], [5.4, 51.8], [5.4, 52.0], [4.0, 52.0], [3.4, 51.7]], // Zeeland and the Rhine-Maas delta
  [[5.7, 51.25], [6.1, 51.25], [6.1, 51.5], [5.7, 51.5]], // De Peel
  [[5.5, 49.05], [5.9, 49.05], [5.9, 49.4], [5.6, 49.4]], // Woevre
];

// ---------------------------------------------------------------- rivers (a hex they run through gets the modifier)
const RIVERS = [
  { name: 'Rhine', big: true, line: [[7.59, 47.56], [7.6, 48.0], [7.75, 48.4], [7.8, 48.6], [8.1, 48.8]] },
  { name: 'Rhine', big: true, line: [[7.6, 50.36], [7.1, 50.73], [6.96, 50.94], [6.77, 51.23], [6.75, 51.45], [6.62, 51.65], [6.2, 51.83], [5.85, 51.85], [5.43, 51.88], [4.98, 51.83], [4.48, 51.92], [4.1, 51.98]] },
  { name: 'Meuse', line: [[5.5, 47.95], [5.68, 48.4], [5.55, 48.75], [5.54, 48.89], [5.38, 49.16], [5.19, 49.49], [4.94, 49.7], [4.72, 49.77], [4.83, 50.14], [4.91, 50.26], [4.87, 50.45]] },
  { name: 'Meuse', big: true, line: [[4.87, 50.45], [5.23, 50.52], [5.57, 50.63], [5.69, 50.85], [5.99, 51.19], [6.17, 51.37], [6.1, 51.55], [5.97, 51.72], [5.74, 51.76], [5.3, 51.72], [5.13, 51.73], [4.98, 51.83]] },
  { name: 'Moselle', line: [[6.9, 47.9], [6.6, 48.0], [6.45, 48.18], [6.3, 48.4], [6.1, 48.45], [5.95, 48.6], [5.89, 48.67], [5.95, 48.8], [6.05, 48.9], [6.15, 49.1], [6.17, 49.36], [6.37, 49.47], [6.64, 49.75], [7.07, 49.92], [7.35, 50.15], [7.6, 50.36]] },
  { name: 'Saar', line: [[7.1, 49.1], [6.95, 49.23], [6.75, 49.4], [6.55, 49.55], [6.55, 49.7]] },
  { name: 'Seine', line: [[4.08, 48.3], [3.5, 48.4], [2.95, 48.4], [2.66, 48.54], [2.48, 48.6], [2.35, 48.8], [2.15, 48.95], [2.05, 48.93], [1.7, 49.0], [1.48, 49.09], [1.4, 49.24], [1.0, 49.4]] },
  { name: 'Marne', line: [[5.2, 48.0], [5.14, 48.11], [4.95, 48.64], [4.58, 48.72], [4.36, 48.95], [3.95, 49.04], [3.4, 49.04], [2.88, 48.96], [2.6, 48.87], [2.42, 48.82]] },
  { name: 'Aisne', line: [[5.0, 49.15], [4.7, 49.4], [4.37, 49.5], [3.9, 49.43], [3.6, 49.4], [3.32, 49.38], [3.0, 49.4], [2.83, 49.42]] },
  { name: 'Oise', line: [[4.1, 49.95], [3.63, 49.9], [3.4, 49.75], [3.3, 49.65], [3.0, 49.58], [2.83, 49.42], [2.5, 49.25], [2.2, 49.07], [2.1, 49.0]] },
  { name: 'Somme', line: [[3.3, 49.85], [2.93, 49.93], [2.6, 49.92], [2.3, 49.9], [1.85, 50.1], [1.6, 50.2]] },
  { name: 'Scheldt', line: [[3.24, 50.17], [3.52, 50.36], [3.39, 50.6], [3.6, 50.85], [3.72, 51.05], [4.1, 51.03], [4.4, 51.22]] },
  { name: 'Scheldt', big: true, line: [[4.4, 51.22], [4.25, 51.37], [3.9, 51.4], [3.5, 51.4]] },
  { name: 'Lys', line: [[2.4, 50.64], [2.64, 50.64], [2.88, 50.69], [3.12, 50.8], [3.27, 50.83], [3.52, 50.98], [3.72, 51.05]] },
  { name: 'Yser', line: [[2.35, 50.83], [2.6, 50.95], [2.85, 51.03], [2.75, 51.13]] },
  { name: 'Sambre', line: [[3.65, 50.1], [3.97, 50.28], [4.2, 50.33], [4.44, 50.41], [4.87, 50.47]] },
  { name: 'Ruhr', line: [[8.0, 51.38], [7.6, 51.44], [7.35, 51.42], [7.0, 51.4], [6.88, 51.43], [6.73, 51.45]] },
  { name: 'Lippe', line: [[8.0, 51.7], [7.6, 51.65], [7.2, 51.62], [6.9, 51.65], [6.62, 51.65]] },
  { name: 'Sieg', line: [[8.0, 50.8], [7.6, 50.8], [7.2, 50.78], [7.1, 50.77]] },
  { name: 'Lahn', line: [[8.0, 50.4], [7.8, 50.35], [7.6, 50.36]] },
];

// ---------------------------------------------------------------- cities: [name, lon, lat, modifiers]
const PLACES = [
  ['Paris', 2.35, 48.85, ['bigcity']], ['Cologne', 6.96, 50.94, ['bigcity']], ['Essen', 7.01, 51.46, ['bigcity']],
  ['Brussels', 4.35, 50.85, ['bigcity']],
  ['Antwerp', 4.4, 51.22, ['fortress', 'city']], ['Liege', 5.57, 50.63, ['fortress']], ['Namur', 4.87, 50.47, ['fortress']],
  ['Maubeuge', 3.97, 50.28, ['fortress']], ['Verdun', 5.38, 49.16, ['fortress']], ['Metz', 6.17, 49.12, ['fortress']],
  ['Thionville', 6.17, 49.36, ['fortress']], ['Toul', 5.89, 48.67, ['fortress']], ['Strasbourg', 7.75, 48.58, ['fortress']],
  ['Lille', 3.06, 50.63, ['city']], ['Amiens', 2.3, 49.9, ['city']], ['Reims', 4.03, 49.26, ['city']],
  ['Arras', 2.78, 50.29, ['city']], ['Sedan', 4.94, 49.7, ['city']], ['Luxembourg', 6.13, 49.61, ['city']],
  ['Nancy', 6.18, 48.69, ['city']], ['Aachen', 6.08, 50.78, ['city']], ['Dunkirk', 2.37, 51.04, ['city']],
  ['Charleroi', 4.44, 50.41, ['city']], ['Ghent', 3.72, 51.05, ['city']], ['Mons', 3.92, 50.52, ['city']],
  ['Cambrai', 3.24, 50.17, ['city']], ['Ypres', 2.88, 50.85, []], ['Noyon', 2.99, 49.58, []],
  ['Epinal', 6.45, 48.18, ['fortress']], ['Troyes', 4.08, 48.3, ['city']], ['Colmar', 7.36, 48.08, ['city']],
  // More cities (+1 defence) ...
  ['Calais', 1.86, 50.95, ['city']], ['Valenciennes', 3.52, 50.36, ['city']], ['Douai', 3.08, 50.37, ['city']],
  ['Bethune', 2.64, 50.53, ['city']], ['Tournai', 3.39, 50.61, ['city']], ['Courtrai', 3.27, 50.83, ['city']],
  ['Bruges', 3.22, 51.21, ['city']], ['Leuven', 4.7, 50.88, ['city']], ['Mechelen', 4.48, 51.03, ['city']],
  ['Maastricht', 5.69, 50.85, ['city']], ['Hasselt', 5.34, 50.93, ['city']], ['Dinant', 4.91, 50.26, ['city']],
  ['Charleville', 4.72, 49.77, ['city']], ['Laon', 3.62, 49.56, ['city']], ['Soissons', 3.33, 49.38, ['city']],
  ['St-Quentin', 3.29, 49.85, ['city']], ['Compiegne', 2.83, 49.42, ['city']], ['Chalons', 4.37, 48.96, ['city']],
  ['Epernay', 3.95, 49.04, ['city']], ['Bar-le-Duc', 5.16, 48.77, ['city']], ['Luneville', 6.5, 48.59, ['city']],
  ['Chaumont', 5.14, 48.11, ['city']], ['Meaux', 2.88, 48.96, ['city']], ['Beauvais', 2.08, 49.43, ['city']],
  ['Sens', 3.28, 48.2, ['city']], ['Dusseldorf', 6.78, 51.23, ['city']], ['Duisburg', 6.76, 51.43, ['city']],
  ['Bonn', 7.1, 50.73, ['city']], ['Koblenz', 7.6, 50.36, ['city']], ['Trier', 6.64, 49.75, ['city']],
  ['Saarbrucken', 7.0, 49.23, ['city']], ['Dortmund', 7.47, 51.51, ['city']], ['Wuppertal', 7.2, 51.26, ['city']],
  ['Kaiserslautern', 7.77, 49.44, ['city']], ['Duren', 6.48, 50.8, ['city']], ['Krefeld', 6.56, 51.33, ['city']],
  ['Saverne', 7.36, 48.74, ['city']], ['Selestat', 7.45, 48.26, ['city']], ['Haguenau', 7.79, 48.82, ['city']],
  // ... and small towns (no defence bonus, but holding or losing them counts).
  ['Hazebrouck', 2.54, 50.72, []], ['Armentieres', 2.88, 50.69, []], ['St-Omer', 2.25, 50.75, []],
  ['Ostend', 2.92, 51.23, []], ['Peronne', 2.93, 49.93, []], ['Albert', 2.65, 50.0, []], ['Bapaume', 2.85, 50.1, []],
  ['Montdidier', 2.57, 49.65, []], ['Chauny', 3.22, 49.62, []], ['Vouziers', 4.7, 49.4, []],
  ['Ste-Menehould', 4.9, 49.09, []], ['St-Mihiel', 5.54, 48.88, []], ['Pont-a-Mousson', 6.05, 48.9, []],
  ['Longwy', 5.76, 49.52, []], ['Bastogne', 5.72, 50.0, []], ['Verviers', 5.86, 50.59, []],
  ['Chateau-Thierry', 3.4, 49.04, []], ['Provins', 3.3, 48.56, []], ['Vitry', 4.58, 48.72, []],
  ['St-Avold', 6.7, 49.1, []], ['Neufchateau', 5.7, 48.35, []], ['St-Die', 6.95, 48.29, []],
  ['Bitburg', 6.5, 49.97, []], ['Euskirchen', 6.79, 50.66, []], ['Mayen', 7.22, 50.33, []],
  ['Roermond', 5.99, 51.19, []], ['Heerlen', 5.98, 50.89, []], ['Wesel', 6.62, 51.66, []],
  ['Sarreguemines', 7.07, 49.11, []], ['Zweibrucken', 7.37, 49.25, []], ['Tienen', 4.94, 50.81, []],
  ['Mirecourt', 6.13, 48.3, []], ['Arlon', 5.81, 49.68, []],
];
const CAPITALS = { A: 'Cologne', B: 'Paris' };

// ================================================================ build
const key = (col, row) => `${col},${row}`;
const allHexes = [];
for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++) allHexes.push({ col, row });

const nearestHex = (lon, lat) =>
  allHexes
    .map((h) => {
      const p = lonLat(h.col, h.row);
      return { ...h, d: Math.hypot((p.lon - lon) * KM_PER_LON, (p.lat - lat) * KM_PER_LAT) };
    })
    .sort((a, b) => a.d - b.d)[0];

const sea = new Set();
const country = {}; // hex key -> country code
for (const { col, row } of allHexes) {
  const p = lonLat(col, row);
  if (inPolygon(p, SEA)) {
    sea.add(key(col, row));
    continue;
  }
  const code = Object.keys(COUNTRIES).find((c) => inPolygon(p, COUNTRIES[c].polygon));
  if (!code) throw new Error(`hex ${key(col, row)} (${p.lon.toFixed(2)}, ${p.lat.toFixed(2)}) is in no country`);
  country[key(col, row)] = code;
}

// Terrain modifiers per hex, kept in this order: ground, river, city.
const ground = {};
for (const { col, row } of allHexes) {
  const k = key(col, row);
  if (sea.has(k)) continue;
  const p = lonLat(col, row);
  if (MOUNTAINS.some((poly) => inPolygon(p, poly))) ground[k] = 'mountain';
  else if (HILLS.some((poly) => inPolygon(p, poly)) || HILL_SPOTS.some((c) => inCircle(p, c))) ground[k] = 'hills';
  else if (FORESTS.some((poly) => inPolygon(p, poly)) || FOREST_SPOTS.some((c) => inCircle(p, c))) ground[k] = 'forest';
  else if (MARSHES.some((poly) => inPolygon(p, poly))) ground[k] = 'marsh';
}

// Rivers run through hex centres: every waypoint is snapped to a hex and consecutive hexes are joined by a
// hex line, so each river is an unbroken chain of adjacent hexes. A chain is cut where it meets the sea
// or the map edge.
const cubeOf = ({ col, row }) => {
  const x = col - (row - (row & 1)) / 2;
  return { x, y: -x - row, z: row };
};
function cubeRound({ x, y, z }) {
  let rx = Math.round(x);
  let ry = Math.round(y);
  let rz = Math.round(z);
  const dx = Math.abs(rx - x);
  const dy = Math.abs(ry - y);
  const dz = Math.abs(rz - z);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy > dz) ry = -rx - rz;
  else rz = -rx - ry;
  return { col: rx + (rz - (rz & 1)) / 2, row: rz };
}
function hexLine(a, b) {
  const p = cubeOf(a);
  const q = cubeOf(b);
  const n = distance(a, b);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = n === 0 ? 0 : i / n;
    // The tiny nudge keeps ties from landing exactly on an edge.
    out.push(cubeRound({
      x: p.x + (q.x - p.x) * t + 1e-6,
      y: p.y + (q.y - p.y) * t + 2e-6,
      z: p.z + (q.z - p.z) * t - 3e-6,
    }));
  }
  return out;
}
const onMap = (h) => h.col >= 0 && h.row >= 0 && h.col < COLS && h.row < ROWS && !sea.has(key(h.col, h.row));

const riverOf = {};
const riverRuns = [];
for (const { name, big, line } of RIVERS) {
  const waypoints = line.map((p) => hexAt(toUV(p)));
  const path = [];
  for (let i = 1; i < waypoints.length; i++) {
    for (const h of hexLine(waypoints[i - 1], waypoints[i])) {
      const last = path.at(-1);
      if (!last || last.col !== h.col || last.row !== h.row) path.push(h);
    }
  }
  let run = [];
  const flush = () => {
    if (run.length > 1) riverRuns.push({ name, big: Boolean(big), hexes: run.map((h) => [h.col, h.row]) });
    run = [];
  };
  for (const h of path) {
    if (!onMap(h)) {
      flush();
      continue;
    }
    run.push(h);
    const k = key(h.col, h.row);
    riverOf[k] = big || riverOf[k] === 'bigriver' ? 'bigriver' : 'river';
  }
  flush();
}

const cityOf = {};
const places = [];
for (const [name, lon, lat, mods] of PLACES) {
  const h = nearestHex(lon, lat);
  if (h.d > HEX_KM) continue; // off the map
  const k = key(h.col, h.row);
  if (sea.has(k)) continue;
  if (places.some((p) => p.col === h.col && p.row === h.row)) {
    console.error(`skipped ${name}: its hex already holds ${places.find((p) => p.col === h.col && p.row === h.row).name}`);
    continue;
  }
  cityOf[k] = [...new Set([...(cityOf[k] ?? []), ...mods])];
  if (cityOf[k].includes('bigcity')) cityOf[k] = cityOf[k].filter((m) => m !== 'city');
  const size = mods.some((m) => m === 'bigcity' || m === 'fortress') ? 'big' : mods.includes('city') ? 'city' : 'town';
  places.push({ name, col: h.col, row: h.row, size });
}

const terrain = {};
for (const { col, row } of allHexes) {
  const k = key(col, row);
  if (sea.has(k)) terrain[k] = 'sea';
  else {
    const mods = [ground[k], riverOf[k], ...(cityOf[k] ?? [])].filter(Boolean);
    if (mods.length) terrain[k] = mods.join('+');
  }
}

const countries = [];
for (let row = 0; row < ROWS; row++) {
  countries.push(allHexes.filter((h) => h.row === row).map((h) => country[key(h.col, h.row)] ?? '~').join(''));
}

const capitals = Object.fromEntries(
  Object.entries(CAPITALS).map(([owner, name]) => {
    const p = places.find((q) => q.name === name);
    return [owner, { col: p.col, row: p.row }];
  }),
);

// ---------------------------------------------------------------- armies, August 1914
// One men chip stands for MEN_PER_CHIP soldiers (about one army corps: a French corps was ~40,000 men, a
// German one ~44,000, a division ~16-17,000). Each army is placed by its 1914 deployment area (lon, lat)
// and split into stacks of at most 5 chips on the nearest free hexes of its own country. Educated
// guesses at the strengths of the armies on the Franco-German front, in chips:
//   France  1st Dubail 8, 2nd Castelnau 7, 3rd Ruffey 5, 4th Langle de Cary 6, 5th Lanrezac 8  (~1.0 million)
//   Germany 1st Kluck 10, 2nd Buelow 8, 3rd Hausen 6, 4th Albrecht 6, 5th Crown Prince 7, 6th Rupprecht 7,
//           7th Heeringen 4  (~1.4 million)
// The BEF, the Belgians and the Army of Alsace at Belfort are off the board or neutral, so left out.
const MEN_PER_CHIP = 30000;
const MAX_STACK = 5;
const ARMIES = [
  { owner: 'B', army: 'French 1st Army', chips: 8, at: [6.45, 48.25] }, // Epinal, the Vosges
  { owner: 'B', army: 'French 2nd Army', chips: 7, at: [6.2, 48.8] }, // Nancy
  { owner: 'B', army: 'French 3rd Army', chips: 5, at: [5.45, 49.2] }, // Verdun
  { owner: 'B', army: 'French 4th Army', chips: 6, at: [4.95, 49.55] }, // Sedan, Stenay
  { owner: 'B', army: 'French 5th Army', chips: 8, at: [4.3, 49.85] }, // Hirson, Mezieres
  { owner: 'A', army: 'German 1st Army', chips: 10, at: [6.3, 50.9] }, // Aachen
  { owner: 'A', army: 'German 2nd Army', chips: 8, at: [6.75, 50.5] }, // Monschau, northern Eifel
  { owner: 'A', army: 'German 3rd Army', chips: 6, at: [6.75, 50.1] }, // Eifel
  { owner: 'A', army: 'German 4th Army', chips: 6, at: [6.8, 49.7] }, // Trier
  { owner: 'A', army: 'German 5th Army', chips: 7, at: [6.5, 49.3] }, // Thionville, Metz
  { owner: 'A', army: 'German 6th Army', chips: 7, at: [7.0, 48.85] }, // Lorraine, Saarburg
  { owner: 'A', army: 'German 7th Army', chips: 4, at: [7.7, 48.5] }, // Strasbourg, Alsace
];
const HOME = { A: 'G', B: 'F' };
const stacks = [];
const taken = new Set();
for (const { owner, army, chips, at } of ARMIES) {
  const count = Math.ceil(chips / MAX_STACK);
  const free = allHexes
    .filter((h) => country[key(h.col, h.row)] === HOME[owner] && !taken.has(key(h.col, h.row)))
    .map((h) => {
      const p = lonLat(h.col, h.row);
      return { ...h, d: Math.hypot((p.lon - at[0]) * KM_PER_LON, (p.lat - at[1]) * KM_PER_LAT) };
    })
    .sort((p, q) => p.d - q.d);
  for (let i = 0; i < count; i++) {
    const men = Math.floor(chips / count) + (i < chips % count ? 1 : 0);
    stacks.push({ owner, col: free[i].col, row: free[i].row, men, army });
    taken.add(key(free[i].col, free[i].row));
  }
}
for (const a of stacks.filter((s) => s.owner === 'A')) {
  for (const b of stacks.filter((s) => s.owner === 'B')) {
    if (distance(a, b) < 2) throw new Error(`${a.army} at ${a.col},${a.row} touches ${b.army} at ${b.col},${b.row}`);
  }
}

// Trench chips where the armies stand; the capitals are dug in deeper.
const defense = {};
for (const s of stacks) defense[key(s.col, s.row)] = 1;
for (const hex of Object.values(capitals)) defense[key(hex.col, hex.row)] = 2;

// ---------------------------------------------------------------- output
const sortKeys = (obj) =>
  Object.entries(obj).sort(([a], [b]) => {
    const [ac, ar] = a.split(',').map(Number);
    const [bc, br] = b.split(',').map(Number);
    return ar - br || ac - bc;
  });
const entries = (obj, per) => {
  const sorted = sortKeys(obj);
  const lines = [];
  for (let i = 0; i < sorted.length; i += per) {
    lines.push('    ' + sorted.slice(i, i + per).map(([k, v]) => `"${k}": ${JSON.stringify(v)}`).join(', '));
  }
  return `{\n${lines.join(',\n')}\n  }`;
};
const list = (items) => `[\n${items.map((item) => '    ' + JSON.stringify(item)).join(',\n')}\n  ]`;
const countryLabels = Object.entries(COUNTRIES).map(([code, c]) => ({ code, name: c.name, at: round(toUV(c.label)) }));
const countryNames = Object.fromEntries(Object.entries(COUNTRIES).map(([code, c]) => [code, c.name]));

writeFileSync(
  new URL('../data/map.json', import.meta.url),
  `{
  "name": "Western Front, Paris to the Ruhr",
  "hexKm": ${HEX_KM},
  "menPerChip": ${MEN_PER_CHIP},
  "cols": ${COLS},
  "rows": ${ROWS},
  "countries": ${list(countries)},
  "owners": ${JSON.stringify(OWNERS)},
  "countryNames": ${JSON.stringify(countryNames)},
  "terrain": ${entries(terrain, 5)},
  "defense": ${entries(defense, 8)},
  "capitals": ${JSON.stringify(capitals)},
  "places": ${list(places)},
  "countryLabels": ${list(countryLabels)},
  "rivers": ${list(riverRuns)},
  "stacks": ${list(stacks)}
}
`,
);

// ASCII preview: ~ sea, lowercase letters = country, M mountain, H hills, T forest, w marsh, r river,
// R big river, C city, X fortress, @/# stacks of A/B, $ capitals.
if (process.argv.includes('--ascii')) {
  for (let row = 0; row < ROWS; row++) {
    let line = row % 2 ? '  ' : '';
    for (let col = 0; col < COLS; col++) {
      const k = key(col, row);
      const t = terrain[k] ?? '';
      const stack = stacks.find((s) => s.col === col && s.row === row);
      const cap = Object.values(capitals).some((c) => c.col === col && c.row === row);
      let ch = sea.has(k) ? '~' : country[k].toLowerCase();
      if (t.includes('mountain')) ch = 'M';
      else if (t.includes('hills')) ch = 'H';
      else if (t.includes('forest')) ch = 'T';
      else if (t.includes('marsh')) ch = 'w';
      if (t.includes('bigriver')) ch = 'R';
      else if (t.includes('river')) ch = 'r';
      if (t.includes('city') || t.includes('fortress')) ch = t.includes('fortress') ? 'X' : 'C';
      if (stack) ch = stack.owner === 'A' ? '@' : '#';
      if (cap) ch = '$';
      line += ch + '  ';
    }
    console.log(String(row).padStart(2), line);
  }
  console.log(`${stacks.filter((s) => s.owner === 'A').reduce((n, s) => n + s.men, 0)} chips A, ${stacks.filter((s) => s.owner === 'B').reduce((n, s) => n + s.men, 0)} chips B`);
  console.log(Object.entries(terrain).filter(([, v]) => v.split('+').length >= 3).map(([k, v]) => `${k}: ${v}`).join('\n'));
}
