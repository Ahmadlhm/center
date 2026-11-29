using System.Text.RegularExpressions;
using Center.Domain;
using Center.Infrastructure;
using Npgsql;
using NpgsqlTypes;

namespace Center.Features;

public static partial class Activity
{
    private const int PageSize = 50;
    private static readonly Module[] HistoricalModules = [Module.People, Module.Education, Module.Work];

    public record RequestEvent(string Method, string Path, int Status, Guid? Center, string Source, string? SessionHash);
    public record AuditQuery(Guid? Center, DateTimeOffset? Since, DateTimeOffset Until, int Take);
    private record Row(DateTimeOffset At, Guid? By, Guid? Center, string Source, string Action, string Target, int? Status, string? Reason);

    [GeneratedRegex("^[a-z][a-z-]{0,29}$", RegexOptions.CultureInvariant)]
    private static partial Regex RouteSegment();

    public static async Task Init(NpgsqlDataSource db)
    {
        await using var command = db.CreateCommand("""
            CREATE TABLE IF NOT EXISTS identity.activity (
                id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                at timestamptz NOT NULL DEFAULT now(),
                actor uuid,
                center uuid,
                source text NOT NULL,
                method text NOT NULL,
                path text NOT NULL,
                status integer NOT NULL
            );
            CREATE INDEX IF NOT EXISTS activity_at ON identity.activity(at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS activity_center_at ON identity.activity(center, at DESC, id DESC);
            """);
        await command.ExecuteNonQueryAsync();
    }

    public static void Capture(HttpContext http, State store, NpgsqlDataSource db, ILogger logger)
    {
        if (!http.Request.Path.StartsWithSegments("/api")) return;
        var parts = http.Request.Path.Value!.Split('/', StringSplitOptions.RemoveEmptyEntries);
        var token = Identity.SessionToken(http);
        var hash = token.Length == 64 ? Identity.Hash(token) : null;
        http.Response.OnCompleted(async () =>
        {
            var status = http.Response.StatusCode;
            if (status < 400 && http.Request.Path == "/api/auth/activity") return;
            var segment = parts.ElementAtOrDefault(1);
            var module = segment == "auth" ? "identity" : parts.ElementAtOrDefault(3);
            var source = module is "identity" or "people" or "education" or "work" or "import" or "documents" ? module : "gateway";
            var centerSegment = segment == "centers" ? parts.ElementAtOrDefault(2) :
                parts.ElementAtOrDefault(2) == "centers" ? parts.ElementAtOrDefault(3) : null;
            Guid? center = Guid.TryParse(centerSegment, out var id) ? id : null;
            var path = status == 404 ? "/api/…" : "/" + string.Join("/", parts.Take(10)
                .Select(part => Guid.TryParseExact(part, "D", out _) || RouteSegment().IsMatch(part) ? part : "…"));
            var method = http.Request.Method;
            if (method is not ("GET" or "HEAD" or "POST" or "PUT" or "DELETE" or "PATCH" or "OPTIONS")) method = "OTHER";
            var entry = new RequestEvent(method, path, status, center, source, hash);
            try
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                if (store.Local(Module.Identity)) await Record(entry, store, db, timeout.Token);
                else await store.Send<bool>(Module.Identity, "/internal/activity", entry, timeout.Token);
            }
            catch (Exception error)
            {
                logger.LogWarning("Could not save an API activity event ({ExceptionType}).", error.GetType().Name);
            }
        });
    }

    private static async Task<bool> Record(RequestEvent entry, State store, NpgsqlDataSource db, CancellationToken cancellation)
    {
        Guid? actor = null;
        var center = entry.Center;
        if (entry.SessionHash is not null)
        {
            var session = await store.ActivityActor(entry.SessionHash, cancellation);
            actor = session.Actor;
            center ??= session.Center;
        }
        await using var command = db.CreateCommand("""
            INSERT INTO identity.activity (actor, center, source, method, path, status) VALUES ($1,$2,$3,$4,$5,$6)
            """);
        Add(command, NpgsqlDbType.Uuid, actor);
        Add(command, NpgsqlDbType.Uuid, center);
        command.Parameters.AddWithValue(entry.Source);
        command.Parameters.AddWithValue(entry.Method);
        command.Parameters.AddWithValue(entry.Path);
        command.Parameters.AddWithValue(entry.Status);
        await command.ExecuteNonQueryAsync(cancellation);
        return true;
    }

    public static void MapIdentity(WebApplication app)
    {
        app.MapPost("/internal/activity", (RequestEvent entry, State store, NpgsqlDataSource db, CancellationToken cancellation) =>
            Record(entry, store, db, cancellation));
        app.MapGet("/api/auth/activity", async (HttpContext http, State store, NpgsqlDataSource db, string? kind,
            Guid? center, DateTimeOffset? since, DateTimeOffset? until, int? page, string? source) =>
        {
            await Identity.PlatformActor(store, http);
            var now = DateTimeOffset.UtcNow;
            var cutoff = until is { } end && end < now ? end.ToUniversalTime() : now;
            since = since?.ToUniversalTime();
            var pageNumber = page ?? 1;
            Rules.Require(pageNumber is >= 1 and <= 1000 && (since is null || since < cutoff), "حدّد فترة صالحة لسجل النشاط.");
            Rules.Require(kind is null or "audit" or "api", "نوع السجل غير صالح.");
            var skip = (pageNumber - 1) * PageSize;
            var data = await store.Read<IdentityData>(Module.Identity, Guid.Empty);
            var rows = kind == "api" ? await ApiRows(db, center, since, cutoff, source, skip, http.RequestAborted)
                : await AuditRows(store, data, center, since, cutoff, source, skip);
            var names = data.Accounts.ToDictionary(account => account.Id, account => account.Name);
            var centers = data.Centers.OrderBy(x => x.Name).Select(x => new { x.Id, x.Name, x.DeletedAt }).ToArray();
            return new
            {
                until = cutoff, hasNext = rows.Length > PageSize && pageNumber < 1000, centers,
                items = rows.Take(PageSize).Select(row => new
                {
                    row.At, row.By, actor = row.By is Guid id ? names.GetValueOrDefault(id) : null,
                    row.Center, row.Source, row.Action, row.Target, row.Status, row.Reason
                })
            };
        });
    }

    private static async Task<Row[]> ApiRows(NpgsqlDataSource db, Guid? center, DateTimeOffset? since, DateTimeOffset until,
        string? source, int skip, CancellationToken cancellation)
    {
        await using var command = db.CreateCommand("""
            SELECT at, actor, center, source, method, path, status
            FROM identity.activity
            WHERE ($1::uuid IS NULL OR center = $1) AND ($2::timestamptz IS NULL OR at >= $2)
              AND at < $3 AND ($4::text IS NULL OR source = $4)
            ORDER BY at DESC, id DESC LIMIT $5 OFFSET $6
            """);
        Add(command, NpgsqlDbType.Uuid, center);
        Add(command, NpgsqlDbType.TimestampTz, since);
        command.Parameters.AddWithValue(until);
        Add(command, NpgsqlDbType.Text, source);
        command.Parameters.AddWithValue(PageSize + 1);
        command.Parameters.AddWithValue(skip);
        var rows = new List<Row>();
        await using var reader = await command.ExecuteReaderAsync(cancellation);
        while (await reader.ReadAsync(cancellation))
            rows.Add(new(reader.GetFieldValue<DateTimeOffset>(0), Id(reader, 1), Id(reader, 2), reader.GetString(3),
                reader.GetString(4), reader.GetString(5), reader.GetInt32(6), null));
        return rows.ToArray();
    }

    private static async Task<Row[]> AuditRows(State store, IdentityData data, Guid? center, DateTimeOffset? since,
        DateTimeOffset until, string? source, int skip)
    {
        var rows = new List<Row>();
        if (source is null or "identity")
        {
            var centers = data.Centers.Select(x => x.Id).ToHashSet();
            var memberships = data.Memberships.ToLookup(x => x.Account, x => x.Center);
            var requests = data.Requests.ToDictionary(x => x.Id, x => x.Center);
            foreach (var entry in data.Audit.Where(x => x.At >= (since ?? DateTimeOffset.MinValue) && x.At < until))
            {
                var target = Guid.TryParse(entry.Target, out var id) ? id : Guid.Empty;
                Guid? scope = centers.Contains(target) ? target : requests.GetValueOrDefault(target)
                    ?? SingleCenter(memberships[target]) ?? SingleCenter(memberships[entry.By]);
                if (center is null || center == scope) rows.Add(FromAudit(scope, "identity", entry));
            }
        }
        var modules = HistoricalModules.Where(module => source is null || source == Source(module));
        var sets = await Task.WhenAll(modules.Select(async module =>
            (await store.ReadAudit(module, center, since, until, skip + PageSize + 1))
            .Select(row => FromAudit(row.Center, Source(module), row.Entry))));
        rows.AddRange(sets.SelectMany(x => x));
        return rows.OrderByDescending(x => x.At).Skip(skip).Take(PageSize + 1).ToArray();
    }

    private static Row FromAudit(Guid? center, string source, Audit entry) =>
        new(entry.At, entry.By == Guid.Empty ? null : entry.By, center, source, entry.Action, entry.Target, null, entry.Reason);
    private static string Source(Module module) => module.ToString().ToLowerInvariant();
    private static Guid? Id(NpgsqlDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetGuid(ordinal);
    private static Guid? SingleCenter(IEnumerable<Guid> ids) => ids.Distinct().Take(2).ToArray() is [var id] ? id : null;
    private static void Add(NpgsqlCommand command, NpgsqlDbType type, object? value) =>
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = type, Value = value ?? DBNull.Value });
}
