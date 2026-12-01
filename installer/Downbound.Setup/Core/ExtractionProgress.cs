using System.Globalization;

namespace Downbound.Setup.Core;

/// <summary>Advisory byte telemetry. Never authorizes installation success.</summary>
internal sealed class ExtractionProgress
{
    public long Completed { get; private set; } = -1;
    public long Total { get; private set; }
    public double Fraction => Total > 0 ? (double)Completed / Total : 0;

    public bool TryAccept(string line)
    {
        var fields = line.Split(' ');
        if (fields.Length != 2 ||
            !long.TryParse(fields[0], NumberStyles.None, CultureInfo.InvariantCulture, out var done) ||
            !long.TryParse(fields[1], NumberStyles.None, CultureInfo.InvariantCulture, out var total) ||
            total <= 0 || total > int.MaxValue || done < 0 || done > total ||
            done <= Completed || (Total != 0 && Total != total)) return false;
        Completed = done;
        Total = total;
        return true;
    }

    public bool ReadLatest(string path)
    {
        try
        {
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            var length = file.Length;
            if (length <= 0 || length > 128 * 1024) return false;
            var start = Math.Max(0, length - 4096);
            file.Position = start;
            var bytes = new byte[(int)(length - start)];
            file.ReadExactly(bytes);
            var lines = System.Text.Encoding.ASCII.GetString(bytes).Split('\n');
            var changed = false;
            for (var i = start == 0 ? 0 : 1; i < lines.Length - 1; i++)
                changed |= TryAccept(lines[i].TrimEnd('\r'));
            return changed;
        }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
    }
}
