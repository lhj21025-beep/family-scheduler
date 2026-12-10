package com.familyscheduler.nativeapp

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal object QuizCompletion {
    val START = LocalDate.of(2026, 10, 22)
    val ENGLISH_START = LocalDate.of(2026, 11, 17)
    val subjects = listOf("spelling" to "맞춤법", "english" to "영어")
    data class Status(val state: String, val score: Int? = null, val submittedAt: String = "") {
        val done get() = state == "done"
        val eligible get() = state != "unavailable"
        val label get() = when (state) { "done" -> "완료"; "unavailable" -> "도입 전"; else -> "미완료" }
    }
    fun status(day: LocalDate, data: Map<String, Any>?, member: String, subject: String): Status {
        if (day < if (subject == "english") ENGLISH_START else START) return Status("unavailable")
        val quiz = data?.get(subject + "Quiz") as? Map<*, *> ?: return Status("not_ready")
        val submission = (quiz["submissions"] as? Map<*, *>)?.get(member) as? Map<*, *> ?: return Status("pending")
        return Status("done", (submission["score"] as? Number)?.toInt()?.takeIf { it in 0..3 }, submission["submittedAt"] as? String ?: "")
    }
    fun monthDays(selected: LocalDate, today: LocalDate): List<LocalDate> {
        val first = maxOf(selected.withDayOfMonth(1), START)
        val last = minOf(selected.withDayOfMonth(selected.lengthOfMonth()), today)
        if (last < first) return emptyList()
        return generateSequence(last) { it.minusDays(1).takeIf { next -> next >= first } }.toList()
    }
    fun submittedTime(value: String): String = runCatching {
        val zone = ZoneId.of("Asia/Seoul")
        val date = runCatching { OffsetDateTime.parse(value).atZoneSameInstant(zone) }
            .getOrElse { LocalDateTime.parse(value).atZone(zone) }
        date.format(DateTimeFormatter.ofPattern("yyyy.MM.dd HH:mm")) + " 제출"
    }.getOrDefault("제출 시간 기록 없음")
}
