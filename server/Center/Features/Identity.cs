using System.Security.Cryptography;
using System.Text;
using Center.Domain;
using Center.Infrastructure;
using Microsoft.AspNetCore.Identity;

namespace Center.Features;

public static class Identity
{
    public static readonly Guid DemoCenter = Guid.Parse("e751f402-dbd9-449f-9d01-40b525f06c29");
    public static readonly Guid DemoAdmin = Guid.Parse("a62ab256-e646-4458-b21e-14132a0492dd");
    public static readonly Guid DemoTeacher = Guid.Parse("79ba9bb4-6618-49b5-ae9e-bdc87e2eda0c");
    public static readonly Guid DemoSecondTeacher = Guid.Parse("d5ce01f6-87dd-4723-a634-81dd3a805a6d");
    public const string DemoMap = "https://share.google/9aJWp46FtxrBkJsDT";
    private static readonly PasswordHasher<string> Hasher = new();
    public static string Token() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
    public static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    public static string Password(string value, bool platform = false)
    {
        var minimum = platform ? 12 : 8;
        Rules.Require(value.Length >= minimum && value.Length <= 128,
            platform ? "استخدم كلمة مرور من ١٢ إلى ١٢٨ خانة." : "استخدم كلمة مرور من ٨ إلى ١٢٨ خانة.");
        return Hasher.HashPassword("", value);
    }
    public static bool CheckPassword(Account account, string value) =>
        value.Length <= 128 && Hasher.VerifyHashedPassword("", account.Password, value) != PasswordVerificationResult.Failed;
    public static void WriteCookie(HttpContext context, IConfiguration config, string token) =>
        context.Response.Cookies.Append("center_session", token, new CookieOptions
        {
            HttpOnly = true, Secure = !config.GetValue<bool>("CENTER_ALLOW_HTTP"), SameSite = SameSiteMode.Strict, Path = "/", MaxAge = TimeSpan.FromHours(12)
        });
    public static async Task Initialize(State store, IConfiguration config)
    {
        if (!store.Local(Module.Identity)) return;
        var demo = config.GetValue<bool>("CENTER_DEMO");
        var email = config["CENTER_PLATFORM_EMAIL"];
        var password = config["CENTER_PLATFORM_PASSWORD"];
        await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
        {
            if (!data.Accounts.Any(x => x.Platform))
            {
                if (demo) data.Accounts.Add(new(Guid.NewGuid(), "admin", "platform@demo.local", Password("Demo-Platform-2026!", platform: true), true));
                else if (!string.IsNullOrWhiteSpace(email) && !string.IsNullOrEmpty(password))
                    data.Accounts.Add(new(Guid.NewGuid(), "admin", Rules.OriginalEmail(email), Password(password, platform: true), Platform: true, MustChangePassword: true));
            }
            foreach (var account in data.Accounts.Where(x => x.Platform && x.Name != "admin" &&
                (string.Equals(x.Email, demo ? "platform@demo.local" : "admin@centers.men", StringComparison.OrdinalIgnoreCase) ||
                 x.Name.All(ch => ch == '?' || ch == '\uFFFD' || char.IsWhiteSpace(ch)))).ToArray())
            {
                data.Accounts.Upsert(x => x.Id == account.Id, account with { Name = "admin" });
                data.Audit.Add(new(DateTimeOffset.UtcNow, Guid.Empty, "platform.account.rename", account.Id.ToString()));
            }
            if (demo && !data.Centers.Any(x => x.Id == DemoCenter))
            {
                data.Centers.Add(new(DemoCenter, "مركز نداء الخير القرآني", "Asia/Amman", MapUrl: DemoMap));
                data.Accounts.Add(new(DemoAdmin, "أحمد الخطيب", "admin@demo.local", Password("Demo-Admin-2026!")));
                data.Accounts.Add(new(DemoTeacher, "محمد العلي", "teacher@demo.local", Password("Demo-Teacher-2026!")));
                data.Accounts.Add(new(DemoSecondTeacher, "عمر الحسن", "omar@demo.local", Password("Demo-Omar-2026!")));
                data.Memberships.Add(new(DemoAdmin, DemoCenter, ["admin"], []));
                data.Memberships.Add(new(DemoTeacher, DemoCenter, ["teacher"], []));
                data.Memberships.Add(new(DemoSecondTeacher, DemoCenter, ["teacher"], []));
            }
            if (demo && !data.DemoMapInitialized)
            {
                if (data.Centers.Find(x => x.Id == DemoCenter) is { MapUrl: null } nada)
                    data.Centers.Upsert(x => x.Id == DemoCenter, nada with { MapUrl = DemoMap });
                data.DemoMapInitialized = true;
            }
            if (store.RequireMfa)
            {
                var administrators = data.Accounts.Where(x => x.Platform).Select(x => x.Id).ToHashSet();
                data.Sessions.RemoveAll(x => x.Authenticator is null && administrators.Contains(x.Account));
            }
            return true;
        });
    }
    public static string SessionToken(HttpContext context) => context.Request.Cookies["center_session"] ?? "";
    public static async Task<(Account Account, IdentityData Data)> Current(State store, HttpContext context)
    {
        return await Current(store, SessionToken(context));
    }
    private static async Task<(Account Account, IdentityData Data)> Current(State store, string token)
    {
        Rules.Require(token.Length == 64, "سجّل الدخول أولًا.", 401);
        var data = await store.Read<IdentityData>(Module.Identity, Guid.Empty);
        return (Current(data, token), data);
    }
    private static Account Current(IdentityData data, string token)
    {
        var session = SessionWithToken(data, token);
        var account = session is null ? null : data.Accounts.Find(x => x.Id == session.Account && x.Active);
        Rules.Require(account is not null, "انتهت الجلسة. سجّل الدخول من جديد.", 401);
        Rules.Require(account!.Platform || data.Memberships.Count(m => m.Account == account.Id) == 1, "يحتاج الحساب إلى عضوية مستقلة في المركز.", 403);
        return account!;
    }
    public static async Task<(Actor Actor, CenterInfo Center)> Context(State store, HttpContext context, Guid center, bool configuration = false)
    {
        var request = new Lookup(center, SessionToken(context), configuration);
        var result = store.Local(Module.Identity) ? await Resolve(store, request) :
            await store.Send<CenterAccess>(Module.Identity, "/internal/access", request);
        return (result.Actor, result.Center);
    }
    private static async Task<CenterAccess> Resolve(State store, Lookup input)
    {
        var (account, data) = await Current(store, input.Token);
        return Resolve(store, input, account, data);
    }
    private static CenterAccess Resolve(State store, Lookup input, Account account, IdentityData data)
    {
        var membership = data.Memberships.Find(x => x.Account == account.Id && x.Center == input.Center && x.Active);
        var info = data.Centers.Find(x => x.Id == input.Center && x.Active);
        RequireReady(store, account, data, input.Token);
        var grants = membership is null ? [] : Permissions.Grants(data, membership.Roles);
        if (input.Configuration)
        {
            Rules.Require(info != null && (account.Platform || grants.Contains("center-config")), "تعديل إعدادات المركز من صلاحيات مدير منصته.", 403);
            return new(new(account.Id, account.Name, account.Platform, input.Center, ["admin"], []), info!);
        }
        Rules.Require(membership is not null && info is not null, "ليس لديك صلاحية في هذا المركز.", 403);
        return new(new(account.Id, account.Name, account.Platform, input.Center, grants, membership!.Units), info!);
    }
    private static bool NeedsMfa(State store, Account account, Session? session) =>
        store.RequireMfa && account.Platform && session?.Authenticator != PlatformAuthenticator.Verified;
    private static Session? SessionWithToken(IdentityData data, string token)
    {
        var hash = Hash(token);
        return data.Sessions.Find(x => x.Hash == hash && x.Expires > DateTimeOffset.UtcNow);
    }
    private static void RequireReady(State store, Account account, IdentityData data, string token)
    {
        var session = SessionWithToken(data, token);
        Rules.Require(!account.MustChangePassword, "غيّر كلمة المرور المؤقتة أولًا.", 403);
        Rules.Require(!NeedsMfa(store, account, session), "أكمل التحقق برمز تطبيق Google Authenticator.", 403);
    }
    public static async Task AccountReady(State store, HttpContext http)
    {
        var (account, data) = await Current(store, http);
        RequireReady(store, account, data, SessionToken(http));
    }
    public record Lookup(Guid Center, string Token, bool Configuration = false);
    public record CenterAccess(Actor Actor, CenterInfo Center);
    public static async Task<Actor> PlatformActor(State store, HttpContext context)
    {
        var (account, data) = await Current(store, context);
        RequireReady(store, account, data, SessionToken(context));
        Rules.Require(account.Platform, "هذه العملية متاحة لإدارة المنصة.", 403);
        return new(account.Id, account.Name, true, Guid.Empty, [], []);
    }
    public static async Task<CenterInfo[]> ActiveCenters(State store) =>
        (await store.Read<IdentityData>(Module.Identity, Guid.Empty)).Centers.Where(c => c.Active).ToArray();
    public static void Map(WebApplication app)
    {
        app.MapPost("/internal/active-centers", (State store) => ActiveCenters(store));
        app.MapPost("/internal/access", (Lookup input, State store) => Resolve(store, input));
        app.MapPost("/internal/staff", (StaffLookup input, State store) => Staff(store, input.Center));
        var g = app.MapGroup("/api/auth");
        Passwords.Map(g);
        Permissions.Map(g);
        Catalog.Map(app);
        PlatformAuthenticator.Map(g);
        g.MapGet("/info", (IConfiguration config) => new { demo = config.GetValue<bool>("CENTER_DEMO") });
        g.MapGet("/directory", async (State store) =>
        {
            var data = await store.Read<IdentityData>(Module.Identity, Guid.Empty);
            return new { data.Brand, centers = data.Centers.Where(c => c.Active).OrderBy(c => c.Name).Select(c => new { c.Id, c.Name, c.Logo }) };
        });
        g.MapPut("/brand", async (PlatformBrand input, State store, HttpContext context) =>
        {
            var actor = await PlatformActor(store, context);
            return await store.Change<IdentityData, PlatformBrand>(Module.Identity, Guid.Empty, data =>
            {
                data.Brand = new(Rules.Required(input.Name), input.Logo is null ? data.Brand.Logo : ValidateLogo(input.Logo));
                data.Audit.Log(actor, "platform.brand", actor.Id);
                return data.Brand;
            });
        });
        g.MapPost("/login", async (Login input, HttpContext context, State store, IConfiguration config) =>
        {
            var email = Rules.OriginalEmail(input.Email);
            var token = Token();
            await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
            {
                var a = LoginAccount(data, email, input.Portal, input.Center);
                Rules.Require(a != null && (a.TemporaryUntil is null || a.TemporaryUntil > DateTimeOffset.UtcNow) && CheckPassword(a, input.Password),
                    "البريد أو كلمة المرور غير صحيحة.", 401);
                data.Sessions.RemoveAll(x => x.Expires <= DateTimeOffset.UtcNow);
                var authenticator = a!.Platform && store.RequireMfa ? PlatformAuthenticator.Pending : null;
                var duration = a.MustChangePassword ? 20 : authenticator is not null ? 10 : 720;
                data.Sessions.Add(new(Hash(token), a.Id, DateTimeOffset.UtcNow.AddMinutes(duration), Authenticator: authenticator));
                data.Audit.Add(new(DateTimeOffset.UtcNow, a.Id, "auth.login", (input.Center ?? a.Id).ToString()));
                return true;
            });
            WriteCookie(context, config, token);
            return Results.Ok(new { ok = true });
        }).RequireRateLimiting("public");
        g.MapGet("/me", async (HttpContext context, State store) =>
        {
            var (account, data) = await Current(store, context);
            var session = SessionWithToken(data, SessionToken(context));
            return new
            {
                account.Id, account.Name, account.Email, account.Platform, account.MustChangePassword,
                requiresMfa = NeedsMfa(store, account, session),
                hasAuthenticator = account.Authenticator != null,
                hasPasskey = data.Credentials.Any(x => x.Account == account.Id),
                centers = from m in data.Memberships
                          join c in data.Centers on m.Center equals c.Id
                          where m.Account == account.Id && m.Active && c.Active
                          select new { c.Id, c.Name, c.TimeZone, c.Logo, c.MapUrl, m.Units,
                              roles = Permissions.Grants(data, m.Roles), roleNames = Permissions.Names(data, m.Roles) }
            };
        });
        g.MapPost("/logout", async (HttpContext context, State store) =>
        {
            var hash = Hash(SessionToken(context));
            await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
            {
                var session = data.Sessions.Find(x => x.Hash == hash && x.Expires > DateTimeOffset.UtcNow);
                if (session is not null) data.Audit.Add(new(DateTimeOffset.UtcNow, session.Account, "auth.logout", session.Account.ToString()));
                return data.Sessions.RemoveAll(x => x.Hash == hash) > 0;
            });
            context.Response.Cookies.Delete("center_session");
            return Results.Ok(new { ok = true });
        });
        g.MapPost("/requests", async (Apply input, State store) =>
        {
            var name = Rules.Required(input.Name);
            var contact = Rules.Required(input.Contact);
            var email = Rules.OriginalEmail(input.Email);
            return await store.Change<IdentityData, Request>(Module.Identity, Guid.Empty, data =>
            {
                var existing = data.Requests.Find(x => x.Email == email && x.Name == name && x.State == "pending");
                if (existing != null) return existing;
                var record = new Request(Guid.NewGuid(), name, contact, email, "pending", DateTimeOffset.UtcNow);
                data.Requests.Add(record);
                return record;
            });
        }).RequireRateLimiting("public");
        g.MapGet("/requests", async (HttpContext context, State store) =>
        {
            await PlatformActor(store, context);
            var data = await store.Read<IdentityData>(Module.Identity, Guid.Empty);
            return new { requests = data.Requests.OrderByDescending(x => x.Created), centers = data.Centers.Where(x => x.DeletedAt is null) };
        });
        g.MapPost("/requests/{id:guid}/decision", async (Guid id, Decision input, HttpContext context, State store) =>
        {
            var actor = await PlatformActor(store, context);
            return await store.Change<IdentityData, object>(Module.Identity, Guid.Empty, data =>
            {
                var request = Rules.Found(data.Requests.Find(x => x.Id == id));
                if (request.State != "pending") return new { request };
                var reason = input.Approve ? null : Rules.Required(input.Reason, 500);
                var center = input.Approve ? new CenterInfo(Guid.NewGuid(), request.Name, "Asia/Amman") : null;
                var credentials = center != null && input.Temporary
                    ? Passwords.Issue(data, request.Contact, request.Email, center.Id, ["center-config"], []) : null;
                var token = center is null ? null : input.Temporary ? credentials?.Token : AddInvite(data, request.Contact, request.Email, center.Id, ["center-config"], []);
                if (center is not null) data.Centers.Add(center);
                request = request with { State = input.Approve ? "approved" : "rejected", Center = center?.Id, Reason = reason };
                data.Requests.Upsert(x => x.Id == id, request);
                data.Audit.Log(actor, "request." + request.State, id, reason);
                return new { request, token, credentials };
            });
        });
        g.MapPut("/centers/{center:guid}", async (Guid center, CreateCenter input, HttpContext context, State store) =>
        {
            var actor = await PlatformActor(store, context);
            Rules.Require(center != Guid.Empty, "معرّف المركز غير صالح.");
            var name = Rules.Required(input.Name);
            var zone = Rules.Required(input.TimeZone);
            TimeZoneInfo.FindSystemTimeZoneById(zone);
            return await store.Change<IdentityData, CreatedCenter>(Module.Identity, Guid.Empty, data =>
            {
                var existing = data.Centers.Find(x => x.Id == center);
                if (existing is not null) return new(existing, null);

                var info = new CenterInfo(center, name, zone);
                var credentials = input.Director is { } director
                    ? Passwords.Issue(data, Rules.Required(director.Name), Rules.OriginalEmail(director.Email), center, ["admin"], [])
                    : null;
                data.Centers.Add(info);
                data.Audit.Log(actor, "center.create", center);
                if (credentials is not null) data.Audit.Log(actor, "staff.provision", center);
                return new(info, credentials);
            });
        });
        g.MapPut("/centers/{center:guid}/active", async (Guid center, Active input, HttpContext context, State store) =>
        {
            var actor = await PlatformActor(store, context);
            return await store.Change<IdentityData, CenterInfo>(Module.Identity, Guid.Empty, data =>
            {
                var result = Rules.Found(data.Centers.Find(x => x.Id == center && x.DeletedAt is null)) with { Active = input.Value };
                data.Centers.Upsert(x => x.Id == center, result);
                data.Audit.Log(actor, "center.active", center, input.Value.ToString());
                return result;
            });
        });
        g.MapDelete("/centers/{center:guid}", async (Guid center, string confirmName, HttpContext context, State store) =>
        {
            var actor = await PlatformActor(store, context);
            await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
            {
                var existing = Rules.Found(data.Centers.Find(x => x.Id == center));
                Rules.Require(string.Equals(existing.Name, confirmName.Trim(), StringComparison.Ordinal), "اكتب اسم المركز كما يظهر للتأكيد.");
                if (existing.DeletedAt is not null) return true;
                data.Centers.Upsert(x => x.Id == center, existing with { Active = false, DeletedAt = DateTimeOffset.UtcNow });
                var accounts = data.Memberships.Where(x => x.Center == center).Select(x => x.Account).ToHashSet();
                accounts.ExceptWith(data.Memberships.Where(x => x.Center != center).Select(x => x.Account));
                accounts.ExceptWith(data.Accounts.Where(x => x.Platform).Select(x => x.Id));
                data.Sessions.RemoveAll(x => accounts.Contains(x.Account));
                data.PasswordResets.RemoveAll(x => accounts.Contains(x.Account));
                data.Invites.RemoveAll(x => x.Center == center);
                data.Audit.Log(actor, "center.delete", center);
                return true;
            });
            return Results.NoContent();
        });
        g.MapPost("/activate", async (Activation input, State store) =>
        {
            Rules.Require(input.Token.Length == 64, "رابط التفعيل غير صالح.");
            return await store.Change<IdentityData, object>(Module.Identity, Guid.Empty, data =>
            {
                var invite = Rules.Found(data.Invites.Find(x => x.Hash == Hash(input.Token) && x.Expires > DateTimeOffset.UtcNow));
                Rules.Require(data.Centers.Any(x => x.Id == invite.Center && x.Active), "هذا المركز غير مفعّل.", 403);
                CheckNewAccount(data, invite.Email, invite.Center);
                var account = new Account(Guid.NewGuid(), invite.Name, invite.Email, Password(input.Password));
                data.Accounts.Add(account);
                data.Memberships.Add(new(account.Id, invite.Center, invite.Roles, invite.Units));
                data.Invites.Remove(invite);
                return new { email = account.Email, center = invite.Center };
            });
        }).RequireRateLimiting("public");

        var c = app.MapGroup("/api/centers/{center:guid}/identity");
        c.MapGet("/staff", async (Guid center, State store, HttpContext context) =>
        {
            await Context(store, context, center);
            return await Staff(store, center);
        });
        c.MapGet("/staff/configuration", async (Guid center, State store, HttpContext context) =>
        {
            var (actor, _) = await Context(store, context, center, configuration: true);
            var data = await store.Read<IdentityData>(Module.Identity, Guid.Empty);
            var shared = data.Memberships.Where(m => m.Center != center).Select(m => m.Account).ToHashSet();
            var emails = data.Accounts.ToDictionary(a => a.Id, a => a.Email);
            return Staff(data, center, includeArchived: false).Select(s => new { s.Id, s.Name, s.Roles, s.AssignedRoles, s.RoleNames, s.Units, s.Active,
                email = emails[s.Id],
                accountManageable = actor.Platform || (!s.Roles.Contains("center-config") && !shared.Contains(s.Id)) });
        });
        c.MapGet("/roles/configuration", async (Guid center, State store, HttpContext context) =>
        {
            var (actor, _) = await Context(store, context, center, configuration: true);
            return Permissions.Assignable(await store.Read<IdentityData>(Module.Identity, Guid.Empty), actor);
        });
        c.MapPost("/staff/invite", async (Guid center, StaffInvite input, State store, HttpContext context) =>
        {
            await Context(store, context, center, configuration: true);
            var token = SessionToken(context);
            var people = await store.Read<PeopleData>(Module.People, center);
            Rules.Require(input.Units.All(id => people.Units.Any(u => u.Id == id && u.Active)), "اختر وحدات المركز الصحيحة.");
            return await store.Change<IdentityData, Passwords.Provisioned>(Module.Identity, Guid.Empty, data =>
            {
                var (actor, _) = Resolve(store, new(center, token, Configuration: true), Current(data, token), data);
                Permissions.ValidateAssignment(data, actor, input.Roles);
                var email = Rules.OriginalEmail(input.Email);
                Rules.Require(actor.Platform || !data.Invites.Any(i => i.Center == center && i.Email == email &&
                    Permissions.Grants(data, i.Roles).Contains("center-config") && i.Expires > DateTimeOffset.UtcNow), "يتولى المدير العام إدارة هذه الدعوة.", 403);
                var result = Passwords.Issue(data, Rules.Required(input.Name), email, center, input.Roles, input.Units);
                data.Audit.Log(actor, "staff.provision", center);
                return result;
            });
        });
        c.MapPost("/staff/{id:guid}/temporary", async (Guid center, Guid id, State store, HttpContext context) =>
        {
            var token = SessionToken(context);
            return await store.Change<IdentityData, Passwords.Provisioned>(Module.Identity, Guid.Empty, data =>
            {
                var (actor, _) = Resolve(store, new(center, token, Configuration: true), Current(data, token), data);
                GuardAccount(data, actor, center, id);
                var result = Passwords.Reissue(data, center, id);
                data.Audit.Log(actor, "staff.password.temporary", id);
                return result;
            });
        });
        c.MapDelete("/staff/{id:guid}/passkeys", async (Guid center, Guid id, State store, HttpContext context) =>
        {
            var token = SessionToken(context);
            await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
            {
                var (actor, _) = Resolve(store, new(center, token, Configuration: true), Current(data, token), data);
                Rules.Require(data.Accounts.Any(x => x.Id == id && !x.Platform) &&
                    data.Memberships.Any(x => x.Account == id && x.Center == center && x.Active), "الحساب خارج المركز.", 403);
                GuardAccount(data, actor, center, id);
                data.Credentials.RemoveAll(x => x.Account == id);
                data.Challenges.RemoveAll(x => x.Account == id);
                data.AndroidAttendanceKeys.RemoveAll(x => x.Account == id);
                data.AndroidAttendanceChallenges.RemoveAll(x => x.Account == id);
                data.Sessions.RemoveAll(x => x.Account == id);
                data.Audit.Log(actor, "staff.passkeys.revoke", id);
                return true;
            });
            return Results.NoContent();
        });
        c.MapPut("/staff/{id:guid}", async (Guid center, Guid id, StaffEdit input, State store, HttpContext context) =>
        {
            var (actor, _) = await Context(store, context, center, configuration: true);
            var token = SessionToken(context);
            Rules.Require(id != actor.Id, "يتولى مدير آخر تعديل عضويتك.");
            var people = await store.Read<PeopleData>(Module.People, center);
            Rules.Require(input.Units.All(id => people.Units.Any(u => u.Id == id && u.Active)), "اختر وحدات المركز الصحيحة.");
            return await store.Change<IdentityData, Membership>(Module.Identity, Guid.Empty, data =>
            {
                var (current, _) = Resolve(store, new(center, token, Configuration: true), Current(data, token), data);
                Permissions.ValidateAssignment(data, current, input.Roles);
                var entry = Rules.Found(data.Memberships.Find(x => x.Account == id && x.Center == center && !x.Archived));
                var account = Rules.Found(data.Accounts.Find(x => x.Id == id));
                GuardMembership(data, current, center, id);
                if (input.Name != null && input.Name != account.Name)
                {
                    GuardAccount(data, current, center, id);
                    data.Accounts.Upsert(x => x.Id == id, account with { Name = Rules.Required(input.Name) });
                }
                data.Invites.RemoveAll(i => i.Center == center && i.Email == account.Email);
                var updated = entry with { Roles = input.Roles, Units = input.Units, Active = input.Active };
                data.Memberships.Upsert(x => x == entry, updated);
                data.Audit.Log(current, "staff.update", id);
                return updated;
            });
        });
        c.MapDelete("/staff/{id:guid}", async (Guid center, Guid id, State store, HttpContext context) =>
        {
            var token = SessionToken(context);
            Rules.Require(token.Length == 64, "سجّل الدخول أولًا.", 401);
            await store.Change<IdentityData, bool>(Module.Identity, Guid.Empty, data =>
            {
                var (actor, _) = Resolve(store, new(center, token, Configuration: true), Current(data, token), data);
                Rules.Require(id != actor.Id, "لا يمكنك حذف حسابك الحالي.", 403);
                var membership = Rules.Found(data.Memberships.Find(m => m.Center == center && m.Account == id));
                var account = Rules.Found(data.Accounts.Find(a => a.Id == id && !a.Platform));
                GuardMembership(data, actor, center, id);
                if (membership.Archived) return false;

                data.Memberships.Upsert(m => m == membership, membership with { Active = false, Archived = true });
                data.Invites.RemoveAll(i => i.Center == center && i.Email == account.Email);
                if (data.Memberships.All(m => m.Account != id || m.Archived))
                {
                    data.Accounts.Upsert(a => a.Id == id, account with { Active = false });
                    Passwords.Revoke(data, id);
                    data.Credentials.RemoveAll(x => x.Account == id);
                    data.AndroidAttendanceKeys.RemoveAll(x => x.Account == id);
                }
                data.Audit.Log(actor, "staff.archive", id);
                return true;
            });
            return Results.NoContent();
        });
        c.MapPut("/profile", async (Guid center, CenterEdit input, State store, HttpContext context) =>
        {
            var (actor, info) = await Context(store, context, center, configuration: true);
            var zone = Rules.Required(input.TimeZone);
            TimeZoneInfo.FindSystemTimeZoneById(zone);
            return await store.Change<IdentityData, CenterInfo>(Module.Identity, Guid.Empty, data =>
            {
                var updated = info with { Name = Rules.Required(input.Name), TimeZone = zone, Logo = input.Logo is null ? info.Logo : ValidateLogo(input.Logo),
                    MapUrl = input.MapUrl is null ? info.MapUrl : ValidateMap(input.MapUrl) };
                data.Centers.Upsert(x => x.Id == center, updated);
                data.Audit.Log(actor, "center.profile", center);
                return updated;
            });
        });
    }
    private static string? ValidateMap(string value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var link = Rules.Required(value, 2048);
        Rules.Require(Uri.TryCreate(link, UriKind.Absolute, out var url) && url.Scheme == "https" &&
            string.IsNullOrEmpty(url.UserInfo), "أدخل رابط موقع HTTPS صالحًا.");
        return link;
    }
    private static string? ValidateLogo(string value)
    {
        if (value.Length == 0) return "";
        var parts = value.Split(',', 2);
        Rules.Require(parts.Length == 2 && parts[0] is "data:image/png;base64" or "data:image/jpeg;base64" && parts[1].Length <= 400_000,
            "ارفع شعار PNG أو JPEG بحجم لا يتجاوز ٣٠٠ كيلوبايت.");
        var bytes = Convert.FromBase64String(parts[1]);
        Rules.Require(parts[0] == "data:image/png;base64"
            ? bytes.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })
            : bytes.AsSpan().StartsWith(new byte[] { 255, 216, 255 }), "ملف الشعار غير صالح.");
        return value;
    }
    public static string AddInvite(IdentityData data, string name, string email, Guid center, string[] roles, Guid[] units)
    {
        var token = Token();
        data.Invites.RemoveAll(x => x.Center == center && x.Email == email);
        data.Invites.Add(new(Hash(token), name, email, center, roles, units, DateTimeOffset.UtcNow.AddDays(3)));
        return token;
    }
    internal static Account? LoginAccount(IdentityData data, string email, string? portal, Guid? center)
    {
        var matches = data.Accounts.Where(a => a.Active && a.Email == email && (portal == null || MatchesPortal(a, portal)))
            .Where(a =>
            {
                if (a.Platform) return center == null;
                var memberships = data.Memberships.Where(m => m.Account == a.Id).ToArray();
                return memberships.Length == 1 && memberships[0].Active && (center == null || memberships[0].Center == center) &&
                    data.Centers.Any(c => c.Id == memberships[0].Center && c.Active);
            }).Take(2).ToArray();
        return matches.Length == 1 ? matches[0] : null;
    }
    internal static void CheckNewAccount(IdentityData data, string email, Guid center)
    {
        Rules.Require(!data.Accounts.Any(a => a.Platform && a.Email == email), "استخدم بريدًا مختلفًا عن حساب المدير العام.");
        Rules.Require(!data.Memberships.Any(m => m.Center == center && !m.Archived && data.Accounts.Any(a => a.Id == m.Account && a.Email == email)),
            "يوجد حساب بهذا البريد في المركز. يمكنك تعديل عضويته من الحسابات والصلاحيات.");
    }
    private static void GuardMembership(IdentityData data, Actor actor, Guid center, Guid id) =>
        Rules.Require(actor.Platform || (!data.Accounts.Any(a => a.Id == id && a.Platform) &&
            !data.Memberships.Any(m => m.Account == id && m.Center == center && Permissions.Grants(data, m.Roles).Contains("center-config"))), "يتولى المدير العام إدارة هذا الحساب.", 403);
    private static void GuardAccount(IdentityData data, Actor actor, Guid center, Guid id)
    {
        GuardMembership(data, actor, center, id);
        Rules.Require(actor.Platform || !data.Memberships.Any(m => m.Account == id && m.Center != center), "يتولى المدير العام إدارة بيانات الحساب المشترك بين المراكز.", 403);
    }
    public static async Task<StaffView[]> Staff(State store, Guid center)
    {
        if (!store.Local(Module.Identity)) return await store.Send<StaffView[]>(Module.Identity, "/internal/staff", new StaffLookup(center));
        return Staff(await store.Read<IdentityData>(Module.Identity, Guid.Empty), center, includeArchived: true);
    }
    private static StaffView[] Staff(IdentityData data, Guid center, bool includeArchived) =>
        (from m in data.Memberships
         join a in data.Accounts on m.Account equals a.Id
         where m.Center == center && (includeArchived || !m.Archived)
         select new StaffView(a.Id, a.Name, Permissions.Grants(data, m.Roles), m.Units, a.Active && m.Active, m.Roles,
             Permissions.Names(data, m.Roles))).ToArray();
    public record StaffLookup(Guid Center);
    public record StaffView(Guid Id, string Name, string[] Roles, Guid[] Units, bool Active, string[] AssignedRoles, string[] RoleNames);
    public record Login(string Email, string Password, string? Portal = null, Guid? Center = null);
    internal static bool MatchesPortal(Account account, string portal) =>
        portal == (account.Platform ? "platform" : "center");
    public record Apply(string Name, string Contact, string Email);
    public record Decision(bool Approve, string? Reason, bool Temporary = false);
    public record CenterDirector(string Name, string Email);
    public record CreateCenter(string Name, string TimeZone, CenterDirector? Director);
    public record CreatedCenter(CenterInfo Center, Passwords.Provisioned? Credentials);
    public record Active(bool Value);
    public record Activation(string Token, string Password);
    public record StaffInvite(string Name, string Email, string[] Roles, Guid[] Units);
    public record StaffEdit(string[] Roles, Guid[] Units, bool Active, string? Name);
    public record CenterEdit(string Name, string TimeZone, string? Logo, string? MapUrl);
}
