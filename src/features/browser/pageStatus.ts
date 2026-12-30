import { create } from "zustand";

/** Qué páginas están cargando. Aparte de las vistas, que se guardan en disco con cada cambio:
 *  esto va y viene varias veces por navegación y no es nada que recordar. */
const useLoading = create<{ ids: Record<string, true> }>(() => ({ ids: {} }));

export const usePageLoading = (id: string) => useLoading((s) => s.ids[id] ?? false);

export function setPageLoading(id: string, loading: boolean): void {
  useLoading.setState((s) => {
    if (loading === (id in s.ids)) return s;
    const { [id]: _was, ...rest } = s.ids;
    return { ids: loading ? { ...rest, [id]: true } : rest };
  });
}
