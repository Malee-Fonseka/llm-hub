// Named deadlines kept in DO storage and served by the one DO alarm (CLAUDE.md: anything scheduled
// while idle uses the alarm). Pure functions; NodeHub stores the map and sets the alarm.

/** `opCleanup`: an ended operation is old enough. */
const NAMES = ["hello", "opCleanup"] as const;
export type DeadlineName = (typeof NAMES)[number];

/** Deadline name → epoch ms. */
export type Deadlines = Readonly<Partial<Record<DeadlineName, number>>>;

export function withDeadline(deadlines: Deadlines, name: DeadlineName, at: number): Deadlines {
  return { ...deadlines, [name]: at };
}

export function withoutDeadline(deadlines: Deadlines, name: DeadlineName): Deadlines {
  const rest = { ...deadlines };
  Reflect.deleteProperty(rest, name);
  return rest;
}

/**
 * Splits into the deadlines due at `now` (in time order) and the rest. A name that is not known here
 * is dropped: another version of the hub stored it, and nothing could serve it.
 */
export function splitDue(
  deadlines: Deadlines,
  now: number,
): { due: DeadlineName[]; rest: Deadlines } {
  const entries = NAMES.flatMap((name) => {
    const at = deadlines[name];
    return at === undefined ? [] : [[name, at] as const];
  });
  const due = entries
    .filter(([, at]) => at <= now)
    .sort(([, a], [, b]) => a - b)
    .map(([name]) => name);
  const rest = Object.fromEntries(entries.filter(([, at]) => at > now)) as Deadlines;
  return { due, rest };
}

/** When the alarm should fire next, or undefined when nothing is pending. */
export function nextAlarmAt(deadlines: Deadlines): number | undefined {
  const times = Object.values(deadlines);
  return times.length === 0 ? undefined : Math.min(...times);
}
