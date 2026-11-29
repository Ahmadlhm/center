using Center.Domain;
using Center.Infrastructure;

namespace Center.Features;

public static class Permissions
{
    private const string PlatformRole = "super-admin";
    private static readonly AccessRole[] Defaults =
    [
        new("center-config", "مدير منصة المركز", "يضبط إعدادات المركز وكتالوجه وهيكله، ويُدير الحسابات والجداول والمسابقات.", ["center-config"]),
        new("admin", "مدير المتابعة", "يدير الطلاب والحضور واللقاءات، ويوافق على الطلبات التشغيلية ويطّلع على تقارير المركز.", ["admin"]),
        new("manager", "مدير القسم", "يتابع الشعب والطلاب والتقارير ضمن الوحدات المسندة إلى حسابه.", ["manager"]),
        new("teacher", "معلّم", "يتابع شعبه ويُسجّل الحضور والتسميع والدروس، ويعمل على الدورات والتكليفات المسندة إليه.", ["teacher"])
    ];
    private static readonly string[] GrantKeys = Defaults.Select(x => x.Id).ToArray();
    private static readonly AccessRole Platform = new(PlatformRole, "المدير العام",
        "يدير المراكز وطلبات الانضمام وصلاحيات الحسابات ويطّلع على سجل نشاط المنصة.", [PlatformRole]);

    private static AccessRole? Find(IdentityData data, string id) =>
        data.Roles.GetValueOrDefault(id) ?? Defaults.FirstOrDefault(x => x.Id == id);

    public static string[] Grants(IdentityData data, IEnumerable<string> roles) =>
        roles.SelectMany(id => Find(data, id)?.Grants ?? []).Distinct().ToArray();

    public static string[] Names(IdentityData data, IEnumerable<string> roles) =>
        roles.Select(id => Find(data, id)?.Name ?? id).ToArray();

    private static IEnumerable<AccessRole> All(IdentityData data) =>
        Defaults.Select(role => Find(data, role.Id)!).Concat(data.Roles.Values.Where(x => !GrantKeys.Contains(x.Id)));

    public static void ValidateAssignment(IdentityData data, Actor actor, string[] roles)
    {
        Rules.Require(roles is { Length: > 0 } && roles.All(id => !string.IsNullOrWhiteSpace(id) && Find(data, id) is not null)
            && roles.Distinct().Count() == roles.Length, "اختر صلاحيات صحيحة للحساب.");
        Rules.Require(actor.Platform || !Grants(data, roles).Contains("center-config"),
            "يعيّن المدير العام الأدوار التي تتيح إدارة منصة المركز.", 403);
    }

    public static void Map(RouteGroupBuilder auth)
    {
        var g = auth.MapGroup("/permissions");
        g.MapGet("", async (State store, HttpContext http) =>
        {
            await Identity.PlatformActor(store, http);
            var data = await store.Read<IdentityData>(Module.Identity, Guid.Empty);
            return new
            {
                roles = All(data).Prepend(Platform).Select(role => View(data, role)),
                grants = Defaults.Select(role => new { id = role.Id, role.Name, role.Description })
            };
        });
        g.MapPut("/{id}", async (string id, RoleInput input, State store, HttpContext http) =>
        {
            var actor = await Identity.PlatformActor(store, http);
            Rules.Require(id != PlatformRole, "صلاحيات المدير العام محمية.", 403);
            Rules.Require(GrantKeys.Contains(id) || Guid.TryParseExact(id, "D", out _), "معرّف الدور غير صالح.");
            var name = Rules.Required(input.Name, 80);
            var description = Rules.Required(input.Description, 600);
            var required = GrantKeys.Contains(id) ? id : null;
            Rules.Require(input.Grants is { Length: > 0 } && input.Grants.All(GrantKeys.Contains) &&
                input.Grants.Distinct().Count() == input.Grants.Length, "اختر نطاق صلاحية واحدًا على الأقل.");
            Rules.Require(required is null || input.Grants!.Contains(required), "احتفظ بالصلاحية الأساسية للدور.");
            return await store.Change<IdentityData, RoleView>(Module.Identity, Guid.Empty, data =>
            {
                var old = Find(data, id);
                Rules.Require((old?.Version ?? 0) == input.Version, "تغيّر الدور. حدّث الصفحة وأعد المحاولة.", 409);
                Rules.Require(!All(data).Prepend(Platform).Any(x => x.Id != id && string.Equals(x.Name, name, StringComparison.OrdinalIgnoreCase)),
                    "يوجد دور بهذا الاسم.");
                var role = new AccessRole(id, name, description, input.Grants!, input.Version + 1);
                data.Roles[id] = role;
                data.Audit.Log(actor, old is null ? "permission.create" : "permission.update", id, name);
                return View(data, role);
            });
        });
        g.MapDelete("/{id}", async (string id, int version, State store, HttpContext http) =>
        {
            var actor = await Identity.PlatformActor(store, http);
            Rules.Require(id != PlatformRole && !GrantKeys.Contains(id), "الأدوار الأساسية محمية من الحذف.", 403);
            await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
            {
                var role = Rules.Found(Find(data, id));
                Rules.Require(role.Version == version, "تغيّر الدور. حدّث الصفحة وأعد المحاولة.", 409);
                Rules.Require(Assigned(data, id) == 0 && Pending(data, id) == 0,
                    "أزل إسناد الدور من الحسابات والدعوات قبل حذفه.", 409);
                data.Roles.Remove(id);
                data.Audit.Log(actor, "permission.delete", id, role.Name);
                return true;
            });
            return Results.NoContent();
        });
    }

    public static RoleOption[] Assignable(IdentityData data, Actor actor) =>
        All(data).Where(x => actor.Platform || !x.Grants.Contains("center-config"))
            .Select(x => new RoleOption(x.Id, x.Name, x.Description, x.Grants)).ToArray();

    private static int Assigned(IdentityData data, string id) => id == PlatformRole
        ? data.Accounts.Count(x => x.Platform && x.Active)
        : data.Memberships.Count(x => !x.Archived && x.Roles.Contains(id));

    private static int Pending(IdentityData data, string id) =>
        data.Invites.Count(x => x.Expires > DateTimeOffset.UtcNow && x.Roles.Contains(id));

    private static RoleView View(IdentityData data, AccessRole role) => new(role.Id, role.Name, role.Description, role.Grants,
        role.Version, role.Id == PlatformRole, GrantKeys.Contains(role.Id) ? role.Id : null, Assigned(data, role.Id), Pending(data, role.Id));

    public record RoleInput(string Name, string Description, string[] Grants, int Version);
    public record RoleOption(string Id, string Name, string Description, string[] Grants);
    public record RoleView(string Id, string Name, string Description, string[] Grants, int Version,
        bool Protected, string? RequiredGrant, int Assigned, int Pending);
}
