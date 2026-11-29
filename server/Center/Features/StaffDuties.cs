using System.Security.Cryptography;
using System.Text;
using Center.Domain;
using Center.Infrastructure;

namespace Center.Features;

public static class StaffDuties
{
    public static Guid Occurrence(Guid employee, DateOnly day) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes($"staff-duty/{employee:N}/{Rules.Iso(day)}")).AsSpan(0, 16));

    public static StaffShift? Shift(WorkData data, Guid employee, DateOnly day) =>
        data.Shifts.Where(x => x.Employee == employee && x.Effective <= day).OrderByDescending(x => x.Effective).FirstOrDefault();

    public static void Map(RouteGroupBuilder g)
    {
        g.MapGet("/duties", (Guid center, DateOnly? date, HttpContext http, State store) => List(center, date, http, store, false));
        g.MapGet("/duties/configuration", (Guid center, DateOnly? date, HttpContext http, State store) => List(center, date, http, store, true));
        g.MapPut("/duties/configuration/{employee:guid}", async (Guid center, Guid employee, ShiftInput input, HttpContext http, State store) =>
        {
            var (actor, info) = await Identity.Context(store, http, center, configuration: true);
            var staff = await Identity.Staff(store, center);
            Rules.Require(staff.Any(x => x.Id == employee && x.Active && !x.Roles.Contains("teacher")),
                "يُحسب دوام المعلّم من لقاءاته المجدولة.");
            Rules.Require(input.Effective >= Rules.Today(info.TimeZone) && input.From < input.To &&
                (!input.Active || input.Days.Length > 0) && input.Days.All(Enum.IsDefined), "راجع تاريخ السريان والأيام وأوقات الدوام.");
            return await store.Change<WorkData, StaffShift>(Module.Work, center, data =>
            {
                var schedule = new StaffShift(employee, input.Effective, input.Days.Distinct().ToArray(), input.From, input.To, input.Active);
                data.Shifts.Upsert(x => x.Employee == employee && x.Effective == input.Effective, schedule);
                data.Audit.Log(actor, "staff.duty.settings", employee);
                return schedule;
            });
        });
        g.MapPost("/duties/configuration/{id:guid}/review", async (Guid center, Guid id, DateOnly date, Work.CheckReview input, HttpContext http, State store) =>
        {
            var (actor, _) = await Identity.Context(store, http, center, configuration: true);
            if (!actor.Platform)
            {
                var (operational, _) = await Identity.Context(store, http, center);
                Rules.Require(operational.Admin && operational.Id != input.Teacher, "مراجعة الحضور من صلاحيات مدير المتابعة.", 403);
            }
            await Ensure(store, center, id, input.Teacher, date);
            return await Work.RecordReview(store, actor, id, input, true);
        });
    }

    private static async Task<object> List(Guid center, DateOnly? date, HttpContext http, State store, bool configuration)
    {
        var (actor, info) = await Identity.Context(store, http, center, configuration);
        var today = Rules.Today(info.TimeZone);
        var day = date ?? today;
        var data = await store.Read<WorkData>(Module.Work, center);
        var staff = await Identity.Staff(store, center);
        var items = staff.Where(x => x.Active && (actor.Admin || x.Id == actor.Id)).Select(x =>
        {
            var id = Occurrence(x.Id, day);
            var shift = Shift(data, x.Id, day);
            return new
            {
                id, employee = x.Id, x.Name, date = day,
                teaching = x.Roles.Contains("teacher"),
                scheduled = shift is { Active: true } && shift.Days.Contains(day.DayOfWeek),
                shift,
                checkIn = data.CheckIns.Find(c => c.Meeting == id && c.Teacher == x.Id)
            };
        }).Where(item => !item.teaching || (!configuration && day < today && item.checkIn is not null));
        var classes = await Classes(store, actor, info, day, data);
        return new { date = day, mapUrl = info.MapUrl, items, classes };
    }

    private static async Task<TeachingDuty[]> Classes(State store, Actor actor, CenterInfo info, DateOnly day, WorkData work)
    {
        var people = await store.Read<PeopleData>(Module.People, actor.Center);
        var education = await store.Read<EducationData>(Module.Education, actor.Center);
        var matches = education.Meetings.Where(m => m.Date == day).ToArray();
        var checkIns = work.CheckIns.ToDictionary(c => (c.Meeting, c.Teacher));
        var now = DateTimeOffset.UtcNow;
        var classes = new List<TeachingDuty>();
        foreach (var meeting in matches.Where(m => m.State != "cancelled"))
        {
            var subject = meeting.Group is Guid group ? people.GroupAt(group, day)?.Name :
                education.Courses.Find(c => c.Id == meeting.Course)?.Name;
            var scoped = actor.Admin || (actor.Manager && Education.VisibleMeeting(actor, people, meeting));
            foreach (var teacher in meeting.Teachers.Where(t => scoped || t == actor.Id))
            {
                var checkIn = checkIns.GetValueOrDefault((meeting.Id, teacher));
                classes.Add(new(meeting.Id, meeting.Group, teacher, subject ?? "لقاء تدريسي", meeting.From, meeting.To,
                    ClassStatus(meeting, checkIn, info.TimeZone, now), checkIn));
            }
        }
        var withMeetings = education.Meetings.Where(m => m.Group.HasValue && (m.Date == day || m.ScheduledGroupDay == day))
            .Select(m => m.Group!.Value).ToHashSet();
        foreach (var group in people.Groups.Where(g => !withMeetings.Contains(g.Id)).Select(g => people.GroupAt(g.Id, day)).OfType<Group>())
        {
            if (!group.Active(day) || !group.Days.Contains(day.DayOfWeek) || !actor.CanSee(people, group)) continue;
            var status = now < Rules.Instant(day, group.From, info.TimeZone) ? "scheduled" : "missing-meeting";
            classes.Add(new(null, group.Id, group.Teacher, group.Name, group.From, group.To, status, null));
        }
        return classes.OrderBy(c => c.From).ThenBy(c => c.Subject).ToArray();
    }

    public static string ClassStatus(Meeting meeting, CheckIn? checkIn, string zone, DateTimeOffset now)
    {
        if (checkIn is not null) return checkIn.State;
        if (now >= Rules.Instant(meeting.Date, meeting.To, zone)) return "absent";
        return now < Rules.Instant(meeting.Date, meeting.From, zone) ? "scheduled" : "awaiting-proof";
    }

    public static async Task<StaffShift> Ensure(State store, Guid center, Guid id, Guid employee, DateOnly day)
    {
        Rules.Require(Occurrence(employee, day) == id, "هذا الدوام خارج تكليفك.", 403);
        var data = await store.Read<WorkData>(Module.Work, center);
        var shift = Shift(data, employee, day);
        var recorded = data.CheckIns.Any(x => x.Meeting == id && x.Teacher == employee);
        var staff = await Identity.Staff(store, center);
        var teaching = staff.Any(x => x.Id == employee && x.Roles.Contains("teacher"));
        Rules.Require(shift is not null && (recorded || (!teaching && shift.Active && shift.Days.Contains(day.DayOfWeek))), "لا يوجد دوام منفصل لهذا الموظف في هذا اليوم.", 403);
        return shift!;
    }

    public record ShiftInput(DateOnly Effective, DayOfWeek[] Days, TimeOnly From, TimeOnly To, bool Active);
    private record TeachingDuty(Guid? Meeting, Guid? Group, Guid Employee, string Subject, TimeOnly From, TimeOnly To, string Status, CheckIn? CheckIn);
}
