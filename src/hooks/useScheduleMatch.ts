import { useMemo } from 'react';
import type { Offering } from '@/lib/schedule';
import { catalogEquivalences, matchPlan, type MatchResult } from '@/lib/scheduleMatch';
import { useCatalogStore } from '@/stores/useCatalogStore';
import type { Plan } from '@/types';

/**
 * Cruce de la malla del alumno con el horario subido: código exacto,
 * equivalencias entre planes, título y electivos. Null si falta el plan o el horario.
 */
export function useScheduleMatch(plan: Plan | undefined, offering: Offering | null): MatchResult | null {
  const specialties = useCatalogStore((s) => s.specialties);
  const equivalences = useMemo(() => catalogEquivalences(specialties), [specialties]);
  return useMemo(
    () => (plan && offering ? matchPlan(plan, offering, { equivalences }) : null),
    [plan, offering, equivalences],
  );
}
