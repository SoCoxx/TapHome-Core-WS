// Parses TapHome scripts with the TapHome app's own formula engine (TapHome.Core.Lib.Common), the code the Core runs.
// Usage: ScriptCheck <jobs.json>   jobs = { "protocol": 89, "eval": false, "scripts": [{ "text": "...", "vars": ["ModuleVar", ...],
//   "deviceVars": [...], "constants": [...], "sleep": true, "customErrors": true, "assume": true }] }, see checkScript in probe/script-parser.mjs
// Prints a JSON list with { ok, line, error, value, evalError } per script. Run it through probe/script-check.mjs --app or --eval.
//        ScriptCheck --language    prints the functions, data types and enums of the script language as JSON, each with the
// lowest protocol version that has it (for probe/build-script-language.mjs)
using System.Reflection;
using System.Text.Json;
using TapHome.Core.Lib;
using TapHome.Core.Lib.Communication;
using TapHome.Core.Lib.Formulas;
using TapHome.Core.Lib.Model;
using TapHome.Core.Lib.Model.Formulas.DataTypes;
using Function = TapHome.Core.Lib.Formulas.Function;

// Stand-in for the Core's services: a location on the newest protocol, the clock, and a Modbus device whose registers read 0.
public class Stub : DispatchProxy {
  public static readonly Guid Location = Guid.NewGuid();
  public static int Protocol = 1000;
  protected override object Invoke(MethodInfo m, object[] a) {
    switch (m.Name) {
      case "get_LocationId": return Location;
      case "GetProtocolVersion": return Protocol;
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

public record Item(string text, string[] vars, string[] deviceVars, string[] constants, bool? sleep, bool? customErrors, bool? assume);
public record Jobs(int protocol, bool eval, Item[] scripts);

public static class Program {
  public static int Main(string[] args) {
    ProtocolVersionsUtil.Init(Stub.Make<IProtocolVersionProvider>());
    if (args[0] == "--language") { Console.WriteLine(Language()); return 0; }
    var jobs = JsonSerializer.Deserialize<Jobs>(File.ReadAllText(args[0]));
    Stub.Protocol = jobs.protocol;
    Console.WriteLine(JsonSerializer.Serialize(jobs.scripts.Select(x => Check(x, jobs.eval))));
    return 0;
  }

  static object Check(Item job, bool eval) {
    // the app stores scripts with \r\n; the parser counts lines on that
    var text = job.text.Replace("\r\n", "\n").Replace("\n", "\r\n");
    var vars = (job.vars ?? []).Select(v => new MutableKeyValuePair<string, DataType>(v, new DataType(""))).ToList();
    var deviceVars = job.deviceVars?.Select(v => new FormulaDeviceVariable { Abbreviation = v }).ToList();
    var constants = (job.constants ?? []).ToDictionary(v => v, v => new DataType(""));
    try {
      Script s;
      for (int tries = 0; ; tries++) {
        try {
          s = job.customErrors != false
            ? new Script(Stub.Make<IModbusLiteralDevice>(), new FormulaCustomErrorsCollector(), Stub.Make<IBaseDeviceManager>(),
                Stub.Make<ICoreTimeProvider>(), text, deviceVars, constants, vars)
            // the Core builds rule scripts without an error collector (so no ADDERROR/ADDWARNING/ADDINFO), and most without SLEEP
            : new Script(text, Stub.Make<IBaseDeviceManager>(), Stub.Make<ICoreTimeProvider>(), null,
                deviceVars, constants, vars, isSleepAllowed: job.sleep != false);
          break;
        } catch (FormulaParseException e) when (job.assume == true && tries < 100 && e.Message.StartsWith("Unknown variable or constant '")) {
          // a device value (Mu, Le, St ...) or a module variable the caller didn't list: assume it and parse again
          vars.Add(new(e.Message[(e.Message.IndexOf('\'') + 1)..e.Message.LastIndexOf('\'')], new DataType("")));
        }
      }
      if (!eval) return new { ok = true };
      try { return new { ok = true, value = $"{s.Eval()}" }; } catch (Exception e) { return new { ok = true, evalError = $"{e.GetType().Name}: {e.Message}" }; }
    } catch (Exception e) {
      return new { ok = false, line = (e as FormulaParseException)?.ParseContext?.Line ?? (e.GetType().GetProperty("Line")?.GetValue(e) as int?), error = $"{e.GetType().Name}: {e.Message}" };
    }
  }

  // ---------- the language as data ----------
  static string Parse(string text) {
    try {
      new Script(Stub.Make<IModbusLiteralDevice>(), new FormulaCustomErrorsCollector(), Stub.Make<IBaseDeviceManager>(), Stub.Make<ICoreTimeProvider>(), text, null, [], []);
      return null;
    } catch (Exception e) { return e.Message; }
  }
  // the lowest protocol version with which the text isn't refused as too new; 0 = always there
  static int Since(string text) {
    for (Stub.Protocol = 0; Stub.Protocol < 1000; Stub.Protocol++) if (Parse(text)?.Contains("not supported") != true) break;
    var p = Stub.Protocol;
    Stub.Protocol = 1000;
    return p == 1000 ? throw new Exception($"never supported: {text}: {Parse(text)}") : p;
  }
  static string Language() {
    var types = new SortedDictionary<string, object>(StringComparer.Ordinal);
    var enums = new Dictionary<string, string>(); // type -> one of its values, as an argument
    foreach (var (key, def) in Formula.DataTypeDefinitions) {
      var name = key.ToString();
      var info = new SortedDictionary<string, object> { ["since"] = Since($"{name} x;") };
      if (def.LiteralCtor != null) {
        var type = new[] { typeof(DayOfWeek).Assembly, typeof(System.Globalization.CompareOptions).Assembly, typeof(Script).Assembly, typeof(DataType).Assembly }
          .SelectMany(a => a.GetTypes()).First(t => t.IsEnum && t.Name == name);
        var values = new SortedDictionary<string, object>(StringComparer.Ordinal);
        foreach (var v in Enum.GetNames(type)) values[v] = new[] { Convert.ToInt32(Enum.Parse(type, v)), Since($"{name}.{v};") };
        info["values"] = values;
        enums[name] = $"{name}.{values.Keys.First()}";
      }
      types[name] = info;
    }
    var sizes = typeof(Function).Assembly.GetTypes().Where(t => !t.IsAbstract && t.IsSubclassOf(typeof(Function)))
      .Select(t => (Function)System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(t))
      .ToDictionary(f => f.MyFunctionName, f => (f.MinNumberOfParameters, f.MaxNumberOfParameters), StringComparer.OrdinalIgnoreCase);
    var functions = new SortedDictionary<string, object>(StringComparer.Ordinal);
    foreach (var (key, def) in Formula.FunctionConstructors) {
      var name = key.ToString();
      var (min, max) = sizes[name];
      var enumArgs = (def.SuggestedParameterLiteral?.Invoke() ?? []).ToDictionary(x => x.Key.ToString(),
        x => Formula.DataTypeDefinitions.First(d => ReferenceEquals(d.Value, x.Value)).Key.ToString());
      // numbers that fall, for functions that compare two limits
      string Call(int n) => $"{name}({string.Join(", ", Enumerable.Range(0, n).Select(i => enumArgs.TryGetValue(i.ToString(), out var t) ? enums[t] : $"{100 - i}"))});";
      var even = max > min && Parse(Call(min)) == null && Parse(Call(min + 1)) != null; // SWITCH takes pairs
      var info = new SortedDictionary<string, object> { ["min"] = min, ["max"] = max, ["since"] = Since(Call(min)) };
      if (even) info["even"] = true;
      if (enumArgs.Count > 0) info["enums"] = enumArgs;
      var error = Parse(Call(min));
      if (error != null) throw new Exception($"{Call(min)} {error}");
      functions[name] = info;
    }
    return JsonSerializer.Serialize(new { functions, types });
  }
}
