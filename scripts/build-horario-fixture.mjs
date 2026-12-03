// Extrae un subconjunto REAL del Excel oficial de horario para usarlo como fixture
// de los tests (el archivo completo no se versiona). Uso:
//   node scripts/build-horario-fixture.mjs "<ruta a HORARIO_ING_XXXXXX.xlsx>"
import fs from 'node:fs';
import XLSX from 'xlsx';

const src = process.argv[2];
if (!src) {
  console.error('Falta la ruta al Excel.');
  process.exit(1);
}
const wb = XLSX.read(fs.readFileSync(src));
const rows = XLSX.utils.sheet_to_json(wb.Sheets.HORARIO, { header: 1, defval: null, raw: false });
const h = rows.findIndex((r) => r.includes('NRC') && r.includes('MATERIA'));
const col = Object.fromEntries(rows[h].map((c, i) => [c, i]));
const code = (r) => `${r[col.MATERIA] ?? ''}${r[col.CURSO] ?? ''}`;

// Ramos elegidos para cubrir cada caso borde del matching y del parser.
const CODES = new Set([
  // equivalencias entre planes (mismo título, distinto código, secciones ligadas por LC)
  'ING1201', 'ING1205', 'ING1202', 'ING1206', 'ICA4130', 'ICQ3101', 'ICE5204', 'ICE5108',
  // solo laboratorio, sin CLAS
  'ICC4101', 'ING1105',
  // electivos por especialidad y electivos con prefijos distintos
  'ICC0031', 'ICC0017', 'ICC0037', 'IOC0035', 'ICI0236', 'ICI6030', 'ICI0207', 'ICI6100',
  // título en inglés y código con ceros a la izquierda
  'ICQ0002', 'ICC5105', 'ICC5108',
  // un ejemplo de cada formato de PLAN DE ESTUDIO
  'ICI3000', 'ICI5000', 'ICI5010', 'ICI0231', 'ING2206',
  // NRC "sin NRC asociado" y títulos con paréntesis
  'IOC3103',
  // NRC pseudo-compartido "CREAR" (postgrado): varios ramos bajo el mismo "NRC"
  'MCSI1118', 'DOCIXXX',
]);

const body = rows.slice(h + 1).filter((r) => r[col.NRC] && CODES.has(code(r)));
const out = [...rows.slice(0, h + 1), ...body];
fs.writeFileSync(
  new URL('../src/lib/__tests__/fixtures/horario-rows.json', import.meta.url),
  JSON.stringify(out, null, 1) + '\n',
);
console.log(`fixture: ${body.length} filas de ${CODES.size} ramos`);
