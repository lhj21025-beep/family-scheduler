package com.familyscheduler.nativeapp

import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.*
import org.junit.Test

class EventRangeTest {
    private val trip = FamilyEvent(id = "trip", start = "2026-12-11", end = "2026-12-14", allDay = true)
    private val hotel = FamilyEvent(id = "hotel", start = "2026-12-12T17:30", end = "2026-12-13T11:00")
    private val sunday = LocalDate.parse("2026-12-13")
    @Test fun nextWeekAndSundayIncludeCarryOverEvents() {
        listOf(trip, hotel).forEach {
            assertTrue(EventRange.overlaps(it, sunday.minusWeeks(1), sunday))
            assertTrue(EventRange.overlaps(it, sunday, sunday.plusWeeks(1)))
            assertTrue(EventRange.onDay(it, sunday))
            assertFalse(EventRange.onDay(it, sunday.plusDays(1)))
        }
    }
    @Test fun timeBlocksAreClippedWithoutChangingTheOriginal() {
        val sat = EventRange.segment(hotel, sunday.minusDays(1))!!
        val sun = EventRange.segment(hotel, sunday)!!
        assertEquals(LocalDateTime.parse("2026-12-12T17:30"), sat.start)
        assertEquals(sunday.atStartOfDay(), sat.end)
        assertEquals(sunday.atStartOfDay(), sun.start)
        assertEquals(LocalDateTime.parse("2026-12-13T11:00"), sun.end)
        assertEquals("2026-12-12T17:30", hotel.start)
        assertNull(EventRange.segment(hotel.copy(end = "2026-12-13T00:00"), sunday))
    }
    @Test fun longEventsAndYearBoundariesAndDefaultEnd() {
        assertTrue(EventRange.onDay(FamilyEvent(start="2025-01-01",end="2027-01-02",allDay=true), LocalDate.parse("2027-01-01")))
        assertTrue(EventRange.onDay(FamilyEvent(start="2026-12-31T17:30",end="2027-01-01T11:00"), LocalDate.parse("2027-01-01")))
        assertTrue(EventRange.onDay(FamilyEvent(start="2026-12-13T00:00",end="2026-12-13T23:59:59",allDay=true,kind="homework"), sunday))
        assertFalse(EventRange.onDay(FamilyEvent(start="2026-12-20T00:00"), sunday))
        assertFalse(EventRange.onDay(FamilyEvent(start="bad"), sunday))
    }
}
