using System.Globalization;
using Center.Domain;
using Center.Infrastructure;
using Regex = System.Text.RegularExpressions.Regex;

namespace Center.Features;

public static class People
{
    public static bool FullStudent(Actor actor, PeopleData data, Guid id, DateOnly day) => actor.Admin || (actor.Teacher &&
        data.Enrollments.Any(x => x.Student == id && x.Active(day) && data.GroupAt(x.Group, day)?.Teacher == actor.Id));
    public static bool CanSeeStudent(Actor actor, PeopleData data, Guid id, DateOnly day) =>
        actor.Admin || data.Enrollments.Where(x => x.Student == id && x.Active(day))
            .Any(x => data.GroupAt(x.Group, day) is { } group && actor.CanSee(data, group));

    private static IEnumerable<Enrollment> ActiveStudentEnrollments(PeopleData data, DateOnly day)
    {
        var students = data.Students.Where(x => x.ArchivedOn is null || x.ArchivedOn > day).Select(x => x.Id).ToHashSet();
        return data.Enrollments.Where(x => x.Active(day) && students.Contains(x.Student));
    }

    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/api/centers/{center:guid}/people");
        g.MapGet("", async (Guid center, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            var data = await store.Read<PeopleData>(Module.People, center);
            var today = Rules.Today(info.TimeZone);
            var groups = data.Groups.Select(group => data.GroupAt(group.Id, today) ?? (actor.Admin ? group : null))
                .OfType<Group>().Where(group => actor.CanSee(data, group)).ToArray();
            var enrollments = data.Enrollments.Where(x => groups.Any(group => group.Id == x.Group) && (actor.Admin || x.Active(today))).ToArray();
            var students = data.Students.Where(x => x.ArchivedOn is null && (actor.Admin || enrollments.Any(e => e.Student == x.Id))).ToArray();
            var units = actor.Admin ? data.Units : data.Units.Where(x => groups.Any(group => data.InScope(group.Unit, [x.Id])) || data.InScope(x.Id, actor.Units)).ToList();
            var archivedStudents = actor.Admin ? data.Students.Where(x => x.ArchivedOn is not null).Select(x => new { x.Id, x.Name }).ToArray() : [];
            var groupRecitationMinimums = groups.ToDictionary(x => x.Id, x => data.GroupRecitationMinimums.GetValueOrDefault(x.Id));
            return new { groups, enrollments, students, archivedStudents, units, data.Periods, rules = actor.Admin ? data.Rules : [], rule = data.At(today), data.Policies, groupRecitationMinimums, today };
        });
        g.MapGet("/configuration", async (Guid center, State store, HttpContext http) =>
        {
            var (_, info) = await Identity.Context(store, http, center, configuration: true);
            var data = await store.Read<PeopleData>(Module.People, center);
            var today = Rules.Today(info.TimeZone);
            var groupStudentCounts = ActiveStudentEnrollments(data, today).GroupBy(x => x.Group)
                .ToDictionary(x => x.Key, x => x.Select(e => e.Student).Distinct().Count());
            return new { data.Units, data.UnitKinds, data.Groups, data.Periods, data.Rules, rule = data.At(today), data.Policies, groupStudentCounts, today };
        });
        g.MapGet("/configuration/groups/{id:guid}/students", async (Guid center, Guid id, State store, HttpContext http) =>
        {
            var (_, info) = await Identity.Context(store, http, center, configuration: true);
            var data = await store.Read<PeopleData>(Module.People, center);
            Rules.Found(data.Groups.Find(x => x.Id == id));
            var ids = ActiveStudentEnrollments(data, Rules.Today(info.TimeZone)).Where(x => x.Group == id).Select(x => x.Student).ToHashSet();
            return data.Students.Where(x => ids.Contains(x.Id)).OrderBy(x => x.Name).Select(x => new { x.Id, x.Number, x.Name });
        });
        g.MapPut("/unit-kinds", async (Guid center, UnitKindsInput input, State store, HttpContext http) =>
        {
            var (actor, _) = await Identity.Context(store, http, center, configuration: true);
            Rules.Require(input.Kinds is { Length: > 0 and <= 100 }, "أدخل من تسمية واحدة إلى ١٠٠ تسمية للوحدات.");
            var kinds = input.Kinds.Select(kind => Rules.Required(kind, 50)).ToArray();
            Rules.Require(kinds.Distinct().Count() == kinds.Length, "أدخل كل تسمية مرة واحدة.");
            await store.Change<PeopleData, bool>(Module.People, center, data =>
            {
                data.UnitKinds = kinds;
                data.Audit.Log(actor, "unit.kinds.save", center);
                return true;
            });
            return Results.NoContent();
        });
        g.MapPut("/units/{id:guid}", async (Guid center, Guid id, UnitInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center, configuration: true);
            actor.Admin();
            return await store.Change<PeopleData, Unit>(Module.People, center, data =>
            {
                var existing = data.Units.Find(x => x.Id == id);
                Rules.Require(input.Parent is null || (input.Parent != id && data.Units.Any(x => x.Id == input.Parent && x.Active) && !data.InScope(input.Parent, [id])),
                    "اختر وحدة أصل صالحة.");

                Rules.Require(input.Active || (!data.Units.Any(x => x.Parent == id && x.Active) && !data.Groups.Any(x => x.Unit == id && x.End == null)),
                    "انقل الشعب والوحدات التابعة قبل الأرشفة.");
                var unit = new Unit(id, Rules.Required(input.Name), Rules.Required(input.Kind, 50), input.Parent, input.Active);
                if (existing != null && existing.Parent != input.Parent)
                {
                    if (!data.UnitPlacements.Any(x => x.Unit == id))
                        data.UnitPlacements.Add(new(id, existing.Parent, DateOnly.MinValue));
                    var day = Rules.Today(info.TimeZone);
                    data.UnitPlacements.Upsert(x => x.Unit == id && x.Effective == day, new(id, unit.Parent, day));
                }
                data.Units.Upsert(x => x.Id == id, unit);
                data.Audit.Log(actor, "unit.save", id);
                return unit;
            });
        });
        g.MapPut("/periods/{id:guid}", async (Guid center, Guid id, PeriodInput input, State store, HttpContext http) =>
        {
            var (actor, _) = await Identity.Context(store, http, center, configuration: true);
            actor.Admin();
            Rules.Require(input.End >= input.Start, "نهاية الفترة تسبق بدايتها.");
            return await store.Change<PeopleData, Period>(Module.People, center, data =>
            {
                var period = new Period(id, Rules.Required(input.Name), input.Start, input.End);
                data.Periods.Upsert(x => x.Id == id, period);
                data.Audit.Log(actor, "period.save", id);
                return period;
            });
        });
        g.MapPut("/groups/{id:guid}", async (Guid center, Guid id, GroupInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center, configuration: true);
            actor.Admin();
            Rules.Require(input.End is null || input.End > input.Start, "تاريخ نهاية الشعبة يجب أن يلي تاريخ بدايتها.");
            var schedule = GroupSchedule(input);
            var staff = await Identity.Staff(store, center);
            Rules.Require(staff.Any(x => x.Id == input.Teacher && x.Active && x.Roles.Contains("teacher")), "اختر معلّمًا نشطًا.");
            var today = Rules.Today(info.TimeZone);
            return await store.Change<PeopleData, Group>(Module.People, center, data =>
            {
                Rules.Require(input.Unit is null || data.Units.Any(x => x.Id == input.Unit && x.Active), "الوحدة غير متاحة.");
                Rules.Require(input.Period is null || data.Periods.Any(x => x.Id == input.Period), "الفترة غير متاحة.");
                var existing = data.Groups.Find(x => x.Id == id);
                var effective = existing is null ? input.Start : input.Effective ?? today;
                Rules.Require(existing is null || effective >= today, "حدّد تاريخ السريان من اليوم فصاعدًا.");
                var hours = schedule;
                if (input.Schedule is null && existing?.Schedule is { } saved &&
                    saved.Select(slot => (slot.From, slot.To)).Distinct().Count() > 1)
                {
                    Rules.Require(existing.Days.Order().SequenceEqual(schedule.Select(slot => slot.Day)) &&
                        schedule[0].From == existing.From && schedule[0].To == existing.To,
                        "استخدم جدول الدوام اليومي لتعديل مواعيد هذه الشعبة.", 409);
                    hours = saved;
                }
                var group = new Group(id, Rules.Required(input.Name), input.Unit, input.Teacher, input.Period, input.Start, input.End,
                    hours.Select(slot => slot.Day).ToArray(), hours[0].From, hours[0].To, hours);
                data.Groups.Upsert(x => x.Id == id, group);
                if (existing is not null && !data.GroupHistory.Any(x => x.Group.Id == id)) data.GroupHistory.Add(new(existing, existing.Start));
                data.GroupHistory.Upsert(x => x.Group.Id == id && x.Effective == effective, new(group, effective));
                data.Audit.Log(actor, "group.save", id);
                return group;
            });
        });
        g.MapPut("/groups/{id:guid}/recitation-minimum", async (Guid center, Guid id, RecitationMinimumInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            var today = Rules.Today(info.TimeZone);
            Rules.Require(input.Pages is >= 0 && input.Pages <= Catalog.Mushaf.PageCount,
                $"أدخل عدد صفحات بين ٠ و{Catalog.Mushaf.PageCount}.");
            return await store.Change<PeopleData, RecitationMinimumInput>(Module.People, center, data =>
            {
                var group = data.GroupAt(id, today);
                Rules.Require(actor.Teacher && group is not null && group.Active(today) && group.Teacher == actor.Id,
                    "تحديد الحد الأدنى للتسميع متاح للمعلّم المكلّف بهذه الشعبة.", 403);
                data.GroupRecitationMinimums[id] = input.Pages!.Value;
                data.Audit.Log(actor, "group.recitation.minimum", id);
                return input;
            });
        });
        g.MapGet("/students/next-number", async (Guid center, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            var data = await store.Read<PeopleData>(Module.People, center);
            var day = Rules.Today(info.TimeZone);
            Rules.Require(actor.Admin || (actor.Teacher && data.Groups.Any(group => CanRegisterStudent(actor, data.GroupAt(group.Id, day), day))),
                "معاينة الرقم متاحة لمن يمكنه إضافة طالب.", 403);
            return new { number = NextNumber(data).ToString(CultureInfo.InvariantCulture) };
        });
        g.MapPut("/students/{id:guid}", async (Guid center, Guid id, StudentInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            actor.Admin();
            Rules.Require(input.Birth is null || input.Birth <= Rules.Today(info.TimeZone), "تاريخ الميلاد في المستقبل.");
            var parts = RequiredBaseline(input);
            return await store.Change<PeopleData, Student>(Module.People, center, data =>
            {
                var old = data.Students.Find(x => x.Id == id);
                Rules.Require(old?.ArchivedOn is null, "الطالب مؤرشف.", 409);
                var student = SaveStudent(data, id, ValidateStudentDetails(input), parts, old);
                data.Students.Upsert(x => x.Id == id, student);
                data.Audit.Log(actor, "student.save", id);
                return student;
            });
        });
        g.MapPost("/students/{id:guid}/register", async (Guid center, Guid id, GroupStudentInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            Rules.Require(actor.Admin || actor.Teacher, "إضافة طالب متاحة للمدير والمعلّم المكلّف بالشعبة.", 403);
            Rules.Require(id != Guid.Empty && input.Student is not null, "أدخل بيانات الطالب.");
            var details = ValidateStudentDetails(input.Student!);
            var day = Rules.Today(info.TimeZone);
            Rules.Require(details.Birth is null || details.Birth <= day, "تاريخ الميلاد في المستقبل.");
            var parts = RequiredBaseline(details);
            return await store.Change<PeopleData, Student>(Module.People, center, data =>
            {
                Rules.Require(CanRegisterStudent(actor, data.GroupAt(input.Group, day), day), "اختر شعبة نشطة مكلّفًا بها.", 403);
                var previous = data.Students.Find(student => student.Id == id);
                if (previous is not null)
                {
                    Rules.Require(data.Audit.Any(entry => entry.Action == "student.register" && entry.By == actor.Id &&
                        entry.Target == id.ToString() && entry.Reason == input.Group.ToString()) &&
                        data.Enrollments.Any(entry => entry.Student == id && entry.Group == input.Group && entry.Active(day)) &&
                        previous.Name == details.Name && previous.Birth == details.Birth && previous.Contact == details.Contact &&
                        previous.ArchivedOn is null && previous.EstimatedJuz == details.EstimatedJuz &&
                        previous.BaselineJuz?.SequenceEqual(parts) == true,
                        "هذا الطالب مسجّل بالفعل.", 409);
                    return previous;
                }
                var student = SaveStudent(data, id, details, parts);
                data.Students.Add(student);
                data.Enrollments.Add(new(student.Id, input.Group, day, null));
                data.Audit.Log(actor, "student.register", id, input.Group.ToString());
                return student;
            });
        });
        g.MapDelete("/students/{id:guid}", async (Guid center, Guid id, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            actor.Admin();
            var day = Rules.Today(info.TimeZone);
            await store.Change<PeopleData, bool>(Module.People, center, data =>
            {
                var student = Rules.Found(data.Students.Find(x => x.Id == id));
                if (student.ArchivedOn is not null) return false;
                data.Students.Upsert(x => x.Id == id, student with { ArchivedOn = day });
                for (var i = 0; i < data.Enrollments.Count; i++)
                {
                    var enrollment = data.Enrollments[i];
                    if (enrollment.Student == id && (enrollment.End is null || enrollment.End > day))
                        data.Enrollments[i] = enrollment with { End = enrollment.Start > day ? enrollment.Start : day };
                }
                data.Audit.Log(actor, "student.archive", id);
                return true;
            });
            return Results.NoContent();
        });
        g.MapPost("/students/{id:guid}/enrollment", async (Guid center, Guid id, EnrollInput input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center);
            actor.Admin();
            Rules.Require(input.Start >= Rules.Today(info.TimeZone), "استخدم تاريخ انتقال من اليوم فصاعدًا.");
            Rules.Require(input.Group != input.CloseGroup, "اختر شعبتين مختلفتين للنقل، أو شعبة واحدة للتسجيل أو الإنهاء.");
            return await store.Change<PeopleData, object>(Module.People, center, data =>
            {
                Rules.Found(data.Students.Find(x => x.Id == id && x.ArchivedOn is null));
                if (input.CloseGroup is Guid old)
                {
                    var current = Rules.Found(data.Enrollments.Find(x => x.Student == id && x.Group == old && x.Active(input.Start)));
                    data.Enrollments.Upsert(x => x == current, current with { End = input.Start });
                }
                if (input.Group is Guid next)
                {
                    var group = Rules.Found(data.GroupAt(next, input.Start));
                    Rules.Require(group.Active(input.Start), "الشعبة غير نشطة في التاريخ المحدد.");
                    if (!data.Enrollments.Any(x => x.Student == id && x.Group == next && x.Active(input.Start)))
                    {
                        var relevant = data.Enrollments.Where(x => x.Student == id && (x.End is null || x.End > input.Start)).ToArray();
                        var end = relevant.Where(x => x.Group == next && x.Start > input.Start).Select(x => (DateOnly?)x.Start).Min();
                        var dates = relevant.Select(x => x.Start).Concat(data.Rules.Select(x => x.Effective)).Append(input.Start)
                            .Where(x => x >= input.Start && (end is null || x < end)).Distinct();
                        Rules.Require(dates.All(day => relevant.Count(x => x.Active(day)) < data.At(day).GroupLimit), "الطالب تجاوز الحد المسموح لعدد الشعب.");
                        data.Enrollments.Add(new(id, next, input.Start, end));
                    }
                }
                data.Audit.Log(actor, "student.enrollment", id);
                return new { ok = true };
            });
        });
        g.MapPost("/rules", async (Guid center, Rule input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center, configuration: true);
            Rules.Require(input.Effective >= Rules.Today(info.TimeZone), "حدّد تاريخ السريان من اليوم فصاعدًا.");
            ValidateRule(input);
            return await store.Change<PeopleData, Rule>(Module.People, center, data =>
                SaveRule(data, actor, input));
        });
        g.MapPut("/rules/{version:guid}", async (Guid center, Guid version, Rule input, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center, configuration: true);
            ValidateRule(input);
            var today = Rules.Today(info.TimeZone);
            return await store.Change<PeopleData, Rule>(Module.People, center, data =>
            {
                var rule = ScheduledRule(data, version);
                Rules.Require(rule.Effective >= today || data.At(today) == rule, "يمكن تعديل القاعدة السارية أو المجدولة فقط.", 409);
                return SaveRule(data, actor, input with { Effective = rule.Effective < today ? today : rule.Effective });
            });
        });
        g.MapDelete("/rules/{version:guid}", async (Guid center, Guid version, State store, HttpContext http) =>
        {
            var (actor, info) = await Identity.Context(store, http, center, configuration: true);
            var today = Rules.Today(info.TimeZone);
            await store.Change<PeopleData, bool>(Module.People, center, data =>
            {
                if (data.Rules.FindLast(x => x.Version == version) is { RetiredOn: not null }) return false;
                var rule = ScheduledRule(data, version);
                for (var i = 0; i < data.Rules.Count; i++)
                {
                    var revision = data.Rules[i];
                    if (revision.Effective == rule.Effective && revision.RetiredOn is null)
                        data.Rules[i] = revision with { RetiredOn = today };
                }
                data.Audit.Log(actor, "rule.retire", version);
                return true;
            });
            return Results.NoContent();
        });
        g.MapPost("/policy", async (Guid center, Policy input, State store, HttpContext http) =>
        {
            var (actor, _) = await Identity.Context(store, http, center, configuration: true);
            actor.Admin();
            return await store.Change<PeopleData, Policy>(Module.People, center, data =>
            {
                var policy = input with { Text = Rules.Required(input.Text, 10000) };
                data.Policies.Upsert(x => x.Effective == policy.Effective, policy);
                data.Audit.Log(actor, "policy.save", policy.Effective);
                return policy;
            });
        });
        app.MapPost("/internal/import", async (ImportCommit input, State store) => await Commit(store, input));
    }

    private static void ValidateRule(Rule input) =>
        Rules.Require(input.GroupLimit is >= 1 and <= 30 &&
            input.CloseHours is >= 1 and <= 720 && input.OpenMinutes is >= 0 and <= 120 && input.LateMinutes is >= 0 and <= 720 &&
            (input.MonthlyAbsenceLimit is null or (>= 0 and <= 31)) && (input.MonthlyUnpreparedLimit is null or (>= 0 and <= 31)) &&
            input.Radius is >= 10 and <= 10000 && input.Accuracy is >= 5 and <= 1000 &&
            ((input.Latitude is null && input.Longitude is null) || (input.Latitude is >= -90 and <= 90 && input.Longitude is >= -180 and <= 180)), "راجع حدود قواعد الدوام والتسجيل.");

    private static Rule SaveRule(PeopleData data, Actor actor, Rule input)
    {
        var rule = input with { Version = Guid.NewGuid(), RetiredOn = null };
        data.Rules.Add(rule);
        data.Audit.Log(actor, "rule.save", rule.Version);
        return rule;
    }

    private static Rule ScheduledRule(PeopleData data, Guid version)
    {
        var rule = Rules.Found(data.Rules.FindLast(x => x.Version == version && x.RetiredOn == null));
        Rules.Require(data.Rules.FindLast(x => x.Effective == rule.Effective && x.RetiredOn == null) == rule,
            "تغيّرت القاعدة. حدّث الصفحة قبل المتابعة.", 409);
        return rule;
    }

    public static Task<Guid[]> Commit(State store, ImportCommit input) => store.Change<PeopleData, Guid[]>(Module.People, input.Actor.Center, data =>
    {
        input.Actor.Admin();
        if (data.Imports.TryGetValue(input.Batch, out var ids)) return ids;
        Rules.Require(input.Rows.Length is > 0 and <= 500, "اختر من ١ إلى ٥٠٠ صف.");
        var rows = input.Rows.Select((row, index) => ValidateStudentDetails(row, $"الصف {index + 1} — ")).ToArray();
        var numbers = rows.Select(x => string.IsNullOrWhiteSpace(x.Number) ? null : Rules.Required(x.Number, 40)).ToArray();
        var known = data.Students.Select(x => x.Number).ToHashSet(StringComparer.Ordinal);
        foreach (var number in numbers.OfType<string>())
        {
            Rules.Require(known.Add(number), $"رقم الطالب {number} مسجّل بالفعل.");
            data.LastStudentNumber = Math.Max(CurrentNumber(data), NumericNumber(number));
        }
        var results = new List<Guid>();
        foreach (var (row, supplied) in rows.Zip(numbers))
        {
            var number = supplied ?? AllocateNumber(data);
            var student = new Student(Guid.NewGuid(), number, row.Name, row.Birth, row.Contact ?? "", [], null);
            data.Students.Add(student);
            results.Add(student.Id);
        }
        ids = results.ToArray();
        data.Imports.Add(input.Batch, ids);
        data.Audit.Log(input.Actor, "students.import", input.Batch);
        return ids;
    });
    public record UnitKindsInput(string[] Kinds);
    public record UnitInput(string Name, string Kind, Guid? Parent, bool Active = true);
    public record PeriodInput(string Name, DateOnly Start, DateOnly End);
    public record GroupInput(string Name, Guid? Unit, Guid Teacher, Guid? Period, DateOnly Start, DateOnly? End,
        DayOfWeek[]? Days, TimeOnly? From, TimeOnly? To, DateOnly? Effective, GroupSlotInput?[]? Schedule);
    public record GroupSlotInput(DayOfWeek? Day, TimeOnly? From, TimeOnly? To);
    public record RecitationMinimumInput(int? Pages);

    private static GroupSlot[] GroupSchedule(GroupInput input)
    {
        if (input.Schedule is { } schedule)
        {
            Rules.Require(schedule.Length is > 0 and <= 7 &&
                schedule.All(slot => slot is { Day: { } day, From: { } from, To: { } to } && Enum.IsDefined(day) && from < to),
                "اختر يوم دوام واحدًا على الأقل وحدّد بداية ونهاية صالحتين لكل يوم.");
            var slots = schedule.Select(slot => new GroupSlot(slot!.Day!.Value, slot.From!.Value, slot.To!.Value)).OrderBy(slot => slot.Day).ToArray();
            Rules.Require(slots.Select(slot => slot.Day).Distinct().Count() == slots.Length, "يمكن تحديد موعد دوام واحد لكل يوم.");
            return slots;
        }
        Rules.Require(input.Days is { Length: > 0 } && input.Days.All(Enum.IsDefined) &&
            input.From.HasValue && input.To.HasValue && input.From < input.To, "راجع أيام الدوام وأوقاته.");
        return input.Days!.Distinct().Order().Select(day => new GroupSlot(day, input.From!.Value, input.To!.Value)).ToArray();
    }
    private static long NumericNumber(string number) =>
        long.TryParse(number, NumberStyles.None, CultureInfo.InvariantCulture, out var value) ? value : 0;

    private static long CurrentNumber(PeopleData data) =>
        data.LastStudentNumber ?? data.Students.Select(x => NumericNumber(x.Number)).DefaultIfEmpty().Max();

    private static long NextNumber(PeopleData data)
    {
        var current = CurrentNumber(data);
        Rules.Require(current < long.MaxValue, "تعذّر توليد رقم طالب جديد.", 409);
        return current + 1;
    }

    private static string AllocateNumber(PeopleData data)
    {
        var number = NextNumber(data);
        data.LastStudentNumber = number;
        return number.ToString(CultureInfo.InvariantCulture);
    }

    private static bool CanRegisterStudent(Actor actor, Group? group, DateOnly day) =>
        group is not null && group.Active(day) && (actor.Admin || (actor.Teacher && group.Teacher == actor.Id));

    private static StudentInput ValidateStudentDetails(StudentInput input, string prefix = "")
    {
        var name = input.Name?.Trim() ?? "";
        Rules.Require(name.Length <= 150 && Regex.Matches(name, @"\p{L}").Count >= 2 &&
            Regex.IsMatch(name, @"\A[\p{L}\p{M}\p{Zs}'’\-]+\z"), prefix + "أدخل اسم طالب من حرفين على الأقل، دون أرقام.");
        var contact = input.Contact?.Trim() ?? "";
        if (contact.Length > 0)
        {
            Rules.Require(contact.Length <= 40, prefix + "أدخل رقم هاتف ولي الأمر من ٨ إلى ١٥ رقمًا.");
            contact = Regex.Replace(contact, @"[٠-٩۰-۹]", digit => ((char)('0' + (digit.Value[0] & 15))).ToString());
            contact = Regex.Replace(contact, @"[\p{Zs}().\-]", "");
            Rules.Require(Regex.IsMatch(contact, @"\A(?:[0-9]{8,15}|\+[1-9][0-9]{7,14})\z"),
                prefix + "أدخل رقم هاتف ولي الأمر من ٨ إلى ١٥ رقمًا، مع رمز الدولة إن لزم.");
        }
        return input with { Name = name, Contact = contact };
    }

    private static int[] RequiredBaseline(StudentInput input)
    {
        Rules.Require(input.EstimatedJuz is >= 0 and <= 30, "أدخل عدد الأجزاء المحفوظة من ٠ إلى ٣٠.");
        Rules.Require(input.BaselineJuz is { } parts && parts.Length == input.EstimatedJuz &&
            parts.All(part => part is >= 1 and <= 30) && parts.Distinct().Count() == parts.Length,
            "حدّد الأجزاء المحفوظة بحيث يطابق عددها رصيد الحفظ.");
        return input.BaselineJuz!.Order().ToArray();
    }

    private static Student SaveStudent(PeopleData data, Guid id, StudentInput input, int[] parts, Student? existing = null)
    {
        var prior = existing?.LegacyBaseline ?? [];
        if (existing is { BaselineJuz: null, Baseline.Length: > 0 })
        {
            var progress = Catalog.Mushaf.Track();
            progress.Add(existing.Baseline);
            prior = Catalog.Mushaf.PartialSpans(existing.Baseline, progress.CompletedJuz());
        }
        return new(id, existing?.Number ?? AllocateNumber(data), input.Name, input.Birth,
            input.Contact ?? "", prior.Concat(Catalog.Mushaf.InJuz(parts)).ToArray(), null,
            input.EstimatedJuz, parts, prior.Length == 0 ? null : prior);
    }

    public record StudentInput(string? Number, string Name, DateOnly? Birth, string? Contact, int? EstimatedJuz, int[]? BaselineJuz);
    public record GroupStudentInput(Guid Group, StudentInput Student);
    public record EnrollInput(Guid? Group, Guid? CloseGroup, DateOnly Start);
    public record ImportCommit(Actor Actor, Guid Batch, StudentInput[] Rows);
}
