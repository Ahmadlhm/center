using Center.Domain;
using Center.Infrastructure;

namespace Center.Features;

public sealed class MeetingPlanner(State store, ILogger<MeetingPlanner> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        do
        {
            try
            {
                var centers = store.Local(Module.Identity)
                    ? await Identity.ActiveCenters(store)
                    : await store.Send<CenterInfo[]>(Module.Identity, "/internal/active-centers", new { });
                var catalog = await Catalog.Read(store);
                foreach (var center in centers)
                {
                    var today = Rules.Today(center.TimeZone);
                    var people = await store.Read<PeopleData>(Module.People, center.Id);
                    var groups = people.Groups.Select(g => people.GroupAt(g.Id, today)).OfType<Group>()
                        .Select(group => (Group: group, Slot: group.SlotOn(today))).Where(x => x.Slot is not null).ToArray();
                    if (groups.Length == 0) continue;
                    var snapshot = await store.Read<EducationData>(Module.Education, center.Id);
                    if (groups.All(x => Education.HasGroupDay(snapshot, x.Group.Id, today))) continue;
                    await store.Change<EducationData, bool>(Module.Education, center.Id, data =>
                    {
                        foreach (var (group, slot) in groups.Where(x => !Education.HasGroupDay(data, x.Group.Id, today)))
                        {
                            var meeting = Education.ForGroup(group, slot!, today, people, data, catalog);
                            data.Meetings.Add(meeting);
                            data.Audit.Add(new(DateTimeOffset.UtcNow, Guid.Empty, "meeting.auto-schedule", meeting.Id.ToString()));
                        }
                        return true;
                    });
                }
            }
            catch (Exception error) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning("Scheduled encounter generation could not complete: {ErrorType}", error.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }
}
