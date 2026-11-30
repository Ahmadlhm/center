import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  BookOpen,
  CalendarDays,
  Check,
  ChevronLeft,
  Clock3,
  FileUp,
  GraduationCap,
  Plus,
  UserRound,
  Users,
} from "lucide-react";
import {
  active,
  api,
  base,
  clock,
  date,
  days,
  fmt,
  go,
  groupOf,
  groupSchedule,
  groupSlot,
  message,
  offset,
  teacherOf,
  uid,
  unitPath,
  type Context,
  type Group,
  type GroupSlot,
  type Mark,
  type Meeting,
  type Span,
  type Student,
} from "./model";
import {
  Add,
  Badge,
  Button,
  CardHead,
  Checks,
  Dialog,
  Empty,
  ErrorBox,
  Field,
  PageHead,
  SearchBox,
  Select,
  Table,
  Tabs,
  optional,
  options,
  val,
} from "./ui";
import { Documents, MeetingForm, ScheduleForm } from "./records";
import { canRegisterStudent, StudentForm } from "./students";
export { MeetingDetail } from "./meeting";
export const admin = (c: Context) => c.center.roles.includes("admin");
export const editGroup = (c: Context, g: Group) =>
  admin(c) || (c.center.roles.includes("teacher") && g.teacher === c.user.id);
export const f = (c: Context, path: string) => base(c.center) + path;
export async function openMeeting(c: Context, group: Group, day: string) {
  try {
    const prior = c.education.meetings.find(
      (m) => m.group === group.id && m.date === day && m.state !== "cancelled",
    );
    const result =
      prior ??
      (await api<Meeting>(
        f(c, "/education/groups/" + group.id + "/meeting"),
        "POST",
        { date: day },
      ));
    go("meeting/" + result.id);
  } catch (e) {
    c.notify(message(e));
  }
}
const next = (g: Group, today: string) =>
  Array.from({ length: 7 }, (_, i) => offset(today < g.start ? g.start : today, i))
    .find((day) => groupSlot(g, day));
const teacherView = (c: Context) =>
  c.center.roles.includes("teacher") &&
  !c.center.roles.includes("admin") &&
  !c.center.roles.includes("manager");

const centerTime = (c: Context, now: Date) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: c.center.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);

const inSession = (slot: Pick<GroupSlot, "from" | "to">, time: string) =>
  clock(slot.from) <= time && time < clock(slot.to);

function todaySession(c: Context, group: Group, time: string) {
  const meetings = c.education.meetings
    .filter((m) => m.group === group.id && m.date === c.people.today)
    .sort((a, b) => a.from.localeCompare(b.from));
  const available = meetings.filter((m) => m.state !== "cancelled");
  const meeting =
    available.find((m) => m.state !== "final" && inSession(m, time)) ??
    available.find((m) => m.state !== "final" && time < clock(m.from)) ??
    available.at(-1);
  const moved = c.education.meetings.some((m) => m.group === group.id && m.scheduledGroupDay === c.people.today);
  const slot = meeting ?? (meetings.length || moved ? undefined : groupSlot(group, c.people.today));
  return { meeting, slot };
}

function GroupSchedule({ slot, count }: { slot?: Pick<GroupSlot, "from" | "to">; count: number }) {
  return (
    <div className="group-meta">
      {slot && <span><Clock3 size={16} /><bdi>{clock(slot.from)} – {clock(slot.to)}</bdi></span>}
      <span><Users size={16} />{fmt(count)} طالبًا</span>
    </div>
  );
}

function TeacherGroups({ c, groups, filters }: { c: Context; groups: Group[]; filters: ReactNode }) {
  const today = c.people.today;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(timer);
  }, []);
  const time = centerTime(c, now);
  const entries = groups.map((g) => {
    const { meeting, slot } = todaySession(c, g, time);
    const count = c.people.enrollments.filter((e) => e.group === g.id && active(e, today)).length;
    return { g, slot, meeting, count };
  }).sort((a, b) => (a.slot?.from ?? "24:00").localeCompare(b.slot?.from ?? "24:00"));
  const live = entries.find(({ slot, meeting }) =>
    slot && meeting?.state !== "final" && inSession(slot, time),
  );
  const upcoming = entries.filter((entry) =>
    entry !== live && entry.slot && entry.meeting?.state !== "final" && time < clock(entry.slot.from),
  );
  const remaining = entries.filter((entry) => entry !== live && !upcoming.includes(entry));
  const tiles = (items: typeof entries) => items.map(({ g, slot, count }) => (
    <a className="card teacher-group-link" href={"#group/" + g.id} key={g.id}>
      <span>
        <small>{unitPath(c.people.units, g.unit)}</small>
        <h3>{g.name}</h3>
        <GroupSchedule slot={slot} count={count} />
      </span>
      <ChevronLeft size={18} />
    </a>
  ));
  return (
    <div className="teacher-day">
      <header className="teacher-day-title">
        <div><p>{date(today, true)}</p><h1 aria-label="شُعَبي"><span className="my-groups-title" aria-hidden="true">شعَبي</span></h1></div>
        <small>{fmt(groups.length)} شعب</small>
      </header>
      {live ? (
        <section className="group-hero">
          <Badge value="active" text="الحصة الجارية" />
          <p>{unitPath(c.people.units, live.g.unit)}</p>
          <h2>{live.g.name}</h2>
          <GroupSchedule slot={live.slot} count={live.count} />
          <a className="btn light" href={"#group/" + live.g.id}>فتح لوحة الشعبة <ArrowLeft size={18} /></a>
        </section>
      ) : !entries.some((entry) => entry.slot) ? (
        <div className="card"><Empty title={groups.length ? "ما عندك حصة اليوم" : "لا توجد شعب مطابقة"} /></div>
      ) : null}
      {upcoming.length > 0 && <section><h2>لاحقًا اليوم</h2>{tiles(upcoming)}</section>}
      {remaining.length > 0 && <section><h2>{live || upcoming.length ? "شعب أخرى" : "الشعب"}</h2>{tiles(remaining)}</section>}
      {filters}
    </div>
  );
}

export function Groups({
  c,
  configuration = false,
}: {
  c: Context;
  configuration?: boolean;
}) {
  const [editing, setEditing] = useState<Group>();
  const [roster, setRoster] = useState<Group>();
  const [search, setSearch] = useState("");
  const [unit, setUnit] = useState("");
  const [modal, setModal] = useState(false);
  function within(id: string | null): boolean {
    return (
      !unit ||
      (!!id &&
        (id === unit ||
          within(c.people.units.find((x) => x.id === id)?.parent ?? null)))
    );
  }
  const groups = c.people.groups
    .filter((g) => within(g.unit) && g.name.includes(search))
    .sort(
      (a, b) =>
        Number(next(b, c.people.today) === c.people.today) -
        Number(next(a, c.people.today) === c.people.today),
    );
  const filters = (
    <div className="toolbar">
      <SearchBox value={search} onChange={setSearch} placeholder="ابحث عن شعبة" />
      <Select options={options(c.people.units)} placeholder="جميع الوحدات" value={unit} onChange={setUnit} />
      <span className="toolbar-count">{fmt(groups.length)} شعب</span>
    </div>
  );
  if (!configuration && teacherView(c)) return <TeacherGroups c={c} groups={groups} filters={filters} />;
  return (
    <>
      <PageHead
        title="الشعب"
        desc="متابعة الشعب والجداول والحضور في المركز."
      >
        {configuration && (
          <Add
            onClick={() => {
              setEditing(undefined);
              setModal(true);
            }}
          >
            إضافة شعبة
          </Add>
        )}
      </PageHead>
      {filters}
      {groups.length ? (
        <div className="group-grid">
          {groups.map((g) => {
            const day = next(g, c.people.today);
            const slot = day ? groupSlot(g, day) : undefined;
            const count = configuration ? (c.people.groupStudentCounts?.[g.id] ?? 0) : c.people.enrollments.filter(
              (x) => x.group === g.id && active(x, c.people.today),
            ).length;
            return (
              <article className="card group-card" key={g.id}>
                <div className="group-top">
                  <span className="metric-icon mint">
                    <BookOpen size={22} />
                  </span>
                  {day === c.people.today && (
                    <Badge value="active" text="حصة اليوم" />
                  )}
                </div>
                <div className="eyebrow">
                  {unitPath(c.people.units, g.unit)}
                </div>
                <h2>
                  {configuration ? (
                    g.name
                  ) : (
                    <a href={"#group/" + g.id}>{g.name}</a>
                  )}
                </h2>
                <div className="group-meta">
                  <span>
                    <Users size={16} />
                    {fmt(count)} طالبًا
                  </span>
                  {slot && <span>
                    <Clock3 size={16} />
                    <bdi>
                      {clock(slot.from)} – {clock(slot.to)}
                    </bdi>
                  </span>}
                </div>
                <p>
                  {day
                    ? "الموعد القادم · " + date(day, true)
                    : "لا يوجد موعد قادم"}
                </p>
                <div className="group-foot">
                  {configuration ? (
                    <div className="actions">
                      <Button kind="outline" onClick={() => setRoster(g)}>كشف الطلاب</Button>
                      <Button
                        kind="outline"
                        onClick={() => {
                          setEditing(g);
                          setModal(true);
                        }}
                      >
                        تعديل الشعبة
                      </Button>
                    </div>
                  ) : (
                    <a href={"#group/" + g.id}>
                      لوحة الشعبة <ChevronLeft size={16} />
                    </a>
                  )}
                  {day === c.people.today &&
                    !configuration &&
                    editGroup(c, g) && (
                      <Button onClick={() => void openMeeting(c, g, day)}>
                        فتح حصة اليوم
                      </Button>
                    )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="card">
          <Empty
            title="لا توجد شعب مطابقة"
            desc={
              admin(c)
                ? "أضف شعبة من هذه الشاشة أو غيّر التصفية."
                : "تظهر هنا الشعب المسندة إليك."
            }
          />
        </div>
      )}
      {modal && configuration && (
        <GroupForm c={c} group={editing} close={() => setModal(false)} />
      )}
      {roster && <ConfigurationRoster c={c} group={roster} close={() => setRoster(undefined)} />}
    </>
  );
}
function ConfigurationRoster({ c, group, close }: { c: Context; group: Group; close: () => void }) {
  const [rows, setRows] = useState<Pick<Student, "id" | "name" | "number">[]>();
  const [error, setError] = useState("");
  const path = f(c, `/people/configuration/groups/${group.id}/students`);
  useEffect(() => {
    void api<Pick<Student, "id" | "name" | "number">[]>(path).then(setRows).catch(e => setError(message(e)));
  }, [path]);
  return (
    <Dialog title={"طلاب شعبة " + group.name} close={close}>
      {error ? <ErrorBox>{error}</ErrorBox> : rows?.length ? (
        <Table headers={["رقم الطالب", "اسم الطالب"]}>
          {rows.map(x => <tr key={x.id}><td>{x.number}</td><td>{x.name}</td></tr>)}
        </Table>
      ) : <Empty title={rows ? "لا يوجد طلاب مسجّلون في الشعبة" : "جارٍ تحميل الكشف…"} />}
    </Dialog>
  );
}
function GroupForm({
  c,
  group,
  close,
}: {
  c: Context;
  group?: Group;
  close: () => void;
}) {
  const [unit, setUnit] = useState(group?.unit ?? "");
  const [teacher, setTeacher] = useState(group?.teacher ?? "");
  const [period, setPeriod] = useState(group?.period ?? "");
  const [schedule, setSchedule] = useState<GroupSlot[]>(() => group ? groupSchedule(group) : []);
  function setTime(day: number, field: "from" | "to", value: string) {
    setSchedule((current) => current.map((slot) => slot.day === day ? { ...slot, [field]: value } : slot));
  }
  return (
    <Dialog
      title={group ? "تعديل الشعبة" : "إضافة شعبة"}
      close={close}
      submit={async (form) => {
        await api(f(c, "/people/groups/" + (group?.id ?? uid())), "PUT", {
          name: val(form, "name"),
          unit: unit || null,
          teacher,
          period: period || null,
          start: val(form, "start"),
          end: optional(form, "end"),
          effective: optional(form, "effective"),
          schedule,
        });
        await c.refresh();
        c.notify("حُفظت الشعبة");
      }}
    >
      <div className="form-grid">
        <Field label="اسم الشعبة" wide>
          <input name="name" defaultValue={group?.name} required />
        </Field>
        <Field label="الوحدة التابعة لها">
          <Select
            options={c.people.units
              .filter((x) => x.active)
              .map((x) => ({
                value: x.id,
                name: unitPath(c.people.units, x.id),
              }))}
            placeholder="في المركز مباشرة"
            value={unit}
            onChange={setUnit}
          />
        </Field>
        <Field label="المعلّم">
          <Select
            options={options(
              c.staff.filter((s) => s.active && s.roles.includes("teacher")),
            )}
            placeholder="اختر معلّمًا"
            value={teacher}
            onChange={setTeacher}
            required
          />
        </Field>
        <Field label="الفترة">
          <Select
            options={options(c.people.periods)}
            placeholder="شعبة مستمرة"
            value={period}
            onChange={setPeriod}
          />
        </Field>
        <Field label="بداية الشعبة">
          <input
            type="date"
            name="start"
            defaultValue={group?.start ?? c.people.today}
            required
          />
        </Field>
        <Field label="نهاية الشعبة (اختياري)">
          <input type="date" name="end" defaultValue={group?.end ?? ""} />
        </Field>
        {group && (
          <Field label="سريان التعديل">
            <input
              type="date"
              name="effective"
              min={c.people.today}
              defaultValue={c.people.today}
            />
          </Field>
        )}
        <div className="field wide">
          <span>أيام الدوام</span>
          <Checks
            options={days.map((name, i) => ({ name, value: String(i) }))}
            value={schedule.map((slot) => String(slot.day))}
            onChange={(selected) => setSchedule((current) => selected.map(Number).sort((a, b) => a - b).map((day) =>
              current.find((slot) => slot.day === day) ?? { day, from: "16:00", to: "17:30" }))}
          />
          {!schedule.length && <small>اختر أيام الدوام لتحديد وقت كل يوم.</small>}
        </div>
        {schedule.map((slot) => (
          <fieldset className="group-day-hours wide" key={slot.day}>
            <legend>{days[slot.day]}</legend>
            <Field label="وقت البداية">
              <input type="time" value={clock(slot.from)} required
                onChange={(event) => setTime(slot.day, "from", event.target.value)} />
            </Field>
            <Field label="وقت النهاية">
              <input type="time" value={clock(slot.to)} required
                onChange={(event) => setTime(slot.day, "to", event.target.value)} />
            </Field>
          </fieldset>
        ))}
      </div>
    </Dialog>
  );
}
export function GroupDetail({ c, id }: { c: Context; id: string }) {
  const [tab, setTab] = useState("students");
  const [edit, setEdit] = useState(false);
  const [addStudent, setAddStudent] = useState(false);
  const [editMinimum, setEditMinimum] = useState(false);
  const [schedule, setSchedule] = useState<Meeting | null>(null);
  const [newMeeting, setNewMeeting] = useState(false);
  const [day, setDay] = useState(c.people.today);
  const [range, setRange] = useState("30");
  const group = c.people.groups.find((g) => g.id === id);
  if (!group) return <Empty title="الشعبة غير متاحة" />;
  const minimumPages = c.people.groupRecitationMinimums?.[id] ?? 0;
  const canSetMinimum = group.teacher === c.user.id && c.center.roles.includes("teacher") &&
    group.start <= c.people.today && (!group.end || c.people.today < group.end);
  const students = c.people.students.filter((x) =>
    c.people.enrollments.some(
      (e) => e.student === x.id && e.group === id && active(e, c.people.today),
    ),
  );
  const meetings = c.education.meetings
    .filter((x) => x.group === id)
    .sort((a, b) => b.date.localeCompare(a.date));
  const recent = meetings.filter(
    (m) =>
      m.date >= offset(c.people.today, -Number(range) + 1) &&
      m.date <= c.people.today &&
      m.state !== "cancelled",
  );
  const marks = recent.flatMap((x) => x.marks);
  const { meeting: todayMeeting, slot: todaySlot } = todaySession(c, group, centerTime(c, new Date()));
  return (
    <>
      <PageHead
        title={group.name}
        desc={
          unitPath(c.people.units, group.unit) +
          " · " +
          teacherOf(c, group.teacher)
        }
        crumb={<a href="#groups">{teacherView(c) ? "شُعَبي" : "الشعب"}</a>}
      >
        {canRegisterStudent(c, group) && <Add onClick={() => setAddStudent(true)}>إضافة طالب</Add>}
        {c.user.platform && (
          <Button kind="outline" onClick={() => setEdit(true)}>
            تعديل الشعبة
          </Button>
        )}
      </PageHead>
      <section className="group-hero">
        <p>{date(c.people.today, true)}</p>
        <h2>{todaySlot ? "حصة اليوم" : "دوام الشعبة"}</h2>
        <GroupSchedule slot={todaySlot} count={students.length} />
        {todayMeeting ? (
          <a className="btn light" href={"#meeting/" + todayMeeting.id}>
            {todayMeeting.state === "final" ? "عرض الكشف المحفوظ" : "فتح كشف الحصة"} <ArrowLeft size={18} />
          </a>
        ) : todaySlot && editGroup(c, group) ? (
          <Button kind="light" onClick={() => void openMeeting(c, group, c.people.today)}>
            فتح حصة اليوم <ArrowLeft size={18} />
          </Button>
        ) : null}
      </section>
      <div className="detail-summary">
        <Summary
          title="الطلاب الحاليون"
          value={fmt(students.length)}
          icon={<Users size={20} />}
        />
        <Summary
          title="الحصص في الفترة"
          value={fmt(recent.length)}
          icon={<CalendarDays size={20} />}
        />
        <Summary
          title="حالات الحضور"
          value={fmt(marks.filter((x) => x.status === "present").length)}
          icon={<Check size={20} />}
        />
        <Summary
          title="المقاطع المتقنة"
          value={fmt(
            marks
              .flatMap((x) => x.readings)
              .filter((x) => x.result === "passed").length,
          )}
          icon={<BookOpen size={20} />}
        />
      </div>
      <div className="card">
        <CardHead title="الحد الأدنى للتسميع في الحصة"
          desc={minimumPages ? `${fmt(minimumPages)} صفحة كاملة متقنة من الحفظ أو المراجعة` : "غير محدد"}>
          {canSetMinimum && <Button kind="outline" onClick={() => setEditMinimum(true)}>ضبط الحد الأدنى</Button>}
        </CardHead>
      </div>
      <div className="card">
        <CardHead title="دوام الشعبة">
          <Select
            options={[
              { value: "7", name: "آخر 7 أيام" },
              { value: "30", name: "آخر 30 يومًا" },
              { value: "90", name: "آخر 90 يومًا" },
            ]}
            value={range}
            onChange={setRange}
          />
        </CardHead>
        <Table headers={["اليوم", "البداية", "النهاية"]}>
          {groupSchedule(group).map((slot) => (
            <tr key={slot.day}>
              <td>{days[slot.day]}</td>
              <td><bdi>{clock(slot.from)}</bdi></td>
              <td><bdi>{clock(slot.to)}</bdi></td>
            </tr>
          ))}
        </Table>
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        items={[
          { value: "students", name: "كشف الطلاب" },
          { value: "meetings", name: "الحصص والدروس" },
          { value: "documents", name: "مجلد الشعبة" },
        ]}
      />
      {tab === "students" && (
        <div className="card">
          {students.length ? (
            <Table headers={["الطالب", "رقم الطالب", "الحضور في الفترة", ""]}>
              {students.map((s) => (
                <tr key={s.id}>
                  <td>
                    <a className="row-link" href={"#student/" + s.id}>
                      <span className="mini-icon">
                        <UserRound size={15} />
                      </span>
                      {s.name}
                    </a>
                  </td>
                  <td>{s.number}</td>
                  <td>
                    {fmt(
                      marks.filter(
                        (m) => m.student === s.id && m.status === "present",
                      ).length,
                    )}{" "}
                    لقاء
                  </td>
                  <td>
                    <a href={"#student/" + s.id} className="text-action">
                      الملف <ChevronLeft size={15} />
                    </a>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty title="لا يوجد طلاب مسجّلون في الشعبة" />
          )}
        </div>
      )}
      {tab === "meetings" && (
        <div className="card">
          <CardHead
            title="اللقاءات"
            desc={recent.find((x) => x.lesson)?.lesson}
          >
            <div className="actions">
              {editGroup(c, group) && (
                <>
                  <input
                    type="date"
                    aria-label="تاريخ اللقاء"
                    value={day}
                    onChange={(e) => setDay(e.target.value)}
                  />
                  <Button
                    kind="outline"
                    onClick={() => void openMeeting(c, group, day)}
                  >
                    فتح الموعد المجدول
                  </Button>
                </>
              )}
              {admin(c) && (
                <Add onClick={() => setNewMeeting(true)}>إضافة لقاء</Add>
              )}
            </div>
          </CardHead>
          {meetings.length ? (
            <Table headers={["التاريخ", "الموعد", "الدرس", "الحالة", ""]}>
              {meetings.map((m) => (
                <tr key={m.id}>
                  <td>{date(m.date)}</td>
                  <td dir="ltr">
                    {clock(m.from)} – {clock(m.to)}
                  </td>
                  <td>{m.lesson || "—"}</td>
                  <td>
                    <Badge value={m.state} />
                  </td>
                  <td>
                    <div className="actions">
                      <a className="text-action" href={"#meeting/" + m.id}>
                        فتح الكشف
                      </a>
                      {admin(c) &&
                        (m.state !== "cancelled" ? (
                          <Button kind="ghost" onClick={() => setSchedule(m)}>
                            تعديل الموعد
                          </Button>
                        ) : (
                          <Button
                            kind="ghost"
                            onClick={() => {
                              setSchedule(m);
                              setNewMeeting(true);
                            }}
                          >
                            تعويض
                          </Button>
                        ))}
                    </div>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty />
          )}
        </div>
      )}
      {tab === "documents" && (
        <Documents c={c} group={id} canUpload={editGroup(c, group)} />
      )}
      {edit && <GroupForm c={c} group={group} close={() => setEdit(false)} />}
      {editMinimum && (
        <Dialog title="ضبط الحد الأدنى للتسميع" close={() => setEditMinimum(false)} submit={async (form) => {
          await api(f(c, "/people/groups/" + id + "/recitation-minimum"), "PUT", { pages: Number(val(form, "pages")) });
          await c.refresh();
          c.notify("حُفظ الحد الأدنى للتسميع");
        }}>
          <Field label="عدد الصفحات الكاملة للحفظ أو المراجعة">
            <input type="number" name="pages" min="0" max={c.catalog.pages.length} step="1" defaultValue={minimumPages} required />
          </Field>
          <p>أدخل 0 لإلغاء الحد الأدنى. يُطبّق الإعداد عند اعتماد كشف الحصة.</p>
        </Dialog>
      )}
      {addStudent && <StudentForm c={c} preferredGroup={group.id} fromGroup close={() => setAddStudent(false)} />}
      {newMeeting && (
        <MeetingForm
          c={c}
          group={id}
          replaces={schedule?.state === "cancelled" ? schedule.id : undefined}
          defaults={group}
          close={() => {
            setNewMeeting(false);
            setSchedule(null);
          }}
        />
      )}
      {schedule && !newMeeting && (
        <ScheduleForm
          c={c}
          meeting={schedule}
          close={() => setSchedule(null)}
        />
      )}
    </>
  );
}
export function Summary({
  title,
  value,
  icon,
}: {
  title: string;
  value: string;
  icon: ReactNode;
}) {
  return (
    <div className="summary card">
      <span className="metric-icon mint">{icon}</span>
      <div>
        <small>{title}</small>
        <b>{value}</b>
      </div>
    </div>
  );
}
export { Students, StudentDetail } from "./students";
