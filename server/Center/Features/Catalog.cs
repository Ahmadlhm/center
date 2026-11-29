using System.Text.Json;
using Center.Domain;
using Center.Infrastructure;

namespace Center.Features;

public static class Catalog
{
    private static readonly PlatformCatalog Defaults = LoadDefaults();
    public static MushafLayout Mushaf { get; } = new(Defaults);

    private static PlatformCatalog LoadDefaults()
    {
        using var stream = typeof(Catalog).Assembly.GetManifestResourceStream("Center.Data.catalog.json")
            ?? throw new InvalidOperationException("Catalog seed missing.");
        return JsonSerializer.Deserialize<PlatformCatalog>(stream, State.Json)!;
    }

    public static async Task<PlatformCatalog> Read(State store)
    {
        if (!store.Local(Module.Identity)) return await store.Send<PlatformCatalog>(Module.Identity, "/internal/catalog", new { });
        var settings = (await store.Read<IdentityData>(Module.Identity, Guid.Empty)).Catalog;
        return Normalize(Apply(Defaults, settings));
    }

    private static PlatformCatalog Apply(PlatformCatalog catalog, CatalogSettings? settings) => settings is null ? catalog : catalog with
    {
        Version = settings.Version,
        UnitKinds = settings.UnitKinds,
        Chapters = settings.Chapters,
        Levels = settings.Levels,
        ContestLevels = settings.ContestLevels,
        TajweedTypes = settings.TajweedTypes,
        GroupTypes = settings.GroupTypes
    };

    private static PlatformCatalog Normalize(PlatformCatalog catalog)
    {
        Rules.Require(catalog.Levels is not null && catalog.Levels.All(level => level is not null), "راجع مستويات التلاوة.");
        return catalog with
        {
            Levels = catalog.Levels!.Select(level => FixedParts(level.Key) ? level with { ChooseJuz = 0, ExcludedJuz = [] } : level).ToArray()
        };
    }
    private static bool FixedParts(string? key) => key is "التمهيدية" or "المتوسطة" or "المتقدمة";

    public static PlatformCatalog ForCenter(EducationData data, PlatformCatalog platform)
    {
        var catalog = Apply(platform, data.Catalog) with { UnitKinds = platform.UnitKinds };
        if (data.Settings is not { } legacy || data.Catalog is not null) return catalog;
        return catalog with
        {
            Levels = catalog.Levels.Select(level => level with { Active = level.Active && legacy.Levels.Contains(level.Key) }).ToArray(),
            GroupTypes = legacy.Types
        };
    }

    public static MeetingSettings Settings(EducationData education, PlatformCatalog catalog) =>
        education.Catalog is null && education.Settings is { } legacy
            ? legacy : new(catalog.Levels.Where(l => l.Active).Select(l => l.Key).ToArray(), catalog.GroupTypes);

    public static CourseCurriculum? Curriculum(PlatformCatalog catalog, string? key)
    {
        var level = catalog.Levels.FirstOrDefault(l => l.Key == key);
        return level is null ? null : new(level.Name, level.Book, level.Chapters.Select(number => catalog.Chapters.Single(x => x.Number == number)).ToArray(),
            level.RequiredJuz, level.ChooseJuz, level.ExcludedJuz);
    }

    public static CourseCurriculum? Curriculum(PlatformCatalog catalog, Course course)
    {
        var curriculum = course.Curriculum ?? Curriculum(catalog, course.Level);
        return curriculum is not null && FixedParts(course.Level) ? curriculum with { ChooseJuz = 0, ExcludedJuz = [] } : curriculum;
    }

    private static CatalogSettings Snapshot(PlatformCatalog catalog) =>
        new(catalog.Version, catalog.UnitKinds, catalog.Chapters, catalog.Levels, catalog.ContestLevels, catalog.TajweedTypes, catalog.GroupTypes);

    public static void MapCenter(RouteGroupBuilder education)
    {
        education.MapGet("/catalog", async (Guid center, HttpContext http, State store) =>
        {
            if (http.Request.Query.ContainsKey("configuration"))
                await Identity.Context(store, http, center, configuration: true);
            else
                await Identity.Context(store, http, center);
            var platform = await Read(store);
            var data = await store.Read<EducationData>(Module.Education, center);
            return ForCenter(data, platform);
        });
        education.MapPut("/catalog", async (Guid center, PlatformCatalog input, HttpContext http, State store) =>
        {
            var (actor, _) = await Identity.Context(store, http, center, configuration: true);
            var platform = await Read(store);
            return await store.Change<EducationData, PlatformCatalog>(Module.Education, center, data =>
            {
                var previous = ForCenter(data, platform);
                Rules.Require(input.Version == previous.Version, "تغيّر الكتالوج. حدّث الصفحة قبل الحفظ.", 409);
                var updated = Normalize(input) with { Version = previous.Version + 1, UnitKinds = platform.UnitKinds };
                Validate(updated, previous);
                for (var i = 0; i < data.Courses.Count; i++)
                {
                    var course = data.Courses[i];
                    if (course.Type == "recitation" && course.Curriculum is null)
                        data.Courses[i] = course with { Curriculum = Curriculum(previous, course) };
                }
                for (var i = 0; i < data.Meetings.Count; i++)
                {
                    var meeting = data.Meetings[i];
                    if (meeting.TypeSnapshot is not null) continue;
                    var recitation = Education.IsRecitation(data, meeting);
                    var types = recitation ? previous.TajweedTypes : previous.GroupTypes;
                    var kind = recitation ? Education.TajweedKind(meeting.Kind, types) : meeting.Kind;
                    var type = types.FirstOrDefault(x => x.Key == kind);
                    if (type is not null) data.Meetings[i] = meeting with { TypeSnapshot = type };
                }
                data.Catalog = Snapshot(updated);
                data.Audit.Log(actor, "center.catalog.update", updated.Version);
                return updated;
            });
        });
    }

    public static void Map(WebApplication app)
    {
        app.MapPost("/internal/catalog", (State store) => Read(store));
        app.MapGet("/api/auth/catalog", async (HttpContext http, State store) =>
        {
            await Identity.AccountReady(store, http);
            return await Read(store);
        });
        app.MapPut("/api/auth/catalog", async (PlatformCatalog input, HttpContext http, State store) =>
        {
            var actor = await Identity.PlatformActor(store, http);
            var snapshot = await Read(store);
            input = Normalize(input);
            Validate(input, snapshot);
            return await store.Change<IdentityData, PlatformCatalog>(Module.Identity, Guid.Empty, data =>
            {
                var version = data.Catalog?.Version ?? snapshot.Version;
                Rules.Require(input.Version == version, "تغيّر الكتالوج. حدّث الصفحة قبل الحفظ.", 409);
                var updated = input with { Version = version + 1 };
                data.Catalog = new(updated.Version, input.UnitKinds, input.Chapters, input.Levels,
                    input.ContestLevels, input.TajweedTypes, input.GroupTypes);
                data.Audit.Log(actor, "catalog.update", updated.Version);
                return updated;
            });
        });
    }

    private static void Validate(PlatformCatalog catalog, PlatformCatalog previous)
    {
        Rules.Require(catalog.Mushaf == Defaults.Mushaf &&
            catalog.Surahs is not null && catalog.Surahs.SequenceEqual(Defaults.Surahs) &&
            catalog.Juz is not null && catalog.Juz.SequenceEqual(Defaults.Juz) &&
            catalog.Pages is not null && catalog.Pages.SequenceEqual(Defaults.Pages),
            "بيانات المصحف ثابتة وللقراءة فقط.");
        Rules.Require(catalog.UnitKinds.Length is > 0 and <= 100 && catalog.UnitKinds.Distinct().Count() == catalog.UnitKinds.Length, "راجع أنواع الوحدات.");
        foreach (var kind in catalog.UnitKinds) Rules.Required(kind, 50);
        Rules.Require(catalog.Chapters.Length <= 200 && catalog.Chapters.Select(x => x.Number).Distinct().Count() == catalog.Chapters.Length, "أرقام الفصول يجب أن تكون فريدة.");
        foreach (var chapter in catalog.Chapters)
        {
            Rules.Require(chapter.Number > 0, "رقم الفصل غير صالح.");
            Rules.Required(chapter.Title, 300);
        }
        Rules.Require(catalog.Levels.Length is > 0 and <= 100 && catalog.Levels.Any(x => x.Active) &&
            catalog.Levels.Select(x => x.Key).Distinct().Count() == catalog.Levels.Length &&
            previous.Levels.All(x => catalog.Levels.Any(y => y.Key == x.Key)), "أوقف المستوى القديم من خيار نشط للاحتفاظ بمرجعه.");
        var juz = Defaults.Juz.Select(x => x.Number).ToHashSet();
        foreach (var level in catalog.Levels)
        {
            Rules.Required(level.Key, 80);
            Rules.Required(level.Name, 80);
            Rules.Required(level.Book, 150);
            Rules.Require(level.Chapters.Distinct().Count() == level.Chapters.Length &&
                level.Chapters.All(n => catalog.Chapters.Any(x => x.Number == n)), "مستوى مرتبط بفصل غير موجود أو مكرر.");
            var excluded = level.RequiredJuz.Concat(level.ExcludedJuz).ToHashSet();
            Rules.Require(level.RequiredJuz.Distinct().Count() == level.RequiredJuz.Length && level.ExcludedJuz.Distinct().Count() == level.ExcludedJuz.Length &&
                excluded.IsSubsetOf(juz) && level.ChooseJuz >= 0 && level.ChooseJuz <= juz.Count - excluded.Count, "راجع مقرر الحفظ والأجزاء المستثناة.");
        }
        Rules.Require(catalog.ContestLevels.Length <= 100 && catalog.ContestLevels.Select(x => x.Id).Distinct().Count() == catalog.ContestLevels.Length,
            "قوالب المسابقة يجب أن تكون فريدة.");
        foreach (var level in catalog.ContestLevels)
        {
            Rules.Required(level.Name);
            Rules.Require(level.MinAge is null or >= 0 and <= 120 && level.MaxAge is null or >= 0 and <= 120 &&
                (!level.MinAge.HasValue || !level.MaxAge.HasValue || level.MinAge <= level.MaxAge), "حدود عمر الفئة غير صالحة.");
        }
        MeetingTypes(catalog.TajweedTypes, previous.TajweedTypes, tajweed: true);
        MeetingTypes(catalog.GroupTypes, previous.GroupTypes, tajweed: false);
    }

    private static void MeetingTypes(MeetingType[] types, MeetingType[] previous, bool tajweed)
    {
        Rules.Require(types.Count(x => x.Active) is > 0 and <= 30 && types.Select(x => x.Key).Distinct().Count() == types.Length &&
            previous.All(x => types.Any(y => y.Key == x.Key)) && (!tajweed || types.All(x => x.Lesson && !x.Practice)),
            "أبقِ نوعًا واحدًا على الأقل متاحًا للجدولة، مع الاحتفاظ بتعريفات الأنواع السابقة. لقاء التجويد يعتمد الدرس والحضور.");
        foreach (var t in types)
        {
            Rules.Required(t.Key, 40);
            Rules.Required(t.Name, 60);
        }
    }
}
