package com.familyscheduler.nativeapp

import org.junit.Assert.*
import org.junit.Test

class QuizReminderTest {
    private val data = mapOf("type" to QuizReminder.TYPE, "date" to "2026-12-09", "memberId" to "son")
    @Test fun onlyTheSignedInRecipientAndTodaysMessageAreDisplayed() {
        assertTrue(QuizReminder.canDisplay(data, "son@family-scheduler.app", "2026-12-09"))
        assertFalse(QuizReminder.canDisplay(data, "dad@family-scheduler.app", "2026-12-09"))
        assertFalse(QuizReminder.canDisplay(data, null, "2026-12-09"))
        assertFalse(QuizReminder.canDisplay(data, "son@family-scheduler.app", "2026-12-10"))
        assertFalse(QuizReminder.canDisplay(data - "memberId", "son@family-scheduler.app", "2026-12-09"))
    }
    @Test fun missingSubjectUsesLatestSubmissionNotScoreOrOtherMembers() {
        assertEquals("spelling", QuizReminder.firstMissing(null, "son"))
        val day = mapOf<String, Any>("spellingQuiz" to mapOf("submissions" to mapOf("son" to mapOf("score" to 0))))
        assertEquals("english", QuizReminder.firstMissing(day, "son"))
        assertEquals("spelling", QuizReminder.firstMissing(day, "me"))
        val both = day + ("englishQuiz" to mapOf("submissions" to mapOf("son" to mapOf("score" to 1))))
        assertEquals("spelling", QuizReminder.firstMissing(both, "son")) // Completed result, never resubmit.
    }
}
