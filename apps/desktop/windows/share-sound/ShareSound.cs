// slandr-share-sound.exe (0.10.2): the computer's sound without Slandr's own, for a screen share on Windows 10.
//
// Chromium leaves its own process tree out of a share's sound only on Windows 11 (media_switches.cc's
// IsWindowsProcessLoopbackCaptureSupported), so on Windows 10 the call's voices went into the share and everyone heard
// themselves. Windows itself can do it from Windows 10 2004 (build 19041): "process loopback" capture, asked to leave
// one process tree out. The desktop app's main process starts this helper with its own PID; the helper captures
// everything the computer plays except that tree (the app's audio service, which plays the call, is a child of main)
// and writes it to stdout in small frames (src/shareSoundFrames.js reads them). The capture code is the sound probe's
// (2026-12-05), measured on Windows 10 and 11.
//
// Built by scripts/share-sound.mjs with the C# compiler inside Windows (.NET Framework 4.8's csc.exe): C# 5, so no
// string interpolation, no `out var`, no expression-bodied members.
//
//   slandr-share-sound.exe --exclude <pid> [--parent <pid>]    stream: the frames on stdout (what the app runs);
//                                                               --exclude self leaves only the helper out (a control);
//                                                               a capture that can't open ends with an ERROR frame,
//                                                               exit 75 when it's "not now" (as --check), else 2
//   slandr-share-sound.exe --check [--wait-ms <n>]              can this Windows do it? exit 0 yes; 2 no, and why on
//                                                               stderr; 75 not now (Windows' sound wasn't ready: the
//                                                               activation took over n ms, default 7500, or the audio
//                                                               service or the device wasn't there yet)
//   slandr-share-sound.exe --version                            the version and the frames' protocol
//   slandr-share-sound.exe --level <f1>,<f2> --seconds <n> [--exclude <pid>]
//                                                               how loud two tones are in n seconds, as JSON (checks);
//                                                               a capture that fails or gets under half its sound is
//                                                               {"ok":false,"stage":"capture"}, exit 2
// (--include <pid>, one program's sound only, is left for per-window sound: not built.)
//
// Frames: an 8-byte header 'S' 'S' type flags(0) length(u32 LE), then the payload. HELLO (1, JSON), PCM (2, s16le
// stereo 48 kHz, a multiple of 4 bytes, at most 19,200 = 100 ms), SILENCE (3, u32 frames), BEAT (4, empty, every
// 500 ms), ERROR (5, JSON). The helper ends when its stdin ends (the app gone, however it went), when the process
// named by --parent or --exclude ends, and when a write to stdout fails. A --exclude PID that isn't a running process is
// refused (ERROR {stage:"exclude"}, exit 2): Windows would otherwise leave nothing out and capture the call too.
using System;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Slandr.ShareSound {
  [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAgileObject { }

  [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IActivateAudioInterfaceAsyncOperation {
    void GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
  }

  [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IActivateAudioInterfaceCompletionHandler {
    void ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
  }

  [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioClient {
    [PreserveSig] int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr sessionGuid);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint padding);
    [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
  }

  [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IAudioCaptureClient {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
  }

  // Windows calls this when the activation is done; agile, so it can be called from any thread
  public class Handler : IActivateAudioInterfaceCompletionHandler, IAgileObject {
    public readonly ManualResetEvent Done = new ManualResetEvent(false);
    public int Result = -1;
    public object Client;
    public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) {
      try { int hr; object o; op.GetActivateResult(out hr, out o); Result = hr; Client = o; }
      catch (Exception e) { Result = Marshal.GetHRForException(e); }
      Done.Set();
    }
  }

  static class Native {
    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
    public static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path,
      [MarshalAs(UnmanagedType.LPStruct)] Guid riid, IntPtr activationParams,
      IActivateAudioInterfaceCompletionHandler handler, out IActivateAudioInterfaceAsyncOperation op);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll")]
    public static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    public const uint SYNCHRONIZE = 0x00100000, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

    // A handle to a process that is running now (kept open, so its PID can't be reused while the helper runs), or zero
    public static IntPtr Running(int pid) {
      IntPtr h = OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (h == IntPtr.Zero) return h;
      if (WaitForSingleObject(h, 0) == 0) { CloseHandle(h); return IntPtr.Zero; } // signalled: it has already ended
      return h;
    }

    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr handle);

    // Ends the helper (exit 0) when the process behind the handle ends
    public static void ExitWith(IntPtr h) { ExitWith(h, null, 0); }

    // The same, saying so first (last) and with an exit code
    public static void ExitWith(IntPtr h, Action last, int code) {
      Thread watch = new Thread(delegate () {
        WaitForSingleObject(h, 0xFFFFFFFF);
        if (last != null) { try { last(); } catch (Exception) { } }
        Environment.Exit(code);
      });
      watch.IsBackground = true;
      watch.Start();
    }

    [DllImport("kernel32.dll")]
    public static extern IntPtr GetStdHandle(int which);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool WriteFile(IntPtr handle, byte[] buffer, int count, out int written, IntPtr overlapped);
  }

  // One process-loopback capture: 48 kHz, 16-bit, stereo, shared mode, event driven, a 200 ms buffer
  sealed class Loopback : IDisposable {
    public const int RATE = 48000;
    public const int EXCLUDE = 1; // PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE (0 would be INCLUDE)
    public IAudioClient Client;
    public IAudioCaptureClient Capture;
    public EventWaitHandle Ready;
    public string Stage = "activate";
    public int Hr = -1;

    // Opens and starts it; on failure Stage and Hr say where and why, and the rest is released. The activation is waited
    // for up to waitMs, calling waiting (if given) every 250 ms meanwhile: a reopen beats while it waits.
    public static Loopback Open(int pid, int mode, int waitMs, Action waiting) {
      Loopback lb = new Loopback();
      IntPtr p = Marshal.AllocHGlobal(12), pv = Marshal.AllocHGlobal(32), fmt = Marshal.AllocHGlobal(20);
      try {
        // AUDIOCLIENT_ACTIVATION_PARAMS { AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, { pid, mode } }
        Marshal.WriteInt32(p, 0, 1); Marshal.WriteInt32(p, 4, pid); Marshal.WriteInt32(p, 8, mode);
        // PROPVARIANT VT_BLOB { cbSize, pBlobData }
        for (int i = 0; i < 32; i += 4) Marshal.WriteInt32(pv, i, 0);
        Marshal.WriteInt16(pv, 0, 65);
        Marshal.WriteInt32(pv, 8, 12);
        Marshal.WriteIntPtr(pv, IntPtr.Size == 8 ? 16 : 12, p);
        Handler h = new Handler();
        IActivateAudioInterfaceAsyncOperation op;
        try {
          Native.ActivateAudioInterfaceAsync("VAD\\Process_Loopback", new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), pv, h, out op);
        } catch (Exception e) { lb.Hr = Marshal.GetHRForException(e); return lb; }
        int waited = 0;
        while (!h.Done.WaitOne(Math.Min(250, waitMs - waited))) {
          waited += 250;
          if (waited >= waitMs) { lb.Stage = "activate-timeout"; return lb; }
          if (waiting != null) waiting();
        }
        GC.KeepAlive(op);
        if (h.Result < 0 || h.Client == null) { lb.Hr = h.Result; return lb; }
        lb.Client = (IAudioClient)h.Client;
        // WAVEFORMATEX: PCM, 2 channels, 48 kHz, 16-bit
        Marshal.WriteInt16(fmt, 0, 1); Marshal.WriteInt16(fmt, 2, 2); Marshal.WriteInt32(fmt, 4, RATE);
        Marshal.WriteInt32(fmt, 8, RATE * 4); Marshal.WriteInt16(fmt, 12, 4); Marshal.WriteInt16(fmt, 14, 16);
        Marshal.WriteInt16(fmt, 16, 0);
        uint flags = 0x00020000u | 0x00040000u | 0x80000000u; // LOOPBACK | EVENTCALLBACK | AUTOCONVERTPCM
        lb.Stage = "initialize";
        lb.Hr = lb.Client.Initialize(0, flags, 2000000, 0, fmt, IntPtr.Zero);
        if (lb.Hr < 0) { lb.Dispose(); return lb; }
        lb.Ready = new EventWaitHandle(false, EventResetMode.AutoReset);
        lb.Stage = "event";
        lb.Hr = lb.Client.SetEventHandle(lb.Ready.SafeWaitHandle.DangerousGetHandle());
        if (lb.Hr < 0) { lb.Dispose(); return lb; }
        Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
        object svc;
        lb.Stage = "service";
        lb.Hr = lb.Client.GetService(ref iidCapture, out svc);
        if (lb.Hr < 0) { lb.Dispose(); return lb; }
        lb.Capture = (IAudioCaptureClient)svc;
        lb.Stage = "start";
        lb.Hr = lb.Client.Start();
        if (lb.Hr < 0) { lb.Dispose(); return lb; }
        lb.Stage = "ok";
        return lb;
      } finally {
        Marshal.FreeHGlobal(p); Marshal.FreeHGlobal(pv); Marshal.FreeHGlobal(fmt);
      }
    }

    public bool Ok { get { return Stage == "ok"; } }

    public void Dispose() {
      if (Client != null) { try { Client.Stop(); } catch (Exception) { } }
      if (Capture != null) { try { Marshal.ReleaseComObject(Capture); } catch (Exception) { } Capture = null; }
      if (Client != null) { try { Marshal.ReleaseComObject(Client); } catch (Exception) { } Client = null; }
      if (Ready != null) { Ready.Close(); Ready = null; }
      if (Stage == "ok") Stage = "closed";
    }
  }

  // The frames on stdout, written from one thread only (the capture thread), with WriteFile itself: .NET's console
  // stream and FileStream both treat a pipe whose reader has gone (ERROR_NO_DATA) as written, and a helper nobody reads
  // must end
  static class Frames {
    public const byte HELLO = 1, PCM = 2, SILENCE = 3, BEAT = 4, ERROR = 5;
    public const int MAX_PCM = 19200;
    static readonly byte[] buffer = new byte[8 + MAX_PCM];
    static IntPtr output;

    public static void Open() { output = Native.GetStdHandle(-11); } // STD_OUTPUT_HANDLE

    public static void Write(byte type, byte[] payload, int offset, int count) {
      buffer[0] = (byte)'S'; buffer[1] = (byte)'S'; buffer[2] = type; buffer[3] = 0;
      buffer[4] = (byte)count; buffer[5] = (byte)(count >> 8); buffer[6] = (byte)(count >> 16); buffer[7] = (byte)(count >> 24);
      if (count > 0) Buffer.BlockCopy(payload, offset, buffer, 8, count);
      int left = 8 + count;
      while (left > 0) {
        int written;
        if (!Native.WriteFile(output, buffer, left, out written, IntPtr.Zero) || written <= 0) Environment.Exit(3); // nobody reads us any more
        left -= written;
        if (left > 0) Buffer.BlockCopy(buffer, written, buffer, 0, left);
      }
    }

    public static void Json(byte type, string json) {
      byte[] b = Encoding.UTF8.GetBytes(json);
      Write(type, b, 0, b.Length);
    }

    public static void Silence(uint frames) {
      byte[] b = new byte[] { (byte)frames, (byte)(frames >> 8), (byte)(frames >> 16), (byte)(frames >> 24) };
      Write(SILENCE, b, 0, 4);
    }
  }

  static class Program {
    const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);
    const int AUDCLNT_S_BUFFER_EMPTY = 0x08890001; // a success code: no packet waiting
    const uint AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY = 1, AUDCLNT_BUFFERFLAGS_SILENT = 2;
    const int REOPENS_PER_MINUTE = 5;
    // "Not now" (EX_TEMPFAIL), from --check and the stream mode: the supervisor asks again later instead of keeping a
    // "no" for the run
    const int NOT_NOW = 75;
    const int AUDCLNT_E_DEVICE_IN_USE = unchecked((int)0x8889000A), AUDCLNT_E_SERVICE_NOT_RUNNING = unchecked((int)0x88890010);
    const int E_NOTFOUND = unchecked((int)0x80070490); // no output device at that moment
    // The stream mode's activation wait: inside the app's 1.5 s HELLO limit (src/shareSound.js TIMING.helloMs), so a
    // slow activation ends as "not now" (75) rather than as a helper the app gave up on
    const int RUN_WAIT_MS = 1000;

    static string Hex(int hr) { return "0x" + hr.ToString("X8", CultureInfo.InvariantCulture); }

    static int Usage(string why) {
      Console.Error.WriteLine("slandr-share-sound: " + why);
      Console.Error.WriteLine("usage: --exclude <pid> [--parent <pid>] | --check [--wait-ms <n>] | --version | --level <f1>,<f2> --seconds <n> [--exclude <pid>]");
      return 64;
    }

    static string Version() {
      object[] a = Assembly.GetExecutingAssembly().GetCustomAttributes(typeof(AssemblyInformationalVersionAttribute), false);
      return a.Length > 0 ? ((AssemblyInformationalVersionAttribute)a[0]).InformationalVersion : "0.0.0-dev";
    }

    static bool Pid(string s, out int pid) {
      return int.TryParse(s, NumberStyles.None, CultureInfo.InvariantCulture, out pid) && pid > 0;
    }

    [MTAThread]
    static int Main(string[] args) {
      string mode = null, level = null;
      int exclude = 0, parent = 0, seconds = 0, waitMs = 7500;
      bool self = false, excluded = false;
      for (int i = 0; i < args.Length; i++) {
        string a = args[i];
        string v = i + 1 < args.Length ? args[i + 1] : null;
        if (a == "--version" || a == "--check") { if (mode != null) return Usage("one mode at a time"); mode = a; }
        else if (a == "--exclude") {
          if (excluded) return Usage("--exclude once");
          excluded = true;
          // "self": everything but this helper, the control that carries the call (the app's development switch)
          if (v == "self") { exclude = System.Diagnostics.Process.GetCurrentProcess().Id; self = true; }
          else if (v == null || !Pid(v, out exclude)) return Usage("--exclude takes a process id");
          i++;
        }
        else if (a == "--parent") { if (v == null || !Pid(v, out parent)) return Usage("--parent takes a process id"); i++; }
        else if (a == "--level") { if (mode != null || v == null) return Usage("--level takes two frequencies"); mode = a; level = v; i++; }
        else if (a == "--wait-ms") {
          if (v == null || !int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out waitMs) || waitMs < 1 || waitMs > 60000) return Usage("--wait-ms takes 1 to 60000");
          i++;
        }
        else if (a == "--seconds") {
          if (v == null || !int.TryParse(v, NumberStyles.None, CultureInfo.InvariantCulture, out seconds) || seconds < 1 || seconds > 60) return Usage("--seconds takes 1 to 60");
          i++;
        }
        else if (a == "--include") return Usage("--include (one program's sound) is not built");
        else return Usage("unknown argument " + a);
      }
      if (mode == "--version") {
        Console.Out.WriteLine("slandr-share-sound " + Version() + " protocol 1");
        return 0;
      }
      if (mode == "--check") return Check(waitMs);
      if (mode == "--level") {
        string[] f = level.Split(',');
        int f1, f2;
        if (f.Length != 2 || !int.TryParse(f[0], NumberStyles.None, CultureInfo.InvariantCulture, out f1) || !int.TryParse(f[1], NumberStyles.None, CultureInfo.InvariantCulture, out f2)
          || f1 < 20 || f2 < 20 || f1 > 20000 || f2 > 20000) return Usage("--level takes two frequencies, 20 to 20000 Hz");
        if (seconds == 0) return Usage("--level needs --seconds");
        return Level(exclude, self, f1, f2, seconds);
      }
      if (exclude == 0) return Usage("--exclude <pid> is the app's mode");
      return Run(exclude, self, parent);
    }

    // Can this Windows do it: activate, initialize and start a capture that leaves this helper out, then stop. No
    // sound is read or written. An activation that takes longer than waitMs (a busy PC, or the audio service still
    // starting at sign-in), the audio service not running, the device held by an exclusive-mode program, no device at
    // that moment or the device changing during the check is "not now" (75), not a "no" (2).
    static int Check(int waitMs) {
      Loopback lb = Loopback.Open(System.Diagnostics.Process.GetCurrentProcess().Id, Loopback.EXCLUDE, waitMs, null);
      if (!lb.Ok) {
        bool later = Later(lb);
        Console.Error.WriteLine((later ? "not now: " : "not available: ") + lb.Stage + " " + Hex(lb.Hr));
        return later ? NOT_NOW : 2;
      }
      lb.Dispose();
      Console.Out.WriteLine("ok");
      return 0;
    }

    // A capture that couldn't open for a passing reason (--check's and the stream mode's "not now")
    static bool Later(Loopback lb) {
      return lb.Stage == "activate-timeout" || lb.Hr == AUDCLNT_E_SERVICE_NOT_RUNNING || lb.Hr == AUDCLNT_E_DEVICE_IN_USE
        || lb.Hr == E_NOTFOUND || lb.Hr == AUDCLNT_E_DEVICE_INVALIDATED;
    }

    // The app's mode: the frames on stdout until stdin ends, the parent or the left-out process ends, or stdout fails
    static int Run(int exclude, bool self, int parent) {
      Frames.Open();
      // stdin's end: the app closed it, or went (however it went: its end of the pipe goes with it)
      Thread stdin = new Thread(delegate () {
        try {
          Stream s = Console.OpenStandardInput();
          byte[] b = new byte[256];
          while (s.Read(b, 0, b.Length) > 0) { }
        } catch (Exception) { }
        Environment.Exit(0);
      });
      stdin.IsBackground = true;
      stdin.Start();
      if (parent != 0) {
        IntPtr h = Native.Running(parent);
        if (h == IntPtr.Zero) { Console.Error.WriteLine("the parent " + parent + " is already gone"); return 0; }
        Native.ExitWith(h);
      }
      // Windows leaves nothing out for a PID that isn't running (and captures the call with everything else), so the
      // left-out process must be running now; the handle is kept, so its PID isn't reused while this runs
      if (!self) {
        IntPtr h = Native.Running(exclude);
        if (h == IntPtr.Zero) {
          Frames.Json(Frames.ERROR, "{\"stage\":\"exclude\",\"pid\":" + exclude + "}");
          Console.Error.WriteLine("not available: the process to leave out (" + exclude + ") is not running");
          return 2;
        }
        Native.ExitWith(h);
      }
      Thread.CurrentThread.Priority = ThreadPriority.AboveNormal;

      Loopback lb = Loopback.Open(exclude, Loopback.EXCLUDE, RUN_WAIT_MS, null);
      if (!lb.Ok) {
        bool later = Later(lb);
        Frames.Json(Frames.ERROR, "{\"stage\":\"" + lb.Stage + "\",\"hr\":\"" + Hex(lb.Hr) + "\"}");
        Console.Error.WriteLine((later ? "not now: " : "not available: ") + lb.Stage + " " + Hex(lb.Hr));
        return later ? NOT_NOW : 2;
      }
      Frames.Json(Frames.HELLO, "{\"v\":1,\"rate\":48000,\"channels\":2,\"format\":\"s16\"}");

      byte[] pcm = new byte[Frames.MAX_PCM];
      int filled = 0;
      uint silent = 0;
      System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
      long lastBeat = 0;
      // A BEAT if 500 ms have passed since the last (also while a reopen waits on Windows)
      Action beat = delegate () {
        if (clock.ElapsedMilliseconds - lastBeat >= 500) { Frames.Write(Frames.BEAT, null, 0, 0); lastBeat = clock.ElapsedMilliseconds; }
      };
      // Gaps Windows reports in the sound (a device change, a glitch), on stderr when the count changes, at most once a
      // second: for the hand checks, the page plays what it gets either way
      long discontinuities = 0, reported = 0, reportedAt = -1000;
      System.Collections.Generic.Queue<long> reopens = new System.Collections.Generic.Queue<long>();
      while (true) {
        lb.Ready.WaitOne(100);
        int hr = 0;
        uint next;
        while ((hr = lb.Capture.GetNextPacketSize(out next)) >= 0 && next > 0) {
          IntPtr data; uint frames, flags; ulong dp, qp;
          hr = lb.Capture.GetBuffer(out data, out frames, out flags, out dp, out qp);
          if (hr < 0) break;
          if (hr == AUDCLNT_S_BUFFER_EMPTY) { hr = 0; break; } // nothing after all (no ReleaseBuffer for it)
          if ((flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0) discontinuities++;
          if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) {
            if (filled > 0) { Frames.Write(Frames.PCM, pcm, 0, filled); filled = 0; }
            silent += frames;
          } else {
            if (silent > 0) { Frames.Silence(silent); silent = 0; }
            int bytes = (int)frames * 4, done = 0;
            while (done < bytes) {
              int n = Math.Min(bytes - done, Frames.MAX_PCM - filled);
              Marshal.Copy(IntPtr.Add(data, done), pcm, filled, n);
              filled += n; done += n;
              if (filled == Frames.MAX_PCM) { Frames.Write(Frames.PCM, pcm, 0, filled); filled = 0; }
            }
          }
          hr = lb.Capture.ReleaseBuffer(frames);
          if (hr < 0) break;
        }
        if (filled > 0) { Frames.Write(Frames.PCM, pcm, 0, filled); filled = 0; }
        if (silent > 0) { Frames.Silence(silent); silent = 0; }
        beat();
        if (discontinuities != reported && clock.ElapsedMilliseconds - reportedAt >= 1000) {
          Console.Error.WriteLine("discontinuities: " + discontinuities);
          reported = discontinuities; reportedAt = clock.ElapsedMilliseconds;
        }
        if (hr < 0) {
          // The device went (AUDCLNT_E_DEVICE_INVALIDATED) or the capture failed: open it again, up to 5 times, 250 ms
          // apart, beating meanwhile (and while each activation waits, at most 1.5 s) so the app knows this helper is
          // alive. More than 5 reopens in a minute is a device that keeps failing: ERROR, rather than loop forever
          int lastHr = hr;
          lb.Dispose();
          while (reopens.Count > 0 && clock.ElapsedMilliseconds - reopens.Peek() > 60000) reopens.Dequeue();
          if (reopens.Count >= REOPENS_PER_MINUTE) {
            Frames.Json(Frames.ERROR, "{\"stage\":\"reopen\",\"hr\":\"" + Hex(lastHr) + "\",\"reopens\":" + reopens.Count + "}");
            Console.Error.WriteLine("capture failed " + Hex(hr) + " after " + reopens.Count + " reopens in a minute; giving up");
            return 2;
          }
          reopens.Enqueue(clock.ElapsedMilliseconds);
          Console.Error.WriteLine("capture failed " + Hex(hr) + (hr == AUDCLNT_E_DEVICE_INVALIDATED ? " (device invalidated)" : "") + ", opening again");
          for (int attempt = 0; attempt < 5 && !lb.Ok; attempt++) {
            Thread.Sleep(250);
            beat();
            lb = Loopback.Open(exclude, Loopback.EXCLUDE, 1500, beat);
            if (!lb.Ok) lastHr = lb.Hr;
          }
          if (!lb.Ok) {
            Frames.Json(Frames.ERROR, "{\"stage\":\"reopen\",\"hr\":\"" + Hex(lastHr) + "\"}");
            return 2;
          }
        }
      }
    }

    // How loud one frequency is, in dB below full scale (Goertzel over a Hann window), as the probe measures it
    static double Goertzel(float[] x, int start, int n, double freq) {
      if (n <= 1) return -999;
      double k = 2 * Math.Cos(2 * Math.PI * freq / Loopback.RATE), s1 = 0, s2 = 0;
      for (int i = 0; i < n; i++) {
        double hann = 0.5 - 0.5 * Math.Cos(2 * Math.PI * i / (n - 1));
        double s = x[start + i] * hann + k * s1 - s2; s2 = s1; s1 = s;
      }
      double power = s1 * s1 + s2 * s2 - k * s1 * s2;
      double amp = 4 * Math.Sqrt(Math.Max(power, 0)) / n; // 2/n for a sine, x2 for the Hann window's gain
      return amp <= 1e-10 ? -200 : 20 * Math.Log10(amp);
    }

    static string Num(double d) { return d.ToString("F1", CultureInfo.InvariantCulture); }

    // For the hand checks: n seconds of everything but one tree (this helper's own when none is named), mixed to mono,
    // the first half second skipped (the stream settling), two frequencies' levels as JSON
    static int Level(int exclude, bool self, int f1, int f2, int seconds) {
      int pid = exclude != 0 ? exclude : System.Diagnostics.Process.GetCurrentProcess().Id;
      // As in the app's mode: a left-out process must be running, and the measurement ends (no levels) if it ends
      if (exclude != 0 && !self) {
        IntPtr h = Native.Running(exclude);
        if (h == IntPtr.Zero) {
          Console.Out.WriteLine("{\"ok\":false,\"stage\":\"exclude\",\"exclude\":" + exclude + "}");
          return 2;
        }
        Native.ExitWith(h, delegate () { Console.Out.WriteLine("{\"ok\":false,\"stage\":\"exclude-ended\",\"exclude\":" + exclude + "}"); }, 2);
      }
      Loopback lb = Loopback.Open(pid, Loopback.EXCLUDE, 5000, null);
      if (!lb.Ok) {
        Console.Out.WriteLine("{\"ok\":false,\"stage\":\"" + lb.Stage + "\",\"hr\":\"" + Hex(lb.Hr) + "\",\"exclude\":" + pid + "}");
        return 2;
      }
      float[] mono = new float[Loopback.RATE * (seconds + 2)];
      int got = 0, packets = 0, silentPackets = 0, failed = 0;
      DateTime end = DateTime.UtcNow.AddSeconds(seconds);
      while (DateTime.UtcNow < end && failed >= 0) {
        lb.Ready.WaitOne(100);
        uint next;
        while (true) {
          int hr = lb.Capture.GetNextPacketSize(out next);
          if (hr < 0) { failed = hr; break; }
          if (next == 0) break;
          IntPtr data; uint frames, flags; ulong dp, qp;
          hr = lb.Capture.GetBuffer(out data, out frames, out flags, out dp, out qp);
          if (hr < 0) { failed = hr; break; }
          if (hr == AUDCLNT_S_BUFFER_EMPTY) break;
          packets++;
          if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) silentPackets++;
          for (int i = 0; i < frames && got < mono.Length; i++, got++) {
            if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) { mono[got] = 0; continue; }
            short l = Marshal.ReadInt16(data, i * 4), r = Marshal.ReadInt16(data, i * 4 + 2);
            mono[got] = (l + r) / 65534f;
          }
          hr = lb.Capture.ReleaseBuffer(frames);
          if (hr < 0) { failed = hr; break; }
        }
      }
      lb.Dispose();
      // A capture that failed (the device changed, say) or got under half the sound it should have is no measurement:
      // a gap would read as the tone gone
      if (failed < 0 || got < Loopback.RATE * seconds / 2) {
        Console.Out.WriteLine("{\"ok\":false,\"stage\":\"capture\",\"hr\":\"" + Hex(failed) + "\",\"exclude\":" + pid + ",\"frames\":" + got
          + ",\"expected\":" + (Loopback.RATE * seconds) + "}");
        return 2;
      }
      int skip = Math.Min(Loopback.RATE / 2, got);
      int n = got - skip;
      Console.Out.WriteLine("{\"ok\":true,\"hr\":\"0x00000000\",\"exclude\":" + pid + ",\"frames\":" + got + ",\"packets\":" + packets
        + ",\"silentPackets\":" + silentPackets + ",\"freqs\":[" + f1 + "," + f2 + "],\"levels\":[" + Num(Goertzel(mono, skip, n, f1)) + "," + Num(Goertzel(mono, skip, n, f2)) + "]}");
      return 0;
    }
  }
}
