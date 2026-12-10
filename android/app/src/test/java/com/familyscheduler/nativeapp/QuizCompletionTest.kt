package com.familyscheduler.nativeapp

import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test

class QuizCompletionTest {
    private val today = LocalDate.parse("2026-12-10")
    @Test fun completionsAreIndependentForEveryMemberAndSubjectAndZeroCounts() {
        val data = mapOf<String, Any>(
            "spellingQuiz" to mapOf("submissions" to mapOf("me" to mapOf("score" to 0, "submittedAt" to "2026-12-10T11:00:00Z"))),
            "englishQuiz" to mapOf("submissions" to mapOf("wife" to mapOf("score" to 3))))
        assertTrue(QuizCompletion.status(today, data, "me", "spelling").done)
        assertEquals(0, QuizCompletion.status(today, data, "me", "spelling").score)
        assertFalse(QuizCompletion.status(today, data, "me", "english").done)
        assertTrue(QuizCompletion.status(today, data, "wife", "english").done)
        assertFalse(QuizCompletion.status(today, data, "son", "spelling").done)
    }
    @Test fun absentRecordsAndPrelaunchSubjectsAreNotFalseCompletions() {
        assertEquals("not_ready", QuizCompletion.status(today, null, "son", "english").state)
        assertEquals("unavailable", QuizCompletion.status(LocalDate.parse("2026-11-16"), null, "son", "english").state)
        assertFalse(QuizCompletion.status(LocalDate.parse("2026-11-16"), null, "son", "english").eligible)
        assertEquals("pending", QuizCompletion.status(today, mapOf("englishQuiz" to mapOf("submissions" to mapOf("son" to "bad"))), "son", "english").state)
    }
    @Test fun monthlyHistoryIncludesMissingDaysAndHasNoOneYearLimitOrFutureRows() {
        assertEquals(10, QuizCompletion.monthDays(today, today).size)
        assertEquals(today, QuizCompletion.monthDays(today, today).first())
        val old = QuizCompletion.monthDays(LocalDate.parse("2026-10-25"), LocalDate.parse("2029-01-01"))
        assertEquals(10, old.size)
        assertEquals(QuizCompletion.START, old.last())
        assertEquals(29, QuizCompletion.monthDays(LocalDate.parse("2028-02-10"), LocalDate.parse("2029-01-01")).size)
        assertTrue(QuizCompletion.monthDays(LocalDate.parse("2027-01-01"), today).isEmpty())
    }
    @Test fun submissionTimesUseKstAndKeepActualDateForLateCompletion() {
        assertEquals("2026.12.11 00:05 제출", QuizCompletion.submittedTime("2026-12-10T15:05:00Z"))
        assertEquals("2026.12.10 20:00 제출", QuizCompletion.submittedTime("2026-12-10T20:00:00"))
        assertEquals("제출 시간 기록 없음", QuizCompletion.submittedTime("bad"))
    }
}
