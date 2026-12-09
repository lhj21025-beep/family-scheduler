package com.familyscheduler.nativeapp

import java.time.LocalDate
import java.time.ZoneId

internal object QuizReminder {
    const val TYPE = "daily_quiz_reminder"
    fun memberForEmail(email: String?): String? = when (email) {
        "dad@family-scheduler.app" -> "me"
        "mom@family-scheduler.app" -> "wife"
        "son@family-scheduler.app" -> "son"
        else -> null
    }
    fun canDisplay(data: Map<String, String>, email: String?, today: String = LocalDate.now(ZoneId.of("Asia/Seoul")).toString()) =
        data["type"] == TYPE && data["date"] == today &&
            memberForEmail(email)?.let { it == data["memberId"] } == true

    fun firstMissing(day: Map<String, Any>?, member: String): String =
        listOf("spelling", "english").firstOrNull { subject ->
            val quiz = day?.get(subject + "Quiz") as? Map<*, *>
            (quiz?.get("submissions") as? Map<*, *>)?.get(member) == null
        } ?: "spelling"
}
