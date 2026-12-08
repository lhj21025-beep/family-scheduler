import test from 'node:test';
import assert from 'node:assert/strict';
import { eventOverlapsRange, eventsInRange } from '../src/eventRange.ts';
import { sliceEventStore } from '@fullcalendar/core/internal';

const trip = { id: 'trip', title: '민 일본여행', start: '2026-12-11', end: '2026-12-14', allDay: true };
const hotel = { id: 'hotel', title: '울산호텔 먹자닷컴', start: '2026-12-12T17:30', end: '2026-12-13T11:00' };
test('FullCalendar retains carry-over flags and clips the Sunday hotel block to 00:00–11:00', () => {
  const events = eventsInRange([trip, hotel], '2026-12-13', '2026-12-20');
  const store = { defs: {}, instances: {} };
  for (const e of events) {
    store.defs[e.id] = { defId:e.id, allDay:!!e.allDay, ui:{display:'auto',constraints:[],allows:[],classNames:[]} };
    store.instances[e.id] = { defId:e.id, range:{start:new Date(e.start),end:new Date(e.end)} };
  }
  const sliced = sliceEventStore(store, {}, {start:new Date('2026-12-13T00:00'),end:new Date('2026-12-14T00:00')});
  assert.equal(sliced.fg.length, 2);
  const block = sliced.fg.find(e => e.def.defId === 'hotel');
  assert.equal(block.range.start.getTime(), new Date('2026-12-13T00:00').getTime());
  assert.equal(block.range.end.getTime(), new Date('2026-12-13T11:00').getTime());
  assert.equal(block.isStart, false); assert.equal(block.isEnd, true);
});
test('reported trip and hotel remain visible in the next week and Sunday day view', () => {
  for (const [start, end] of [['2026-12-06', '2026-12-13'], ['2026-12-13', '2026-12-20'], ['2026-12-13', '2026-12-14'], ['2026-12-01', '2027-01-01']]) {
    assert.deepEqual(eventsInRange([trip, hotel], start, end), [trip, hotel]);
  }
  assert.equal(eventOverlapsRange(hotel, '2026-12-13T11:00', '2026-12-14'), false);
  assert.equal(eventOverlapsRange(trip, '2026-12-14', '2026-12-15'), false);
});
test('exclusive edges, year/month boundaries, long events and deduplication', () => {
  assert.equal(eventOverlapsRange({start:'2026-12-12T17:30',end:'2026-12-13T00:00'}, '2026-12-13', '2026-12-20'), false);
  assert.equal(eventOverlapsRange({start:'2026-12-20T00:00'}, '2026-12-13', '2026-12-20'), false);
  assert.equal(eventOverlapsRange({start:'2026-12-31T17:30',end:'2027-01-01T11:00'}, '2027-01-01', '2027-01-02'), true);
  assert.equal(eventOverlapsRange({start:'2025-01-01',end:'2027-01-02',allDay:true}, '2027-01-01', '2027-01-02'), true);
  assert.deepEqual(eventsInRange([trip, trip, hotel], '2026-12-13', '2026-12-20'), [trip, hotel]);
  assert.equal(eventsInRange([hotel], '2026-12-13', '2026-12-20')[0], hotel);
});
test('single-day homework, missing ends, invalid dates and offset timestamps', () => {
  assert.equal(eventOverlapsRange({start:'2026-12-13T00:00',end:'2026-12-13T23:59:59',allDay:true}, '2026-12-13', '2026-12-14'), true);
  assert.equal(eventOverlapsRange({start:'2026-12-13T12:00'}, '2026-12-14', '2026-12-15'), false);
  assert.equal(eventOverlapsRange({start:'bad'}, '2026-12-13', '2026-12-14'), false);
  assert.equal(eventOverlapsRange({start:'2026-12-12T23:30:00+09:00',end:'2026-12-13T11:00:00+09:00'}, '2026-12-13T00:00:00+09:00', '2026-12-14T00:00:00+09:00'), true);
});
