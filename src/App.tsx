import { useEffect, useMemo, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import interactionPlugin from "@fullcalendar/interaction";
import koLocale from "@fullcalendar/core/locales/ko";
import type { EventClickArg, DatesSetArg } from "@fullcalendar/core";
import KoreanLunarCalendar from "korean-lunar-calendar";
import {
  collection,
  deleteField,
  doc,
  FieldPath,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { auth, db } from "./firebase";
import SpellingQuiz from "./SpellingQuiz";
import { quizLinkMember, quizLinkTarget, canDisplayQuizPush, type QuizTarget } from "./quizReminder";
import { kstDay } from "./spellingQuiz";
import { uniqueRegistrations, registrationSummary } from "./registration";
import { eventsInRange, eventOverlapsRange } from "./eventRange";
import { syncGoogleFamilyCalendar } from "./googleCalendarSync";
import { membersAfterTitleChange } from "./schoolCalendar";
import { listenForegroundPush, registerPushForMember } from "./fcm";

type MemberId = "me" | "wife" | "son";
type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "lunarYearly";
type RepeatEndMode = "count" | "date";
type Alarm = 0 | 5 | 10 | 30 | 60;
type EventItem = {
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  memberIds: MemberId[];
  kind?: "event" | "homework" | "homework-complete" | "approval-alert";
  homeworkId?: string;
  homeworkSeriesId?: string;
  homeworkStartDate?: string;
  homeworkEndDate?: string;
  completed?: boolean;
  completedAt?: string;
  completedBy?: MemberId;
  approvedAt?: string;
  approvedBy?: MemberId;
  location?: string;
  memo?: string;
  repeat?: Repeat;
  repeatCount?: number;
  alternateRepeat?: boolean;
  repeatEndMode?: RepeatEndMode;
  repeatUntil?: string;
  calendarType?: "solar" | "lunar";
  lunarMonth?: number;
  lunarDay?: number;
  lunarLeapMonth?: boolean;
  alarmMinutes?: Alarm[];
  familyId?: string;
  createdBy?: string;
  googleImported?: boolean;
  googleCalendarId?: string;
  googleEventId?: string;
};
type Homework = { id: string; name: string; familyId?: string };
type Notice = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  createdBy?: string;
  familyId?: string;
};
type DayDoc = { date: string; events?: Record<string, EventItem> };
type HomeworkApproval = {
  id: string;
  eventId: string;
  homeworkId?: string;
  homeworkSeriesId?: string;
  homeworkStartDate?: string;
  homeworkEndDate?: string;
  title: string;
  targetDate: string;
  requestedAt: string;
  requestedBy: MemberId;
  status: "pending" | "approved" | "rejected";
  decidedAt?: string;
  decidedBy?: MemberId;
  notificationSentAt?: string;
};
type FamilyDoc = {
  homeworks: Homework[];
  notices: Notice[];
  approvalRequests?: Record<string, HomeworkApproval>;
};
const FAMILY_ID = "family-main";
const members = [
  { id: "me" as MemberId, label: "아빠", icon: "👨", color: "#4285f4" },
  { id: "wife" as MemberId, label: "엄마", icon: "👩", color: "#9c6ade" },
  { id: "son" as MemberId, label: "강천", icon: "👦", color: "#34a853" },
];
const accountMemberByEmail: Record<string, MemberId> = {
  "dad@family-scheduler.app": "me",
  "mom@family-scheduler.app": "wife",
  "son@family-scheduler.app": "son",
};
const homeworkDefaults: Homework[] = [
  { id: "school-other", name: "학교숙제(기타)" },
  { id: "eli-english", name: "엘리하이(영어)" },
  { id: "eli-math", name: "엘리하이(수학)" },
  { id: "eli-science", name: "엘리하이(과학)" },
  { id: "eli-social", name: "엘리하이(사회)" },
  { id: "eli-korean", name: "엘리하이(국어)" },
  { id: "hanja", name: "한자" },
  { id: "math-calc", name: "수학 연산" },
  { id: "pretty-writing", name: "예쁜 글씨 쓰기" },
  { id: "art", name: "미술학원 숙제" },
];
const pad = (n: number) => String(n).padStart(2, "0");
const dateKey = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateTime = (d: Date) =>
  `${dateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const uid = () =>
  crypto.randomUUID?.().replaceAll("-", "") ??
  `id${Date.now()}${Math.random().toString(36).slice(2)}`;
const dayId = (date: string) => date;
const eventFieldKey = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");
const dateRange = (startDate: string, endDate: string) => {
  const out: string[] = [];
  const d = new Date(`${startDate}T12:00:00`);
  const end = new Date(`${endDate}T12:00:00`);
  for (let i = 0; i < 366 && d <= end; i++) {
    out.push(dateKey(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
};
const clampRepeatCount = (n: number) =>
  Math.max(1, Math.min(365, Math.floor(Number.isFinite(n) ? n : 1)));
const cleanHomeworkTitle = (title: string) =>
  title
    .replace(/^(?:(?:📝|✅|☑️|☑|✔️|✔)\s*)+/u, "")
    .replace(/^숙제 완료\s*·\s*/, "")
    .trim();
const nextRepeatDate = (d: Date, repeat: Repeat, anchorDay = d.getDate(), alternate = false, anchor = d) => {
  const next = new Date(d);
  if (repeat === "daily") next.setDate(next.getDate() + 1);
  else if (repeat === "weekdays") {
    do {
      next.setDate(next.getDate() + 1);
    } while (next.getDay() === 0 || next.getDay() === 6);
  } else if (repeat === "weekly") next.setDate(next.getDate() + (alternate ? 14 : 7));
  else if (repeat === "monthly") {
    next.setDate(1);
    next.setMonth(next.getMonth() + (alternate ? 2 : 1));
    const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
    next.setDate(Math.min(anchorDay, last));
  }
  if (alternate && (repeat === "daily" || repeat === "weekdays")) {
    const calendarDay = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86400000;
    const firstSunday = calendarDay(anchor) - anchor.getDay();
    while (Math.floor((calendarDay(next) - firstSunday) / 7) % 2 !== 0 ||
      (repeat === "weekdays" && (next.getDay() === 0 || next.getDay() === 6))) {
      next.setDate(next.getDate() + 1);
    }
  }
  return next;
};
const repeatDates = (start: string, repeat: Repeat, count = 1, until?: string, alternate = false) => {
  if (repeat === "none") return [start];
  const total = clampRepeatCount(count);
  const anchor = new Date(start);
  let d = new Date(anchor);
  const anchorDay = anchor.getDate();
  if (alternate && repeat === "weekdays" && (d.getDay() === 0 || d.getDay() === 6))
    d = nextRepeatDate(d, repeat, anchorDay, alternate, anchor);
  if (until && dateKey(d) > until) return [];
  const out: string[] = [d.getTime() === anchor.getTime() ? start : dateTime(d)];
  while (out.length < (until ? 365 : total)) {
    d = nextRepeatDate(d, repeat, anchorDay, alternate, anchor);
    if (until && dateKey(d) > until) break;
    out.push(dateTime(d));
  }
  return out;
};
const homeworkRepeatDates = (startDate: string, repeat: Repeat, count = 1, alternate = false) => {
  if (repeat === "none") return [startDate];
  const total = clampRepeatCount(count);
  const anchor = new Date(`${startDate}T12:00:00`);
  let d = new Date(anchor);
  const anchorDay = anchor.getDate();
  if (alternate && repeat === "weekdays" && (d.getDay() === 0 || d.getDay() === 6))
    d = nextRepeatDate(d, repeat, anchorDay, alternate, anchor);
  const out: string[] = [dateKey(d)];
  while (out.length < total) {
    d = nextRepeatDate(d, repeat, anchorDay, alternate, anchor);
    out.push(dateKey(d));
  }
  return out;
};
const alternateRepeatHint = (repeat: Repeat) =>
  repeat === "monthly" ? "한 달 건너 같은 날짜에 반복"
    : repeat === "weekly" ? "한 주 건너 같은 요일에 반복"
    : repeat === "weekdays" ? "한 주 건너 월~금에 반복"
    : "한 주 건너 일~토에 반복";
type LunarInfo = { year: number; month: number; day: number; intercalation: boolean };
const solarToLunar = (solar: string): LunarInfo | null => {
  const [year, month, day] = solar.slice(0, 10).split("-").map(Number);
  const calendar = new KoreanLunarCalendar();
  if (!calendar.setSolarDate(year, month, day)) return null;
  const value = calendar.getLunarCalendar();
  return { year: value.year, month: value.month, day: value.day, intercalation: !!value.intercalation };
};
const lunarToSolar = (year: number, month: number, day: number, leap: boolean) => {
  const calendar = new KoreanLunarCalendar();
  let accepted = calendar.setLunarDate(year, month, day, leap);
  if (!accepted && leap) accepted = calendar.setLunarDate(year, month, day, false);
  if (!accepted && day === 30) accepted = calendar.setLunarDate(year, month, 29, false);
  if (!accepted) return null;
  const value = calendar.getSolarCalendar();
  return `${value.year}-${pad(value.month)}-${pad(value.day)}`;
};
const lunarRepeatDates = (start: string, count: number, until: string | undefined, lunar: LunarInfo) => {
  const time = start.slice(11, 16) || "00:00";
  const out: string[] = [];
  for (let year = lunar.year; year <= 2050 && out.length < (until ? 365 : count); year++) {
    const solar = lunarToSolar(year, lunar.month, lunar.day, lunar.intercalation);
    if (!solar || solar < start.slice(0, 10)) continue;
    if (until && solar > until) break;
    out.push(`${solar}T${time}`);
  }
  return out;
};
const shiftDate = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + days);
  return dateKey(d);
};
const daysBetween = (start: string, end: string) =>
  Math.max(
    0,
    Math.round(
      (new Date(`${end}T12:00:00`).getTime() -
        new Date(`${start}T12:00:00`).getTime()) /
        86400000,
    ),
  );

export default function App() {
  const currentMember = accountMemberByEmail[auth.currentUser?.email ?? ""];
  const [events, setEvents] = useState<EventItem[]>([]),
    [homeworks, setHomeworks] = useState<Homework[]>(homeworkDefaults),
    [notices, setNotices] = useState<Notice[]>([]);
  const [selected, setSelected] = useState<MemberId[]>(() => {
    try {
      const x = localStorage.getItem("family-scheduler-members");
      return x ? JSON.parse(x) : ["me", "wife", "son"];
    } catch {
      return ["me", "wife", "son"];
    }
  });
  const [dataLoading, setDataLoading] = useState(true),
    [syncError, setSyncError] = useState(""),
    [notice, setNotice] = useState(""),
    [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false),
    [searchLoading, setSearchLoading] = useState(false),
    [searchResults, setSearchResults] = useState<EventItem[]>([]),
    [searchError, setSearchError] = useState("");
  const [homeworkOpen, setHomeworkOpen] = useState(false),
    [manageOpen, setManageOpen] = useState(false),
    [homeworkStartDate, setHomeworkStartDate] = useState(dateKey(new Date())),
    [homeworkEndDate, setHomeworkEndDate] = useState(dateKey(new Date())),
    [homeworkIds, setHomeworkIds] = useState<string[]>([]),
    [homeworkName, setHomeworkName] = useState(""),
    [editing, setEditing] = useState<Homework | null>(null),
    [modal, setModal] = useState<EventItem | null>(null);
  const [googleSyncBusy, setGoogleSyncBusy] = useState(false);
  const [googleSyncStatus, setGoogleSyncStatus] = useState("");
  const [spellingOpen, setSpellingOpen] = useState(false);
  const [quizFromReminder, setQuizFromReminder] = useState(false);
  const [quizTarget, setQuizTarget] = useState<QuizTarget | null>(null);
  const [quizEntryKey, setQuizEntryKey] = useState(0);
  const [homeworkRepeat, setHomeworkRepeat] = useState<Repeat>("daily");
  const [homeworkAlternateRepeat, setHomeworkAlternateRepeat] = useState(false);
  const [homeworkRepeatCount, setHomeworkRepeatCount] = useState(2);
  const [schoolHomeworkDetail, setSchoolHomeworkDetail] = useState("");
  const schoolOtherSelected = homeworks.some(
    (h) =>
      homeworkIds.includes(h.id) &&
      (h.id === "school-other" || h.name.replaceAll(" ", "").includes("학교숙제(기타)")),
  );
  const [todayOpen, setTodayOpen] = useState(false),
    [noticeOpen, setNoticeOpen] = useState(false),
    [statsOpen, setStatsOpen] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false),
    [memoTitle, setMemoTitle] = useState(""),
    [memoBody, setMemoBody] = useState(""),
    [approvalRequests, setApprovalRequests] = useState<HomeworkApproval[]>([]),
    [approvalOpen, setApprovalOpen] = useState(false),
    [homeworkDeleteOpen, setHomeworkDeleteOpen] = useState(false),
    [homeworkDeleteTarget, setHomeworkDeleteTarget] =
      useState<EventItem | null>(null);
  const [range, setRange] = useState<{ start: string; end: string } | null>(
    null,
  );
  const registrationLock = useRef(false);
  const [registrationBusy, setRegistrationBusy] = useState(false);
  const touchMoved = useRef(false);
  useEffect(
    () =>
      localStorage.setItem(
        "family-scheduler-members",
        JSON.stringify(selected),
      ),
    [selected],
  );
  useEffect(() => {
    const onTouchStart = () => {
      touchMoved.current = false;
    };
    const onTouchMove = () => {
      touchMoved.current = true;
    };
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
    };
  }, []);
  useEffect(() => {
    if (!auth.currentUser || !range) return;
    setDataLoading(true);
    setSyncError("");
    const q = query(
      collection(db, "scheduleDays"),
      // Events live only in their start-day document. A lower date bound would
      // drop carry-over events. Existing records have no queryable end index,
      // so read prior start days too and keep only intersecting events below.
      where("date", "<", range.end),
    );
    return onSnapshot(
      q,
      (s) => {
        const rows = s.docs.flatMap((d) =>
          Object.values((d.data() as DayDoc).events ?? {}),
        );
        setEvents(eventsInRange(rows, range.start, range.end));
        setDataLoading(false);
      },
      (e) => {
        console.error(e);
        setSyncError("Firebase 일정 동기화에 실패했습니다.");
        setDataLoading(false);
      },
    );
  }, [range?.start, range?.end]);
  useEffect(() => {
    if (!auth.currentUser) return;
    const ref = doc(db, "familyData", FAMILY_ID);
    return onSnapshot(
      ref,
      async (s) => {
        if (s.exists()) {
          const data = s.data() as Partial<FamilyDoc>;
          setHomeworks(
            (data.homeworks?.length ? data.homeworks : homeworkDefaults).sort(
              (a, b) => a.name.localeCompare(b.name, "ko"),
            ),
          );
          setNotices(
            (data.notices ?? []).sort((a, b) =>
              b.createdAt.localeCompare(a.createdAt),
            ),
          );
          setApprovalRequests(
            Object.values(data.approvalRequests ?? {}).sort((a, b) =>
              b.requestedAt.localeCompare(a.requestedAt),
            ),
          );
        } else {
          await setDoc(
            ref,
            { homeworks: homeworkDefaults, notices: [] },
            { merge: true },
          );
          setHomeworks(homeworkDefaults);
        }
      },
      (e) => {
        console.error(e);
        setSyncError("Firebase 가족 설정 동기화에 실패했습니다.");
      },
    );
  }, []);
  useEffect(() => {
    if (!auth.currentUser) return;
    const run = async () => {
      try {
        const marker = doc(db, "familyData", FAMILY_ID);
        const markerSnap = await getDoc(marker);
        if (markerSnap.data()?.legacyMigrated) return;
        const [oldEvents, oldHomeworks, oldNotices] = await Promise.all([
          getDocs(
            query(collection(db, "events"), where("familyId", "==", FAMILY_ID)),
          ),
          getDocs(
            query(
              collection(db, "homeworks"),
              where("familyId", "==", FAMILY_ID),
            ),
          ),
          getDocs(
            query(
              collection(db, "notices"),
              where("familyId", "==", FAMILY_ID),
            ),
          ),
        ]);
        const byDay = new Map<string, Record<string, EventItem>>();
        oldEvents.docs.forEach((d) => {
          const e = d.data() as EventItem;
          if (!e.start) return;
          const date = e.start.slice(0, 10);
          const map = byDay.get(date) ?? {};
          map[eventFieldKey(e.id)] = { ...e, id: e.id };
          byDay.set(date, map);
        });
        const batch = writeBatch(db);
        byDay.forEach((map, date) =>
          batch.set(
            doc(db, "scheduleDays", dayId(date)),
            { date, events: map },
            { merge: true },
          ),
        );
        const hs = oldHomeworks.docs.map((d) => d.data() as Homework);
        const ns = oldNotices.docs
          .map((d) => d.data() as Notice)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 50);
        batch.set(
          marker,
          {
            homeworks: hs.length ? hs : homeworkDefaults,
            notices: ns,
            legacyMigrated: true,
            migratedAt: new Date().toISOString(),
          },
          { merge: true },
        );
        await batch.commit();
      } catch (e) {
        console.error("legacy migration failed", e);
      }
    };
    void run();
  }, []);
  // The one-time teacher-phone cleanup was retired after the 2026-10-15 migration.
  // Keeping it active could delete newly re-created schedules with the same title.

  const flash = (s: string) => {
    setNotice(s);
    setTimeout(() => setNotice(""), 2200);
  };
  const selectAllText = (
    e: React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    const el = e.currentTarget;
    setTimeout(() => el.select(), 0);
  };
  useEffect(() => {
    if (!currentMember || !("Notification" in window) || Notification.permission !== "granted") return;
    void registerPushForMember(currentMember).catch((error) =>
      console.warn("FCM token refresh skipped", error),
    );
  }, [currentMember]);

  useEffect(() => {
    const recipient = quizLinkMember(window.location.search);
    if (!recipient || !currentMember) return;
    if (recipient !== currentMember) {
      flash('이 알림을 받은 가족 계정으로 로그인해주세요.');
      return;
    }
    const url = new URL(window.location.href);
    const target = quizLinkTarget(url.search, kstDay());
    if (url.searchParams.has('quizDate') && !target) { flash('퀴즈 날짜를 확인할 수 없습니다.'); return; }
    ['openQuiz', 'member', 'quizDate', 'subject'].forEach(key => url.searchParams.delete(key));
    window.history.replaceState(null, '', url);
    setQuizFromReminder(true);
    setQuizTarget(target);
    setQuizEntryKey(key => key + 1);
    setSpellingOpen(true);
  }, [currentMember]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let disposed = false;
    void listenForegroundPush((title, body, data) => {
      if (disposed) return;
      if (!canDisplayQuizPush(data, currentMember, kstDay())) return;
      flash(title);
      if ("Notification" in window && Notification.permission === "granted") {
        void navigator.serviceWorker.ready.then(registration => registration.showNotification(title, {
          body, icon: `${import.meta.env.BASE_URL}favicon.svg`, tag: data.tag,
          data: { link: data.link ?? import.meta.env.BASE_URL },
        })).catch(console.warn);
      }
    }).then((unsubscribe) => {
      if (disposed) unsubscribe(); else stop = unsubscribe;
    });
    return () => { disposed = true; stop?.(); };
  }, [currentMember]);

  const visible = useMemo(
    () => events.filter((e) => e.kind !== "approval-alert" && e.memberIds.some((m) => selected.includes(m))),
    [events, selected],
  );
  const calendarEvents = visible.map((e) => {
    const m = members.find((x) => x.id === e.memberIds[0]) ?? members[0];
    const done =
      e.kind === "homework-complete" || (e.kind === "homework" && e.completed);
    const homeworkName =
      e.kind === "homework" ? e.title.replace(/^[📝✅]\s*/, "") : "";
    const homeworkColor = homeworkName.includes("엘리하이")
      ? "#06b6d4"
      : homeworkName.includes("학교숙제")
        ? "#f59e0b"
        : "#ec4899";
    const color = e.kind === "homework" ? homeworkColor : m.color;
    return {
      ...e,
      backgroundColor: done ? "#9aa0a6" : color,
      borderColor: done ? "#9aa0a6" : color,
    };
  });
  const addSchedule = (arg: any) => {
    if (touchMoved.current) return;
    const start = new Date(arg.date);
    setModal({
      id: uid(),
      title: "",
      start: dateTime(start),
      end: dateTime(new Date(start.getTime() + 3600000)),
      memberIds: currentMember ? [currentMember] : ["me"],
      allDay: false,
      kind: "event",
      repeat: "none",
      repeatCount: 1,
      alarmMinutes: [10],
    });
  };
  const clickEvent = (arg: EventClickArg) => {
    const e = events.find((x) => x.id === arg.event.id);
    if (e)
      setModal({
        ...e,
        repeatCount: e.repeatCount ?? 1,
        alarmMinutes:
          e.kind === "homework" ? undefined : (e.alarmMinutes ?? [10]),
      });
  };
  const stripUndefined = (value: any): any => {
    if (Array.isArray(value)) return value.map(stripUndefined);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, stripUndefined(v)]),
      );
    return value;
  };
  const writeDayEvent = async (e: EventItem) => {
    const date = e.start.slice(0, 10);
    const ref = doc(db, "scheduleDays", dayId(date));
    const value = stripUndefined({
      ...e,
      familyId: FAMILY_ID,
      createdBy: e.createdBy ?? auth.currentUser?.uid ?? "",
    });
    const key = eventFieldKey(e.id);
    await setDoc(ref, { date, events: { [key]: value } }, { merge: true });
  };
  const removeDayEvent = async (e: EventItem) => {
    const ref = doc(db, "scheduleDays", dayId(e.start.slice(0, 10)));
    await updateDoc(
      ref,
      new FieldPath("events", eventFieldKey(e.id)),
      deleteField(),
    );
  };
  const registerUniqueEvents = async (proposed: EventItem[], editingId?: string) => {
    const dates = [...new Set(proposed.map(e => e.start.slice(0, 10)))];
    const existing: EventItem[] = [];
    // Verify every target date on the server before any writes. No cache fallback.
    for (let offset = 0; offset < dates.length; offset += 50) {
      const snapshots = await Promise.all(dates.slice(offset, offset + 50).map(date =>
        getDocFromServer(doc(db, "scheduleDays", date))));
      snapshots.forEach(snap => existing.push(...Object.values((snap.data() as DayDoc | undefined)?.events ?? {})));
    }
    const candidates = uniqueRegistrations(proposed, existing, editingId);
    const groups = new Map<string, EventItem[]>();
    candidates.forEach(e => {
      const date = e.start.slice(0, 10);
      groups.set(date, [...(groups.get(date) ?? []), e]);
    });
    const entries = [...groups.entries()];
    let saved = 0;
    try {
      for (let offset = 0; offset < entries.length; offset += 50) {
        const chunk = entries.slice(offset, offset + 50);
        saved += await runTransaction(db, async tx => {
          // All transaction reads must precede writes; retries recheck duplicates.
          const snapshots = await Promise.all(chunk.map(([date]) => tx.get(doc(db, "scheduleDays", date))));
          let written = 0;
          chunk.forEach(([date, rows], index) => {
            const live = Object.values((snapshots[index].data() as DayDoc | undefined)?.events ?? {});
            const accepted = uniqueRegistrations(rows, live, editingId);
            if (!accepted.length) return;
            const values = Object.fromEntries(accepted.map(e => [eventFieldKey(e.id), stripUndefined({
              ...e, familyId: FAMILY_ID, createdBy: e.createdBy ?? auth.currentUser?.uid ?? "",
            })]));
            tx.set(doc(db, "scheduleDays", date), { date, events: values }, { merge: true });
            written += accepted.length;
          });
          return written;
        });
      }
    } catch {
      throw new Error(`${saved}건 저장 후 연결이 중단되었습니다. 다시 등록하면 이미 저장된 항목은 제외됩니다.`);
    }
    return saved;
  };
  const saveEvent = async (e: EventItem) => {
    if (e.googleImported) return alert("구글에서 가져온 일정은 Google Calendar에서 수정해주세요.");
    if (!e.title.trim()) return alert("일정 제목을 입력해주세요.");
    if (!e.memberIds.length) return alert("최소 한 명을 선택해주세요.");
    if (registrationLock.current) return;
    registrationLock.current = true;
    setRegistrationBusy(true);
    try {
      const repeat = e.repeat ?? "none";
      const until = e.repeatEndMode === "date" ? e.repeatUntil : undefined;
      if (repeat !== "none" && e.repeatEndMode === "date" && (!until || until < e.start.slice(0, 10)))
        return alert("반복 종료일은 시작일과 같거나 이후로 선택해주세요.");
      const count =
        repeat === "none" ? 1 : clampRepeatCount(e.repeatCount ?? 1);
      const lunar = solarToLunar(e.start);
      const dates = repeat === "lunarYearly" && lunar
        ? lunarRepeatDates(e.start, count, until, lunar)
        : repeatDates(e.start, repeat, count, until, e.alternateRepeat);
      const duration = e.end
        ? new Date(e.end).getTime() - new Date(e.start).getTime()
        : 3600000;
      const proposed: EventItem[] = dates.map((d, i) => ({
            ...e,
            id: i === 0 ? e.id : uid(),
            start: d,
            end: e.end
              ? dateTime(new Date(new Date(d).getTime() + duration))
              : undefined,
            repeat: i === 0 ? repeat : "none",
            alternateRepeat: i === 0 && repeat !== "none" && repeat !== "lunarYearly" && !!e.alternateRepeat,
            repeatCount: i === 0 ? count : 1,
            repeatEndMode: i === 0 ? (e.repeatEndMode ?? "count") : "count",
            repeatUntil: i === 0 ? until : undefined,
            calendarType: repeat === "lunarYearly" ? "lunar" : "solar",
            lunarMonth: repeat === "lunarYearly" ? lunar?.month : undefined,
            lunarDay: repeat === "lunarYearly" ? lunar?.day : undefined,
            lunarLeapMonth: repeat === "lunarYearly" ? lunar?.intercalation : false,
      }));
      const saved = await registerUniqueEvents(proposed, events.some(old => old.id === e.id) ? e.id : undefined);

      setModal(null);
      alert(registrationSummary(proposed.length, saved));
    } catch (error) {
      console.error(error);
      alert(error instanceof Error ? error.message : "일정 저장에 실패했습니다.");
    } finally {
      registrationLock.current = false;
      setRegistrationBusy(false);
    }
  };
  const changeEvent = async (id: string, start: string, end?: string) => {
    const old = events.find((x) => x.id === id);
    if (!old) return;
    if (old.googleImported) return alert("구글에서 가져온 일정은 Google Calendar에서 수정해주세요.");
    try {
      if (old.start.slice(0, 10) === start.slice(0, 10))
        await writeDayEvent({ ...old, start, end });
      else {
        await removeDayEvent(old);
        await writeDayEvent({ ...old, start, end });
      }
    } catch (e) {
      console.error(e);
      alert("일정 변경에 실패했습니다.");
    }
  };
  const deleteEvent = async (e: EventItem) => {
    if (e.googleImported) return alert("구글에서 가져온 일정은 Google Calendar에서 삭제해주세요.");
    if (!confirm(`'${e.title}' 일정을 삭제할까요?`)) return;
    try {
      await removeDayEvent(e);
      setModal(null);
      flash("일정을 삭제했습니다.");
    } catch (err) {
      console.error(err);
      alert("삭제에 실패했습니다.");
    }
  };
  const registerHomework = async () => {
    if (!homeworkIds.length) return;
    if (schoolOtherSelected && !schoolHomeworkDetail.trim())
      return alert("어떤 학교숙제인지 입력해주세요.");
    if (homeworkEndDate < homeworkStartDate)
      return alert("종료일은 시작일과 같거나 이후로 선택해주세요.");

    const chosen = homeworks
      .filter((h) => homeworkIds.includes(h.id))
      .map((h) =>
        h.id === "school-other" || h.name.replaceAll(" ", "").includes("학교숙제(기타)")
          ? { ...h, name: `학교숙제 · ${schoolHomeworkDetail.trim()}` }
          : h,
      );
    const count = homeworkRepeat === "none" ? 1 : clampRepeatCount(homeworkRepeatCount);
    const occurrenceStarts = homeworkRepeatDates(homeworkStartDate, homeworkRepeat, count, homeworkAlternateRepeat);
    const blockDays = daysBetween(homeworkStartDate, homeworkEndDate);
    const proposed = chosen.flatMap((h) => {
      const seriesId = uid();
      return occurrenceStarts.flatMap((occStart) => {
        const occEnd = shiftDate(occStart, blockDays);
        return dateRange(occStart, occEnd).map((d) => ({
          id: uid(),
          title: `📝 ${h.name}`,
          start: `${d}T00:00:00`,
          end: `${d}T23:59:59`,
          allDay: true,
          memberIds: ["son"] as MemberId[],
          kind: "homework" as const,
          homeworkId: h.id,
          homeworkSeriesId: seriesId,
          homeworkStartDate: occStart,
          homeworkEndDate: occEnd,
          completed: false,
          repeat: homeworkRepeat,
          alternateRepeat: homeworkRepeat !== "none" && homeworkAlternateRepeat,
          repeatCount: count,
        }));
      });
    });

    if (registrationLock.current) return;
    registrationLock.current = true;
    setRegistrationBusy(true);
    try {
      const saved = await registerUniqueEvents(proposed);
      setHomeworkOpen(false);
      setHomeworkIds([]);
      setSchoolHomeworkDetail("");
      setHomeworkStartDate(today);
      setHomeworkEndDate(today);
      setHomeworkRepeat("none");
      setHomeworkAlternateRepeat(false);
      setHomeworkRepeatCount(1);
      alert(registrationSummary(proposed.length, saved));
    } catch (e) {
      console.error(e);
      alert(e instanceof Error ? e.message : "숙제 등록에 실패했습니다.");
    } finally {
      registrationLock.current = false;
      setRegistrationBusy(false);
    }
  };
  const openHomeworkDelete = (e: EventItem) => {
    setHomeworkDeleteTarget(e);
    setHomeworkDeleteOpen(true);
  };
  const deleteHomeworkEvents = async (mode: "one" | "future" | "all") => {
    const target = homeworkDeleteTarget;
    if (!target) return;
    const sameSeries = (x: EventItem) =>
      x.kind === "homework" &&
      x.homeworkId === target.homeworkId &&
      (target.homeworkSeriesId
        ? x.homeworkSeriesId === target.homeworkSeriesId
        : x.homeworkStartDate === target.homeworkStartDate &&
          x.homeworkEndDate === target.homeworkEndDate);
    const candidates = events.filter(sameSeries);
    const targets =
      mode === "one"
        ? candidates.filter((x) => x.id === target.id)
        : mode === "future"
          ? candidates.filter(
              (x) => x.start.slice(0, 10) >= target.start.slice(0, 10),
            )
          : candidates;
    try {
      await Promise.all(targets.map(removeDayEvent));
      setHomeworkDeleteOpen(false);
      setHomeworkDeleteTarget(null);
      setModal(null);
      flash(`${targets.length}개의 숙제를 삭제했습니다.`);
    } catch (err) {
      console.error(err);
      alert("숙제 삭제에 실패했습니다.");
    }
  };
  const memberLabel = (id?: MemberId) =>
    members.find((m) => m.id === id)?.label ?? id ?? "알 수 없음";

  const requestHomeworkApproval = async (e: EventItem) => {
    if (!currentMember) return;
    const existing = approvalRequests.find(
      (r) => r.status === "pending" && r.eventId === e.id,
    );
    if (existing) {
      alert("이미 부모 확인을 요청한 숙제입니다.");
      return;
    }
    const request: HomeworkApproval = {
      id: uid(),
      eventId: e.id,
      homeworkId: e.homeworkId,
      homeworkSeriesId: e.homeworkSeriesId,
      homeworkStartDate: e.homeworkStartDate,
      homeworkEndDate: e.homeworkEndDate,
      title: cleanHomeworkTitle(e.title),
      targetDate: e.start.slice(0, 10),
      requestedAt: new Date().toISOString(),
      requestedBy: currentMember,
      status: "pending",
    };
    await setDoc(
      doc(db, "familyData", FAMILY_ID),
      { approvalRequests: { [request.id]: stripUndefined(request) } },
      { merge: true },
    );

    // 이미 배포되어 있는 일정 푸시 경로를 그대로 사용한다.
    // 다음 1분 시점의 숨김 알림 이벤트를 부모 계정 대상으로 만들어 백그라운드 푸시를 보낸다.
    const pushAt = new Date(Date.now() + 60000);
    const alertEvent: EventItem = {
      id: `approval_alert_${request.id}`,
      title: `✅ 부모 확인 필요 · ${request.title}`,
      start: dateTime(pushAt),
      end: dateTime(new Date(pushAt.getTime() + 5 * 60000)),
      memberIds: ["me", "wife"],
      kind: "approval-alert",
      memo: `강천이 ${request.targetDate} 숙제를 미리 완료하려고 합니다. 앱에서 승인 또는 거절해 주세요.`,
      alarmMinutes: [0 as Alarm],
      familyId: FAMILY_ID,
    };
    await writeDayEvent(alertEvent);
    alert("오늘 기준 이틀 이후의 숙제라 부모 확인이 필요합니다. 아빠·엄마에게 승인 요청을 보냈습니다.");
  };

  const decideHomeworkApproval = async (
    request: HomeworkApproval,
    approve: boolean,
  ) => {
    if (currentMember !== "me" && currentMember !== "wife") return;
    const now = new Date();
    const familyRef = doc(db, "familyData", FAMILY_ID);
    try {
      await runTransaction(db, async (transaction) => {
        const familySnap = await transaction.get(familyRef);
        const familyData = familySnap.data() as Partial<FamilyDoc> | undefined;
        const current = familyData?.approvalRequests?.[request.id];
        if (!current || current.status !== "pending")
          throw new Error("이미 다른 보호자가 처리한 요청입니다.");

        const startDate = current.homeworkStartDate ?? current.targetDate;
        const endDate = current.homeworkEndDate ?? current.targetDate;
        const dates = [...new Set(dateRange(startDate, endDate))];
        const refs = dates.map((d) => doc(db, "scheduleDays", dayId(d)));
        const snaps = await Promise.all(refs.map((ref) => transaction.get(ref)));

        if (approve) {
          let changed = 0;
          snaps.forEach((snap, index) => {
            if (!snap.exists()) return;
            const rows = Object.values((snap.data() as DayDoc).events ?? {});
            rows.forEach((item) => {
              const same =
                item.kind === "homework" &&
                item.homeworkId === current.homeworkId &&
                (current.homeworkSeriesId
                  ? item.homeworkSeriesId === current.homeworkSeriesId &&
                    item.homeworkStartDate === startDate &&
                    item.homeworkEndDate === endDate
                  : item.id === current.eventId);
              if (!same || item.completed) return;
              transaction.update(
                refs[index],
                new FieldPath("events", eventFieldKey(item.id)),
                stripUndefined({
                  ...item,
                  title: `✅ ${cleanHomeworkTitle(item.title)}`,
                  completed: true,
                  completedAt: current.requestedAt,
                  completedBy: current.requestedBy,
                  approvedAt: now.toISOString(),
                  approvedBy: currentMember,
                }),
              );
              changed++;
            });
          });
          if (!changed) throw new Error("승인할 숙제 데이터를 찾지 못했습니다.");
        }

        transaction.update(
          familyRef,
          new FieldPath("approvalRequests", request.id),
          stripUndefined({
            ...current,
            status: approve ? "approved" : "rejected",
            decidedAt: now.toISOString(),
            decidedBy: currentMember,
          }),
        );
        const alertDate = dateKey(new Date(new Date(current.requestedAt).getTime() + 60000));
        transaction.update(
          doc(db, "scheduleDays", dayId(alertDate)),
          new FieldPath("events", eventFieldKey(`approval_alert_${request.id}`)),
          deleteField(),
        );
      });
      setApprovalOpen(false);
      flash(approve ? "숙제 완료를 승인했습니다." : "숙제 완료 요청을 거절했습니다.");
    } catch (err) {
      console.error(err);
      alert(err instanceof Error ? err.message : "부모 확인 처리에 실패했습니다.");
    }
  };

  const completeHomework = async (e: EventItem) => {
    if (e.completed) return;
    if (
      currentMember === "son" &&
      e.start.slice(0, 10) >= shiftDate(today, 2)
    ) {
      try {
        await requestHomeworkApproval(e);
      } catch (err) {
        console.error(err);
        alert("부모 확인 요청을 저장하지 못했습니다.");
      }
      return;
    }
    const now = new Date();
    const clickedDate = e.start.slice(0, 10);
    const startDate = e.homeworkStartDate ?? clickedDate;
    const endDate = e.homeworkEndDate ?? clickedDate;
    const dates = [...new Set([...dateRange(startDate, endDate), clickedDate])];
    try {
      const snaps = await Promise.all(
        dates.map((d) => getDoc(doc(db, "scheduleDays", dayId(d)))),
      );
      const batch = writeBatch(db);
      const byDate = new Map<string, Record<string, EventItem>>();
      let count = 0;
      snaps.forEach((s) => {
        if (!s.exists()) return;
        const data = s.data() as DayDoc;
        Object.values(data.events ?? {}).forEach((x) => {
          const sameHomework =
            x.kind === "homework" &&
            x.homeworkId === e.homeworkId &&
            !x.completed;
          const sameBlock = e.homeworkSeriesId
            ? x.homeworkSeriesId === e.homeworkSeriesId &&
              x.homeworkStartDate === startDate &&
              x.homeworkEndDate === endDate
            : (x.homeworkStartDate === startDate &&
                x.homeworkEndDate === endDate) ||
              x.id === e.id;
          if (sameHomework && sameBlock) {
            const next = stripUndefined({
              ...x,
              title: `✅ ${cleanHomeworkTitle(x.title)}`,
              completed: true,
              completedAt: now.toISOString(),
              completedBy: currentMember ?? undefined,
            });
            const map = byDate.get(s.id) ?? {};
            map[eventFieldKey(x.id)] = next;
            byDate.set(s.id, map);
            count++;
          }
        });
      });
      if (!count) {
        const clickedSnap = snaps.find((s) => s.id === clickedDate);
        const clickedItem = clickedSnap?.exists()
          ? Object.values((clickedSnap.data() as DayDoc).events ?? {}).find(
              (x) => x.id === e.id && x.kind === "homework" && !x.completed,
            )
          : undefined;
        if (clickedItem && clickedSnap) {
          const next = stripUndefined({
            ...clickedItem,
            title: `✅ ${cleanHomeworkTitle(clickedItem.title)}`,
            completed: true,
            completedAt: now.toISOString(),
              completedBy: currentMember ?? undefined,
          });
          byDate.set(clickedDate, { [eventFieldKey(clickedItem.id)]: next });
          count = 1;
        }
      }
      if (!count) throw new Error("완료할 숙제 데이터를 찾지 못했습니다.");
      const record: EventItem = {
        id: uid(),
        title: `✅ 숙제 완료 · ${cleanHomeworkTitle(e.title)}`,
        start: dateTime(now),
        end: dateTime(new Date(now.getTime() + 900000)),
        memberIds: ["son"],
        kind: "homework-complete",
        homeworkId: e.homeworkId,
        homeworkSeriesId: e.homeworkSeriesId,
        homeworkStartDate: startDate,
        homeworkEndDate: endDate,
      };
      const recordDate = record.start.slice(0, 10);
      const recordMap = byDate.get(recordDate) ?? {};
      recordMap[eventFieldKey(record.id)] = record;
      byDate.set(recordDate, recordMap);
      byDate.forEach((map, date) => {
        const cleaned = Object.fromEntries(
          Object.entries(map).map(([key, item]) => [
            key,
            stripUndefined({
              ...item,
              familyId: FAMILY_ID,
              createdBy: item.createdBy ?? auth.currentUser?.uid ?? "",
            }),
          ]),
        );
        batch.set(
          doc(db, "scheduleDays", dayId(date)),
          { date, events: cleaned },
          { merge: true },
        );
      });
      await batch.commit();
      setModal(null);
      flash(
        count > 1
          ? `${count}일치 숙제를 함께 완료했습니다.`
          : "숙제를 완료했습니다.",
      );
    } catch (err) {
      console.error("completeHomework failed", err);
      alert(
        `숙제 완료 저장에 실패했습니다. 저장 중 오류가 발생해 아무 변경도 저장하지 않았습니다. ${err instanceof Error ? err.message : "Firebase 저장 오류"}`,
      );
    }
  };
  const undoHomework = async (e: EventItem) => {
    if (!e.completed) return;
    const clickedDate = e.start.slice(0, 10);
    const hasSeriesRange = !!(e.homeworkStartDate && e.homeworkEndDate);
    const startDate = e.homeworkStartDate ?? clickedDate;
    const endDate = e.homeworkEndDate ?? clickedDate;
    const seriesDates = hasSeriesRange
      ? dateRange(startDate, endDate)
      : [clickedDate];
    const completedDate = e.completedAt
      ? e.completedAt.slice(0, 10)
      : clickedDate;
    const dates = [...new Set([...seriesDates, completedDate])];
    try {
      const snaps = await Promise.all(
        dates.map((d) => getDoc(doc(db, "scheduleDays", dayId(d)))),
      );
      const batch = writeBatch(db);
      let count = 0;
      snaps.forEach((snap) => {
        if (!snap.exists()) return;
        const ref = doc(db, "scheduleDays", dayId(snap.id));
        const data = snap.data() as DayDoc;
        Object.values(data.events ?? {}).forEach((item) => {
          const sameCompletedHomework =
            item.kind === "homework" &&
            item.homeworkId === e.homeworkId &&
            !!item.completed &&
            (hasSeriesRange
              ? item.homeworkStartDate === startDate &&
                item.homeworkEndDate === endDate
              : item.id === e.id ||
                (!item.homeworkStartDate &&
                  !item.homeworkEndDate &&
                  item.start.slice(0, 10) === clickedDate));
          if (sameCompletedHomework) {
            const next = stripUndefined({
              ...item,
              title: `📝 ${cleanHomeworkTitle(item.title)}`,
              completed: false,
              completedAt: undefined,
              completedBy: undefined,
              approvedAt: undefined,
              approvedBy: undefined,
            });
            batch.update(
              ref,
              new FieldPath("events", eventFieldKey(item.id)),
              next,
            );
            count++;
            return;
          }
          const sameCompletionRecord =
            item.kind === "homework-complete" &&
            item.homeworkId === e.homeworkId &&
            (hasSeriesRange
              ? item.homeworkStartDate === startDate &&
                item.homeworkEndDate === endDate
              : item.start.slice(0, 10) === clickedDate);
          if (sameCompletionRecord) {
            batch.update(
              ref,
              new FieldPath("events", eventFieldKey(item.id)),
              deleteField(),
            );
          }
        });
      });
      if (!count) throw new Error("되돌릴 완료 숙제를 찾지 못했습니다.");
      await batch.commit();
      setModal(null);
      flash("숙제 완료를 되돌렸습니다.");
    } catch (err) {
      console.error("undoHomework failed", err);
      alert(
        `숙제 완료 되돌리기에 실패했습니다. ${err instanceof Error ? err.message : "Firebase 저장 오류"}`,
      );
    }
  };
  const saveFamilyData = async (
    nextHomeworks: Homework[],
    nextNotices: Notice[],
  ) =>
    setDoc(
      doc(db, "familyData", FAMILY_ID),
      {
        homeworks: nextHomeworks,
        notices: nextNotices.slice(0, 50),
        legacyMigrated: true,
      },
      { merge: true },
    );
  const addHomework = async () => {
    const n = homeworkName.trim();
    if (!n) return;
    if (homeworks.some((h) => h.name === n))
      return alert("이미 등록된 숙제입니다.");
    try {
      const next = [...homeworks, { id: uid(), name: n, familyId: FAMILY_ID }];
      await saveFamilyData(next, notices);
      setHomeworks(next.sort((a, b) => a.name.localeCompare(b.name, "ko")));
      setHomeworkName("");
    } catch (e) {
      console.error(e);
    }
  };
  const updateHomework = async () => {
    if (!editing) return;
    const n = homeworkName.trim();
    if (!n) return;
    const next = homeworks.map((h) =>
      h.id === editing.id ? { ...editing, name: n, familyId: FAMILY_ID } : h,
    );
    await saveFamilyData(next, notices);
    setHomeworks(next.sort((a, b) => a.name.localeCompare(b.name, "ko")));
    setEditing(null);
    setHomeworkName("");
  };
  const deleteHomework = async (h: Homework) => {
    if (!confirm(`'${h.name}' 숙제 항목을 삭제할까요?`)) return;
    const next = homeworks.filter((x) => x.id !== h.id);
    await saveFamilyData(next, notices);
    setHomeworks(next);
    setHomeworkIds((p) => p.filter((x) => x !== h.id));
  };
  const saveNotice = async () => {
    if (!memoTitle.trim() && !memoBody.trim()) return;
    const n: Notice = {
      id: uid(),
      title: memoTitle.trim() || "가족 메모",
      body: memoBody.trim(),
      createdAt: new Date().toISOString(),
      createdBy: currentMember,
      familyId: FAMILY_ID,
    };
    const next = [n, ...notices].slice(0, 50);
    await saveFamilyData(homeworks, next);
    setNotices(next);
    setMemoTitle("");
    setMemoBody("");
    flash("가족 메모를 저장했습니다.");
  };
  const runGoogleSync = async () => {
    if (googleSyncBusy) return;
    setGoogleSyncBusy(true);
    setGoogleSyncStatus("Google Calendar 일정을 확인하고 있습니다.");
    try {
      const r = await syncGoogleFamilyCalendar();
      setGoogleSyncStatus(`완료: 추가 ${r.added}건 · 수정 ${r.updated}건 · 삭제 ${r.removed}건 · 변경 없음 ${r.unchanged}건 (캘린더 ${r.calendars}개)`);
    } catch (e) {
      console.error("Google calendar sync failed", e);
      setGoogleSyncStatus(`동기화 실패: ${e instanceof Error ? e.message : "알 수 없는 오류"}`);
    } finally { setGoogleSyncBusy(false); }
  };
  const requestNotifications = async () => {
    if (!("Notification" in window))
      return alert("이 브라우저는 알림을 지원하지 않습니다.");
    if (!currentMember) return alert("로그인한 가족 구성원을 확인하지 못했습니다.");
    try {
      await registerPushForMember(currentMember);
      flash("알림 권한과 백그라운드 푸시가 등록되었습니다.");
    } catch (error) {
      console.error(error);
      const p = await Notification.requestPermission();
      if (p === "granted")
        flash("브라우저 알림은 허용됐지만 백그라운드 푸시 등록은 확인이 필요합니다.");
      else flash("알림 권한이 허용되지 않았습니다.");
    }
  };
  const testNotification = () => {
    if (!("Notification" in window) || Notification.permission !== "granted")
      return alert("먼저 알림 권한을 허용해주세요.");
    new Notification("우리 가족 스케줄러", {
      body: "알림 테스트입니다. 현재 로그인한 가족 구성원에게 표시됩니다.",
    });
  };
  const runSearch = async (value = search) => {
    const term = value.trim();
    if (!term) return;
    setSearch(term);
    setSearchOpen(true);
    setSearchLoading(true);
    setSearchError("");
    try {
      const snap = await getDocs(collection(db, "scheduleDays"));
      const needle = term.toLocaleLowerCase("ko-KR");
      const rows = snap.docs
        .flatMap((d) => Object.values((d.data() as DayDoc).events ?? {}))
        .filter((e) => e.kind !== "approval-alert")
        .filter((e) => {
          const family = e.memberIds
            .map((id) => members.find((m) => m.id === id)?.label ?? "")
            .join(" ");
          return `${e.start.slice(0, 10)} ${e.title} ${e.location ?? ""} ${e.memo ?? ""} ${family}`
            .toLocaleLowerCase("ko-KR")
            .includes(needle);
        })
        .sort((a, b) => a.start.localeCompare(b.start));
      setSearchResults(rows);
    } catch (error) {
      console.error(error);
      setSearchError("검색 결과를 불러오지 못했습니다.");
    } finally {
      setSearchLoading(false);
    }
  };
  const highlightSearch = (text: string) => {
    const term = search.trim();
    if (!term) return text;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return (
      <>
        {text
          .split(new RegExp(`(${escaped})`, "gi"))
          .map((part, i) =>
            part.toLocaleLowerCase("ko-KR") ===
            term.toLocaleLowerCase("ko-KR") ? (
              <mark key={i}>{part}</mark>
            ) : (
              part
            ),
          )}
      </>
    );
  };
  useEffect(() => {
    if (!currentMember || Notification.permission !== "granted") return;
    const tick = () => {
      const now = Date.now();
      events.forEach((e) => {
        if (
          e.kind === "homework" ||
          e.kind === "homework-complete" ||
          !e.alarmMinutes?.length ||
          !e.memberIds.includes(currentMember)
        )
          return;
        const start = new Date(e.start).getTime();
        const diff = Math.round((start - now) / 60000);
        e.alarmMinutes.forEach((min) => {
          const key = `family-alarm-${e.id}-${min}-${e.start}`;
          if (diff >= min && diff < min + 1 && !localStorage.getItem(key)) {
            localStorage.setItem(key, "1");
            new Notification(e.kind === "approval-alert" ? e.title : `📅 ${e.title}`, {
              body:
                e.kind === "approval-alert"
                  ? (e.memo ?? "숙제 완료 승인 또는 거절이 필요합니다.")
                  : `${min}분 후 일정이 시작됩니다.${e.location ? ` 장소: ${e.location}` : ""}`,
            });
          }
        });
      });
    };
    tick();
    const t = setInterval(tick, 30000);
    return () => clearInterval(t);
  }, [events, currentMember]);
  const today = dateKey(new Date());
  const todayEvents = events
    .filter(
      (e) =>
        eventOverlapsRange(e, today, shiftDate(today, 1)) &&
        e.kind !== "homework-complete" &&
        e.kind !== "approval-alert" &&
        e.memberIds.some((m) => selected.includes(m)),
    )
    .sort((a, b) => a.start.localeCompare(b.start));
  const todayHomework = events.filter(
    (e) => e.start.slice(0, 10) === today && e.kind === "homework",
  );
  const completedHomework = events.filter(
    (e) => e.kind === "homework" && e.completed,
  );
  const last30 = events.filter(
    (e) =>
      e.start.slice(0, 10) >= dateKey(new Date(Date.now() - 30 * 86400000)) &&
      e.kind === "event",
  );
  const memberCounts = members.map((m) => ({
    m,
    count: events.filter(
      (e) => e.kind === "event" && e.memberIds.includes(m.id),
    ).length,
  }));
  const datesSet = (info: DatesSetArg) => {
    const s = new Date(info.start);
    const e = new Date(info.end);
    setRange({ start: dateKey(s), end: dateKey(e) });
  };
  const sonHomeworkView = currentMember === "son" && modal?.kind === "homework";
  const closeBackdrop = (
    e: React.MouseEvent<HTMLDivElement>,
    close: () => void,
  ) => {
    if (e.target === e.currentTarget) close();
  };
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          📅 <strong>우리 가족 스케줄러</strong>
        </div>
        <div className="top-actions">
          <button onClick={() => setTodayOpen((p) => !p)}>📌 오늘</button>
          <button onClick={() => setNoticeOpen((p) => !p)}>📣 가족 메모</button>
          <button onClick={() => setStatsOpen((p) => !p)}>📊 통계</button>
          <button
            className="spelling-top-icon"
            type="button"
            title="매일 학습"
            aria-label="매일 학습"
            onClick={() => setSpellingOpen(true)}
          >
            🔤
          </button>
          <button
            onClick={() => {
              setHomeworkStartDate(today);
              setHomeworkEndDate(today);
              setHomeworkRepeat("none");
              setHomeworkRepeatCount(1);
              setHomeworkIds([]);
              setManageOpen(false);
              setHomeworkOpen(true);
            }}
          >
            📝 숙제 체크
          </button>
          {(currentMember === "me" || currentMember === "wife") &&
            approvalRequests.some((r) => r.status === "pending") && (
              <button onClick={() => setApprovalOpen(true)}>
                ✅ 부모 확인 ({approvalRequests.filter((r) => r.status === "pending").length})
              </button>
            )}
          <button
            className="add-btn"
            onClick={() =>
              setModal({
                id: uid(),
                title: "",
                start: dateTime(new Date()),
                end: dateTime(new Date(Date.now() + 3600000)),
                memberIds: currentMember ? [currentMember] : ["me"],
                kind: "event",
                repeat: "none",
                repeatCount: 1,
                alarmMinutes: [10],
              })
            }
          >
            ＋ 일정 추가
          </button>
          {currentMember === "me" && (
            <button
              className="add-btn"
              disabled={googleSyncBusy}
              onClick={() => void runGoogleSync()}
              title="Google Calendar 공개 일정 중 제목에 가족이 포함된 일정 동기화"
            >
              {googleSyncBusy ? "동기화 중…" : "↻ Google 동기화"}
            </button>
          )}
          <button onClick={() => setSettingsOpen(true)}>⚙️</button>
        </div>
      </header>
      {currentMember === "me" && googleSyncStatus && <div role="status" style={{padding:"6px 14px",fontSize:"13px"}}>{googleSyncStatus}</div>}
      <div className="toolbar">
        <div className="filters">
          <strong>가족</strong>
          {members.map((m) => (
            <label className="member-filter" key={m.id}>
              <input
                type="checkbox"
                checked={selected.includes(m.id)}
                onChange={() =>
                  setSelected((p) =>
                    p.includes(m.id)
                      ? p.filter((x) => x !== m.id)
                      : [...p, m.id],
                  )
                }
              />
              <span style={{ color: m.color }}>
                {m.icon} {m.label}
              </span>
            </label>
          ))}
        </div>
        <form
          className="search-box"
          onSubmit={(e) => {
            e.preventDefault()
            void runSearch()
          }}
        >
          🔍
          <input
            value={search}
            onFocus={selectAllText}
            onClick={selectAllText}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="일정·장소·메모 검색"
          />
          <button type="submit" className="search-submit">검색</button>
          {search && <button type="button" onClick={() => setSearch("")}>×</button>}
        </form>
      </div>
      {(dataLoading || syncError) && (
        <div className={syncError ? "status error" : "status"}>
          {dataLoading
            ? "☁️ Firebase에서 가족 데이터를 불러오는 중..."
            : `⚠️ ${syncError}`}
        </div>
      )}
      <main className="calendar-wrap">
        <FullCalendar
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
          initialView="timeGridWeek"
          locale={koLocale}
          height="calc(100vh - 150px)"
          headerToolbar={{
            left: "prev,next today",
            center: "title",
            right: "dayGridMonth,timeGridWeek,timeGridDay",
          }}
          buttonText={{ today: "오늘", month: "월", week: "주", day: "일" }}
          events={calendarEvents}
          editable
          selectable
          dateClick={addSchedule}
          eventClick={clickEvent}
          dayCellContent={(arg) => {
            const lunar = solarToLunar(dateKey(arg.date));
            return <><span>{arg.dayNumberText}</span>{lunar && <small className="lunar-day">음 {lunar.month}/{lunar.day}{lunar.intercalation ? " 윤" : ""}</small>}</>;
          }}
          datesSet={datesSet}
          eventDrop={(a) =>
            a.event.start &&
            void changeEvent(
              a.event.id,
              dateTime(a.event.start),
              a.event.end ? dateTime(a.event.end) : undefined,
            )
          }
          eventResize={(a) =>
            a.event.start &&
            void changeEvent(
              a.event.id,
              dateTime(a.event.start),
              a.event.end ? dateTime(a.event.end) : undefined,
            )
          }
          nowIndicator
          allDaySlot
          weekends={true}
        />
      </main>
      {todayOpen && (
        <div className="side-panel">
          <div className="panel-head">
            <h2>📌 오늘</h2>
            <button onClick={() => setTodayOpen(false)}>×</button>
          </div>
          <div className="today-columns">
            {members
              .filter((m) => selected.includes(m.id))
              .map((m) => (
                <section key={m.id}>
                  <h3 style={{ color: m.color }}>
                    {m.icon} {m.label}
                  </h3>
                  {todayEvents
                    .filter((e) => e.memberIds.includes(m.id))
                    .map((e) => (
                      <button
                        className="today-item"
                        key={e.id}
                        onClick={() => {
                          setTodayOpen(false);
                          setModal(e);
                        }}
                      >
                        <b>
                          {e.kind === "homework"
                            ? "종일"
                            : e.start.slice(11, 16)}
                        </b>
                        <span>{e.title}</span>
                      </button>
                    ))}
                  {!todayEvents.some((e) => e.memberIds.includes(m.id)) && (
                    <small>오늘 일정 없음</small>
                  )}
                </section>
              ))}
          </div>
          <div className="today-homework">
            <b>📝 오늘 숙제</b>
            <span>
              {todayHomework.length
                ? `${todayHomework.filter((x) => x.completed).length}/${todayHomework.length} 완료`
                : "없음"}
            </span>
          </div>
          {notices[0] && (
            <div className="mini-notice">
              <b>📣 최근 가족 메모</b>
              <div>{notices[0].title}</div>
              <small>{notices[0].body}</small>
            </div>
          )}
        </div>
      )}
      {noticeOpen && (
        <div className="side-panel">
          <div className="panel-head">
            <h2>📣 가족 메모 / 공지</h2>
            <button onClick={() => setNoticeOpen(false)}>×</button>
          </div>
          <input
            className="wide-input"
            value={memoTitle}
            onFocus={selectAllText}
            onClick={selectAllText}
            onChange={(e) => setMemoTitle(e.target.value)}
            placeholder="제목"
          />
          <textarea
            className="wide-input"
            value={memoBody}
            onFocus={selectAllText}
            onClick={selectAllText}
            onChange={(e) => setMemoBody(e.target.value)}
            placeholder="가족에게 남길 메모나 공지를 입력하세요"
          />
          <button className="save-btn wide" onClick={saveNotice}>
            저장
          </button>
          <div className="notice-list">
            {notices.map((n) => (
              <article key={n.id}>
                <b>{n.title}</b>
                <small>{new Date(n.createdAt).toLocaleString("ko-KR")}</small>
                <p>{n.body}</p>
              </article>
            ))}
          </div>
        </div>
      )}
      {statsOpen && (
        <div className="side-panel">
          <div className="panel-head">
            <h2>📊 가족 통계</h2>
            <button onClick={() => setStatsOpen(false)}>×</button>
          </div>
          <div className="stat-grid">
            <div>
              <b>{last30.length}</b>
              <span>최근 30일 일정</span>
            </div>
            <div>
              <b>{todayEvents.length}</b>
              <span>오늘 일정</span>
            </div>
            <div>
              <b>
                {todayHomework.length
                  ? Math.round(
                      (todayHomework.filter((x) => x.completed).length /
                        todayHomework.length) *
                        100,
                    )
                  : 0}
                %
              </b>
              <span>오늘 숙제 완료율</span>
            </div>
            <div>
              <b>{completedHomework.length}</b>
              <span>누적 완료 숙제</span>
            </div>
          </div>
          <h3>구성원별 일정 수</h3>
          {memberCounts.map((x) => (
            <div className="bar-row" key={x.m.id}>
              <span>
                {x.m.icon} {x.m.label}
              </span>
              <strong>{x.count}</strong>
            </div>
          ))}
        </div>
      )}
      {approvalOpen && (
        <div className="modal-backdrop" onClick={(e) => closeBackdrop(e, () => setApprovalOpen(false))}>
          <div className="modal homework-modal">
            <div className="modal-header">
              <h2>✅ 부모 확인</h2>
              <button onClick={() => setApprovalOpen(false)}>×</button>
            </div>
            <div className="notice-list">
              {approvalRequests.filter((r) => r.status === "pending").map((r) => (
                <article key={r.id}>
                  <b>{r.title}</b>
                  <small>
                    숙제일 {r.targetDate} · 요청 {new Date(r.requestedAt).toLocaleString("ko-KR")} · {memberLabel(r.requestedBy)}
                  </small>
                  <p>오늘 기준 이틀 이후 숙제를 미리 완료하려는 요청입니다.</p>
                  <div className="setting-actions">
                    <button className="save-btn" onClick={() => void decideHomeworkApproval(r, true)}>OK · 완료 승인</button>
                    <button onClick={() => void decideHomeworkApproval(r, false)}>거절</button>
                  </div>
                </article>
              ))}
              {!approvalRequests.some((r) => r.status === "pending") && <p>대기 중인 부모 확인 요청이 없습니다.</p>}
            </div>
          </div>
        </div>
      )}
      {settingsOpen && (
        <div
          className="modal-backdrop"
          onClick={(e) => closeBackdrop(e, () => setSettingsOpen(false))}
        >
          <div className="modal">
            <div className="modal-header">
              <h2>⚙️ 알림 / 앱 설정</h2>
              <button onClick={() => setSettingsOpen(false)}>×</button>
            </div>
            {currentMember === "me" && <section className="setting-note" aria-label="Google Calendar 동기화">
              <h3>Google Calendar 수동 동기화</h3>
              <p>연결 계정: lhj21025@gmail.com</p>
              <p>모든 캘린더에서 기본 공개 또는 전체 공개 일정 중 제목에 <b>[가족]</b>이 있거나 <b>[안민초]</b>로 시작하는 일정을 가져옵니다. 제목에서 [가족]만 지웁니다. 구글 일정은 읽기 전용입니다.</p>
              <div className="setting-actions">
                <button className="save-btn" disabled={googleSyncBusy} onClick={() => void runGoogleSync()}>{googleSyncBusy ? "동기화 중…" : "Google 일정 동기화"}</button>
              </div>
              {googleSyncStatus && <p role="status">{googleSyncStatus}</p>}
            </section>}
            <p className="setting-note">
              일정의 알림 대상은 <b>일정 등록 화면에서 선택한 가족 구성원</b>
              으로 저장됩니다. 현재 로그인한 구성원의 기기에서 브라우저 알림을
              받을 수 있습니다.
            </p>
            <div className="setting-actions">
              <button onClick={requestNotifications}>🔔 알림 권한 허용</button>
              <button onClick={testNotification}>테스트 알림</button>
            </div>
            <p className="setting-note">
              알림 권한을 허용하면 FCM 백그라운드 푸시도 등록됩니다. 부모 확인 요청과 일정 알림을
              앱이 닫혀 있을 때도 받을 수 있습니다.
            </p>
            <button
              className="save-btn wide"
              onClick={() => setSettingsOpen(false)}
            >
              닫기
            </button>
          </div>
        </div>
      )}
      {searchOpen && (
        <div className="search-results-page">
          <div className="search-results-head">
            <button className="search-back" onClick={() => setSearchOpen(false)}>←</button>
            <form onSubmit={(e) => { e.preventDefault(); void runSearch() }}>
              <span>🔍</span>
              <input value={search} onChange={(e) => setSearch(e.target.value)} autoFocus />
              <button type="submit">검색</button>
            </form>
            <button className="search-close" onClick={() => setSearchOpen(false)}>×</button>
          </div>
          <div className="search-results-summary">
            <strong>‘{search}’ 검색 결과</strong>
            {!searchLoading && !searchError && <span>{searchResults.length}개</span>}
          </div>
          {searchLoading ? <div className="search-empty">전체 일정을 검색하는 중…</div>
            : searchError ? <div className="search-empty error">{searchError}</div>
            : searchResults.length === 0 ? <div className="search-empty">일치하는 일정이 없습니다.</div>
            : <div className="search-table-wrap"><table className="search-table">
                <thead><tr><th>년</th><th>월</th><th>일</th><th>시간</th><th>제목</th><th>설명</th><th>가족</th></tr></thead>
                <tbody>{searchResults.map((item) => {
                  const date=item.start.slice(0,10).split('-');
                  const description=[item.location,item.memo].filter(Boolean).join(' · ')||'-';
                  const family=item.memberIds.map(id=>members.find(m=>m.id===id)).filter(Boolean);
                  return <tr key={`${item.start}-${item.id}`} onClick={()=>{setSearchOpen(false);setModal(item)}}>
                    <td data-label="년">{date[0]}</td><td data-label="월">{date[1]}</td><td data-label="일">{date[2]}</td>
                    <td data-label="시간">{item.allDay?'종일':item.start.slice(11,16)}</td>
                    <td data-label="제목"><b>{highlightSearch(item.title)}</b></td>
                    <td data-label="설명">{highlightSearch(description)}</td>
                    <td data-label="가족">{family.map(m=><span key={m!.id} title={m!.label}>{m!.icon}</span>)}</td>
                  </tr>
                })}</tbody>
              </table></div>}
        </div>
      )}
      {notice && <div className="toast">✓ {notice}</div>}
      {spellingOpen && currentMember && (
        <SpellingQuiz key={quizEntryKey} member={currentMember} fromReminder={quizFromReminder} initialTarget={quizTarget}
          close={() => { setSpellingOpen(false); setQuizFromReminder(false); setQuizTarget(null); }} />
      )}
      {homeworkOpen && (
        <div
          className="modal-backdrop"
          onClick={(e) => closeBackdrop(e, () => setHomeworkOpen(false))}
        >
          <div className="modal homework-modal">
            <div className="modal-header">
              <h2>📝 숙제 체크</h2>
              <button onClick={() => setHomeworkOpen(false)}>×</button>
            </div>
            <div className="form-grid">
              <label>
                시작일
                <input
                  type="date"
                  value={homeworkStartDate}
                  onChange={(e) => {
                    setHomeworkStartDate(e.target.value);
                    if (homeworkEndDate < e.target.value)
                      setHomeworkEndDate(e.target.value);
                  }}
                />
              </label>
              <label>
                종료일
                <input
                  type="date"
                  value={homeworkEndDate}
                  min={homeworkStartDate}
                  onChange={(e) => setHomeworkEndDate(e.target.value)}
                />
              </label>
              <label>
                반복
                <select
                  value={homeworkRepeat}
                  onChange={(e) => {
                    const r = e.target.value as Repeat;
                    setHomeworkRepeat(r);
                    if (r === "none") setHomeworkAlternateRepeat(false);
                    setHomeworkRepeatCount(
                      r === "none" ? 1 : Math.max(2, homeworkRepeatCount),
                    );
                  }}
                >
                  <option value="none">반복 안 함</option>
                  <option value="daily">매일</option>
                  <option value="weekdays">평일</option>
                  <option value="weekly">매주</option>
                  <option value="monthly">매월</option>
                </select>
              </label>
              {homeworkRepeat !== "none" && (
                <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <input type="checkbox" style={{ width: "auto" }} checked={homeworkAlternateRepeat}
                    onChange={(e) => setHomeworkAlternateRepeat(e.target.checked)} />
                  격주
                  <span className="field-hint">{alternateRepeatHint(homeworkRepeat)}</span>
                </label>
              )}
              <label>
                반복 횟수
                <select
                  disabled={homeworkRepeat === "none"}
                  value={
                    [2, 3, 5, 10, 20, 30, 60].includes(homeworkRepeatCount)
                      ? homeworkRepeatCount
                      : "custom"
                  }
                  onChange={(e) => {
                    if (e.target.value !== "custom")
                      setHomeworkRepeatCount(Number(e.target.value));
                  }}
                >
                  <option value={2}>2회</option>
                  <option value={3}>3회</option>
                  <option value={5}>5회</option>
                  <option value={10}>10회</option>
                  <option value={20}>20회</option>
                  <option value={30}>30회</option>
                  <option value={60}>60회</option>
                  <option value="custom">직접 입력</option>
                </select>
              </label>
              <label>
                횟수 직접 입력
                <input
                  type="number"
                  min="1"
                  max="365"
                  disabled={homeworkRepeat === "none"}
                  value={homeworkRepeat === "none" ? 1 : homeworkRepeatCount}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) =>
                    setHomeworkRepeatCount(
                      clampRepeatCount(Number(e.target.value) || 1),
                    )
                  }
                />
              </label>
            </div>
            <p className="field-hint">
              {homeworkRepeat === "none"
                ? `선택한 기간(${homeworkStartDate} ~ ${homeworkEndDate})을 한 묶음으로 등록합니다.`
                : `선택한 기간을 한 묶음으로 하여 ${homeworkRepeatCount}회 반복 등록합니다.`}{" "}
              같은 묶음 안에서는 어느 날짜에서 완료해도 전체가 함께 완료됩니다.
            </p>
            <div className="homework-card-grid">
              {homeworks.map((h) => (
                <button
                  type="button"
                  key={h.id}
                  className={
                    homeworkIds.includes(h.id)
                      ? "homework-card selected"
                      : "homework-card"
                  }
                  onClick={() =>
                    setHomeworkIds((p) =>
                      p.includes(h.id)
                        ? p.filter((x) => x !== h.id)
                        : [...p, h.id],
                    )
                  }
                >
                  <span>{homeworkIds.includes(h.id) ? "☑️" : "⬜"}</span>
                  {h.name}
                </button>
              ))}
            </div>
            {schoolOtherSelected && (
              <label className="school-homework-detail">
                어떤 학교숙제인가요?
                <input
                  autoFocus
                  value={schoolHomeworkDetail}
                  onChange={(e) => setSchoolHomeworkDetail(e.target.value)}
                  placeholder="예: 과학 준비물 조사, 수학 익힘책 20쪽"
                />
              </label>
            )}
            <div className="homework-modal-actions">
              <button className="save-btn" disabled={registrationBusy} onClick={registerHomework}>
                선택한 숙제 등록
              </button>
              <button onClick={() => setManageOpen((p) => !p)}>
                숙제 항목 관리
              </button>
            </div>
            {manageOpen && (
              <div className="homework-manage">
                <div className="homework-add-row">
                  <input
                    value={homeworkName}
                    onFocus={selectAllText}
                    onClick={selectAllText}
                    onChange={(e) => setHomeworkName(e.target.value)}
                    placeholder="새 숙제 이름"
                  />
                  <button onClick={editing ? updateHomework : addHomework}>
                    {editing ? "수정" : "추가"}
                  </button>
                </div>
                {homeworks.map((h) => (
                  <div className="homework-row" key={h.id}>
                    <span>{h.name}</span>
                    <span>
                      <button
                        onClick={() => {
                          setEditing(h);
                          setHomeworkName(h.name);
                        }}
                      >
                        수정
                      </button>
                      <button onClick={() => deleteHomework(h)}>삭제</button>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
      {homeworkDeleteOpen && homeworkDeleteTarget && (
        <div
          className="modal-backdrop homework-delete-backdrop"
          onClick={(e) =>
            closeBackdrop(e, () => {
              setHomeworkDeleteOpen(false);
              setHomeworkDeleteTarget(null);
            })
          }
        >
          <div className="modal small-modal">
            <div className="modal-header">
              <h2>🗑 숙제 삭제</h2>
              <button
                onClick={() => {
                  setHomeworkDeleteOpen(false);
                  setHomeworkDeleteTarget(null);
                }}
              >
                ×
              </button>
            </div>
            <p>
              <b>
                {homeworkDeleteTarget.title
                  .replace(/^📝\s*/, "")
                  .replace(/^✅\s*/, "")}
              </b>
            </p>
            <p className="field-hint">
              반복으로 등록된 숙제입니다. 어떻게 삭제할까요?
            </p>
            <div className="delete-choice-list">
              <button onClick={() => void deleteHomeworkEvents("one")}>
                <b>이 숙제만</b>
                <small>현재 날짜의 숙제만 삭제</small>
              </button>
              <button onClick={() => void deleteHomeworkEvents("future")}>
                <b>이 일정 및 이후 일정</b>
                <small>현재 날짜부터 반복 일정 삭제</small>
              </button>
              <button onClick={() => void deleteHomeworkEvents("all")}>
                <b>전체 반복 일정</b>
                <small>이미 지난 일정까지 모두 삭제</small>
              </button>
            </div>
            <button
              className="wide"
              onClick={() => {
                setHomeworkDeleteOpen(false);
                setHomeworkDeleteTarget(null);
              }}
            >
              취소
            </button>
          </div>
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onClick={(e) => closeBackdrop(e, () => setModal(null))}
        >
          <div className="modal">
            {sonHomeworkView ? (
              <>
                <div className="modal-header">
                  <h2>📝 숙제</h2>
                </div>
                <div className="son-homework-view">
                  <h3>
                    {modal.title.replace(/^📝\s*/, "").replace(/^✅\s*/, "")}
                  </h3>
                  <span
                    className={
                      modal.completed
                        ? "homework-status done"
                        : "homework-status"
                    }
                  >
                    {modal.completed ? "완료" : "미완료"}
                  </span>
                  {modal.completed && modal.completedAt && (
                    <div className="field-hint">
                      완료 버튼: {new Date(modal.completedAt).toLocaleString("ko-KR")} · {memberLabel(modal.completedBy)}
                    </div>
                  )}
                  {modal.completed && modal.approvedAt && (
                    <div className="field-hint">
                      부모 승인: {new Date(modal.approvedAt).toLocaleString("ko-KR")} · {memberLabel(modal.approvedBy)}
                    </div>
                  )}
                  <p>
                    {modal.homeworkStartDate && modal.homeworkEndDate
                      ? `숙제 기간 · ${modal.homeworkStartDate} ~ ${modal.homeworkEndDate}`
                      : "오늘 숙제 · 종일"}
                  </p>
                </div>
                <div className="modal-actions">
                  <button
                    className="complete-btn"
                    disabled={!!modal.completed}
                    onClick={() => completeHomework(modal)}
                  >
                    {modal.completed ? "완료됨" : "완료"}
                  </button>
                  {modal.completed && (
                    <button
                      className="undo-btn"
                      onClick={() => void undoHomework(modal)}
                    >
                      ↩ 완료 되돌리기
                    </button>
                  )}
                  <button
                    className="delete-btn"
                    onClick={() => openHomeworkDelete(modal)}
                  >
                    삭제
                  </button>
                  <button onClick={() => setModal(null)}>취소</button>
                </div>
              </>
            ) : (
              <>
                <div className="modal-header">
                  <h2>{modal.kind === "homework" ? "📝 숙제" : "📅 일정"}</h2>
                  <button onClick={() => setModal(null)}>×</button>
                </div>
                {modal.kind === "homework" ? (
                  <>
                    <label>
                      숙제
                      <input
                        readOnly
                        value={modal.title
                          .replace(/^📝\s*/, "")
                          .replace(/^✅\s*/, "")}
                      />
                    </label>
                    <label>
                      숙제 기간
                      <input
                        readOnly
                        value={
                          modal.homeworkStartDate && modal.homeworkEndDate
                            ? `${modal.homeworkStartDate} ~ ${modal.homeworkEndDate}`
                            : modal.start.slice(0, 10)
                        }
                      />
                    </label>
                    <div className="homework-detail">
                      <span
                        className={
                          modal.completed
                            ? "homework-status done"
                            : "homework-status"
                        }
                      >
                        {modal.completed ? "완료" : "미완료"}
                      </span>
                      {modal.completed && modal.completedAt && (
                        <div className="field-hint">
                          완료: {new Date(modal.completedAt).toLocaleString("ko-KR")} · {memberLabel(modal.completedBy)}
                        </div>
                      )}
                      {!modal.completed ? (
                        <button
                          className="complete-btn wide"
                          onClick={() => completeHomework(modal)}
                        >
                          ☑ 숙제 완료
                        </button>
                      ) : (
                        <button
                          className="undo-btn wide"
                          onClick={() => void undoHomework(modal)}
                        >
                          ↩ 숙제 완료 되돌리기
                        </button>
                      )}
                    </div>
                    <div className="modal-actions">
                      <span></span>
                      <button
                        className="delete-btn"
                        onClick={() => openHomeworkDelete(modal)}
                      >
                        삭제
                      </button>
                      <button onClick={() => setModal(null)}>취소</button>
                    </div>
                  </>
                ) : (
                  <>
                    <label>
                      일정 제목
                      <input
                        autoFocus
                        value={modal.title}
                        onFocus={selectAllText}
                        onClick={selectAllText}
                        onChange={(e) =>
                          setModal({ ...modal, title: e.target.value,
                            memberIds: membersAfterTitleChange(modal.title, e.target.value, modal.memberIds) })
                        }
                      />
                    </label>
                    <div className="form-grid">
                      <label>
                        시작
                        <input
                          type="datetime-local"
                          value={modal.start}
                          onChange={(e) =>
                            setModal({ ...modal, start: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        종료
                        <input
                          type="datetime-local"
                          value={modal.end ?? ""}
                          onChange={(e) =>
                            setModal({
                              ...modal,
                              end: e.target.value || undefined,
                            })
                          }
                        />
                      </label>
                    </div>
                    <label>
                      장소
                      <input
                        value={modal.location ?? ""}
                        onFocus={selectAllText}
                        onClick={selectAllText}
                        onChange={(e) =>
                          setModal({ ...modal, location: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      메모
                      <textarea
                        value={modal.memo ?? ""}
                        onFocus={selectAllText}
                        onClick={selectAllText}
                        onChange={(e) =>
                          setModal({ ...modal, memo: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      알림{" "}
                      <span className="field-hint">
                        선택한 구성원에게만 적용
                      </span>
                      <div className="alarm-picker">
                        {([5, 10, 30, 60] as Alarm[]).map((x) => (
                          <button
                            type="button"
                            key={x}
                            className={
                              (modal.alarmMinutes ?? []).includes(x)
                                ? "selected"
                                : ""
                            }
                            onClick={() =>
                              setModal({
                                ...modal,
                                alarmMinutes: (
                                  modal.alarmMinutes ?? []
                                ).includes(x)
                                  ? (modal.alarmMinutes ?? []).filter(
                                      (v) => v !== x,
                                    )
                                  : (modal.alarmMinutes ?? []).concat(x),
                              })
                            }
                          >
                            {x}분 전
                          </button>
                        ))}
                      </div>
                    </label>
                    <label>
                      알림 받을 가족
                      <div className="member-picker">
                        {members.map((m) => (
                          <button
                            type="button"
                            key={m.id}
                            className={
                              modal.memberIds.includes(m.id)
                                ? "member-chip selected"
                                : "member-chip"
                            }
                            onClick={() =>
                              setModal({
                                ...modal,
                                memberIds: modal.memberIds.includes(m.id)
                                  ? modal.memberIds.filter((x) => x !== m.id)
                                  : [...modal.memberIds, m.id],
                              })
                            }
                          >
                            {m.icon} {m.label}
                          </button>
                        ))}
                      </div>
                    </label>
                    <label>
                      반복
                      <select
                        value={modal.repeat ?? "none"}
                        onChange={(e) => {
                          const r = e.target.value as Repeat;
                          setModal({
                            ...modal,
                            repeat: r,
                            alternateRepeat: r === "none" || r === "lunarYearly" ? false : modal.alternateRepeat,
                            repeatCount:
                              r === "none"
                                ? 1
                                : Math.max(2, modal.repeatCount ?? 2),
                          });
                        }}
                      >
                        <option value="none">반복 안 함</option>
                        <option value="daily">매일</option>
                        <option value="weekdays">평일</option>
                        <option value="weekly">매주</option>
                        <option value="monthly">매월</option>
                        <option value="lunarYearly">음력 매년</option>
                      </select>
                    </label>
                    {modal.repeat && modal.repeat !== "none" && modal.repeat !== "lunarYearly" && (
                      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <input type="checkbox" style={{ width: "auto" }} checked={!!modal.alternateRepeat}
                          onChange={(e) => setModal({ ...modal, alternateRepeat: e.target.checked })} />
                        격주
                        <span className="field-hint">{alternateRepeatHint(modal.repeat)}</span>
                      </label>
                    )}
                    {(modal.repeat ?? "none") !== "none" && (
                      <div className="form-grid">
                        <label>
                          반복 종료 방식
                          <select
                            value={modal.repeatEndMode ?? "count"}
                            onChange={(e) => setModal({ ...modal, repeatEndMode: e.target.value as RepeatEndMode })}
                          >
                            <option value="count">횟수</option>
                            <option value="date">날짜까지</option>
                          </select>
                        </label>
                        {(modal.repeat ?? "none") === "lunarYearly" && (() => {
                          const lunar = solarToLunar(modal.start);
                          return <div className="field-hint lunar-summary">음력 {lunar?.month}월 {lunar?.day}일 · {lunar?.intercalation ? "윤달" : "평달"} (자동 판별)</div>;
                        })()}
                        {(modal.repeatEndMode ?? "count") === "date" && (
                          <label>
                            반복 종료일 📅
                            <input type="date" min={modal.start.slice(0, 10)} value={modal.repeatUntil ?? modal.start.slice(0, 10)} onChange={(e) => setModal({ ...modal, repeatUntil: e.target.value })} />
                            <span className="field-hint">매주는 같은 요일, 평일은 월~금만 등록됩니다.</span>
                          </label>
                        )}
                      </div>
                    )}
                    <div className="form-grid">
                      <label>
                        반복 횟수
                        <select
                          disabled={(modal.repeat ?? "none") === "none" || (modal.repeatEndMode ?? "count") === "date"}
                          value={
                            [2, 3, 5, 10, 20, 30, 60].includes(
                              modal.repeatCount ?? 1,
                            )
                              ? (modal.repeatCount ?? 1)
                              : "custom"
                          }
                          onChange={(e) => {
                            if (e.target.value !== "custom")
                              setModal({
                                ...modal,
                                repeatCount: Number(e.target.value),
                              });
                          }}
                        >
                          <option value={2}>2회</option>
                          <option value={3}>3회</option>
                          <option value={5}>5회</option>
                          <option value={10}>10회</option>
                          <option value={20}>20회</option>
                          <option value={30}>30회</option>
                          <option value={60}>60회</option>
                          <option value="custom">직접 입력</option>
                        </select>
                      </label>
                      <label>
                        횟수 직접 입력
                        <input
                          type="number"
                          min="1"
                          max="365"
                          disabled={(modal.repeat ?? "none") === "none" || (modal.repeatEndMode ?? "count") === "date"}
                          value={
                            (modal.repeat ?? "none") === "none"
                              ? 1
                              : (modal.repeatCount ?? 2)
                          }
                          onChange={(e) =>
                            setModal({
                              ...modal,
                              repeatCount: clampRepeatCount(
                                Number(e.target.value) || 1,
                              ),
                            })
                          }
                        />
                      </label>
                    </div>
                    <div className="modal-actions">
                      <span></span>
                      <button
                        className="delete-btn"
                        onClick={() => deleteEvent(modal)}
                      >
                        삭제
                      </button>
                      <button onClick={() => setModal(null)}>취소</button>
                      <button
                        className="save-btn"
                        disabled={registrationBusy}
                        onClick={() => saveEvent(modal)}
                      >
                        저장
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

