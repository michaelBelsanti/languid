/** Does nothing: a callback whose caller needs no answer (a default logger, an event no one acts on). Not for failures: those go to dropped() (src/dropped.ts). */
export const noop = (): void => undefined
