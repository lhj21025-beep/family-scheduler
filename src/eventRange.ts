export type EventInterval = { start: string; end?: string; allDay?: boolean };

// Calendar ranges and event ends are exclusive. Keep the original event intact:
// FullCalendar splits it into the visible day/week segments itself.
const localDate = (value: string) => new Date(value.length === 10 ? value + 'T00:00:00' : value);
export function eventOverlapsRange(event: EventInterval, rangeStart: string, rangeEnd: string): boolean {
  const start = localDate(event.allDay ? event.start.slice(0, 10) : event.start);
  let end = event.end ? localDate(event.allDay ? event.end.slice(0, 10) : event.end) : null;
  if (!Number.isFinite(start.getTime())) return false;
  if (!end || !Number.isFinite(end.getTime()) || end <= start) {
    end = new Date(start);
    if (event.allDay) end.setDate(end.getDate() + 1);
    else end.setHours(end.getHours() + 1);
  }
  return start < localDate(rangeEnd) && end > localDate(rangeStart);
}

export function eventsInRange<T extends EventInterval & { id: string }>(events: T[], start: string, end: string): T[] {
  return [...new Map(events.filter(e => eventOverlapsRange(e, start, end)).map(e => [e.id, e])).values()]
    .sort((a, b) => a.start.localeCompare(b.start));
}
