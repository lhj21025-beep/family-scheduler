package com.familyscheduler.nativeapp

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId

/** Half-open intervals, matching FullCalendar. No copied/shortened stored events. */
internal object EventRange {
    data class Interval(val start: LocalDateTime, val end: LocalDateTime)
    fun interval(event: FamilyEvent): Interval? {
        val allDay = event.allDay || event.kind == "homework"
        val start = parse(event.start, allDay) ?: return null
        val end = event.end?.let { parse(it, allDay) }?.takeIf { it.isAfter(start) }
            ?: if (allDay) start.plusDays(1) else start.plusHours(1)
        return Interval(start, end)
    }
    fun overlaps(event: FamilyEvent, start: LocalDate, endExclusive: LocalDate): Boolean {
        val span = interval(event) ?: return false
        return span.start.isBefore(endExclusive.atStartOfDay()) && span.end.isAfter(start.atStartOfDay())
    }
    fun onDay(event: FamilyEvent, day: LocalDate) = overlaps(event, day, day.plusDays(1))
    fun segment(event: FamilyEvent, day: LocalDate): Interval? {
        val span = interval(event) ?: return null
        val start = maxOf(span.start, day.atStartOfDay())
        val end = minOf(span.end, day.plusDays(1).atStartOfDay())
        return if (end.isAfter(start)) Interval(start, end) else null
    }
    private fun parse(value: String, allDay: Boolean): LocalDateTime? = runCatching {
        if (allDay || value.length == 10) LocalDate.parse(value.take(10)).atStartOfDay()
        else runCatching { LocalDateTime.parse(value) }.getOrElse {
            OffsetDateTime.parse(value).atZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime()
        }
    }.getOrNull()
}
