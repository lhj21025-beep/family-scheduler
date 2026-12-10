package com.familyscheduler.nativeapp

import java.time.LocalDate
import java.time.ZoneId

internal object QuizReminder {
    const val TYPE = "daily_quiz_reminder"
    const val NUDGE = "quiz_completion_nudge"
    fun isQuiz(type: String?) = type == TYPE || type == NUDGE
    fun validTarget(date: String?, subject: String?, today: String = LocalDate.now(ZoneId.of("Asia/Seoul")).toString()): Boolean =
        runCatching { date != null && date.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) && LocalDate.parse(date).toString() == date &&
            subject in listOf("spelling", "english") && date <= today &&
            date >= if (subject == "english") "2026-11-17" else "2026-10-22" }.getOrDefault(false)
    fun memberForEmail(email: String?): String? = when (email) {
        "dad@family-scheduler.app" -> "me"
        "mom@family-scheduler.app" -> "wife"
        "son@family-scheduler.app" -> "son"
        else -> null
    }
    fun canDisplay(data: Map<String, String>, email: String?, today: String = LocalDate.now(ZoneId.of("Asia/Seoul")).toString()) =
        ((data["type"] == TYPE && data["date"] == today) ||
            (data["type"] == NUDGE && data["sentDate"] == today && validTarget(data["quizDate"], data["subject"], today))) &&
            memberForEmail(email)?.let { it == data["memberId"] } == true

    fun firstMissing(day: Map<String, Any>?, member: String): String =
        listOf("spelling", "english").firstOrNull { subject ->
            val quiz = day?.get(subject + "Quiz") as? Map<*, *>
            (quiz?.get("submissions") as? Map<*, *>)?.get(member) == null
        } ?: "spelling"
}
