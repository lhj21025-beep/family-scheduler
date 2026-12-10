package com.familyscheduler.nativeapp

import android.app.Activity
import android.graphics.Typeface
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.view.ViewGroup
import android.widget.*
import androidx.appcompat.app.AlertDialog
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import java.time.DayOfWeek
import java.time.YearMonth
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters

// Entirely native Android screen. Uses the identical scheduleDays/{KST date}
// spellingQuiz document and member IDs as the web scheduler.
class SpellingQuizDialog(
    private val activity: Activity,
    private val member: String,
    private val onClosed: () -> Unit = {},
    private val fromReminder: Boolean = false,
    initialQuizDate: String? = null,
    initialSubject: String? = null,
) {
    private val db = FirebaseFirestore.getInstance()
    private val today = LocalDate.now(ZoneId.of("Asia/Seoul"))
    private val spellingStartDay = LocalDate.of(2026, 10, 22)
    private val targetedReminder = QuizReminder.validTarget(initialQuizDate, initialSubject)
    private var selectedDay = if (targetedReminder) LocalDate.parse(initialQuizDate) else today
    private var subject = if (targetedReminder) initialSubject!! else "spelling"
    private var page = if (fromReminder) "study" else "overview"
    private var chooseReminderSubject = fromReminder && !targetedReminder
    private var reviewMember = member
    private var reviewSubject = "total"
    private var screenRequest = 0
    private var cachedQuiz: Map<*, *>? = null
    private val completionView = QuizCompletionView(activity, member)
    private var rankingMode = "주간"
    private var rankingSubject = "전체"
    private var rankingMonth = YearMonth.from(today)
    private var rankingWeek = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    private var rankingRequest = 0
    private val dayId: String get() = selectedDay.toString()
    private val box = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(18, 16, 18, 18) }
    private val members = listOf("me" to "아빠", "wife" to "엄마", "son" to "강천")
    private lateinit var dialog: AlertDialog

    private data class HistoryRow(val date: String, val score: Int?, val quiz: Map<*, *>)
    private data class RankRow(
        val name: String,
        val score: Int,
        val played: Int,
        val spellingScore: Int,
        val englishScore: Int,
    )

    private data class Item(val id: String, val grade: Int, val kind: String, val prompt: String,
                            val options: List<String>, val answer: String, val explanation: String) {
        fun toMap(): Map<String, Any> = buildMap {
            put("id", id); put("grade", grade); put("kind", kind)
            put("prompt", prompt); put("answer", answer); put("explanation", explanation)
            if (options.isNotEmpty()) put("options", options)
        }
        companion object {
            fun fromMap(m: Map<*, *>) = Item(
                m["id"] as? String ?: "", (m["grade"] as? Number)?.toInt() ?: 4,
                m["kind"] as? String ?: "choice", m["prompt"] as? String ?: "",
                (m["options"] as? List<*>)?.mapNotNull { it as? String }.orEmpty(),
                m["answer"] as? String ?: "", m["explanation"] as? String ?: ""
            )
        }
    }

    private val bank = expandedSpellingBank.map(Item::fromMap)
    private val englishBank = EnglishContent.bank(activity).map(Item::fromMap)
    private val quizField: String get() = if (subject == "spelling") "spellingQuiz" else "englishQuiz"
    private val subjectLabel: String get() = if (subject == "spelling") "맞춤법" else "영어"
    private val subjectStartDay: LocalDate get() = if (subject == "spelling") spellingStartDay else EnglishContent.START_DAY

    // AI exams are already multiple choice. Earlier writing questions are
    // shown as two-choice questions without changing their saved answer/score.
    private fun optionsFor(question: Item): List<String> {
        if (subject == "english") return question.options
        if (question.options.size == 2 && question.answer in question.options) return question.options
        val known = bank.firstOrNull {
            it.kind == "choice" && it.answer == question.answer && it.options.size == 2
        }?.options?.firstOrNull { it != question.answer }
        val typo = mapOf(
            "웬일" to "왠일", "며칠" to "몇일", "돼" to "되",
            "떡볶이" to "떡복이", "베개" to "배게", "설거지" to "설겆이",
            "오랜만에" to "오랫만에", "금세" to "금새",
            "어이없다" to "어의없다", "낫다" to "낮다", "함께" to "함깨",
            "안" to "않", "할게" to "할께", "갈게" to "갈께",
            "뵙겠습니다" to "봽겠습니다", "문득" to "문뜩",
            "깨끗이" to "깨끗히", "가리켰다" to "가르켰다",
            "가르쳤다" to "가르쳣다", "부딪쳐" to "부딫쳐",
            "잊어버려서" to "잊어버려써", "안팎" to "않팎",
            "대가" to "댓가", "곰곰이" to "곰곰히",
            "눈곱" to "눈꼽", "무릅쓰고" to "무릎쓰고",
            "훗날" to "후날", "뒤처지지" to "뒤쳐지지",
            "닦달했다" to "닥달했다"
        )[question.answer]
        val wrong = known ?: typo ?: return emptyList()
        return if (question.id.hashCode() % 2 == 0) listOf(wrong, question.answer)
               else listOf(question.answer, wrong)
    }

    // Vetted contexts fix previously saved, context-free questions immediately.
    // Firestore submissions/leaderboard remain untouched.
    private val exampleByAnswer = mapOf(
        "웬일" to "네가 먼저 숙제를 하다니, 이게 무슨 (____)이야?",
        "며칠" to "우리는 여행을 (____) 동안 다녀올까?",
        "돼" to "숙제를 다 했으니 이제 놀아도 (____).",
        "안" to "오늘은 몸이 아파서 학교에 (____) 가.",
        "낫다" to "동생은 어제까지 아팠지만 이제 감기가 (____).",
        "낮다" to "나는 너보다 시험 점수가 (____).",
        "어이없는" to "아무 말 없이 약속을 취소하다니 정말 (____) 일이야.",
        "어이없다" to "그런 이유로 화를 내다니 정말 (____).",
        "금세" to "달리기를 시작하자마자 (____) 결승선에 도착했다.",
        "함께" to "우리 가족은 주말마다 (____) 산책한다.",
        "떡볶이" to "나는 매콤한 (____)를 먹는 것을 좋아한다.",
        "설거지" to "저녁을 먹고 나서 내가 (____)를 했다.",
        "베개" to "잠잘 때 머리 아래에 (____)를 놓았다.",
        "오랜만에" to "전학 간 친구를 (____) 만났다.",
        "어떡해" to "숙제를 실수로 지워 버렸어. 이제 (____)?",
        "할게" to "내가 내일 꼭 전화(____).",
        "갈게" to "내가 내일 꼭 (____).",
        "뵙겠습니다" to "선생님, 내일 다시 (____).",
        "부딪쳐" to "공에 머리를 (____) 다쳤다.",
        "문득" to "길을 걷다가 (____) 친구가 생각났다.",
        "깨끗이" to "나는 책상을 걸레로 (____) 닦았다.",
        "가르쳤다" to "선생님은 우리에게 수학을 (____).",
        "가리켰다" to "선생님은 손가락으로 칠판을 (____).",
        "잃어버려" to "열쇠를 (____) 집에 들어가지 못했다.",
        "잊어버려서" to "친구와의 약속을 (____) 미안했다.",
        "안팎" to "우리 가족은 집 (____)을 청소했다.",
        "대가" to "열심히 일한 (____)를 받았다.",
        "곰곰이" to "나는 어려운 문제를 (____) 생각했다.",
        "빈틈없이" to "경비원은 문단속을 (____) 했다.",
        "닦달했다" to "엄마는 숙제를 하지 않은 동생을 (____).",
        "뒤처지지" to "친구들보다 (____) 않으려고 노력했다.",
        "훗날" to "나는 (____) 훌륭한 의사가 되고 싶다.",
        "눈곱" to "아침에 일어나니 눈에 (____)이 끼었다.",
        "무릅쓰고" to "소방관은 위험을 (____) 사람들을 구했다.",
        "꼼꼼히" to "선생님은 시험지를 (____) 살펴보셨다."
    )

    private fun choicePrompt(question: Item, course: String = subject): String {
        if (course == "english") return question.prompt
        val original = question.prompt
        val generic = original.contains("다음 중") || original.contains("틀린 낱말을") ||
            original.contains("올바른 맞춤법을 고르세요")
        val contextual = Regex("_{3,}").containsMatchIn(original) &&
            original.replace(Regex("_{3,}"), "").trim().length >= 12 && !generic
        return if (contextual) original else (exampleByAnswer[question.answer] ?: original)
    }

    private fun grade(day: LocalDate = selectedDay) =
        (4 + day.year - 2026 - if (day.monthValue < 3) 1 else 0).coerceIn(1, 6)
    private fun text(value: String, size: Float = 15f, bold: Boolean = false): TextView =
        TextView(activity).apply {
            this.text = value
            textSize = size
            setTextColor(Color.rgb(32,33,36))
            setPadding(8, 14, 8, 14)
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }
    private fun correct(actual: String, expected: String) = SpellingContent.correct(actual, expected)
    private fun needsUpgrade(quiz: Map<*, *>?) = if (subject == "spelling") SpellingContent.needsUpgrade(quiz) else EnglishContent.needsUpgrade(quiz)
    private fun explanation(item: Item) = if (subject == "spelling") SpellingContent.explanation(item.answer, item.explanation) else item.explanation
    private fun card(color: Int, stroke: Int = 0xFFE2E8F0.toInt()) = GradientDrawable().apply {
        setColor(color); cornerRadius = 18f; setStroke(2, stroke)
    }

    fun show() {
        box.addView(text("오늘의 학습 문제를 불러오는 중…"))
        dialog = AlertDialog.Builder(activity).setTitle("매일 학습 대시보드")
            .setView(ScrollView(activity).apply { setBackgroundColor(0xFFF5F7FB.toInt()); addView(box) })
            .setNegativeButton("닫기", null).create()
        dialog.setOnDismissListener { screenRequest++; completionView.close(); onClosed() }
        dialog.show()
        dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        load()
    }

    fun dismiss() { if (::dialog.isInitialized) dialog.dismiss() }

    private fun load(day: LocalDate = selectedDay) {
        selectedDay = day
        val target = db.collection("scheduleDays").document(day.toString())
        box.removeAllViews()
        box.addView(text("문제를 준비하고 있습니다…"))
        target.get().addOnSuccessListener { snap ->
            if (selectedDay != day) return@addOnSuccessListener
            if (chooseReminderSubject) {
                // Re-check on tap: a subject may have been completed on another device.
                subject = QuizReminder.firstMissing(snap.data, member)
                chooseReminderSubject = false
            }
            val quiz = snap.get(quizField) as? Map<*, *>
            if (needsUpgrade(quiz)) {
                ensurePastQuizzes(
                    done = { if (selectedDay == day) createFallback(day) },
                    fail = { e -> if (selectedDay == day) showError("지난 문제 준비에 실패했습니다: " + e.message) },
                )
            }
            else if (quiz != null) render(quiz)
        }.addOnFailureListener { error -> if (selectedDay == day) showError("시험을 불러오지 못했습니다: " + error.message) }
    }

    private fun createFallback(day: LocalDate) {
        val target = db.collection("scheduleDays").document(day.toString())
        db.collection("scheduleDays").whereGreaterThanOrEqualTo("date", day.minusDays(30).toString())
            .whereLessThan("date", day.toString()).get().addOnSuccessListener { snapshots ->
                val history = snapshots.documents.mapNotNull { snap ->
                    (snap.get(quizField) as? Map<*, *>)?.let { snap.id to it }
                }.toMap()
                val payload = try { fallbackPayload(day, history) } catch (e: Exception) {
                    if (selectedDay == day) showError(e.message ?: "문제 생성 실패")
                    return@addOnSuccessListener
                }
                db.runTransaction { tx ->
                    val existing = tx.get(target).get(quizField) as? Map<*, *>
                    if (needsUpgrade(existing)) {
                        tx.set(target, mapOf("date" to day.toString(), quizField to payload), SetOptions.merge())
                        payload
                    } else existing
                }.addOnSuccessListener { quiz -> if (selectedDay == day && quiz != null) render(quiz) }
                    .addOnFailureListener { e -> if (selectedDay == day) showError("문제를 만들지 못했습니다: " + e.message) }
            }.addOnFailureListener { error -> if (selectedDay == day) showError("최근 출제 기록 확인에 실패했습니다: " + error.message) }
    }

    private fun showError(message: String) {
        box.removeAllViews()
        box.addView(text(message))
        box.addView(Button(activity).apply { text = "다시 시도"; setOnClickListener { load() } })
    }

    private fun render(quiz: Map<*, *>) {
        cachedQuiz = quiz
        screenRequest++
        completionView.close()
        box.removeAllViews()
        addNavigation()
        if (page == "completion") { completionView.show(box); return }
        if (page == "overview" || page == "review") { renderAnalytics(); return }
        if (page == "ranking") { renderRanking(); return }
        val questions = (quiz["questions"] as? List<*>)?.mapNotNull {
            (it as? Map<*, *>)?.let(Item::fromMap)
        }.orEmpty()
        if (questions.size != 3) { showError("문제가 3개가 아닙니다. 다시 확인이 필요합니다."); return }
        val submissions = quiz["submissions"] as? Map<*, *> ?: emptyMap<String, Any>()
        val mine = submissions[member] as? Map<*, *>
        val oldAnswers = (mine?.get("answers") as? List<*>)?.map { it as? String ?: "" }
        val picks = MutableList(3) { "" }
        val sourceDescription = if (subject == "english") "초4 영어 문제은행 · 96문항"
            else if (quiz["source"] == "ai") "Gemini AI 자동 출제" else "검토된 맞춤법 문제은행 · 128문항"
        addSubjectControls()
        addHistoryControls()
        box.addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL; setPadding(18, 12, 18, 12); background = card(Color.WHITE)
            addView(text("$dayId · $subjectLabel 대시보드", 17f, true))
            addView(text("초등 " + (quiz["grade"] ?: grade()).toString() + "학년 · $sourceDescription", 12f))
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, 12, 0, 12) })
        if (mine != null) {
            box.addView(text((if (selectedDay == today) "오늘 완료 · " else dayId + " 완료 · ") +
                (mine["score"] ?: 0).toString() + "/3점", 17f, true))
        } else if (selectedDay.isBefore(today)) {
            box.addView(text("미응시 · 지금 풀 수 있습니다.", 15f, true))
        }
        questions.forEachIndexed { index, item ->
            val previous = oldAnswers?.getOrNull(index).orEmpty()
            val questionCard = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL; setPadding(16, 12, 16, 14)
                background = if (mine == null) card(Color.WHITE) else if (correct(previous, item.answer))
                    card(0xFFF0FDF4.toInt(), 0xFF22C55E.toInt()) else card(0xFFFFF1F2.toInt(), 0xFFEF4444.toInt())
            }
            questionCard.addView(text((index + 1).toString() + "번 · " + (if (subject == "spelling") "맞춤법" else "영어") + " 객관식\n" + choicePrompt(item), 16f, true))
            val choices = optionsFor(item)
            if (choices.size < 2) {
                showError("이전 문제의 보기 정보를 복구하지 못했습니다.")
                return
            }
            val group = RadioGroup(activity)
            choices.forEach { option ->
                group.addView(RadioButton(activity).apply {
                    text = option
                    setPadding(16, 7, 8, 7)
                    isChecked = previous == option
                    isEnabled = mine == null
                    if (mine != null) {
                        background = when {
                            option == item.answer -> card(0xFFDCFCE7.toInt(), 0xFF22C55E.toInt())
                            previous == option -> card(0xFFFEE2E2.toInt(), 0xFFEF4444.toInt())
                            else -> card(Color.WHITE)
                        }
                    }
                    setOnClickListener { picks[index] = option }
                }, RadioGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, 4, 0, 4) })
            }
            questionCard.addView(group)
            if (mine != null) {
                val success = correct(previous, item.answer)
                questionCard.addView(text((if (success) "✅ 정답" else "❌ 오답") + " · 내가 고른 답: " + previous + " · 정답: " + item.answer + "\n" + explanation(item), 13f, true).apply {
                    setTextColor(if (success) 0xFF166534.toInt() else 0xFF991B1B.toInt())
                })
            }
            box.addView(questionCard, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, 0, 0, 12) })
        }
        if (mine == null) {
            box.addView(Button(activity).apply {
                text = if (selectedDay == today) "오늘 $subjectLabel 3문제 채점하고 제출" else "$dayId 밀린 $subjectLabel 3문제 채점하고 제출"
                setOnClickListener {
                    if (picks.any { it.isBlank() }) {
                        Toast.makeText(activity, "3문제 모두 답해 주세요.", Toast.LENGTH_SHORT).show()
                        return@setOnClickListener
                    }
                    isEnabled = false
                    save(questions, picks)
                }
            })
        } else {
            box.addView(text("제출한 문제는 언제든 다시 확인할 수 있습니다.\n내가 고른 답·정답·해설을 함께 볼 수 있고, 새 시험은 최근 30일의 출제 내용을 피합니다.", 12f))
        }
    }

    private fun renderRanking() {
        box.addView(text("🏆 가족 학습 순위", 18f, true))
        val toggles = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        val subjectToggles = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        val ranks = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        val weekControls = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        val monthControls = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        val weeks = RankingPeriod.weeks(spellingStartDay, today)
        val weekPicker = Spinner(activity).apply {
            adapter = ArrayAdapter(activity, android.R.layout.simple_spinner_dropdown_item, weeks.mapIndexed { index, start ->
                if (index == 0) "이번 주" else "${start.monthValue}/${start.dayOfMonth} ~ ${start.plusDays(6).monthValue}/${start.plusDays(6).dayOfMonth}"
            })
            setSelection(weeks.indexOf(rankingWeek).coerceAtLeast(0))
        }
        val previousWeek = Button(activity).apply { text = "이전 주" }
        val nextWeek = Button(activity).apply { text = "다음 주" }
        val monthPicker = Spinner(activity)
        val months = RankingPeriod.months(YearMonth.from(spellingStartDay), YearMonth.from(today))
        monthPicker.adapter = ArrayAdapter(activity, android.R.layout.simple_spinner_dropdown_item,
            months.map { "${it.year}년 ${it.monthValue}월" })
        monthPicker.setSelection(months.indexOf(rankingMonth))
        val previous = Button(activity).apply { text = "이전 달" }
        val next = Button(activity).apply { text = "다음 달" }
        fun updateMonthControls() {
            monthControls.visibility = if (rankingMode == "월간") View.VISIBLE else View.GONE
            weekControls.visibility = if (rankingMode == "주간") View.VISIBLE else View.GONE
            previous.isEnabled = rankingMonth > months.last()
            next.isEnabled = rankingMonth < months.first()
            previousWeek.isEnabled = rankingWeek > weeks.last()
            nextWeek.isEnabled = rankingWeek < weeks.first()
        }
        previousWeek.setOnClickListener { weekPicker.setSelection(weeks.indexOf(rankingWeek) + 1) }
        nextWeek.setOnClickListener { weekPicker.setSelection(weeks.indexOf(rankingWeek) - 1) }
        weekPicker.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val changed = rankingWeek != weeks[position]
                rankingWeek = weeks[position]
                updateMonthControls()
                if (changed && rankingMode == "주간") loadRanking(ranks)
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        weekControls.addView(previousWeek)
        weekControls.addView(weekPicker, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        weekControls.addView(nextWeek)
        previous.setOnClickListener { monthPicker.setSelection(months.indexOf(rankingMonth) + 1) }
        next.setOnClickListener { monthPicker.setSelection(months.indexOf(rankingMonth) - 1) }
        monthPicker.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
                val changed = rankingMonth != months[position]
                rankingMonth = months[position]
                updateMonthControls()
                if (changed && rankingMode == "월간") loadRanking(ranks)
            }
            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
        monthControls.addView(previous)
        monthControls.addView(monthPicker, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        monthControls.addView(next)
        listOf("주간", "월간").forEach { mode ->
            toggles.addView(Button(activity).apply {
                text = mode
                setOnClickListener { rankingMode = mode; updateMonthControls(); loadRanking(ranks) }
            })
        }
        listOf("전체", "맞춤법", "영어").forEach { value ->
            subjectToggles.addView(Button(activity).apply {
                text = value
                setOnClickListener { rankingSubject = value; loadRanking(ranks) }
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        box.addView(toggles); box.addView(subjectToggles); box.addView(weekControls); box.addView(monthControls); box.addView(ranks)
        box.addView(Button(activity).apply {
            text = "점수 순위 새로고침"
            setOnClickListener { loadRanking(ranks) }
        })
        updateMonthControls()
        loadRanking(ranks)
    }

    private fun refreshPage() {
        if (page == "completion") {
            screenRequest++; completionView.close(); box.removeAllViews(); addNavigation(); completionView.show(box)
        } else { completionView.close(); cachedQuiz?.let { render(it) } ?: load() }
    }

    private fun addNavigation() {
        box.addView(text("$today · ${members.firstOrNull { it.first == member }?.second.orEmpty()}의 작은 공부 습관", 12f))
        val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        listOf("overview" to "요약", "study" to "문제 풀기", "completion" to "완료 현황", "review" to "오답 분석", "ranking" to "순위").forEach { (key, label) ->
            row.addView(navButton(label, page == key) { page = key; refreshPage() },
                LinearLayout.LayoutParams((78 * activity.resources.displayMetrics.density).toInt(), ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(3, 0, 3, 10) })
        }
        box.addView(HorizontalScrollView(activity).apply { isHorizontalScrollBarEnabled = false; addView(row) })
    }

    private fun navButton(label: String, active: Boolean, action: () -> Unit) = Button(activity).apply {
        text = label; textSize = 12f; isAllCaps = false; minWidth = 0; minimumWidth = 0
        setPadding(6, 8, 6, 8)
        background = card(if (active) 0xFF2457D6.toInt() else Color.WHITE)
        setTextColor(if (active) Color.WHITE else 0xFF526176.toInt())
        setOnClickListener { action() }
    }

    private fun dashboardCard(parent: LinearLayout = box, content: LinearLayout.() -> Unit) {
        parent.addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL; setPadding(18, 10, 18, 14); background = card(Color.WHITE); content()
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { setMargins(0, 8, 0, 8) })
    }

    private fun renderAnalytics() {
        val request = screenRequest
        val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        box.addView(body)
        body.addView(text("학습 기록을 불러오는 중…", 13f))
        db.collection("scheduleDays").whereGreaterThanOrEqualTo("date", maxOf(spellingStartDay, today.minusDays(365)).toString())
            .whereLessThanOrEqualTo("date", today.toString()).get().addOnSuccessListener { snapshots ->
                if (request != screenRequest) return@addOnSuccessListener
                body.removeAllViews()
                val days = snapshots.documents.mapNotNull { it.data }
                fun stats(id: String, course: String = "total") = QuizAnalytics.analyze(days, id, course) { s, q -> choicePrompt(Item.fromMap(q), s) }
                if (page == "overview") {
                    val current = days.firstOrNull { it["date"] == today.toString() }
                    var completed = 0
                    var total = 0
                    val status = listOf("spelling" to "맞춤법", "english" to "영어").map { (course, label) ->
                        val q = current?.get(course + "Quiz") as? Map<*, *>
                        val mine = (q?.get("submissions") as? Map<*, *>)?.get(member) as? Map<*, *>
                        val score = (mine?.get("score") as? Number)?.toInt() ?: 0
                        if (mine != null) { completed++; total += score }
                        "$label  ${if (mine != null) "$score/3" else "미응시"}"
                    }
                    dashboardCard(body) {
                        addView(text("매일 6문제, 차곡차곡.", 22f, true))
                        addView(text("오늘 $completed/2과목 완료 · 총 $total/6점", 14f, true))
                        addView(ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply { max = 2; progress = completed })
                        addView(text(status.joinToString("     "), 13f))
                        addView(navButton(if (completed == 2) "오늘 결과 보기 →" else "오늘 문제 풀기 →", true) { page = "study"; load(today) })
                    }
                    body.addView(navButton("가족별 오늘·지난 날짜 완료 현황 →", false) { page = "completion"; refreshPage() })
                    body.addView(text("우리 가족 누적 학습", 18f, true))
                    body.addView(text("최근 1년 · 제출한 답안 기준 · 가족 카드를 누르면 오답과 해설을 볼 수 있어요.", 12f))
                    members.forEach { (id, name) ->
                        val result = stats(id)
                        dashboardCard(body) {
                            addView(text("$name    정답률 ${result.accuracy?.let { "$it%" } ?: "—"}", 18f, true))
                            addView(ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100; progress = result.accuracy ?: 0 })
                            addView(text("${result.answered}문제 응시 · ${result.wrong}회 오답 · ${result.questions.size}개 복습 문제", 12f))
                            addView(text(result.questions.firstOrNull()?.let { "많이 틀린 문제: ${it.prompt}" }
                                ?: if (result.answered > 0) "틀린 문제가 없어요." else "아직 응시 기록이 없어요.", 14f))
                            addView(navButton("$name 오답과 해설 보기 →", false) { reviewMember = id; reviewSubject = "total"; page = "review"; refreshPage() })
                        }
                    }
                } else {
                    body.addView(text("자주 틀린 문제", 20f, true))
                    body.addView(text("최근 1년 · 틀린 횟수 높은 순 · 미응시 제외", 12f))
                    val peopleRow = LinearLayout(activity)
                    members.forEach { (id, name) -> peopleRow.addView(navButton(name, reviewMember == id) { reviewMember = id; refreshPage() }, LinearLayout.LayoutParams(0, -2, 1f).apply { setMargins(3, 3, 3, 3) }) }
                    body.addView(peopleRow)
                    val subjects = LinearLayout(activity)
                    listOf("total" to "전체", "spelling" to "맞춤법", "english" to "영어").forEach { (key, name) -> subjects.addView(navButton(name, reviewSubject == key) { reviewSubject = key; refreshPage() }, LinearLayout.LayoutParams(0, -2, 1f).apply { setMargins(3, 3, 3, 3) }) }
                    body.addView(subjects)
                    val result = stats(reviewMember, reviewSubject)
                    dashboardCard(body) {
                        addView(text("${result.answered}문제 응시    ${result.accuracy?.let { "$it%" } ?: "—"} 정답률    ${result.wrong}회 오답", 14f, true))
                    }
                    body.addView(text("문제를 누르면 최근 고른 답·정답·해설이 펼쳐집니다.", 12f))
                    if (result.questions.isEmpty()) body.addView(text(if (result.answered == 0) "아직 제출한 답안이 없어요." else "틀린 문제가 없어요. 잘하고 있어요!", 15f))
                    result.questions.forEachIndexed { index, row ->
                        dashboardCard(body) {
                            val item = Item.fromMap(row.question)
                            val course = if (row.subject == "spelling") "맞춤법" else "영어"
                            val detail = LinearLayout(activity).apply {
                                orientation = LinearLayout.VERTICAL; visibility = View.GONE
                                addView(text("최근 고른 답 · ${row.lastWrongAnswer}", 14f, true).apply { setTextColor(0xFFB42318.toInt()) })
                                addView(text("정답 · ${item.answer}", 14f, true).apply { setTextColor(0xFF166534.toInt()) })
                                addView(text(if (row.subject == "spelling") SpellingContent.explanation(item.answer, item.explanation) else item.explanation.ifBlank { "저장된 해설이 없습니다." }, 14f))
                            }
                            val toggle = Button(activity).apply {
                                text = "${index + 1}. $course · ${row.wrong}회 틀림 / ${row.attempts}회 응시\n${row.prompt}\n최근 오답 ${row.lastWrongDate} · 해설 보기 ⌄"
                                textSize = 14f; isAllCaps = false; gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
                                background = card(Color.WHITE); setPadding(12, 12, 12, 12)
                                setTextColor(0xFF172033.toInt())
                                setOnClickListener {
                                    detail.visibility = if (detail.visibility == View.GONE) View.VISIBLE else View.GONE
                                    text = "${index + 1}. $course · ${row.wrong}회 틀림 / ${row.attempts}회 응시\n${row.prompt}\n최근 오답 ${row.lastWrongDate} · ${if (detail.visibility == View.VISIBLE) "해설 접기 ⌃" else "해설 보기 ⌄"}"
                                }
                            }
                            addView(toggle); addView(detail)
                        }
                    }
                }
            }.addOnFailureListener { e ->
                if (request != screenRequest) return@addOnFailureListener
                body.removeAllViews(); body.addView(text("학습 기록을 불러오지 못했습니다: ${e.message}", 13f))
                body.addView(navButton("다시 시도", true) { refreshPage() })
            }
    }

    private fun addSubjectControls() {
        val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, 0, 0, 10) }
        listOf("spelling" to "✍️ 맞춤법 3문제", "english" to "🔤 영어 3문제").forEach { (value, label) ->
            row.addView(Button(activity).apply {
                text = label
                isAllCaps = false
                background = card(if (subject == value) 0xFF2563EB.toInt() else Color.WHITE,
                    if (subject == value) 0xFF2563EB.toInt() else 0xFFD6DEEB.toInt())
                setTextColor(if (subject == value) Color.WHITE else 0xFF475467.toInt())
                setOnClickListener {
                    if (subject != value) {
                        subject = value
                        selectedDay = if (value == "english" && selectedDay.isBefore(EnglishContent.START_DAY)) today else selectedDay
                        load(selectedDay)
                    }
                }
            }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { setMargins(4, 0, 4, 0) })
        }
        box.addView(row)
    }

    private fun addHistoryControls() {
        val row = LinearLayout(activity).apply { orientation = LinearLayout.HORIZONTAL }
        row.addView(Button(activity).apply {
            text = "오늘"
            isEnabled = selectedDay != today
            setOnClickListener { load(today) }
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        row.addView(Button(activity).apply {
            text = "밀린 문제"
            setOnClickListener { showQuizHistory(true) }
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        row.addView(Button(activity).apply {
            text = "지난 문제"
            setOnClickListener { showQuizHistory(false) }
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        box.addView(row)
    }

    private fun showQuizHistory(missedOnly: Boolean) {
        ensurePastQuizzes(
            done = { loadQuizHistoryList(missedOnly) },
            fail = { error ->
                Toast.makeText(activity, "밀린 문제 준비에 실패했습니다: " + error.message, Toast.LENGTH_LONG).show()
            },
        )
    }

    private fun loadQuizHistoryList(missedOnly: Boolean) {
        val from = maxOf(subjectStartDay, today.minusYears(1)).toString()
        db.collection("scheduleDays")
            .whereGreaterThanOrEqualTo("date", from)
            .whereLessThanOrEqualTo("date", today.toString())
            .get()
            .addOnSuccessListener { snapshots ->
                val rows = snapshots.documents.mapNotNull { snap ->
                    val quiz = snap.get(quizField) as? Map<*, *> ?: return@mapNotNull null
                    val submissions = quiz["submissions"] as? Map<*, *> ?: emptyMap<String, Any>()
                    val mine = submissions[member] as? Map<*, *>
                    if (missedOnly && (snap.id >= today.toString() || mine != null)) return@mapNotNull null
                    HistoryRow(
                        date = snap.id,
                        score = (mine?.get("score") as? Number)?.toInt(),
                        quiz = quiz,
                    )
                }.sortedByDescending { it.date }

                if (rows.isEmpty()) {
                    Toast.makeText(
                        activity,
                        if (missedOnly) "밀린 $subjectLabel 문제가 없습니다." else "지난 $subjectLabel 문제가 없습니다.",
                        Toast.LENGTH_SHORT,
                    ).show()
                    return@addOnSuccessListener
                }

                val labels = rows.map { row ->
                    row.date + " · " + (row.score?.let { "$it/3점" } ?: "미응시")
                }.toTypedArray()
                AlertDialog.Builder(activity)
                    .setTitle(if (missedOnly) "밀린 문제" else "지난 문제")
                    .setItems(labels) { _, which ->
                        load(LocalDate.parse(rows[which].date))
                    }
                    .setNegativeButton("취소", null)
                    .show()
            }
            .addOnFailureListener { error ->
                Toast.makeText(activity, "지난 문제를 불러오지 못했습니다: " + error.message, Toast.LENGTH_LONG).show()
            }
    }

    private fun ensurePastQuizzes(done: () -> Unit, fail: (Exception) -> Unit) {
        val start = maxOf(subjectStartDay, today.minusYears(1))
        val end = today.minusDays(1)
        if (end.isBefore(start)) {
            done()
            return
        }

        db.collection("scheduleDays")
            .whereGreaterThanOrEqualTo("date", start.toString())
            .whereLessThanOrEqualTo("date", end.toString())
            .get()
            .addOnSuccessListener { snapshots ->
                val history = snapshots.documents.mapNotNull { snap ->
                    (snap.get(quizField) as? Map<*, *>)?.let { snap.id to it }
                }.toMap().toMutableMap()
                val dates = generateSequence(start) { it.plusDays(1) }
                    .takeWhile { !it.isAfter(end) }
                    .toList()

                fun createAt(index: Int) {
                    if (index >= dates.size) {
                        done()
                        return
                    }
                    val day = dates[index]
                    if (!needsUpgrade(history[day.toString()])) {
                        createAt(index + 1)
                        return
                    }
                    val target = db.collection("scheduleDays").document(day.toString())
                    val payload = fallbackPayload(day, history)
                    db.runTransaction { tx ->
                        val snap = tx.get(target)
                        val live = snap.get(quizField) as? Map<*, *>
                        if (needsUpgrade(live)) {
                            tx.set(
                                target,
                                mapOf("date" to day.toString(), quizField to payload),
                                SetOptions.merge(),
                            )
                            payload
                        } else live
                    }.addOnSuccessListener { live ->
                        if (live != null) history[day.toString()] = live
                        createAt(index + 1)
                    }
                        .addOnFailureListener { fail(it) }
                }
                createAt(0)
            }
            .addOnFailureListener { fail(it) }
    }

    private fun fallbackPayload(day: LocalDate, history: Map<String, Map<*, *>>): Map<String, Any> = mapOf(
        "date" to day.toString(), "grade" to grade(day),
        "bankVersion" to if (subject == "spelling") SpellingContent.VERSION else EnglishContent.VERSION,
        "source" to "curated",
        "questions" to if (subject == "spelling") SpellingContent.select(day, history)
            else EnglishContent.select(day, history, englishBank.map(Item::toMap)),
        "submissions" to emptyMap<String, Any>(),
    )

    private fun save(questions: List<Item>, picks: List<String>) {
        val targetDay = selectedDay
        val target = db.collection("scheduleDays").document(targetDay.toString())
        db.runTransaction { tx ->
            val snap = tx.get(target)
            val live = snap.get(quizField) as? Map<*, *> ?: error("오늘 시험이 없습니다.")
            val currentQuestions = (live["questions"] as? List<*>)?.mapNotNull {
                (it as? Map<*, *>)?.let(Item::fromMap)
            }.orEmpty()
            if (currentQuestions.map { it.id } != questions.map { it.id }) error("문제가 변경되었습니다.")
            val submissions = live["submissions"] as? Map<*, *> ?: emptyMap<String, Any>()
            if (submissions[member] != null) error("이미 제출한 시험입니다.")
            val score = questions.indices.count { correct(picks[it], questions[it].answer) }
            tx.update(target, quizField + ".submissions." + member, mapOf(
                "answers" to picks, "score" to score, "submittedAt" to java.time.Instant.now().toString(),
            ))
            score
        }.addOnSuccessListener { if (selectedDay == targetDay) load(targetDay) }
            .addOnFailureListener { e -> showError("제출에 실패했습니다: " + e.message) }
    }

    private fun loadRanking(ranks: LinearLayout) {
        ranks.removeAllViews()
        ranks.addView(text("순위를 불러오는 중…", 12f))
        val request = ++rankingRequest
        val (start, end) = if (rankingMode == "주간")
            RankingPeriod.weekRange(rankingWeek, today)
        else RankingPeriod.range(rankingMonth, today)
        db.collection("scheduleDays")
            .whereGreaterThanOrEqualTo("date", start.toString())
            .whereLessThanOrEqualTo("date", end.toString())
            .get()
            .addOnSuccessListener { snapshots ->
                if (request != rankingRequest) return@addOnSuccessListener
                ranks.removeAllViews()
                ranks.addView(text("$start ~ $end · $rankingSubject · 정답 1개당 1점", 12f, true))
                val table = members.map { (id, name) ->
                    fun results(field: String): List<Map<*, *>> = snapshots.documents.mapNotNull { snap ->
                        val quiz = snap.get(field) as? Map<*, *>
                        (quiz?.get("submissions") as? Map<*, *>)?.get(id) as? Map<*, *>
                    }
                    val spelling = results("spellingQuiz")
                    val english = results("englishQuiz")
                    val spellingScore = spelling.sumOf { (it["score"] as? Number)?.toInt() ?: 0 }
                    val englishScore = english.sumOf { (it["score"] as? Number)?.toInt() ?: 0 }
                    val score = when (rankingSubject) {
                        "맞춤법" -> spellingScore
                        "영어" -> englishScore
                        else -> spellingScore + englishScore
                    }
                    val played = when (rankingSubject) {
                        "맞춤법" -> spelling.size
                        "영어" -> english.size
                        else -> spelling.size + english.size
                    }
                    RankRow(name, score, played, spellingScore, englishScore)
                }.sortedWith(compareByDescending<RankRow> { it.score }.thenByDescending { it.played })
                if (table.all { it.played == 0 }) {
                    ranks.addView(text("이 기간에는 응시 기록이 없습니다.", 14f))
                    return@addOnSuccessListener
                }
                table.forEachIndexed { i, row ->
                    val medal = listOf("🥇", "🥈", "🥉").getOrElse(i) { "🏅" }
                    val detail = if (rankingSubject == "전체")
                        "맞춤법 ${row.spellingScore} · 영어 ${row.englishScore} · ${row.played}회 참여"
                    else "${row.played}회 참여"
                    ranks.addView(LinearLayout(activity).apply {
                        orientation = LinearLayout.HORIZONTAL
                        gravity = android.view.Gravity.CENTER_VERTICAL
                        setPadding(14, 8, 14, 8)
                        background = card(if (i == 0) 0xFFFFFBEB.toInt() else Color.WHITE,
                            if (i == 0) 0xFFF59E0B.toInt() else 0xFFE2E8F0.toInt())
                        addView(text("$medal ${i + 1}위 · ${row.name}\n$detail", 14f, true),
                            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                        addView(text("${row.score}점", 20f, true).apply {
                            setTextColor(if (i == 0) 0xFFD97706.toInt() else 0xFF2563EB.toInt())
                        })
                    }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        setMargins(0, 5, 0, 5)
                    })
                }
            }.addOnFailureListener { e ->
                if (request != rankingRequest) return@addOnFailureListener
                ranks.removeAllViews()
                ranks.addView(text("순위를 불러오지 못했습니다: " + e.message, 12f))
            }
    }
}


