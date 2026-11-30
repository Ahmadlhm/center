namespace Center.Domain;

public record struct MemorizationAmount(int Juz, int Pages);

public sealed class MushafLayout
{
    private readonly Dictionary<int, (int Juz, int Page)> verseLocations = [];
    private readonly int[] juzLengths;
    private readonly int[] pageLengths;
    private readonly Dictionary<int, VerseSpan[]> juzSpans;
    private readonly int[] juzNumbers;

    public MushafLayout(PlatformCatalog reference)
    {
        var juzStarts = Starts(reference.Juz);
        juzNumbers = reference.Juz.OrderBy(part => part.Number).Select(part => part.Number).ToArray();
        var pageStarts = Starts(reference.Pages);
        juzLengths = new int[juzStarts.Length];
        pageLengths = new int[pageStarts.Length];
        var juz = 0;
        var page = 0;
        foreach (var surah in reference.Surahs.OrderBy(x => x.Number))
            for (var ayah = 1; ayah <= surah.Verses; ayah++)
            {
                var verse = surah.Number * 1000 + ayah;
                if (juz + 1 < juzStarts.Length && verse == juzStarts[juz + 1]) juz++;
                if (page + 1 < pageStarts.Length && verse == pageStarts[page + 1]) page++;
                verseLocations.Add(verse, (juz, page));
                juzLengths[juz]++;
                pageLengths[page]++;
            }
        juzSpans = verseLocations.GroupBy(verse => verse.Value.Juz)
            .ToDictionary(part => juzNumbers[part.Key], part => ToSpans(part.Select(verse => verse.Key)));
    }

    public IEnumerable<VerseSpan> InJuz(IEnumerable<int> parts) => parts.SelectMany(part => juzSpans[part]);
    public int PageCount => pageLengths.Length;

    public VerseSpan[] PartialSpans(IEnumerable<VerseSpan> baseline, IEnumerable<int> completeParts)
    {
        var excluded = completeParts.ToHashSet();
        return ToSpans(baseline.SelectMany(Rules.Verses).Where(verse =>
            verseLocations.TryGetValue(verse, out var location) && !excluded.Contains(juzNumbers[location.Juz])));
    }

    private static VerseSpan[] ToSpans(IEnumerable<int> verses)
    {
        var spans = new List<VerseSpan>();
        foreach (var verse in verses.Distinct().Order())
        {
            var surah = verse / 1000;
            var ayah = verse % 1000;
            if (spans.Count > 0 && spans[^1] is var last && last.Surah == surah && last.To + 1 == ayah)
                spans[^1] = last with { To = ayah };
            else
                spans.Add(new(surah, ayah, ayah));
        }
        return spans.ToArray();
    }

    private static int[] Starts(QuranPartition[] partitions) =>
        partitions.OrderBy(x => x.Number).Select(x => x.Surah * 1000 + x.Ayah).ToArray();

    public Progress Track() => new(this);

    public sealed class Progress(MushafLayout layout)
    {
        private readonly int[] juzCounts = new int[layout.juzLengths.Length];
        private readonly int[] pageCounts = new int[layout.pageLengths.Length];
        private readonly HashSet<int> seen = [];

        public MemorizationAmount Total { get; private set; }
        public int[] CompletedJuz() => layout.juzNumbers.Where((_, index) => juzCounts[index] == layout.juzLengths[index]).ToArray();

        public MemorizationAmount Add(IEnumerable<VerseSpan> spans)
        {
            var juz = 0;
            var pages = 0;
            foreach (var verse in spans.SelectMany(Rules.Verses))
            {
                if (!layout.verseLocations.TryGetValue(verse, out var location) || !seen.Add(verse)) continue;
                if (++juzCounts[location.Juz] == layout.juzLengths[location.Juz]) juz++;
                if (++pageCounts[location.Page] == layout.pageLengths[location.Page]) pages++;
            }
            Total = new(Total.Juz + juz, Total.Pages + pages);
            return new(juz, pages);
        }
    }
}
