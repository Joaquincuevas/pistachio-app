import { useState } from 'react';
import { SearchX } from 'lucide-react';
import type { NoMatchReport as Report } from '@/lib/scheduleMatch';
import { displayTitle } from '@/lib/scheduleText';

const COLLAPSED = 5;

/**
 * Ramos de la malla que no se encontraron en el Excel, cada uno con su razón.
 * Las coincidencias dudosas (similitud de título) aparecen como sugerencia para
 * revisar: nunca se agregan solas.
 */
export function NoMatchReport({
  report,
  onAddCode,
}: {
  report: Report;
  onAddCode: (code: string) => void;
}) {
  const [all, setAll] = useState(false);
  const { missing, genericSlots } = report;
  if (missing.length === 0 && genericSlots.length === 0) return null;
  const shown = all ? missing : missing.slice(0, COLLAPSED);

  return (
    <section
      aria-label="Ramos de tu malla que no encontré en el horario"
      className="mt-6 rounded-card border border-border bg-card p-4"
    >
      <div className="flex items-start gap-2.5">
        <SearchX className="mt-0.5 h-4 w-4 shrink-0 text-text-secondary" aria-hidden />
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-text-primary">
            {missing.length > 0
              ? `${missing.length} ${missing.length === 1 ? 'ramo de tu malla' : 'ramos de tu malla'} sin match en el horario`
              : 'Todo lo de tu malla que se dicta está en el horario'}
          </h2>
          <p className="mt-0.5 text-xs text-text-secondary">
            Busqué por código, equivalencia entre planes y título. Si crees que alguno sí se dicta,
            búscalo con «Agregar ramo».
          </p>
        </div>
      </div>

      {missing.length > 0 && (
        <ul className="mt-3 flex flex-col divide-y divide-border">
          {shown.map((e) => (
            <li key={e.course.id} className="py-2">
              <p className="text-sm text-text-primary">
                {e.course.name}{' '}
                <span className="text-xs text-text-secondary">
                  · {e.course.id} · semestre {e.course.semester}
                </span>
              </p>
              <p className="mt-0.5 text-xs text-text-secondary">{e.reason}</p>
              {e.kind === 'fuzzy' && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-beige-light px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-text-secondary">
                    Revisar
                  </span>
                  {e.suggestions.map((s) => (
                    <button
                      key={s.code}
                      type="button"
                      onClick={() => onAddCode(s.code)}
                      className="rounded-btn border border-border px-2 py-1 text-xs text-text-secondary transition-colors hover:border-accent/40 hover:text-text-primary"
                    >
                      Agregar {displayTitle(s.title).name} ({s.code})
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {missing.length > COLLAPSED && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="mt-2 text-xs font-medium text-accent-hover hover:underline"
        >
          {all ? 'Ver menos' : `Ver los ${missing.length} ramos`}
        </button>
      )}

      {genericSlots.length > 0 && (
        <p className="mt-3 text-xs text-text-tertiary">
          {genericSlots.length} {genericSlots.length === 1 ? 'cupo genérico' : 'cupos genéricos'} de tu
          malla (Minor, Mención, Formación General…) no se asignan solos: elígelos con «Agregar ramo».
        </p>
      )}
    </section>
  );
}
