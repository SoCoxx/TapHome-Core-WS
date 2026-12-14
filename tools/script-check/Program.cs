// Parses TapHome scripts with the TapHome app's own formula engine (TapHome.Core.Lib.Common), the code the Core runs.
// Usage: ScriptCheck <jobs.json>   jobs = [{ "file": "...", "vars": ["ModuleVar", ...], "eval": false, "rule": false }]
// "rule": parse as a smart rule script (Script, Equation, Formula rules and limiting conditions), where SLEEP and ADDERROR are not allowed.
// Prints one line per file: "OK <file>" (plus the variables it had to assume) or "FAIL <file>: line N: <message>".
// Exit code 1 when any file fails. Run it through probe/script-check.mjs, which builds it and fills in module variables.
using System.Reflection;
using System.Text.Json;
using TapHome.Core.Lib;
using TapHome.Core.Lib.Communication;
using TapHome.Core.Lib.Formulas;
using TapHome.Core.Lib.Model;
using TapHome.Core.Lib.Model.Formulas.DataTypes;

// Stand-in for the Core's services: a location on the newest protocol, the clock, and a Modbus device whose registers read 0.
public class Stub : DispatchProxy {
  public static readonly Guid Location = Guid.NewGuid();
  protected override object Invoke(MethodInfo m, object[] a) {
    switch (m.Name) {
      case "get_LocationId": return Location;
      case "GetProtocolVersion": return 1000;
      case "get_CoreUpTimeMs": return Environment.TickCount64;
    }
    var t = m.ReturnType;
    if (t == typeof(DateTime)) return m.Name.Contains("Utc") ? DateTime.UtcNow : DateTime.Now;
    if (t == typeof(void)) return null;
    if (t.IsArray) return Array.CreateInstance(t.GetElementType(), a?.OfType<ushort>().LastOrDefault() ?? 0);
    return t.IsValueType ? Activator.CreateInstance(t) : null;
  }
  public static T Make<T>() => Create<T, Stub>();
}

public record Job(string file, string[] vars, bool eval, bool rule);

public static class Program {
  public static int Main(string[] args) {
    ProtocolVersionsUtil.Init(Stub.Make<IProtocolVersionProvider>());
    var jobs = JsonSerializer.Deserialize<Job[]>(File.ReadAllText(args[0]));
    int failed = 0;
    foreach (var job in jobs) {
      // the app stores scripts with \r\n; the parser counts lines on that
      var text = File.ReadAllText(job.file).Replace("\r\n", "\n").Replace("\n", "\r\n");
      var vars = (job.vars ?? []).Select(v => new MutableKeyValuePair<string, DataType>(v, new DataType(""))).ToList();
      var assumed = new List<string>();
      try {
        Script s;
        for (int tries = 0; ; tries++) {
          try {
            s = job.rule
              // the Core builds rule scripts without SLEEP and without an error collector (so no ADDERROR/ADDWARNING/ADDINFO)
              ? new Script(text, Stub.Make<IBaseDeviceManager>(), Stub.Make<ICoreTimeProvider>(), null,
                  null, new Dictionary<string, DataType>(), vars, isSleepAllowed: false)
              : new Script(Stub.Make<IModbusLiteralDevice>(), new FormulaCustomErrorsCollector(), Stub.Make<IBaseDeviceManager>(),
                  Stub.Make<ICoreTimeProvider>(), text, null, new Dictionary<string, DataType>(), vars);
            break;
          } catch (FormulaParseException e) when (tries < 100 && e.Message.StartsWith("Unknown variable or constant '")) {
            // a device value (Mu, Le, St ...) or a module variable the caller didn't list: assume it and parse again
            var name = e.Message.Split('\'')[1];
            assumed.Add(name);
            vars.Add(new(name, new DataType("")));
          }
        }
        var eval = job.eval ? $"  = {s.Eval()}" : "";
        Console.WriteLine($"OK   {job.file}{eval}{(assumed.Count > 0 ? "  (assumed: " + string.Join(", ", assumed) + ")" : "")}");
      } catch (Exception e) {
        failed++;
        var line = (e as FormulaParseException)?.ParseContext?.Line ?? (e.GetType().GetProperty("Line")?.GetValue(e) as int?);
        Console.WriteLine($"FAIL {job.file}: {(line != null ? $"line {line}: " : "")}{e.GetType().Name}: {e.Message}");
      }
    }
    return failed > 0 ? 1 : 0;
  }
}
