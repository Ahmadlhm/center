using System.Text.Json;
using Center.Domain;
using Center.Infrastructure;
using Fido2NetLib;

namespace Center.Features;

public static class Work
{
    public static Guid? TaskUnit(PeopleData people, TaskItem task, DateOnly day) =>
        task.Unit ?? (task.Group is Guid group ? people.GroupAt(group, day)?.Unit : null);

    public static bool CanSeeTask(Actor actor, PeopleData people, TaskItem task, DateOnly day) =>
        actor.Admin || task.Teacher == actor.Id || (actor.Manager && people.InScope(TaskUnit(people, task, day), actor.Units, day));

    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/api/centers/{center:guid}/work");
        StaffDuties.Map(g);
        g.MapGet("", async (Guid center, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            var data = await store.Read<WorkData>(Module.Work, center);
            var people = await store.Read<PeopleData>(Module.People, center);
            var education = await store.Read<EducationData>(Module.Education, center);
            var today = Rules.Today(info.TimeZone);
            return new
            {
                checkIns = data.CheckIns.Where(x => actor.Admin || x.Teacher == actor.Id || (actor.Manager && education.Meetings.Any(m => m.Id == x.Meeting && Education.VisibleMeeting(actor, people, m)))),
                tasks = data.Tasks.Where(x => CanSeeTask(actor, people, x, today))
            };
        });
        g.MapPost("/checkins/{meeting:guid}/options", async (Guid center, Guid meeting, DateOnly? date, bool? android, State store, HttpContext http, IFido2 fido) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            await CheckContext(store, actor, info, meeting, date);
            var input = new Passkeys.ProofContext(actor, meeting);
            if (android is true)
            {
                var options = store.Local(Module.Identity) ? await AndroidAttendance.Options(store, input) :
                    await store.Send<AndroidAttendance.AttendanceOptions>(Module.Identity, "/internal/android-attendance/options", input);
                return JsonSerializer.SerializeToElement(options, State.Json);
            }
            return store.Local(Module.Identity) ? await Passkeys.Options(store, fido, input) :
                await store.Send<JsonElement>(Module.Identity, "/internal/passkey/options", input);
        });
        g.MapPost("/checkins/{meeting:guid}", async (Guid center, Guid meeting, DateOnly? date, CheckInput input, State store, HttpContext http, IFido2 fido) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            var old = (await store.Read<WorkData>(Module.Work, center)).CheckIns.Find(x => x.Meeting == meeting && x.Teacher == actor.Id && x.State == "verified");
            if (old is not null) return old;
            var rule = await CheckContext(store, actor, info, meeting, date);
            var age = (DateTimeOffset.UtcNow - input.Captured).TotalSeconds;
            Rules.Require(age is >= -20 and <= 120 && input.Accuracy > 0 && input.Accuracy <= rule.Accuracy && input.Latitude is >= -90 and <= 90 && input.Longitude is >= -180 and <= 180,
                "اطلب قراءة حديثة للموقع بدقة أعلى.");
            Rules.Require(Distance(input.Latitude, input.Longitude, rule.Latitude!.Value, rule.Longitude!.Value) + input.Accuracy <= rule.Radius, "الموقع خارج النطاق أو دقته غير كافية.");
            Rules.Require((input.Android is null) != (input.Response is null), "أرسل إثبات حضور صالحًا.");
            Rules.Require(await VerifyProof(store, fido, http, actor, meeting, input), "تعذّر التحقق من إثبات الحضور.");
            return await store.Change<WorkData, CheckIn>(Module.Work, center, data =>
            {
                var prior = data.CheckIns.Find(x => x.Meeting == meeting && x.Teacher == actor.Id && x.State == "verified");
                if (prior is not null) return prior;
                var result = new CheckIn(meeting, actor.Id, "verified", DateTimeOffset.UtcNow,
                    input.Android is null ? "passkey" : "android-biometric", null, input.Accuracy);
                data.CheckIns.Upsert(x => x.Meeting == meeting && x.Teacher == actor.Id, result);
                data.Audit.Log(actor, "checkin.verified", meeting);
                return result;
            });
        });
        g.MapPost("/checkins/{meeting:guid}/review", async (Guid center, Guid meeting, DateOnly? date, CheckReview input, State store, HttpContext http) =>
        {
            var (actor, _) = await Identity.Context(store, http, center);
            var canDecide = actor.Admin && actor.Id != input.Teacher;
            var employee = canDecide ? input.Teacher : actor.Id;
            DateOnly dutyDate;
            if (date is DateOnly scheduled)
            {
                await StaffDuties.Ensure(store, center, meeting, employee, scheduled);
                dutyDate = scheduled;
            }
            else
            {
                var education = await store.Read<EducationData>(Module.Education, center);
                var target = Rules.Found(education.Meetings.Find(x => x.Id == meeting));
                Rules.Require(target.State != "cancelled" && target.Teachers.Contains(employee), "مراجعة الدوام تخص لقاءً غير ملغى وموظفًا مكلّفًا به.", 403);
                dutyDate = target.Date;
            }
            var people = await store.Read<PeopleData>(Module.People, center);
            Rules.Require(canDecide || people.At(dutyDate).AllowAttendanceReview, "طلبات المراجعة غير متاحة بحسب سياسة الدوام.", 403);
            return await RecordReview(store, actor, meeting, input with { Teacher = employee }, canDecide);
        });
        g.MapPost("/tasks", async (Guid center, TaskInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            actor.Admin();
            var staff = await Identity.Staff(store, center);
            var people = await store.Read<PeopleData>(Module.People, center);
            var education = await store.Read<EducationData>(Module.Education, center);
            var individual = input.Teacher.HasValue;
            Rules.Require((individual ? 1 : 0) + (input.AllTeachers ? 1 : 0) + (input.Unit.HasValue ? 1 : 0) == 1,
                "اختر معلّمًا أو جميع المعلّمين أو وحدة واحدة.");
            Rules.Require((input.Group is null || (individual && people.Groups.Any(x => x.Id == input.Group))) &&
                (input.Course is null || education.Courses.Any(x => x.Id == input.Course)), "اختر شعبة أو دورة متاحة.");
            var today = Rules.Today(info.TimeZone);
            var teachers = staff.Where(x => x.Active && x.Roles.Contains("teacher")).Select(x => x.Id).ToHashSet();
            if (individual) teachers.IntersectWith([input.Teacher!.Value]);
            if (input.Unit is Guid unit)
            {
                Rules.Require(people.Units.Any(x => x.Id == unit && x.Active), "اختر وحدة نشطة داخل المركز.");
                teachers.IntersectWith(people.Groups.Select(x => people.GroupAt(x.Id, today)).OfType<Group>()
                    .Where(x => x.Active(today) && people.InScope(x.Unit, [unit], today)).Select(x => x.Teacher));
            }
            var title = Rules.Required(input.Title);
            var detail = Rules.Required(input.Detail, 4000);
            var items = await store.Change<WorkData, TaskItem[]>(Module.Work, center, data =>
            {
                if (input.RequestId is Guid requestId)
                {
                    var previous = data.Tasks.Where(x => x.RequestId == requestId).ToArray();
                    if (previous.Length > 0)
                    {
                        var first = previous[0];
                        Rules.Require((!individual || first.Teacher == input.Teacher) && first.AllTeachers == input.AllTeachers &&
                            first.Unit == input.Unit && first.Group == input.Group && first.Course == input.Course &&
                            first.Due == input.Due && first.Title == title && first.Detail == detail, "معرّف الطلب مرتبط بتكليف آخر.", 409);
                        return previous;
                    }
                }
                Rules.Require(teachers.Count > 0, "لا يوجد معلّمون نشطون ضمن النطاق المحدد.");
                var assignments = teachers.Select(teacher => new TaskItem(Guid.NewGuid(), teacher, title, detail, input.Due,
                    input.Group, input.Course, "open", null, input.Unit, input.AllTeachers, input.RequestId)).ToArray();
                data.Tasks.AddRange(assignments);
                foreach (var item in assignments) data.Audit.Log(actor, "task.create", item.Id);
                return assignments;
            });
            return individual ? Results.Ok(items[0]) : Results.Ok(new { count = items.Length });
        });
        g.MapPut("/tasks/{id:guid}", async (Guid center, Guid id, TaskAction input, State store, HttpContext http) =>
        {
            var (actor, _) = await Identity.Context(store, http, center);
            return await store.Change<WorkData, TaskItem>(Module.Work, center, data =>
            {
                var old = Rules.Found(data.Tasks.Find(x => x.Id == id));
                Rules.Require((actor.Teacher && old.Teacher == actor.Id && old.State is "open" or "returned" && input.State == "submitted") ||
                    (actor.Admin && old.State == "submitted" && input.State is "approved" or "returned"), "انتقال حالة التكليف غير مسموح.", 403);
                var note = input.State == "approved" ? input.Reply : Rules.Required(input.Reply, 4000);
                var item = old with { State = input.State, Reply = note ?? old.Reply };
                data.Tasks.Upsert(x => x.Id == id, item);
                data.Audit.Log(actor, "task." + input.State, id, input.State == "returned" ? note : null);
                return item;
            });
        });
    }
    public static Task<CheckIn> RecordReview(State store, Actor actor, Guid id, CheckReview input, bool canDecide)
    {
        var reason = Rules.Required(input.Reason, 500);
        Rules.Require(canDecide ? input.State is "manual" or "absent" : input.State == "pending", "حالة المراجعة غير متاحة.");
        return store.Change<WorkData, CheckIn>(Module.Work, actor.Center, data =>
        {
            var old = data.CheckIns.Find(x => x.Meeting == id && x.Teacher == input.Teacher);
            Rules.Require(canDecide || old is null || old.State == "pending", "تم اعتماد الدوام بالفعل.", 409);
            var row = new CheckIn(id, input.Teacher, input.State, DateTimeOffset.UtcNow, "review", reason, null);
            data.CheckIns.Upsert(x => x.Meeting == id && x.Teacher == input.Teacher, row);
            data.Audit.Log(actor, "checkin." + row.State, input.Teacher, reason);
            return row;
        });
    }
    private static async Task<Rule> CheckContext(State store, Actor actor, CenterInfo info, Guid id, DateOnly? date)
    {
        var people = await store.Read<PeopleData>(Module.People, actor.Center);
        Rule rule;
        var now = DateTimeOffset.UtcNow;
        if (date is DateOnly day)
        {
            Rules.Require(!actor.Teacher, "أثبت دوامك من اللقاء التدريسي المكلف به.", 403);
            var shift = await StaffDuties.Ensure(store, actor.Center, id, actor.Id, day);
            rule = people.At(day);
            var at = Rules.Instant(day, shift.From, info.TimeZone);
            Rules.Require(now >= at.AddMinutes(-rule.OpenMinutes) && now <= at.AddMinutes(rule.LateMinutes), "أنت خارج نافذة إثبات الدوام.");
        }
        else
        {
            var education = await store.Read<EducationData>(Module.Education, actor.Center);
            var meeting = Rules.Found(education.Meetings.Find(x => x.Id == id));
            var window = ClassAttendanceWindow(actor, info, meeting);
            Rules.Require(window is not null, "إثبات حضور الحصة متاح للمعلّم المكلّف بحصة مفتوحة فقط.", 403);
            Rules.Require(now >= window!.From && now < window.To, "إثبات حضور الحصة متاح خلال وقتها المجدول.");
            rule = people.At(meeting.Date);
        }
        Rules.Require(rule.Latitude.HasValue && rule.Longitude.HasValue, "يحدد مدير المنصة موقع إثبات الدوام أولًا.");
        return rule;
    }
    public static AttendanceWindow? ClassAttendanceWindow(Actor actor, CenterInfo center, Meeting meeting) =>
        actor.Teacher && meeting.State == "open" && meeting.Teachers.Contains(actor.Id)
            ? new(Rules.Instant(meeting.Date, meeting.From, center.TimeZone), Rules.Instant(meeting.Date, meeting.To, center.TimeZone))
            : null;

    public record AttendanceWindow(DateTimeOffset From, DateTimeOffset To);
    private static double Distance(double lat1, double lon1, double lat2, double lon2)
    {
        const double radians = Math.PI / 180;
        var a = Math.Pow(Math.Sin((lat2 - lat1) * radians / 2), 2) +
            Math.Cos(lat1 * radians) * Math.Cos(lat2 * radians) * Math.Pow(Math.Sin((lon2 - lon1) * radians / 2), 2);
        return 12742000 * Math.Asin(Math.Sqrt(Math.Clamp(a, 0, 1)));
    }
    private static Task<bool> VerifyProof(State store, IFido2 fido, HttpContext http, Actor actor, Guid meeting, CheckInput input)
    {
        if (input.Android is { } assertion)
        {
            var proof = new AndroidAttendance.Proof(actor, meeting, input.Id, assertion);
            return store.Local(Module.Identity)
                ? AndroidAttendance.Verify(store, http.RequestServices.GetRequiredService<AndroidKeyAttestation>(), proof, http.RequestAborted)
                : store.Send<bool>(Module.Identity, "/internal/android-attendance/verify", proof);
        }
        var passkey = new Passkeys.Proof(actor, meeting, input.Id, input.Response!);
        return store.Local(Module.Identity) ? Passkeys.Verify(store, fido, passkey) :
            store.Send<bool>(Module.Identity, "/internal/passkey/verify", passkey);
    }

    internal record CheckInput(Guid Id, AuthenticatorAssertionRawResponse? Response, double Latitude, double Longitude, double Accuracy, DateTimeOffset Captured,
        AndroidAttendance.Assertion? Android = null);
    public record CheckReview(Guid Teacher, string State, string Reason);
    public record TaskInput(Guid? Teacher, string Title, string Detail, DateOnly Due, Guid? Group, Guid? Course,
        Guid? Unit = null, bool AllTeachers = false, Guid? RequestId = null);
    public record TaskAction(string State, string? Reply);
}
