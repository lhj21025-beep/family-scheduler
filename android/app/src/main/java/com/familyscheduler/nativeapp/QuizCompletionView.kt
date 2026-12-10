package com.familyscheduler.nativeapp

import android.app.Activity
import android.app.DatePickerDialog
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.ViewGroup
import android.widget.*
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.MetadataChanges
import com.google.firebase.functions.FirebaseFunctions
import com.google.firebase.functions.FirebaseFunctionsException
import androidx.appcompat.app.AlertDialog
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Read-only monthly subscription, separate from quiz generation and the one-year analytics window. */
internal class QuizCompletionView(private val activity: Activity, private val member: String) {
    private val today = LocalDate.now(ZoneId.of("Asia/Seoul"))
    private var selected = today
    private val people = listOf("me" to "아빠", "wife" to "엄마", "son" to "강천")
    private var listener: ListenerRegistration? = null
    private var monthKey: String? = null
    private var request = 0
    private var verified = false
    private var failure = ""
    private var sending = false
    private var confirmation: AlertDialog? = null
    private var days = emptyMap<String, Map<String, Any>>()
    private lateinit var root: LinearLayout
    private val blue = 0xFF2457D6.toInt()
    private val green = 0xFF166534.toInt()
    private val amber = 0xFF92400E.toInt()
    private val muted = 0xFF64748B.toInt()
    private fun dp(n: Int) = (n * activity.resources.displayMetrics.density).toInt()
    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private fun background(color: Int, stroke: Int = 0xFFE2E8F0.toInt()) = GradientDrawable().apply {
        setColor(color); cornerRadius = dp(12).toFloat(); setStroke(dp(1), stroke)
    }
    private fun text(value: String, size: Float = 13f, bold: Boolean = false, color: Int = 0xFF172033.toInt()) = TextView(activity).apply {
        text = value; textSize = size; setTextColor(color); setPadding(dp(4), dp(6), dp(4), dp(6))
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }
    private fun button(value: String, enabled: Boolean = true, action: () -> Unit) = Button(activity).apply {
        text = value; textSize = 12f; isAllCaps = false; minWidth = 0; minimumWidth = 0
        setPadding(dp(3), dp(5), dp(3), dp(5)); isEnabled = enabled
        setTextColor(if (enabled) blue else muted); background = background(Color.WHITE)
        setOnClickListener { action() }
    }
    private fun weighted() = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { setMargins(dp(2), dp(3), dp(2), dp(3)) }
    private fun card(parent: LinearLayout = root, body: LinearLayout.() -> Unit) {
        parent.addView(column().apply { setPadding(dp(10), dp(8), dp(10), dp(8)); background = background(Color.WHITE); body() },
            LinearLayout.LayoutParams(-1, -2).apply { setMargins(0, dp(5), 0, dp(5)) })
    }
    fun close() { request++; listener?.remove(); listener = null; monthKey = null; verified = false; confirmation?.dismiss(); confirmation = null }
    fun show(parent: LinearLayout) { root = column(); parent.addView(root); render() }
    private fun select(day: LocalDate) {
        selected = day.coerceIn(QuizCompletion.START, today); render()
        root.post { root.requestRectangleOnScreen(android.graphics.Rect(0, 0, root.width, dp(100)), true) }
    }
    private fun status(day: LocalDate, id: String) = QuizCompletion.subjects.map { (s, _) -> QuizCompletion.status(day, days[day.toString()], id, s) }

    private fun confirmNudge(id: String, name: String, subject: String, label: String) {
        if (sending) return
        val date = selected.toString()
        confirmation = AlertDialog.Builder(activity).setTitle("퀴즈 완료 독려")
            .setMessage("$name 님에게 $date $label 퀴즈 완료 독려 알림을 보낼까요?\n\n같은 사람에게는 5분 간격으로 보낼 수 있어요.")
            .setNegativeButton("취소", null).setPositiveButton("알림 보내기") { _, _ ->
                sending = true; render()
                FirebaseFunctions.getInstance("asia-northeast3").getHttpsCallable("sendQuizCompletionNudge")
                    .call(mapOf("memberId" to id, "quizDate" to date, "subject" to subject))
                    .addOnCompleteListener(activity) { task ->
                        sending = false
                        val message = if (task.isSuccessful) when ((task.result.getData() as? Map<*, *>)?.get("status")) {
                            "sent" -> "$name 님에게 독려 알림을 보냈어요."
                            "already_completed" -> "이미 완료한 퀴즈예요. 알림을 보내지 않았어요."
                            "no_device" -> "알림을 받을 기기가 없어요. 상대방이 앱에서 로그인하고 알림을 켜야 해요."
                            else -> "전송 결과를 확인하지 못했어요."
                        } else (task.exception as? FirebaseFunctionsException)?.message ?: "알림을 보내지 못했어요. 인터넷 연결을 확인해주세요."
                        if (!activity.isFinishing && !activity.isDestroyed) {
                            Toast.makeText(activity, message, Toast.LENGTH_LONG).show()
                            if (monthKey != null) render()
                        }
                    }
            }.create().also { it.show() }
    }

    private fun render() {
        root.removeAllViews()
        root.addView(text("가족 완료 현황", 22f, true))
        root.addView(text("날짜별 맞춤법·영어 제출 여부를 함께 확인해요.", color = muted))
        val controls = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
        controls.addView(button("‹", selected > QuizCompletion.START) { select(selected.minusDays(1)) }, weighted())
        controls.addView(button("📅 $selected") {
            DatePickerDialog(activity, { _, y, m, d -> select(LocalDate.of(y, m + 1, d)) }, selected.year, selected.monthValue - 1, selected.dayOfMonth).apply {
                datePicker.minDate = QuizCompletion.START.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
                datePicker.maxDate = today.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
            }.show()
        }, LinearLayout.LayoutParams(0, -2, 3f).apply { setMargins(dp(3), 0, dp(3), 0) })
        controls.addView(button("›", selected < today) { select(selected.plusDays(1)) }, weighted())
        controls.addView(button("오늘", selected != today) { select(today) }, weighted())
        root.addView(controls)
        val month = selected.toString().take(7)
        if (monthKey != month) {
            listener?.remove(); monthKey = month; verified = false; failure = ""; days = emptyMap()
            val token = ++request
            listener = FirebaseFirestore.getInstance().collection("scheduleDays")
                .whereGreaterThanOrEqualTo("date", selected.withDayOfMonth(1).toString())
                .whereLessThan("date", selected.withDayOfMonth(1).plusMonths(1).toString())
                .addSnapshotListener(MetadataChanges.INCLUDE) { snapshots, error ->
                    if (token != request) return@addSnapshotListener
                    failure = error?.let { "완료 현황을 불러오지 못했습니다. 인터넷 연결을 확인해주세요." }.orEmpty()
                    verified = snapshots != null && !snapshots.metadata.isFromCache
                    if (snapshots != null && !snapshots.metadata.isFromCache) {
                        days = snapshots.documents.mapNotNull { s -> s.data?.let { s.id to it } }.toMap()
                    }
                    render()
                }
        }
        if (failure.isNotEmpty()) {
            root.addView(text(failure, color = 0xFFB42318.toInt()))
            root.addView(button("다시 시도") { monthKey = null; render() }); return
        }
        if (!verified) { root.addView(text("서버에서 최신 완료 기록을 확인하고 있어요.\n인터넷 연결이 필요합니다.", color = muted)); return }
        val all = people.flatMap { status(selected, it.first) }
        val donePeople = people.count { (id, _) -> status(selected, id).filter { it.eligible }.let { it.isNotEmpty() && it.all { s -> s.done } } }
        val metrics = LinearLayout(activity)
        listOf("모두 완료" to "$donePeople/3명", "제출 완료" to "${all.count { it.done }}/${all.count { it.eligible }}과목", "남은 학습" to "${all.count { it.eligible && !it.done }}과목").forEach { (name, value) ->
            metrics.addView(column().apply { background = background(0xFFEFF4FF.toInt()); addView(text(name, 11f, color = muted)); addView(text(value, 18f, true, blue)) }, weighted())
        }
        root.addView(metrics)
        people.forEach { (id, name) ->
            val states = status(selected, id)
            card {
                addView(text("$name${if (id == member) " · 나" else ""}    ${states.count { it.done }}/${states.count { it.eligible }}과목 완료", 17f, true))
                states.forEachIndexed { index, state ->
                    val color = if (state.done) green else if (!state.eligible) muted else amber
                    val (subject, label) = QuizCompletion.subjects[index]
                    if (state.eligible && !state.done) {
                        addView(button("$label · 미완료  🔔 ${if (sending) "전송 중…" else "독려하기"}", !sending) { confirmNudge(id, name, subject, label) })
                    } else addView(text("$label   ${if (state.done) "✓ " else ""}${state.label}${state.score?.let { " · $it/3점" }.orEmpty()}", 14f, true, color))
                    addView(text(when {
                        state.done -> QuizCompletion.submittedTime(state.submittedAt)
                        !state.eligible -> "이 날짜에는 아직 시작되지 않은 과목이에요."
                        state.state == "not_ready" -> "아직 문제가 준비되지 않았어요."
                        else -> "아직 답안을 제출하지 않았어요."
                    }, 11f, color = muted))
                }
            }
        }
        val monthControls = LinearLayout(activity)
        monthControls.addView(button("‹ 이전 달", selected.withDayOfMonth(1) > QuizCompletion.START.withDayOfMonth(1)) { select(selected.withDayOfMonth(1).minusMonths(1)) }, weighted())
        monthControls.addView(text("$month 기록", 14f, true).apply { gravity = Gravity.CENTER }, weighted())
        monthControls.addView(button("다음 달 ›", selected.withDayOfMonth(1) < today.withDayOfMonth(1)) { select(selected.withDayOfMonth(1).plusMonths(1)) }, weighted())
        root.addView(monthControls)
        root.addView(text("날짜를 누르면 위에서 상세 현황을 볼 수 있어요.\n초록: 모두 완료 · 주황: 일부/미완료 · 숫자: 완료 과목 수", 11f, color = muted))
        val header = LinearLayout(activity)
        (listOf("날짜") + people.map { it.second }).forEach { header.addView(text(it, 12f, true).apply { gravity = Gravity.CENTER }, weighted()) }
        root.addView(header)
        QuizCompletion.monthDays(selected, today).forEach { day ->
            val row = LinearLayout(activity).apply {
                background = background(if (day == selected) 0xFFEFF4FF.toInt() else Color.WHITE)
                isFocusable = true; setOnClickListener { select(day) }
            }
            row.addView(text(day.format(DateTimeFormatter.ofPattern("M/d")) + " " + listOf("월", "화", "수", "목", "금", "토", "일")[day.dayOfWeek.value - 1], 12f, day == selected).apply { gravity = Gravity.CENTER }, weighted())
            people.forEach { (id, _) ->
                val states = status(day, id); val done = states.count { it.done }; val total = states.count { it.eligible }
                row.addView(text("${if (done == total && total > 0) "✓ " else ""}$done/$total", 13f, true, if (done == total && total > 0) green else amber).apply { gravity = Gravity.CENTER }, weighted())
            }
            row.contentDescription = "$day, " + people.joinToString { (id, name) -> val states = status(day, id); "$name ${states.count { it.done }}/${states.count { it.eligible }}과목 완료" }
            root.addView(row, LinearLayout.LayoutParams(-1, -2).apply { setMargins(0, dp(2), 0, dp(2)) })
        }
        root.addView(text("완료는 점수가 아닌 제출 여부 기준입니다. 시간은 한국시간이며, 지난 문제를 나중에 풀었다면 실제 제출 날짜가 표시됩니다.", 11f, color = muted))
    }
}
