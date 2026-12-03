import * as XLSX from 'xlsx';
import { parseHorario, type Offering } from '../schedule';
import rows from './fixtures/horario-rows.json';

/** Filas reales del Excel oficial HORARIO_ING_202710 (subconjunto, ver scripts/build-horario-fixture.mjs). */
export const FIXTURE_ROWS = rows as unknown as (string | null)[][];

/** Encabezado + filas de datos (la fila de encabezado es la 15 del archivo real). */
export const HEADER_INDEX = FIXTURE_ROWS.findIndex((r) => r.includes('NRC'));
export const DATA_ROWS = FIXTURE_ROWS.slice(HEADER_INDEX + 1);

/** Empaqueta filas como un .xlsx real y lo pasa por el parser de producción. */
export async function parseRows(
  data: (string | null)[][] = FIXTURE_ROWS,
  fileName = 'HORARIO_ING_202710.xlsx',
): Promise<Offering> {
  const ws = XLSX.utils.aoa_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'HORARIO');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return parseHorario(buf, fileName);
}
