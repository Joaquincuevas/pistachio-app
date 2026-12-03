import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  CalendarPlus,
  Check,
  Copy,
  ImageDown,
  Info,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { NoMatchReport } from '@/components/schedule/NoMatchReport';
import { WeekGrid } from '@/components/schedule/WeekGrid';
import { ScheduleUpload } from '@/components/schedule/ScheduleUpload';
import { PageTransition } from '@/components/ui/PageTransition';
import { Skeleton } from '@/components/ui/Skeleton';
import { useActivePlan } from '@/hooks/useActivePlan';
import { useScheduleMatch } from '@/hooks/useScheduleMatch';
import { adviceFor, analyzePlan, eligibleCourses, type Term } from '@/lib/advisor';
import {
  DAYS_SHORT,
  listOfferedCourses,
  minutesToHHMM,
  sectionHasClass,
  sectionsConflict,
  type Section,
} from '@/lib/schedule';
import { buildNoMatchReport } from '@/lib/scheduleMatch';
import {
  buildSolverCourses,
  nextSolution,
  selectionSignature,
  solutionToSelection,
  solveSchedule,
} from '@/lib/scheduleSolver';
import { displayTitle, normalizeTitle } from '@/lib/scheduleText';
import {
  buildIcs,
  buildNrcCsv,
  copyToClipboard,
  downloadCanvasPng,
  downloadText,
  renderScheduleCanvas,
  type ScheduleItem,
} from '@/lib/scheduleExport';
import { cn } from '@/lib/utils';
import { useCurriculumStore } from '@/stores/useCurriculumStore';
import { useScheduleStore } from '@/stores/useScheduleStore';
import { useToastStore } from '@/stores/useToastStore';

const EMPTY: Record<string, never> = {};

const sectionSummary = (s: Section) =>
  s.meetings.length
    ? s.meetings
        .map((m) => `${DAYS_SHORT[m.day]} ${minutesToHHMM(m.start)}–${minutesToHHMM(m.end)}`)
        .join(' · ')
    : 'Sin horario publicado';

export function Horario() {
  const { plan, loading } = useActivePlan();
  const progressMap = useCurriculumStore((s) => s.progress);
  const offering = useScheduleStore((s) => s.offering);
  const selection = useScheduleStore((s) => s.selection);
  const setSelection = useScheduleStore((s) => s.setSelection);
  const pickSection = useScheduleStore((s) => s.pickSection);
  const removeCourse = useScheduleStore((s) => s.removeCourse);
  const clearOffering = useScheduleStore((s) => s.clearOffering);
  const show = useToastStore((s) => s.show);

  const statuses = plan ? (progressMap[plan.id] ?? EMPTY) : EMPTY;
  const term: Term = offering?.term.endsWith('10') ? 1 : 2;
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const built = useRef(false);
  const cursor = useRef(0);

  // Cruce malla ↔ Excel y mejores combinaciones sin topes (se recalculan solo si cambian los datos).
  const match = useScheduleMatch(plan, offering);
  const solved = useMemo(
    () => (plan && match ? solveSchedule(buildSolverCourses(plan, statuses, match, term)) : null),
    [plan, match, statuses, term],
  );

  // Al cargar por primera vez un horario, propone un armado automático sin topes.
  useEffect(() => {
    if (solved && !built.current && Object.keys(selection).length === 0) {
      built.current = true;
      cursor.current = 0;
      const first = solved.solutions[0];
      if (first) setSelection(solutionToSelection(first));
    }
  }, [solved, selection, setSelection]);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-4 md:px-8 md:py-8">
        <Skeleton className="h-8 w-44" />
        <Skeleton className="mt-4 h-40 rounded-card" />
      </div>
    );
  }
  if (!plan) return null;

  // ─── Sin horario cargado: pantalla de subida ───
  if (!offering) {
    return (
      <PageTransition className="mx-auto max-w-2xl px-4 py-6 md:px-8 md:py-10">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-light">
            <CalendarDays className="h-5 w-5 text-accent" aria-hidden />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-text-primary">Toma de ramos</h1>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-text-secondary">
          Sube el Excel de horario que la Facultad publica en Canvas. Cruzándolo con tu malla, el
          asistente te dice qué ramos puedes tomar el próximo semestre y te arma un horario sin
          topes.
        </p>
        <div className="mt-6">
          <ScheduleUpload />
        </div>
      </PageTransition>
    );
  }

  if (!match) return null;

  // Clave de selección de un código del horario: el id del ramo de la malla que
  // cubre (ING1201 puede cubrir al ING1205 de otro plan); los electivos y los
  // ramos fuera de la malla se guardan por su propio código.
  const keyForCode = (code: string) => {
    const c = match.courseForCode(code);
    return c && !c.isSlot ? c.id : code;
  };

  // ─── Derivados de la selección actual ───
  const selected = Object.entries(selection)
    .map(([key, nrc]) => {
      const m = match.byCourseId.get(key);
      const options = m && m.sections.length > 0 ? m.sections : (match.byCode[key] ?? []);
      const section = match.byNrc.get(nrc) ?? options[0];
      if (!section) return null;
      const planCourse = m?.course ?? match.courseForCode(key);
      // Un cupo de electivo se muestra con el nombre del ramo real que lo llena.
      const shown = displayTitle(section.title);
      const useCourseName = planCourse && !planCourse.isSlot;
      return {
        key,
        code: section.code,
        title: useCourseName ? planCourse.name : shown.name,
        badge: shown.badge,
        credits: planCourse?.credits ?? 0,
        section,
        options,
        noClass: !sectionHasClass(section),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const totalSct = selected.reduce((sum, c) => sum + c.credits, 0);

  // Ramos que se pisan entre sí.
  const conflictKeys = new Set<string>();
  for (let i = 0; i < selected.length; i++) {
    for (let j = i + 1; j < selected.length; j++) {
      if (sectionsConflict(selected[i].section, selected[j].section)) {
        conflictKeys.add(selected[i].key);
        conflictKeys.add(selected[j].key);
      }
    }
  }

  const gridItems = selected.map((c) => ({
    code: c.key,
    short: c.code,
    title: c.title,
    badge: c.badge,
    section: c.section,
  }));

  const advice = analyzePlan(plan, statuses, term);
  const report = buildNoMatchReport(match, statuses, term);

  // Sugeridos: ramos elegibles según la malla que se dictan y aún no están elegidos.
  // Un cupo de electivo se expande a los electivos reales de tu especialidad.
  const suggestions: {
    key: string;
    code: string;
    title: string;
    badge: string | null;
    credits: number;
    first: Section;
  }[] = [];
  const seen = new Set<string>();
  let electiveCount = 0;
  for (const a of eligibleCourses(advice)) {
    const m = match.byCourseId.get(a.course.id);
    if (!m || m.sections.length === 0) continue;
    if (m.kind === 'elective') {
      for (const code of m.codes) {
        if (selection[code] || seen.has(code) || electiveCount >= 5) continue;
        const first = match.byCode[code][0];
        const d = displayTitle(first.title);
        seen.add(code);
        electiveCount += 1;
        suggestions.push({ key: code, code, title: d.name, badge: d.badge, credits: a.course.credits, first });
      }
    } else if (!selection[a.course.id]) {
      suggestions.push({
        key: a.course.id,
        code: m.sections[0].code,
        title: a.course.name,
        badge: null,
        credits: a.course.credits,
        first: m.sections[0],
      });
    }
  }

  // Búsqueda libre sobre TODO el horario que aplica a tu plan: los cupos "slot" de la
  // malla (Minor, Concentración Tecnológica…) se satisfacen con cualquier ramo real
  // cuyo código no coincide con el id del slot, y hay minors de otras facultades que
  // ni siquiera están en la malla.
  const q = normalizeTitle(query);
  const browsable = listOfferedCourses(match.byCode)
    .filter((c) => !selection[keyForCode(c.code)])
    .map((c) => {
      const planCourse = match.courseForCode(c.code);
      const d = displayTitle(c.title);
      const a = planCourse ? adviceFor(advice, planCourse.id) : undefined;
      const status = planCourse ? (statuses[planCourse.id] ?? 'pending') : 'pending';
      return {
        code: c.code,
        title: planCourse && !planCourse.isSlot ? planCourse.name : d.name,
        badge: d.badge,
        credits: planCourse?.credits ?? null,
        status,
        blocked: Boolean(a && !a.eligible),
        noClass: !match.byCode[c.code].some(sectionHasClass),
      };
    })
    .filter((c) => !q || normalizeTitle(c.title).includes(q) || c.code.includes(query.trim().toUpperCase()))
    .filter((c) => c.status !== 'completed' && c.status !== 'in-progress')
    .sort((a, b) => a.title.localeCompare(b.title))
    .slice(0, 40);

  const addCode = (code: string) => {
    const first = match.byCode[code]?.[0];
    if (!first) return;
    pickSection(keyForCode(code), first.nrc);
  };

  // «Rearmar» rota entre las mejores combinaciones sin topes en vez de repetir la misma.
  const rebuild = () => {
    const sols = solved?.solutions ?? [];
    if (sols.length === 0) {
      show('No encontré ramos para armar un horario sin topes.', 'error');
      return;
    }
    const current = selectionSignature(selection);
    const at = sols.findIndex((s) => s.signature === current);
    const next = nextSolution(sols, at >= 0 ? at : cursor.current, current);
    if (!next) return;
    if (next.solution.signature === current) {
      show('Es la única combinación sin topes con los ramos que puedes tomar.');
      return;
    }
    cursor.current = next.index;
    setSelection(solutionToSelection(next.solution));
    show(`Horario ${next.index + 1} de ${sols.length}`);
  };

  const exportItems: ScheduleItem[] = selected.map((c) => ({
    code: c.code,
    colorKey: c.key,
    title: c.title,
    badge: c.badge,
    credits: c.credits,
    section: c.section,
  }));

  const copyNrc = async (section: Section, label: string) => {
    if (!section.hasNrc) {
      show('Este ramo aún no tiene NRC asignado en el horario.', 'error');
      return;
    }
    const nrcs = [section.nrc, ...section.extraNrcs].join(', ');
    try {
      await copyToClipboard(nrcs);
      show(`NRC ${nrcs} copiado (${label}).`);
    } catch {
      show('No se pudo copiar. Cópialo manualmente.', 'error');
    }
  };

  const copyAllNrcs = async () => {
    try {
      await copyToClipboard(buildNrcCsv(exportItems));
      show(`${exportItems.length} NRC copiados, listos para la toma de ramos.`);
    } catch {
      show('No se pudo copiar. Cópialos manualmente desde cada ramo.', 'error');
    }
  };

  const downloadIcs = () => {
    const ics = buildIcs(exportItems, offering);
    downloadText(`horario-${offering.term || 'pistachio'}.ics`, ics, 'text/calendar');
    show('Calendario descargado. Ábrelo para importarlo a tu app de calendario.');
  };

  const downloadImage = async () => {
    try {
      // Espera a las tipografías: si no, el lienzo se dibuja con la fuente de respaldo.
      const canvas = await renderScheduleCanvas(exportItems, offering.label);
      downloadCanvasPng(canvas, `horario-${offering.term || 'pistachio'}.png`);
      show('Imagen del horario descargada.');
    } catch {
      show('No se pudo generar la imagen.', 'error');
    }
  };

  return (
    <PageTransition className="mx-auto max-w-3xl px-4 py-4 md:px-8 md:py-8">
      {/* Encabezado */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-text-primary">Toma de ramos</h1>
          <p className="mt-1 text-sm text-text-secondary">
            {offering.label} · {match.offeredCount} ramos de tu plan se dictan
          </p>
        </div>
        <div className="flex gap-2">
          <ScheduleUpload compact />
          <button
            type="button"
            onClick={clearOffering}
            aria-label="Quitar horario"
            className="flex h-9 w-9 items-center justify-center rounded-btn border border-border text-text-secondary transition-colors hover:border-danger/40 hover:text-danger"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {/* Resumen + acciones */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-card px-4 py-3">
        <div className="text-sm">
          <span className="font-semibold text-text-primary">{selected.length} ramos</span>
          <span className="text-text-secondary"> · {totalSct} SCT</span>
        </div>
        <div className="flex items-center gap-2">
          {conflictKeys.size > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-danger-light px-2.5 py-1 text-xs font-medium text-danger">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              Hay topes de horario
            </span>
          ) : (
            selected.length > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-light px-2.5 py-1 text-xs font-medium text-accent-hover">
                <Check className="h-3.5 w-3.5" aria-hidden />
                Sin topes
              </span>
            )
          )}
          <button
            type="button"
            onClick={rebuild}
            className="inline-flex items-center gap-1.5 rounded-btn border border-border px-2.5 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:text-text-primary"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            Rearmar
          </button>
        </div>
      </div>

      {/* Exportar: copiar NRC para la toma de ramos, calendario, imagen */}
      {selected.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={copyAllNrcs}
            className="inline-flex items-center gap-1.5 rounded-btn border border-border bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-text-primary"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden />
            Copiar NRC
          </button>
          <button
            type="button"
            onClick={downloadIcs}
            className="inline-flex items-center gap-1.5 rounded-btn border border-border bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-text-primary"
          >
            <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
            Calendario (.ics)
          </button>
          <button
            type="button"
            onClick={downloadImage}
            className="inline-flex items-center gap-1.5 rounded-btn border border-border bg-card px-3 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-text-primary"
          >
            <ImageDown className="h-3.5 w-3.5" aria-hidden />
            Imagen
          </button>
        </div>
      )}

      {/* Cuadrícula semanal */}
      {selected.length > 0 && (
        <div className="mt-5">
          <WeekGrid items={gridItems} />
        </div>
      )}

      {/* Ramos elegidos */}
      <div className="mt-6 flex flex-col gap-2.5">
        {selected.length === 0 && (
          <p className="rounded-card border border-dashed border-border-strong px-4 py-6 text-center text-sm text-text-secondary">
            No tienes ramos en tu horario. Agrega desde el botón de abajo o toca “Rearmar”.
          </p>
        )}
        {selected.map((c) => {
          const conflict = conflictKeys.has(c.key);
          return (
            <div
              key={c.key}
              className={cn(
                'rounded-card border bg-card p-4',
                conflict ? 'border-danger/50' : 'border-border',
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-text-primary">{c.title}</p>
                  <p className="text-xs text-text-secondary">
                    {c.badge && (
                      <span className="mr-1.5 rounded-full bg-beige-light px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">
                        {c.badge}
                      </span>
                    )}
                    {c.code} · {c.credits} SCT · Sección {c.section.section}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => copyNrc(c.section, c.title)}
                    aria-label={`Copiar NRC de ${c.title}`}
                    title={c.section.hasNrc ? `Copiar NRC ${c.section.nrc}` : 'Sin NRC asignado'}
                    className="flex h-7 items-center gap-1 rounded-full px-2 text-xs font-medium text-text-secondary hover:bg-surface hover:text-accent-hover"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden />
                    {c.section.hasNrc ? c.section.nrc : 'Sin NRC'}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeCourse(c.key)}
                    aria-label={`Quitar ${c.title}`}
                    className="flex h-7 w-7 items-center justify-center rounded-full text-text-secondary hover:bg-surface"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>

              <p className="mt-2 text-xs text-text-secondary">{sectionSummary(c.section)}</p>
              {c.noClass && (
                <p className="mt-2 flex items-start gap-1.5 rounded-btn bg-beige-light px-2.5 py-1.5 text-xs text-text-secondary">
                  <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
                  El horario solo publica laboratorio/taller para este ramo, sin clase. Confírmalo con tu escuela.
                </p>
              )}

              {c.options.length > 1 && (
                <select
                  value={c.section.nrc}
                  onChange={(e) => pickSection(c.key, e.target.value)}
                  aria-label={`Cambiar sección de ${c.title}`}
                  className="mt-3 w-full rounded-btn border border-border bg-card px-3 py-2 text-xs text-text-primary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                >
                  {c.options.map((s) => (
                    <option key={s.nrc} value={s.nrc}>
                      {new Set(c.options.map((o) => o.code)).size > 1 ? `${s.code} · ` : ''}Sección {s.section} —{' '}
                      {sectionSummary(s)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
      </div>

      {/* Agregar ramo */}
      <div className="mt-4">
        {!adding ? (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-2 rounded-btn border border-border bg-card px-3.5 py-2 text-sm font-medium text-text-primary transition-colors hover:border-accent/40"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Agregar ramo {suggestions.length > 0 && `(${suggestions.length} sugeridos)`}
          </button>
        ) : (
          <div className="rounded-card border border-border bg-card p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-text-secondary">Agregar ramo</p>
              <button
                type="button"
                onClick={() => {
                  setAdding(false);
                  setQuery('');
                }}
                aria-label="Cerrar"
                className="flex h-7 w-7 items-center justify-center rounded-full text-text-secondary hover:bg-surface"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            {/* Sugeridos según la malla (elegibles y sin topes evidentes) */}
            {!q && suggestions.length > 0 && (
              <div className="mt-2">
                <p className="px-1 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
                  Sugeridos según tu malla
                </p>
                <div className="mt-1 flex flex-col gap-1">
                  {suggestions.map((a) => (
                    <button
                      key={a.key}
                      type="button"
                      onClick={() => {
                        pickSection(a.key, a.first.nrc);
                        setAdding(false);
                        setQuery('');
                      }}
                      className="flex items-center justify-between gap-3 rounded-btn px-3 py-2 text-left hover:bg-surface"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm text-text-primary">{a.title}</span>
                        <span className="block text-xs text-text-secondary">
                          {a.badge && <span className="mr-1.5 font-medium">{a.badge} ·</span>}
                          {a.code} · {a.credits} SCT
                        </span>
                      </span>
                      <Plus className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Búsqueda libre: cubre electivos, minors y cualquier ramo del horario
                que la malla no pueda calzar automáticamente por código exacto. */}
            <div className="mt-3">
              <p className="px-1 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
                Buscar en el horario
              </p>
              <div className="relative mt-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-secondary"
                  aria-hidden
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Nombre o código, ej: Electivo, Minor, IOC4101"
                  aria-label="Buscar cualquier ramo del horario"
                  className="h-10 w-full rounded-btn border border-border bg-card pl-9 pr-3 text-sm text-text-primary placeholder:text-text-secondary/60 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <div className="mt-1 flex max-h-64 flex-col gap-1 overflow-y-auto">
                {browsable.length === 0 ? (
                  <p className="px-1 py-2 text-sm text-text-secondary">
                    {q ? 'Sin resultados.' : 'No quedan más ramos por agregar en el horario subido.'}
                  </p>
                ) : (
                  browsable.map((c) => (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => {
                        addCode(c.code);
                        setAdding(false);
                        setQuery('');
                      }}
                      className="flex items-center justify-between gap-3 rounded-btn px-3 py-2 text-left hover:bg-surface"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm text-text-primary">{c.title}</span>
                        <span className="block text-xs text-text-secondary">
                          {c.badge && <span className="mr-1.5 font-medium">{c.badge} ·</span>}
                          {c.code} · {c.credits != null ? `${c.credits} SCT` : 'fuera de tu malla'}
                          {c.blocked && ' · requisitos pendientes'}
                          {c.noClass && ' · solo laboratorio'}
                        </span>
                      </span>
                      <Plus className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <NoMatchReport report={report} onAddCode={addCode} />

      <p className="mt-6 text-xs leading-relaxed text-text-tertiary">
        El horario se procesa en tu dispositivo a partir del Excel oficial. Verifica siempre los
        cupos y requisitos en el sistema de la Universidad antes de inscribir.
      </p>
    </PageTransition>
  );
}
