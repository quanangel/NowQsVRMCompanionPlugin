// nowqs.screen capture helper - compiled by plugin.js via in-box csc.exe (first use).
// Subcommands (stdout = single-line JSON):
//   capture region|full <outPath> [annotate]
//                                   region: drag-select overlay (Esc/right-click cancels); full: cursor's screen
//                                   annotate: after selection, eSearch-style toolbar (pen/shapes/arrow/text/mosaic,
//                                   colors/widths/undo); Enter/double-click composites and saves
//   recbar <mode> <rect> <prefs...> recording toolbar + persistent selection frame (excluded from capture)
//   select                          drag-select overlay, returns rect only (no capture; for recording)
//   bounds                          cursor's screen rect (no capture; for recording)
//   recaudio <outPcm>               WASAPI loopback (system playback) -> raw s16le PCM; stdin 'q' stops
//   mousetrack <outCsv>             poll cursor (33ms) -> "ms,x,y" lines (physical px); stdin 'q' stops
//   copy <imagePath>                image -> clipboard (STA, retries)
//   copytext <textFilePath>         UTF-8 text file -> clipboard (STA, retries)
//   saveas <imagePath>              SaveFileDialog + copy
//   ocr <imagePath>                 Windows offline OCR -> {lang,text}
// All coordinates are physical pixels (Per-Monitor V2 DPI awareness first; mixed-DPI multi-monitor safe).
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class ScreenCap
{
    // i18n (zh/en): VRC_LANG is inherited from the plugin.js spawn env.
    // Long-lived overlays (recbar/overlay/mousetrack) keep the startup language.
    static readonly string Lang = Environment.GetEnvironmentVariable("VRC_LANG") == "en" ? "en" : "zh";
    static string M(string zh, string en) { return Lang == "en" ? en : zh; }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int awareness);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);


    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            EnableDpiAwareness(); // 先于任何窗口/DPI 查询：混合 DPI 多显示器下坐标统一物理像素
            // stdout 固定 UTF-8（Node 侧按 utf8 读；重定向时默认随系统代码页会乱码）。
            // winexe 无控制台，设 Console.OutputEncoding 会抛句柄无效，故直接包装输出流。
            Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true });
            if (args.Length < 1) return Err("missing subcommand");
            switch (args[0])
            {
                case "capture":
                    if (args.Length < 3) return Err("capture needs mode and outPath");
                    return Capture(args[1], args[2], args.Length > 3 ? args[3] : "");
                case "select":
                    return Select(false);
                case "selectadj":
                    return Select(true);
                case "recoverlay":
                    return RecOverlay.Run(args.Length > 1 && args[1] == "1", args.Length > 2 && args[2] == "1", args.Length > 3 && args[3] == "dbg");
                case "recbar":
                    return RecBar.Run(args);
                case "bounds":
                    return Bounds();
                case "recaudio":
                    if (args.Length < 2) return Err("recaudio needs outPath");
                    return RecAudio(args[1]);
                case "mousetrack":
                    if (args.Length < 2) return Err("mousetrack needs outPath");
                    return MouseTrack.Run(args[1]);
                case "audiostate":
                    return AudioState();
                case "copy":
                    if (args.Length < 2) return Err("copy needs imagePath");
                    return Copy(args[1]);
                case "copytext":
                    if (args.Length < 2) return Err("copytext needs textFilePath");
                    return CopyText(args[1]);
                case "saveas":
                    if (args.Length < 2) return Err("saveas needs imagePath");
                    return SaveAs(args[1]);
                case "ocr":
                    if (args.Length < 2) return Err("ocr needs imagePath");
                    return Ocr(args[1]);
                default: return Err("unknown subcommand: " + args[0]);
            }
        }
        catch (Exception e) { Console.Error.WriteLine(e.ToString()); return Err(e.Message); }
    }

    // 混合 DPI 多显示器修复（记录 123）：SetProcessDPIAware 仅 System-DPI-aware——缩放与主屏不同的副屏上，
    // DWM 会虚拟化坐标（VirtualScreen/Screen.Bounds/窗口定位/鼠标消息按主屏比例换算），而 GetCursorPos/
    // CopyFromScreen 恒为物理像素 → 副屏选区信息框分辨率与捕获区域按缩放比偏差（如主屏 150% 副屏 100% 时虚增 1.5 倍）。
    // 升级 Per-Monitor V2（Win10 1703+，上下文 -4）后全链路物理像素；旧系统逐级回退 Per-Monitor（Win8.1 shcore）→ System。
    // 须在任何窗口创建/DPI 查询前调用；导出缺失时 JIT 抛 EntryPointNotFoundException，try/catch 降级。
    static void EnableDpiAwareness()
    {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { /* Win10 1703 以下无此导出 */ }
        try { if (SetProcessDpiAwareness(2) == 0) return; } catch { /* Win8 以下无 shcore */ }
        SetProcessDPIAware();
    }

    static string JEsc(string s)
    {
        return (s ?? "").Replace("\\", "\\\\").Replace("\"", "'").Replace("\r", " ").Replace("\n", " ");
    }
    static string JEscMl(string s)
    {
        return (s ?? "").Replace("\\", "\\\\").Replace("\"", "'").Replace("\r", "").Replace("\n", "\\n");
    }
    static int Err(string m) { Console.WriteLine("{\"error\":\"" + JEsc(m) + "\"}"); return 1; }

    // Windows offline OCR (WinRT, follows system language packs). Oversized images
    // are downscaled to OcrEngine.MaxImageDimension before recognition.
    // Async awaited via Completed handlers: split WinMetadata winmds on some machines
    // lack the unified "Windows" assembly that System.Runtime.WindowsRuntime expects.
    static T Await<T>(Windows.Foundation.IAsyncOperation<T> op)
    {
        var tcs = new System.Threading.Tasks.TaskCompletionSource<T>();
        op.Completed = (o, s) =>
        {
            if (s == Windows.Foundation.AsyncStatus.Completed) tcs.TrySetResult(o.GetResults());
            else if (s == Windows.Foundation.AsyncStatus.Error) tcs.TrySetException(o.ErrorCode);
            else tcs.TrySetCanceled();
        };
        return tcs.Task.GetAwaiter().GetResult();
    }

    static int Ocr(string path)
    {
        path = Path.GetFullPath(path); // WinRT 不接受正斜杠/相对路径
        var engine = Windows.Media.Ocr.OcrEngine.TryCreateFromUserProfileLanguages();
        if (engine == null) return Err("OCR engine unavailable (system language pack missing)");
        var file = Await(Windows.Storage.StorageFile.GetFileFromPathAsync(path));
        using (var stream = Await(file.OpenAsync(Windows.Storage.FileAccessMode.Read)))
        {
            var decoder = Await(Windows.Graphics.Imaging.BitmapDecoder.CreateAsync(stream));
            int ow = (int)decoder.OrientedPixelWidth, oh = (int)decoder.OrientedPixelHeight;
            var transform = new Windows.Graphics.Imaging.BitmapTransform();
            int maxDim = (int)Windows.Media.Ocr.OcrEngine.MaxImageDimension;
            if (Math.Max(ow, oh) > maxDim)
            {
                double k = (double)maxDim / Math.Max(ow, oh);
                transform.ScaledWidth = (uint)(ow * k);
                transform.ScaledHeight = (uint)(oh * k);
            }
            var sb = Await(decoder.GetSoftwareBitmapAsync(
                Windows.Graphics.Imaging.BitmapPixelFormat.Bgra8,
                Windows.Graphics.Imaging.BitmapAlphaMode.Premultiplied,
                transform,
                Windows.Graphics.Imaging.ExifOrientationMode.IgnoreExifOrientation,
                Windows.Graphics.Imaging.ColorManagementMode.DoNotColorManage
            ));
            var result = Await(engine.RecognizeAsync(sb));
            var text = new System.Text.StringBuilder();
            foreach (var line in result.Lines) text.AppendLine(line.Text);
            Console.WriteLine("{\"ok\":true,\"lang\":\"" + JEsc(engine.RecognizerLanguage.LanguageTag) +
                "\",\"text\":\"" + JEscMl(text.ToString()) + "\"}");
            return 0;
        }
    }

    static Rectangle CursorScreenRect()
    {
        POINT p; GetCursorPos(out p);
        return Screen.FromPoint(new Point(p.X, p.Y)).Bounds;
    }

    static bool TrySelectRect(out Rectangle rect, bool linger)
    {
        var vs = SystemInformation.VirtualScreen;
        using (var ov = new Overlay(vs, false, linger))
        {
            var res = ov.Run();
            if (res == null) { rect = Rectangle.Empty; return false; }
            rect = res.Rect;
            return true;
        }
    }

    static int RectJson(Rectangle r)
    {
        Console.WriteLine("{\"ok\":true,\"x\":" + r.X + ",\"y\":" + r.Y + ",\"w\":" + r.Width + ",\"h\":" + r.Height + "}");
        return 0;
    }

    // Selection overlay only (recording region); Esc/right-click cancels.
    // linger=true（selectadj）：松开不关窗，进入精调态（F2 四则运算/方向键/手柄缩放/Enter 确认），供录屏自定义大小。
    static int Select(bool linger)
    {
        Rectangle r;
        if (!TrySelectRect(out r, linger)) { Console.WriteLine("{\"cancel\":true}"); return 0; }
        return RectJson(r);
    }

    // Cursor's screen bounds (recording full); no capture.
    static int Bounds()
    {
        return RectJson(CursorScreenRect());
    }

    // ---------- WASAPI loopback：系统播放声音 -> 原始 s16le PCM（录屏混流用） ----------
    // 共享模式 + AUDCLNT_STREAMFLAGS_LOOPBACK 抓默认播放端点的混音输出；
    // 混音格式（通常 float32/48k/2ch）转 s16le 写盘；首行 JSON 报 rate/channels，stdin 'q' 优雅停止。
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IntPtr endpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IntPtr device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, out IntPtr iface);
        [PreserveSig] int OpenPropertyStore(int stgmAccess, out IntPtr properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, int streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, ref Guid audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint bufferSize);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out int currentPadding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr closestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr deviceFormat);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid iid, out IntPtr iface);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr dataBuffer, out int numFramesToRead, out uint bufferFlags, out long devicePosition, out long qpcPosition);
        [PreserveSig] int ReleaseBuffer(int numFramesRead);
        [PreserveSig] int GetNextPacketSize(out int numFramesInNextPacket);
    }

    [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioRenderClient
    {
        [PreserveSig] int GetBuffer(int numFramesRequested, out IntPtr dataBuffer);
        [PreserveSig] int ReleaseBuffer(int numFramesWritten, uint dwFlags);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr pNotify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr pNotify);
        [PreserveSig] int GetChannelCount(out int pnChannelCount);
        [PreserveSig] int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
        [PreserveSig] int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
        [PreserveSig] int GetMasterVolumeLevel(out float pfLevelDB);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float pfLevel);
        [PreserveSig] int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
        [PreserveSig] int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
        [PreserveSig] int GetVolumeStepInfo(out uint pnStep, out uint pnStepCount);
        [PreserveSig] int VolumeStepUp(ref Guid pguidEventContext);
        [PreserveSig] int VolumeStepDown(ref Guid pguidEventContext);
        [PreserveSig] int QueryHardwareSupport(out uint pdwHardwareSupportMask);
        [PreserveSig] int GetVolumeRange(out float pflVolumeMindB, out float pflVolumeMaxdB, out float pflVolumeIncrementdB);
    }

    // 默认播放端点静音/音量（录屏开始时提示「静音将录到无声」用）
    static int AudioState()
    {
        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            IntPtr devPtr;
            int hr = enumerator.GetDefaultAudioEndpoint(0 /* eRender */, 0 /* eConsole */, out devPtr);
            if (hr < 0) return Err(M("\u65e0\u9ed8\u8ba4\u64ad\u653e\u8bbe\u5907\uff08hr=0x", "No default playback device (hr=0x") + hr.ToString("X8") + ")");
            var device = (IMMDevice)Marshal.GetObjectForIUnknown(devPtr);
            Marshal.Release(devPtr);
            Guid iidV = typeof(IAudioEndpointVolume).GUID;
            IntPtr vPtr;
            hr = device.Activate(ref iidV, 23 /* CLSCTX_ALL */, IntPtr.Zero, out vPtr);
            if (hr < 0) return Err(M("\u6fc0\u6d3b IAudioEndpointVolume \u5931\u8d25\uff08hr=0x", "Failed to activate IAudioEndpointVolume (hr=0x") + hr.ToString("X8") + ")");
            var vol = (IAudioEndpointVolume)Marshal.GetObjectForIUnknown(vPtr);
            Marshal.Release(vPtr);
            bool mute; float scalar;
            vol.GetMute(out mute);
            vol.GetMasterVolumeLevelScalar(out scalar);
            Console.WriteLine("{\"ok\":true,\"mute\":" + (mute ? "true" : "false") + ",\"vol\":" + scalar.ToString("F3") + "}");
            return 0;
        }
        catch (Exception e) { return Err("audiostate: " + e.Message); }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct WaveFormatEx
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    static int RecAudio(string outPath)
    {
        try
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            IntPtr devPtr;
            int hr = enumerator.GetDefaultAudioEndpoint(0 /* eRender */, 0 /* eConsole */, out devPtr);
            if (hr < 0) return Err(M("\u65e0\u9ed8\u8ba4\u64ad\u653e\u8bbe\u5907\uff08hr=0x", "No default playback device (hr=0x") + hr.ToString("X8") + ")");
            var device = (IMMDevice)Marshal.GetObjectForIUnknown(devPtr);
            Marshal.Release(devPtr);
            Guid iidClient = typeof(IAudioClient).GUID;
            IntPtr clientPtr;
            hr = device.Activate(ref iidClient, 23 /* CLSCTX_ALL */, IntPtr.Zero, out clientPtr);
            if (hr < 0) return Err(M("\u6fc0\u6d3b IAudioClient \u5931\u8d25\uff08hr=0x", "Failed to activate IAudioClient (hr=0x") + hr.ToString("X8") + ")");
            var client = (IAudioClient)Marshal.GetObjectForIUnknown(clientPtr);
            Marshal.Release(clientPtr);
            IntPtr fmtPtr;
            hr = client.GetMixFormat(out fmtPtr);
            if (hr < 0) return Err(M("GetMixFormat \u5931\u8d25\uff08hr=0x", "GetMixFormat failed (hr=0x") + hr.ToString("X8") + ")");
            var wf = (WaveFormatEx)Marshal.PtrToStructure(fmtPtr, typeof(WaveFormatEx));
            int bits = wf.wBitsPerSample;
            bool isFloat = wf.wFormatTag == 3;
            if (wf.wFormatTag == 0xFFFE)
            {
                // WAVEFORMATEXTENSIBLE：SubFormat GUID 在偏移 24（IEEE float=...0003 / PCM=...0001）
                if (wf.cbSize < 22) { Marshal.FreeCoTaskMem(fmtPtr); return Err(M("\u6df7\u97f3\u683c\u5f0f EXTENSIBLE \u4f46 cbSize \u4e0d\u8db3", "Mix format is EXTENSIBLE but cbSize is too small")); }
                byte[] gb = new byte[8];
                Marshal.Copy(IntPtr.Add(fmtPtr, 32), gb, 0, 8);
                var sub = new Guid(Marshal.ReadInt32(fmtPtr, 24), Marshal.ReadInt16(fmtPtr, 28), Marshal.ReadInt16(fmtPtr, 30),
                    gb[0], gb[1], gb[2], gb[3], gb[4], gb[5], gb[6], gb[7]);
                isFloat = sub == new Guid("00000003-0000-0010-8000-00aa00389b71");
                if (!isFloat && sub != new Guid("00000001-0000-0010-8000-00aa00389b71"))
                { Marshal.FreeCoTaskMem(fmtPtr); return Err(M("\u4e0d\u652f\u6301\u7684\u6df7\u97f3 SubFormat=", "Unsupported mix SubFormat=") + sub); }
            }
            else if (wf.wFormatTag != 1 && wf.wFormatTag != 3)
            { Marshal.FreeCoTaskMem(fmtPtr); return Err(M("\u4e0d\u652f\u6301\u7684\u6df7\u97f3\u683c\u5f0f tag=", "Unsupported mix format tag=") + wf.wFormatTag); }
            if (bits != 16 && bits != 32)
            { Marshal.FreeCoTaskMem(fmtPtr); return Err(M("\u4e0d\u652f\u6301\u7684\u6df7\u97f3\u4f4d\u6df1=", "Unsupported mix bit depth=") + bits); }
            int channels = wf.nChannels;
            uint rate = wf.nSamplesPerSec;
            Guid session = Guid.Empty;
            hr = client.Initialize(0 /* Shared */, 0x00020000 /* LOOPBACK */, 2000000, 0, fmtPtr, ref session);
            Marshal.FreeCoTaskMem(fmtPtr);
            if (hr < 0) return Err(M("IAudioClient.Initialize \u5931\u8d25\uff08hr=0x", "IAudioClient.Initialize failed (hr=0x") + hr.ToString("X8") + ")");
            Guid iidCap = typeof(IAudioCaptureClient).GUID;
            IntPtr capPtr;
            hr = client.GetService(ref iidCap, out capPtr);
            if (hr < 0) return Err(M("GetService IAudioCaptureClient \u5931\u8d25\uff08hr=0x", "GetService IAudioCaptureClient failed (hr=0x") + hr.ToString("X8") + ")");
            var capture = (IAudioCaptureClient)Marshal.GetObjectForIUnknown(capPtr);
            Marshal.Release(capPtr);
            // 保活：共享模式 render 客户端喂静默。否则引擎空闲（静音/无播放）时 loopback 不发包，
            // 录屏将没有音轨；静默流不可闻，不影响用户。失败则降级（空闲期无包）。
            IAudioClient renderClient = null;
            IAudioRenderClient render = null;
            byte[] zeros = null;
            IntPtr rcPtr2;
            if (device.Activate(ref iidClient, 23, IntPtr.Zero, out rcPtr2) >= 0)
            {
                renderClient = (IAudioClient)Marshal.GetObjectForIUnknown(rcPtr2);
                Marshal.Release(rcPtr2);
                IntPtr fmt2;
                if (renderClient.GetMixFormat(out fmt2) >= 0)
                {
                    Guid sess2 = Guid.Empty;
                    if (renderClient.Initialize(0 /* Shared */, 0, 2000000, 0, fmt2, ref sess2) >= 0)
                    {
                        Guid iidR = typeof(IAudioRenderClient).GUID;
                        IntPtr rPtr;
                        if (renderClient.GetService(ref iidR, out rPtr) >= 0)
                        {
                            render = (IAudioRenderClient)Marshal.GetObjectForIUnknown(rPtr);
                            Marshal.Release(rPtr);
                            uint bs;
                            renderClient.GetBufferSize(out bs);
                            zeros = new byte[(int)bs * wf.nBlockAlign];
                            renderClient.Start();
                        }
                    }
                    Marshal.FreeCoTaskMem(fmt2);
                }
            }
            Console.WriteLine("{\"ok\":true,\"rate\":" + rate + ",\"channels\":" + channels + "}");
            bool stop = false;
            var stdinThread = new Thread(delegate()
            {
                try
                {
                    while (!stop)
                    {
                        string line = Console.In.ReadLine();
                        if (line == null || line.Trim() == "q") { stop = true; break; }
                    }
                }
                catch { stop = true; }
            });
            stdinThread.IsBackground = true;
            stdinThread.Start();
            long bytes = 0;
            using (var fs = new FileStream(outPath, FileMode.Create, FileAccess.Write, FileShare.Read))
            {
                hr = client.Start();
                if (hr < 0) return Err(M("IAudioClient.Start \u5931\u8d25\uff08hr=0x", "IAudioClient.Start failed (hr=0x") + hr.ToString("X8") + ")");
                byte[] conv = new byte[channels * 2 * 4096];
                while (!stop)
                {
                    int packet;
                    capture.GetNextPacketSize(out packet);
                    while (packet > 0 && !stop)
                    {
                        IntPtr buf; int frames; uint flags; long dp, qp;
                        hr = capture.GetBuffer(out buf, out frames, out flags, out dp, out qp);
                        if (hr < 0) { stop = true; break; }
                        if (frames > 0)
                        {
                            int need = frames * channels * 2;
                            if (conv.Length < need) conv = new byte[need];
                            if ((flags & 2) != 0) // AUDCLNT_BUFFERFLAGS_SILENT
                            {
                                Array.Clear(conv, 0, need);
                            }
                            else if (isFloat && bits == 32)
                            {
                                for (int i = 0; i < frames * channels; i++)
                                {
                                    float v = BitConverter.ToSingle(BitConverter.GetBytes(Marshal.ReadInt32(buf, i * 4)), 0);
                                    if (v > 1f) v = 1f; else if (v < -1f) v = -1f;
                                    short s = (short)(v * 32767f);
                                    conv[i * 2] = (byte)(s & 0xFF);
                                    conv[i * 2 + 1] = (byte)((s >> 8) & 0xFF);
                                }
                            }
                            else if (bits == 16)
                            {
                                Marshal.Copy(buf, conv, 0, need);
                            }
                            else // int32 PCM
                            {
                                for (int i = 0; i < frames * channels; i++)
                                {
                                    short s = (short)(Marshal.ReadInt32(buf, i * 4) >> 16);
                                    conv[i * 2] = (byte)(s & 0xFF);
                                    conv[i * 2 + 1] = (byte)((s >> 8) & 0xFF);
                                }
                            }
                            fs.Write(conv, 0, need);
                            bytes += need;
                        }
                        capture.ReleaseBuffer(frames);
                        capture.GetNextPacketSize(out packet);
                    }
                    if (render != null)
                    {
                        uint bs; int pad;
                        renderClient.GetBufferSize(out bs);
                        renderClient.GetCurrentPadding(out pad);
                        int avail = (int)(bs - pad);
                        if (avail > 0)
                        {
                            IntPtr rb;
                            if (render.GetBuffer(avail, out rb) >= 0)
                            {
                                Marshal.Copy(zeros, 0, rb, avail * wf.nBlockAlign);
                                render.ReleaseBuffer(avail, 0);
                            }
                        }
                    }
                    Thread.Sleep(10);
                }
                client.Stop();
                if (renderClient != null) { try { renderClient.Stop(); } catch { /* 已退出 */ } }
            }
            Console.WriteLine("{\"ok\":true,\"stopped\":true,\"bytes\":" + bytes + "}");
            return 0;
        }
        catch (Exception e) { return Err(M("\u7cfb\u7edf\u58f0\u97f3\u6355\u83b7\u5f02\u5e38\uff1a", "System audio capture error: ") + e.Message); }
    }

    static int Capture(string mode, string outPath, string flag)
    {
        bool annotate = flag == "annotate";
        string dir = flag == "h" || flag == "d" ? flag : "v";
        float scale;
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;

        Rectangle rect;
        Bitmap final = null;
        if (mode == "region" || mode == "scroll")
        {
            var vs = SystemInformation.VirtualScreen;
            using (var ov = new Overlay(vs, annotate && mode == "region"))
            {
                var res = ov.Run();
                if (res == null) { Console.WriteLine("{\"cancel\":true}"); return 0; }
                rect = res.Rect;
                final = res.Image; // 标注模式：覆盖层已合成 背景+标注
            }
            if (mode == "scroll")
            {
                // 滚动拼接：覆盖层已关闭，屏幕恢复实时；自动滚动目标窗口并逐帧拼接
                int totalW, totalH;
                final = ScrollStitch(rect, dir, out totalW, out totalH);
                rect = new Rectangle(rect.X, rect.Y, totalW, totalH);
            }
        }
        else
        {
            rect = CursorScreenRect();
        }

        if (final == null)
        {
            final = new Bitmap(rect.Width, rect.Height);
            using (var gr = Graphics.FromImage(final))
                gr.CopyFromScreen(rect.X, rect.Y, 0, 0, final.Size);
        }
        using (final)
        {
            final.Save(outPath, ImageFormat.Png);
        }

        string fmt = "png";
        long bytes = new FileInfo(outPath).Length;
        // Oversized PNG (>10MB) -> JPEG q90 so base64 stays under the 16MB RPC cap.
        if (bytes > 10485760)
        {
            string jpg = Path.ChangeExtension(outPath, ".jpg");
            using (var img = Image.FromFile(outPath))
            {
                var codec = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
                var ep = new EncoderParameters(1);
                ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 90L);
                img.Save(jpg, codec, ep);
            }
            File.Delete(outPath);
            outPath = jpg; fmt = "jpeg";
            bytes = new FileInfo(outPath).Length;
        }
        Console.WriteLine("{\"ok\":true,\"x\":" + rect.X + ",\"y\":" + rect.Y +
            ",\"w\":" + rect.Width + ",\"h\":" + rect.Height +
            ",\"scale\":" + scale.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) +
            ",\"path\":\"" + JEsc(outPath) + "\",\"fmt\":\"" + fmt + "\",\"bytes\":" + bytes + "}");
        return 0;
    }

    // ---------- 滚动拼接（eSearch 清单第④批：竖/横/对角） ----------
    // 选区松开后覆盖层关闭，向选区中心下的窗口发滚轮消息自动滚动：
    //   v=WM_MOUSEWHEEL 下滚；h=Shift+滚轮（MK_SHIFT+物理键态，横向兼容面广）；
    //   d=蛇形路径（竖滚到底→横一步→反竖滚到顶→横一步…），保证矩形全覆盖
    //   （同时斜滚的视场并集是斜带，左下/右上三角永远看不到）。
    // 逐帧截取选区；相邻帧二维重叠匹配求偏移 (dx,dy)，新帧相对画布的新增区=
    // 底条/顶条(w×|dy|)+右条(dx×(h-|dy|)) 累积。帧相同=该轴到底；无重叠=内容跳变/
    // 固定头，停止保留已拼部分。上限 60 帧/16000px 每边。
    static Bitmap ScrollStitch(Rectangle rect, string dir, out int totalW, out int totalH)
    {
        totalW = rect.Width; totalH = rect.Height;
        int dyMode = dir == "v" ? 1 : dir == "d" ? 1 : 0; // 1 下 -1 上 0 仅横
        bool hPhase = dir == "h";
        Thread.Sleep(200); // 等覆盖层销毁、目标窗口重绘
        var first = GrabRect(rect);
        var center = new POINT { X = rect.X + rect.Width / 2, Y = rect.Y + rect.Height / 2 };
        IntPtr target = WindowFromPoint(center);
        if (target == IntPtr.Zero) return first;
        int w = rect.Width, h = rect.Height;
        int stride;
        byte[] prev = PixelBytes(first, out stride);
        var pieces = new List<Bitmap>();
        var pos = new List<Point>();
        pieces.Add(first); pos.Add(new Point(0, 0));
        int curX = 0, curY = 0; // 当前帧原点（文档坐标）；蛇形回滚时画布尺寸取 max 不累加
        IntPtr lp = (IntPtr)((center.Y << 16) | (center.X & 0xFFFF));
        for (int i = 0; i < 60 && totalW < 16000 && totalH < 16000; i++)
        {
            if (hPhase)
            {
                // 横滚：不少应用（Notepad 等）读物理 Shift 键态而非 wParam 的 MK_SHIFT，
                // 故 keybd_event 模拟按住 Shift 再发滚轮；补 WM_MOUSEHWHEEL 覆盖只认该消息的应用。
                // 两者都认的应用步长翻倍，重叠匹配不关心步长大小。
                keybd_event(0x10, 0, 0, UIntPtr.Zero);
                SendMessage(target, 0x020A, (IntPtr)((-360 << 16) | 0x0004), lp);
                keybd_event(0x10, 0, 2, UIntPtr.Zero);
                SendMessage(target, 0x020E, (IntPtr)(360 << 16), lp);
            }
            else
            {
                SendMessage(target, 0x020A, (IntPtr)((dyMode < 0 ? 360 : -360) << 16), lp);
            }
            Thread.Sleep(700); // 等平滑滚动动画结束（动画期间滚轮被忽略/截到中间态）
            using (var f = GrabRect(rect))
            {
                byte[] cur = PixelBytes(f, out stride);
                int dx, dy;
                if (!Match2D(prev, cur, stride, w, h, hPhase, hPhase ? 0 : dyMode, out dx, out dy))
                { Console.Error.WriteLine("[scroll] step " + i + " nomatch"); break; }
                if (dx == 0 && dy == 0)
                {
                    if (dir != "d" || hPhase) break; // 竖/横单轴到底；蛇形横到右缘=全覆盖完成
                    hPhase = true;                   // 竖到端→横一步
                    continue;
                }
                if (dir == "d" && hPhase) { hPhase = false; dyMode = -dyMode; } // 横一步后反向竖滚
                int ady = Math.Abs(dy);
                int ny = dy > 0 ? h - dy : 0;            // 新增行在帧内的起始行
                int nh = dy == 0 ? h : ady;              // 新增行数（纯横步=整帧高）
                int py = dy > 0 ? curY + h : curY + dy;  // 新增行的文档 y
                if (dy != 0)
                {
                    pieces.Add(f.Clone(new Rectangle(0, ny, w, ady), f.PixelFormat));
                    pos.Add(new Point(curX, py));
                }
                if (dx > 0)
                {
                    pieces.Add(f.Clone(new Rectangle(w - dx, ny, dx, nh), f.PixelFormat));
                    pos.Add(new Point(curX + w, py));
                }
                curX += dx; curY += dy;
                totalW = Math.Max(totalW, curX + w);
                totalH = Math.Max(totalH, curY + h);
                prev = cur;
            }
        }
        var img = new Bitmap(totalW, totalH);
        using (var g = Graphics.FromImage(img))
        {
            for (int i = 0; i < pieces.Count; i++) { g.DrawImageUnscaled(pieces[i], pos[i].X, pos[i].Y); pieces[i].Dispose(); }
        }
        return img;
    }

    static Bitmap GrabRect(Rectangle r)
    {
        var b = new Bitmap(r.Width, r.Height);
        using (var g = Graphics.FromImage(b)) g.CopyFromScreen(r.X, r.Y, 0, 0, b.Size);
        return b;
    }

    static byte[] PixelBytes(Bitmap b, out int stride)
    {
        var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        stride = d.Stride;
        var buf = new byte[stride * b.Height];
        Marshal.Copy(d.Scan0, buf, 0, buf.Length);
        b.UnlockBits(d);
        return buf;
    }

    // 求 B 相对 A 的偏移 (dx,dy)：重叠区 A[max(dy,0).., dx..] 与 B[max(-dy,0).., 0..]。
    // 先 3×3 网格粗筛剪枝，再隔行隔列采样均差；(0,0) 即两帧相同。
    // allowDx 约束横轴；dyMode=1 仅下移 / -1 仅上移 / 0 仅横向；重叠每边≥32px 防假匹配。
    static bool Match2D(byte[] a, byte[] b, int stride, int w, int h, bool allowDx, int dyMode, out int dx, out int dy)
    {
        dx = 0; dy = 0;
        int bestDx = -1, bestDy = -1;
        double bestErr = 1e9;
        int dyMax = dyMode != 0 ? h - 32 : 0;
        int dxMax = allowDx ? w - 32 : 0;
        for (int t = 0; t <= dyMax; t++)
        {
            int ddy = t * dyMode;
            int ovh = h - Math.Abs(ddy);
            int raOff = Math.Max(ddy, 0), rbOff = Math.Max(-ddy, 0);
            for (int ddx = 0; ddx <= dxMax; ddx++)
            {
                int ovw = w - ddx;
                bool ok = true;
                for (int q = 0; q < 3 && ok; q++)
                {
                    int ra = (raOff + (ovh - 1) * q / 2) * stride, rb = (rbOff + (ovh - 1) * q / 2) * stride;
                    for (int u = 0; u < 3; u++)
                    {
                        int xa = ddx + (ovw - 1) * u / 2, xb = (ovw - 1) * u / 2;
                        int ia = ra + xa * 4, ib = rb + xb * 4;
                        if (Math.Abs(a[ia] - b[ib]) > 24 || Math.Abs(a[ia + 1] - b[ib + 1]) > 24 || Math.Abs(a[ia + 2] - b[ib + 2]) > 24)
                        { ok = false; break; }
                    }
                }
                if (!ok) continue;
                long sum = 0; int n = 0;
                for (int y = 0; y < ovh; y += 3)
                {
                    int ra = (raOff + y) * stride, rb = (rbOff + y) * stride;
                    for (int x = 0; x < ovw; x += 6)
                    {
                        int ia = ra + (ddx + x) * 4, ib = rb + x * 4;
                        sum += Math.Abs(a[ia] - b[ib]) + Math.Abs(a[ia + 1] - b[ib + 1]) + Math.Abs(a[ia + 2] - b[ib + 2]);
                        n += 3;
                    }
                }
                double err = (double)sum / n;
                if (err < bestErr) { bestErr = err; bestDx = ddx; bestDy = ddy; if (err == 0) { dx = bestDx; dy = bestDy; return true; } }
            }
        }
        if (bestDx < 0 || bestErr > 6) return false;
        dx = bestDx; dy = bestDy;
        return true;
    }

    // 剪贴板可能被其它进程长时间占用：SetText/SetImage 会阻塞（不抛异常），旧重试只catch抛异常型busy→阻塞型可拖满 runExe 10s 超时报「截屏超时」。
    // 放到 STA 后台线程并限时等待：阻塞型也能在 ~2s 内返回，3 次重试上限 6s < 10s；IsBackground 保证超时后进程仍可退出。
    static int ClipboardSet(Action set)
    {
        for (int i = 0; i < 3; i++)
        {
            bool ok = false;
            var done = new ManualResetEvent(false);
            var t = new Thread(delegate() { try { set(); ok = true; } catch { } finally { done.Set(); } });
            t.SetApartmentState(ApartmentState.STA);
            t.IsBackground = true;
            t.Start();
            if (done.WaitOne(2000) && ok) { Console.WriteLine("{\"ok\":true}"); return 0; }
        }
        return Err("clipboard busy");
    }

    static int Copy(string path)
    {
        using (var img = Image.FromFile(path))
        {
            return ClipboardSet(delegate { Clipboard.SetImage(img); });
        }
    }

    static int CopyText(string path)
    {
        var text = File.ReadAllText(path, System.Text.Encoding.UTF8);
        if (text.Length == 0) return Err("empty text");
        return ClipboardSet(delegate { Clipboard.SetText(text); });
    }

    static int SaveAs(string path)
    {
        using (var owner = new Form())
        {
            owner.TopMost = true;
            owner.ShowInTaskbar = false;
            owner.FormBorderStyle = FormBorderStyle.FixedToolWindow;
            owner.WindowState = FormWindowState.Minimized;
            owner.Show();
            using (var d = new SaveFileDialog())
            {
                d.Title = M("\u53e6\u5b58\u622a\u5c4f", "Save screenshot as"); // 另存截屏
                d.Filter = M("PNG \u56fe\u7247|*.png|JPEG \u56fe\u7247|*.jpg", "PNG image|*.png|JPEG image|*.jpg"); // PNG 图片 / JPEG 图片
                d.FileName = Path.GetFileName(path);
                if (d.ShowDialog(owner) == DialogResult.OK)
                {
                    File.Copy(path, d.FileName, true);
                    Console.WriteLine("{\"ok\":true,\"path\":\"" + JEsc(d.FileName) + "\"}");
                    return 0;
                }
            }
        }
        Console.WriteLine("{\"cancel\":true}");
        return 0;
    }

    // ---------- 选区覆盖层（eSearch 风格） ----------
    // 启动时冻结整虚拟屏背景；拖拽选区后进入编辑阶段：移动/缩放手柄、方向键微调、
    // 工具栏（移动/矩形/椭圆/箭头/画笔/文字/马赛克 + 8 色 + 3 线宽 + 撤销/确认/取消）。
    // 标注以选区相对坐标存储；确认时合成 背景裁剪+标注 输出（所见即所得）。
    // annotate=false（录屏/识字选区）：mouseup 即返回矩形，无编辑阶段。

    sealed class SelectResult
    {
        public Rectangle Rect;
        public Bitmap Image; // 标注模式的合成图；普通模式 null
    }

    abstract class Anno
    {
        public abstract void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin);

        // 羽化：按到边缘距离线性衰减 alpha（遮罩软边）
        protected static void ApplyFeather(Bitmap bmp, int feather)
        {
            if (feather <= 0) return;
            int w = bmp.Width, h = bmp.Height;
            var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
            int stride = data.Stride;
            byte[] buf = new byte[stride * h];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int d = Math.Min(Math.Min(x, w - 1 - x), Math.Min(y, h - 1 - y));
                    if (d >= feather) continue;
                    int a = (int)(255.0 * d / feather);
                    int idx = y * stride + x * 4 + 3;
                    if (buf[idx] > a) buf[idx] = (byte)a;
                }
            Marshal.Copy(buf, 0, data.Scan0, buf.Length);
            bmp.UnlockBits(data);
        }
    }

    sealed class RectAnno : Anno
    {
        public Rectangle r; public Color c; public int w; public int rad;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            using (var p = new Pen(c, w))
            {
                if (rad > 0)
                {
                    int d = Math.Min(rad * 2, Math.Min(r.Width, r.Height));
                    using (var path = new GraphicsPath())
                    {
                        path.AddArc(r.X, r.Y, d, d, 180, 90);
                        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
                        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
                        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
                        path.CloseFigure();
                        g.DrawPath(p, path);
                    }
                }
                else g.DrawRectangle(p, r);
            }
        }
    }

    sealed class EllipseAnno : Anno
    {
        public Rectangle r; public Color c; public int w;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            using (var p = new Pen(c, w)) g.DrawEllipse(p, r);
        }
    }

    sealed class ArrowAnno : Anno
    {
        public Point a, b; public Color c; public int w;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            using (var p = new Pen(c, w))
            {
                p.StartCap = LineCap.Round; p.EndCap = LineCap.Round;
                g.DrawLine(p, a, b);
            }
            double dx = b.X - a.X, dy = b.Y - a.Y;
            double len = Math.Sqrt(dx * dx + dy * dy);
            if (len < 1) return;
            double ux = dx / len, uy = dy / len;
            double hl = 6 + w * 3;
            var p1 = new PointF((float)(b.X - hl * ux + hl * 0.5 * uy), (float)(b.Y - hl * uy - hl * 0.5 * ux));
            var p2 = new PointF((float)(b.X - hl * ux - hl * 0.5 * uy), (float)(b.Y - hl * uy + hl * 0.5 * ux));
            using (var br = new SolidBrush(c)) g.FillPolygon(br, new PointF[] { new PointF(b.X, b.Y), p1, p2 });
        }
    }

    sealed class PenAnno : Anno
    {
        public List<Point> pts = new List<Point>(); public Color c; public int w;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            if (pts.Count < 2) return;
            using (var p = new Pen(c, w))
            {
                p.StartCap = LineCap.Round; p.EndCap = LineCap.Round; p.LineJoin = LineJoin.Round;
                g.DrawLines(p, pts.ToArray());
            }
        }
    }

    sealed class TextAnno : Anno
    {
        public Point pos; public string text; public Color c; public int px;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            using (var f = new Font("Segoe UI", px, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var br = new SolidBrush(c))
                g.DrawString(text, f, br, pos);
        }
    }

    sealed class MosaicAnno : Anno
    {
        public Rectangle r; public int feather;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            if (r.Width <= 0 || r.Height <= 0) return;
            var src = new Rectangle(selOrigin.X + r.X - vsOrigin.X, selOrigin.Y + r.Y - vsOrigin.Y, r.Width, r.Height);
            src.Intersect(new Rectangle(0, 0, bg.Width, bg.Height));
            if (src.Width <= 0 || src.Height <= 0) return;
            int block = Math.Max(6, Math.Min(r.Width, r.Height) / 8);
            int sw = Math.Max(1, r.Width / block), sh = Math.Max(1, r.Height / block);
            using (var full = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb))
            {
                using (var small = new Bitmap(sw, sh))
                {
                    using (var sg = Graphics.FromImage(small))
                    {
                        sg.InterpolationMode = InterpolationMode.NearestNeighbor;
                        sg.PixelOffsetMode = PixelOffsetMode.Half;
                        sg.DrawImage(bg, new Rectangle(0, 0, sw, sh), src, GraphicsUnit.Pixel);
                    }
                    using (var fg = Graphics.FromImage(full))
                    {
                        fg.InterpolationMode = InterpolationMode.NearestNeighbor;
                        fg.PixelOffsetMode = PixelOffsetMode.Half;
                        fg.DrawImage(small, new Rectangle(0, 0, r.Width, r.Height));
                    }
                }
                ApplyFeather(full, feather);
                g.DrawImage(full, r);
            }
        }
    }

    sealed class BlurAnno : Anno
    {
        public Rectangle r; public int feather;
        public override void Draw(Graphics g, Point selOrigin, Bitmap bg, Point vsOrigin)
        {
            if (r.Width <= 0 || r.Height <= 0) return;
            var src = new Rectangle(selOrigin.X + r.X - vsOrigin.X, selOrigin.Y + r.Y - vsOrigin.Y, r.Width, r.Height);
            src.Intersect(new Rectangle(0, 0, bg.Width, bg.Height));
            if (src.Width <= 0 || src.Height <= 0) return;
            using (var full = new Bitmap(r.Width, r.Height, PixelFormat.Format32bppArgb))
            {
                using (var fg = Graphics.FromImage(full))
                    fg.DrawImage(bg, new Rectangle(0, 0, r.Width, r.Height), src, GraphicsUnit.Pixel);
                // 降采样再放大（双线性）≈ 高斯模糊
                int tw = Math.Max(1, r.Width / 8), th = Math.Max(1, r.Height / 8);
                using (var tmp = new Bitmap(tw, th))
                {
                    using (var tg = Graphics.FromImage(tmp))
                    {
                        tg.InterpolationMode = InterpolationMode.HighQualityBilinear;
                        tg.DrawImage(full, new Rectangle(0, 0, tw, th), new Rectangle(0, 0, r.Width, r.Height), GraphicsUnit.Pixel);
                    }
                    using (var fg2 = Graphics.FromImage(full))
                    {
                        fg2.InterpolationMode = InterpolationMode.HighQualityBilinear;
                        fg2.DrawImage(tmp, new Rectangle(0, 0, r.Width, r.Height), new Rectangle(0, 0, tw, th), GraphicsUnit.Pixel);
                    }
                }
                ApplyFeather(full, feather);
                g.DrawImage(full, r);
            }
        }
    }

    sealed class ToolbarBtn
    {
        public int kind;   // 0 工具 1 颜色 2 线宽 3 撤销 4 确认 5 取消 6 色块 7 线宽 8 圆角 9 羽化(弹层触发) 10 圆角档 11 羽化档
        public int index;
        public Rectangle rect;
    }

    // ---------- 鼠标轨迹记录：33ms 轮询 GetCursorPos 写 "ms,x,y"（物理像素），导出自动缩放聚焦用 ----------
    // 隐藏零尺寸窗体承载消息循环（同 RecOverlay 模式）；stdin 'q' 优雅退出（Trim 后去 BOM）。
    // 仅记录光标坐标（不含击键/窗口内容），随录屏删除一并清理。
    sealed class MouseTrack : Form
    {
        StreamWriter writer;
        System.Windows.Forms.Timer tick;
        System.Diagnostics.Stopwatch sw;
        int points;

        public static int Run(string outPath)
        {
            Application.Run(new MouseTrack(outPath));
            return 0;
        }

        MouseTrack(string outPath)
        {
            writer = new StreamWriter(outPath, false, new System.Text.UTF8Encoding(false)) { AutoFlush = true };
            sw = System.Diagnostics.Stopwatch.StartNew();
            FormBorderStyle = FormBorderStyle.FixedToolWindow;
            ShowInTaskbar = false;
            Opacity = 0;
            Size = new Size(0, 0);
            StartPosition = FormStartPosition.Manual;
            Location = new Point(-32000, -32000);
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            tick = new System.Windows.Forms.Timer();
            tick.Interval = 33;
            tick.Tick += delegate
            {
                POINT p;
                GetCursorPos(out p);
                writer.WriteLine(sw.ElapsedMilliseconds + "," + p.X + "," + p.Y);
                points++;
            };
            tick.Start();
            var stdinThread = new Thread(delegate()
            {
                try
                {
                    while (true)
                    {
                        string line = Console.In.ReadLine();
                        if (line == null) break;
                        if (line.Trim().TrimStart('\uFEFF') == "q") break;
                    }
                }
                catch { /* stdin 关闭 */ }
                try { BeginInvoke((MethodInvoker)delegate { Close(); }); } catch { }
            });
            stdinThread.IsBackground = true;
            stdinThread.Start();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            if (tick != null) { tick.Stop(); tick.Dispose(); }
            try { writer.Dispose(); } catch { }
            Console.WriteLine("{\"ok\":true,\"points\":" + points + "}");
            base.OnFormClosed(e);
        }
    }

    // ---------- 录屏覆盖层：光标高亮环 + 点击脉冲 + 击键浮显 ----------
    // 透明/穿透/置顶（不抢焦点、不在任务栏），gdigrab 原样录进画面；LL 钩子只读不拦截，
    // 击键仅浮显不写盘；stdin 'q' 优雅退出。开关由插件偏好控制（默认关，隐私）。
    sealed class RecOverlay : Form
    {
        [StructLayout(LayoutKind.Sequential)]
        struct MSLL { public int X, Y; public uint mouseData, flags, time; public IntPtr extra; }
        [StructLayout(LayoutKind.Sequential)]
        struct KBLL { public uint vk, scan, flags, time; public IntPtr extra; }
        delegate IntPtr HookProc(int nCode, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint tid);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr h);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
        [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string n);

        readonly bool showCursor, showKeys;
        readonly bool dbg;
        readonly float k;
        readonly Rectangle vs;
        Point cur;
        DateTime clickAt = DateTime.MinValue;
        Point clickPt;
        readonly List<object[]> keys = new List<object[]>(); // {text, DateTime}
        bool ctrl, alt, shift, win;
        IntPtr hMouse, hKey;
        HookProc mouseProc, keyProc;
        System.Windows.Forms.Timer tick;
        bool dirty; // 事件驱动重绘：钩子置位，tick 仅在脏/动画活跃时 Invalidate（空闲不重绘，v0.94 卡顿修复）

        public RecOverlay(bool showCursor, bool showKeys, bool dbg)
        {
            this.showCursor = showCursor;
            this.showKeys = showKeys;
            this.dbg = dbg;
            vs = SystemInformation.VirtualScreen;
            using (var dg = Graphics.FromHwnd(IntPtr.Zero)) k = dg.DpiX / 96f;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = vs;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.Black;
            TransparencyKey = Color.Black; // 黑底：抗锯齿边缘混黑=自然暗晕（品红底会出粉边）
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
            mouseProc = MouseHook;
            keyProc = KeyHook;
        }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x20 | 0x80 | 0x08000000; // TRANSPARENT | TOOLWINDOW | NOACTIVATE
                return cp;
            }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            if (dbg) Console.WriteLine("{\"dbg\":\"shown\"}");
            var mod = GetModuleHandle(null);
            hMouse = SetWindowsHookEx(14, mouseProc, mod, 0);
            hKey = SetWindowsHookEx(13, keyProc, mod, 0);
            tick = new System.Windows.Forms.Timer();
            tick.Interval = 33;
            tick.Tick += delegate
            {
                var now = DateTime.Now;
                for (int i = keys.Count - 1; i >= 0; i--)
                    if ((now - (DateTime)keys[i][1]).TotalMilliseconds >= 1600) keys.RemoveAt(i);
                bool anim = (now - clickAt).TotalMilliseconds < 400 || keys.Count > 0;
                if (dirty || anim) { dirty = false; Invalidate(); }
            };
            tick.Start();
            var stdinThread = new Thread(delegate()
            {
                if (dbg) Console.WriteLine("{\"dbg\":\"stdin-start\"}");
                try
                {
                    while (true)
                    {
                        string line = Console.In.ReadLine();
                        if (dbg) Console.WriteLine("{\"dbg\":\"line\",\"v\":" + (line == null ? "null" : "\"" + line + "\"") + "}");
                        if (line == null) break;
                        string t = line.Trim().TrimStart('\uFEFF'); // PS 等写入端可能带 BOM
                        if (t == "q") break;
                    }
                }
                catch (Exception ex) { if (dbg) Console.WriteLine("{\"dbg\":\"stdin-ex\",\"v\":\"" + ex.Message + "\"}"); }
                if (dbg) Console.WriteLine("{\"dbg\":\"closing\"}");
                try { BeginInvoke((MethodInvoker)delegate { Close(); }); } catch { }
            });
            stdinThread.IsBackground = true;
            stdinThread.Start();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (tick != null) tick.Dispose();
                if (hMouse != IntPtr.Zero) UnhookWindowsHookEx(hMouse);
                if (hKey != IntPtr.Zero) UnhookWindowsHookEx(hKey);
            }
            base.Dispose(disposing);
        }

        IntPtr MouseHook(int n, IntPtr w, IntPtr l)
        {
            if (n >= 0)
            {
                var m = (MSLL)Marshal.PtrToStructure(l, typeof(MSLL));
                cur = new Point(m.X, m.Y);
                int msg = w.ToInt32();
                if (msg == 0x0201 || msg == 0x0204) { clickAt = DateTime.Now; clickPt = cur; }
                dirty = true;
            }
            return CallNextHookEx(hMouse, n, w, l);
        }

        IntPtr KeyHook(int n, IntPtr w, IntPtr l)
        {
            if (n >= 0 && showKeys)
            {
                var kb = (KBLL)Marshal.PtrToStructure(l, typeof(KBLL));
                int msg = w.ToInt32();
                uint vk = kb.vk;
                bool down = msg == 0x0100 || msg == 0x0104;
                if (vk == 162 || vk == 163) ctrl = down;
                else if (vk == 164 || vk == 165) alt = down;
                else if (vk == 160 || vk == 161) shift = down;
                else if (vk == 91 || vk == 92) win = down;
                else if (down && vk != 145) // ScrollLock 常被防睡眠工具周期发送，不浮显
                {
                    var sb = new System.Text.StringBuilder();
                    if (ctrl) sb.Append("Ctrl + ");
                    if (alt) sb.Append("Alt + ");
                    if (shift) sb.Append("Shift + ");
                    if (win) sb.Append("Win + ");
                    sb.Append(((Keys)(int)vk).ToString());
                    keys.Add(new object[] { sb.ToString(), DateTime.Now });
                    if (keys.Count > 3) keys.RemoveAt(0);
                    dirty = true;
                }
            }
            return CallNextHookEx(hKey, n, w, l);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            var gr = e.Graphics;
            gr.SmoothingMode = SmoothingMode.AntiAlias;
            var now = DateTime.Now;
            if (showCursor)
            {
                int r0 = (int)Math.Floor(18 * k + 0.5);
                using (var pen = new Pen(Color.FromArgb(210, 255, 200, 0), (int)Math.Floor(3 * k + 0.5)))
                    gr.DrawEllipse(pen, cur.X - vs.X - r0, cur.Y - vs.Y - r0, r0 * 2, r0 * 2);
                double dt = (now - clickAt).TotalMilliseconds;
                if (dt < 350)
                {
                    int rr = r0 + (int)(dt / 350 * 26 * k);
                    int alpha = (int)(200 * (1 - dt / 350));
                    using (var pen = new Pen(Color.FromArgb(alpha, 255, 255, 255), (int)Math.Floor(2 * k + 0.5)))
                        gr.DrawEllipse(pen, clickPt.X - vs.X - rr, clickPt.Y - vs.Y - rr, rr * 2, rr * 2);
                }
            }
            if (showKeys)
            {
                var alive = new List<string>();
                foreach (var en in keys)
                {
                    if ((now - (DateTime)en[1]).TotalMilliseconds < 1600) alive.Add((string)en[0]);
                }
                if (alive.Count > 0)
                {
                    string text = string.Join("   ", alive.ToArray());
                    using (var font = new Font("Segoe UI", (int)Math.Floor(16 * k + 0.5), FontStyle.Bold, GraphicsUnit.Pixel))
                    {
                        var sz = gr.MeasureString(text, font);
                        int w = (int)sz.Width + (int)Math.Floor(24 * k + 0.5), h = (int)sz.Height + (int)Math.Floor(12 * k + 0.5);
                        var mb = Screen.FromPoint(cur).Bounds;
                        int x = mb.X - vs.X + (mb.Width - w) / 2;
                        int y = mb.Bottom - vs.Y - h - (int)Math.Floor(48 * k + 0.5);
                        using (var br = new SolidBrush(Color.FromArgb(210, 20, 24, 40)))
                            gr.FillRectangle(br, x, y, w, h);
                        gr.DrawString(text, font, Brushes.White, x + (w - sz.Width) / 2, y + (h - sz.Height) / 2);
                    }
                }
            }
        }

        public static int Run(bool showCursor, bool showKeys, bool dbg)
        {
            Console.WriteLine("{\"ok\":true}");
            Application.Run(new RecOverlay(showCursor, showKeys, dbg));
            if (dbg) Console.WriteLine("{\"dbg\":\"run-exit\"}");
            return 0;
        }
    }

    // recbar <mode> <x> <y> <w> <h> <src> <cur> <key> <cam> <vbon> <vbkey> <vbtol> <vbbg> <cams 制表符分隔>
    // 录屏工具栏+持久选框：region 复用 Overlay 选区（工具栏同屏可见），Enter/全屏 确认后进入录屏相；
    // full 直接录屏相；camera 工具栏设设备/虚拟背景后「开始」。选框/工具栏 WDA_EXCLUDEFROMCAPTURE，
    // gdigrab 录不到（用户可见；光标提示层 recoverlay 不受影响仍录进画面）。
    // stdout 事件：start/stop/cancel/source/cursor/key/camdev/vbon/vbkey/vbtol/vbbg；
    // stdin：q 退出；{"id","sec","stopping"} 更新计时。
    static class RecBar
    {
        [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint a);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        // DEBUGAFF（仅探针编译）：不设 WDA，截屏可见以核对渲染几何；正式编译恒排除录制
        public static void Exclude(IntPtr h)
        {
#if DEBUGAFF
#else
            try { SetWindowDisplayAffinity(h, 0x11); } catch { /* Win10 2004 以下降级：选框画在录区外 */ }
#endif
        }
        // 置顶但不抢激活（BringToFront 会偷焦点，选区相 Enter 会落不到 overlay）
        public static void Top(IntPtr h) { try { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x1 | 0x2 | 0x10); } catch { } }
        static int I(string[] a, int i) { int v; return a.Length > i && int.TryParse(a[i], out v) ? v : 0; }

        public static int Run(string[] a)
        {
            string mode = a.Length > 1 ? a[1] : "region";
            var rect = new Rectangle(I(a, 2), I(a, 3), I(a, 4), I(a, 5));
            var vs = SystemInformation.VirtualScreen;
            var tool = new RecBarTool(mode, a);
            tool.Emit = delegate(string s) { Console.WriteLine(s); };
            Overlay ov = null;
            RecBarFrame frame = null;
            bool fullWant = false;
            // 单一消息循环：嵌套 Application.Run 退出时 DisposeThreadWindows 会释放同线程全部窗体（工具栏被连带），
            // 故 Overlay 无模式显示，在其 FormClosed 里过渡到录屏相。
            Action<Rectangle> enterRec = delegate(Rectangle r)
            {
                frame = new RecBarFrame(vs, r);
                frame.Show();
                tool.EnterRec(r);
                tool.Show();
                RecBar.Top(tool.Handle);
                Console.WriteLine("{\"ev\":\"start\",\"mode\":\"" + mode + "\",\"x\":" + r.X + ",\"y\":" + r.Y + ",\"w\":" + r.Width + ",\"h\":" + r.Height + "}");
            };
            tool.FullClicked = delegate
            {
                fullWant = true;
                if (ov != null) { try { ov.Close(); } catch { } }
            };
            tool.FormClosed += delegate
            {
                if (ov != null) { try { ov.Close(); } catch { } }
                if (frame != null) { try { frame.Close(); } catch { } }
            };
            var stdin = new Thread(delegate()
            {
                try
                {
                    while (true)
                    {
                        string line = Console.In.ReadLine();
                        if (line == null) break;
                        string t = line.Trim().TrimStart('\uFEFF');
                        if (t == "q") break;
                        var m = System.Text.RegularExpressions.Regex.Match(t, "\"sec\"\\s*:\\s*([0-9.]+)");
                        if (m.Success)
                        {
                            double sec;
                            double.TryParse(m.Groups[1].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out sec);
                            bool stopping = t.Contains("\"stopping\":true");
                            var mi = System.Text.RegularExpressions.Regex.Match(t, "\"id\"\\s*:\\s*\"([^\"]+)\"");
                            string id = mi.Success ? mi.Groups[1].Value : "";
                            try { tool.BeginInvoke((MethodInvoker)delegate { tool.SetTimer(id, sec, stopping); }); } catch { }
                        }
                    }
                }
                catch { /* 管道断 */ }
                try { tool.BeginInvoke((MethodInvoker)delegate { tool.Close(); }); } catch { }
            });
            stdin.IsBackground = true;
            stdin.Start();

            if (mode == "region")
            {
                // 两窗皆 TopMost；overlay 每次激活后 SetWindowPos(NOACTIVATE) 把工具栏置顶，不抢焦点（Enter 仍落 overlay）
                ov = new Overlay(vs, false, true);
                ov.Shown += delegate { RecBar.Top(tool.Handle); };
                ov.Activated += delegate { RecBar.Top(tool.Handle); };
                // 小窗显隐/插顶会连带 owner 漂移压住工具栏→周期 NOACTIVATE 纠偏（不抢焦点，Enter 仍落 overlay）
                var zt = new System.Windows.Forms.Timer();
                zt.Interval = 500;
                zt.Tick += delegate { if (ov != null) RecBar.Top(tool.Handle); };
                zt.Start();
                ov.FormClosed += delegate
                {
                    zt.Stop(); zt.Dispose();
                    var res = ov.TakeResult();
                    ov = null;
                    if (res == null)
                    {
                        if (!fullWant) { Console.WriteLine("{\"ev\":\"cancel\"}"); tool.Close(); return; }
                        POINT cp; GetCursorPos(out cp);
                        enterRec(Screen.FromPoint(new Point(cp.X, cp.Y)).Bounds);
                    }
                    else enterRec(res.Rect);
                };
                tool.Show();
                ov.Show();
            }
            else if (mode == "full")
            {
                enterRec(rect);
            }
            Application.Run(tool);
            return 0;
        }
    }

    // 持久选框：透明穿透置顶，红框画在录区外（affinity 失效时也录不进画面）。
    sealed class RecBarFrame : Form
    {
        readonly Rectangle vs, rect;
        readonly float k;
        public RecBarFrame(Rectangle vs, Rectangle rect)
        {
            this.vs = vs;
            this.rect = rect;
            using (var dg = Graphics.FromHwnd(IntPtr.Zero)) k = dg.DpiX / 96f;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = vs;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.Black;
            TransparencyKey = Color.Black;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }
        protected override CreateParams CreateParams
        {
            get { var cp = base.CreateParams; cp.ExStyle |= 0x20 | 0x80 | 0x08000000; return cp; }
        }
        protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); RecBar.Exclude(Handle); }
        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            int m = (int)Math.Floor(4 * k + 0.5);
            using (var pen = new Pen(Color.FromArgb(230, 255, 59, 48), (int)Math.Floor(3 * k + 0.5)))
                e.Graphics.DrawRectangle(pen, rect.X - vs.X - m, rect.Y - vs.Y - m, rect.Width + 2 * m, rect.Height + 2 * m);
        }
    }

    // 录屏工具栏：选区相同屏可见（设声音/提示/摄像头/全屏），录屏相计时+停止+提示实时开关。
    sealed class RecBarTool : Form
    {
        public Action<string> Emit = delegate { };
        public Action FullClicked = delegate { };
        readonly string mode;
        readonly float k;
        readonly FlowLayoutPanel flow;
        readonly Label lblTimer;
        readonly ComboBox cmbSrc, cmbCam;
        readonly CheckBox chkCur, chkKey, chkVb;
        readonly TextBox txtKey, txtTol, txtBg;
        readonly Button btnFull, btnStart, btnCancel, btnStop;
        Rectangle anchor;
        static readonly string[] SrcVals = { "system", "mic", "both", "none" };
        int R(float x) { return (int)Math.Floor(x + 0.5f); }

        public RecBarTool(string mode, string[] a)
        {
            this.mode = mode;
            using (var dg = Graphics.FromHwnd(IntPtr.Zero)) k = dg.DpiX / 96f;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.FromArgb(24, 28, 44);
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            Padding = new Padding(R(8 * k));
            Font = new Font("Segoe UI", R(13 * k), FontStyle.Regular, GraphicsUnit.Pixel);
            flow = new FlowLayoutPanel();
            flow.AutoSize = true;
            flow.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            flow.WrapContents = false;
            flow.Dock = DockStyle.Fill;
            flow.BackColor = BackColor;
            Controls.Add(flow);

            lblTimer = Add(new Label());
            lblTimer.AutoSize = true;
            lblTimer.ForeColor = Color.FromArgb(255, 120, 120);
            lblTimer.Text = "0.0s";
            lblTimer.Visible = false;
            lblTimer.Font = new Font("Segoe UI", R(13 * k), FontStyle.Bold, GraphicsUnit.Pixel);
            lblTimer.Margin = new Padding(R(6 * k), R(8 * k), R(6 * k), 0);

            cmbSrc = Add(new ComboBox());
            cmbSrc.DropDownStyle = ComboBoxStyle.DropDownList;
            cmbSrc.FlatStyle = FlatStyle.Flat;
            cmbSrc.BackColor = Color.FromArgb(40, 46, 66);
            cmbSrc.ForeColor = Color.White;
            cmbSrc.Width = R(110 * k);
            cmbSrc.Items.AddRange(new object[] { M("\u7cfb\u7edf\u58f0\u97f3", "System audio"), M("\u9ea6\u514b\u98ce", "Microphone"), M("\u7cfb\u7edf+\u9ea6\u514b\u98ce", "System + mic"), M("\u65e0\u58f0", "No audio") });
            int si = Array.IndexOf(SrcVals, a.Length > 6 ? a[6] : "system");
            cmbSrc.SelectedIndex = si >= 0 ? si : 0;
            cmbSrc.SelectedIndexChanged += delegate { Emit("{\"ev\":\"source\",\"v\":\"" + SrcVals[cmbSrc.SelectedIndex] + "\"}"); };

            chkCur = AddChk(M("\u5149\u6807\u9ad8\u4eae", "Cursor highlight"), a.Length > 7 && a[7] == "1");
            chkCur.CheckedChanged += delegate { Emit("{\"ev\":\"cursor\",\"on\":" + (chkCur.Checked ? 1 : 0) + "}"); };
            chkKey = AddChk(M("\u51fb\u952e\u6d6e\u663e", "Keystroke overlay"), a.Length > 8 && a[8] == "1");
            chkKey.CheckedChanged += delegate { Emit("{\"ev\":\"key\",\"on\":" + (chkKey.Checked ? 1 : 0) + "}"); };

            cmbCam = Add(new ComboBox());
            cmbCam.DropDownStyle = ComboBoxStyle.DropDownList;
            cmbCam.FlatStyle = FlatStyle.Flat;
            cmbCam.BackColor = Color.FromArgb(40, 46, 66);
            cmbCam.ForeColor = Color.White;
            cmbCam.Width = R(170 * k);
            var cams = (a.Length > 14 ? a[14] : "").Split('\t');
            foreach (var c in cams) if (c.Length > 0) cmbCam.Items.Add(c);
            int ci = cmbCam.Items.IndexOf(a.Length > 9 ? a[9] : "");
            cmbCam.SelectedIndex = ci >= 0 ? ci : (cmbCam.Items.Count > 0 ? 0 : -1);
            cmbCam.SelectedIndexChanged += delegate { Emit("{\"ev\":\"camdev\",\"v\":\"" + JEsc(cmbCam.Text) + "\"}"); };
            chkVb = AddChk(M("\u865a\u62df\u80cc\u666f", "Virtual background"), a.Length > 10 && a[10] == "1");
            chkVb.CheckedChanged += delegate { Emit("{\"ev\":\"vbon\",\"on\":" + (chkVb.Checked ? 1 : 0) + "}"); };
            txtKey = AddTxt(a.Length > 11 ? a[11] : "#00FF00", R(70 * k));
            txtKey.TextChanged += delegate { Emit("{\"ev\":\"vbkey\",\"v\":\"" + JEsc(txtKey.Text) + "\"}"); };
            var lblTol = Add(new Label());
            lblTol.Text = M("\u5bb9\u5dee", "Tolerance");
            lblTol.ForeColor = Color.White;
            lblTol.AutoSize = true;
            lblTol.Margin = new Padding(R(6 * k), R(8 * k), 0, 0);
            txtTol = AddTxt(a.Length > 12 ? a[12] : "30", R(40 * k));
            txtTol.TextChanged += delegate { Emit("{\"ev\":\"vbtol\",\"v\":\"" + JEsc(txtTol.Text) + "\"}"); };
            txtBg = AddTxt(a.Length > 13 ? a[13] : "", R(140 * k));
            txtBg.TextChanged += delegate { Emit("{\"ev\":\"vbbg\",\"v\":\"" + JEsc(txtBg.Text) + "\"}"); };

            btnFull = AddBtn(M("\u5168\u5c4f", "Fullscreen"), false);
            btnFull.Click += delegate { FullClicked(); };
            btnStart = AddBtn(M("\u5f00\u59cb", "Start"), false);
            btnStart.Click += delegate
            {
                EnterRec(Rectangle.Empty);
                Emit("{\"ev\":\"start\",\"mode\":\"camera\",\"x\":0,\"y\":0,\"w\":0,\"h\":0}");
            };
            btnCancel = AddBtn(M("\u53d6\u6d88", "Cancel"), false);
            btnCancel.Click += delegate { Emit("{\"ev\":\"cancel\"}"); Close(); };
            btnStop = AddBtn(M("\u505c\u6b62", "Stop"), true);
            btnStop.Click += delegate { Emit("{\"ev\":\"stop\"}"); };
            btnStop.Visible = false;

            bool cam = mode == "camera";
            cmbCam.Visible = cam; chkVb.Visible = cam; txtKey.Visible = cam;
            lblTol.Visible = cam; txtTol.Visible = cam; txtBg.Visible = cam;
            btnFull.Visible = mode == "region";
            btnStart.Visible = cam;
        }

        T Add<T>(T c) where T : Control { c.Margin = new Padding(R(4 * k)); flow.Controls.Add(c); return c; }
        CheckBox AddChk(string text, bool on)
        {
            var c = Add(new CheckBox());
            c.Text = text; c.ForeColor = Color.White; c.AutoSize = true; c.Checked = on;
            c.Margin = new Padding(R(6 * k), R(8 * k), R(4 * k), 0);
            return c;
        }
        TextBox AddTxt(string text, int w)
        {
            var t = Add(new TextBox());
            t.Text = text; t.Width = w;
            t.BackColor = Color.FromArgb(40, 46, 66); t.ForeColor = Color.White;
            t.BorderStyle = BorderStyle.FixedSingle;
            return t;
        }
        Button AddBtn(string text, bool danger)
        {
            var b = Add(new Button());
            b.Text = text; b.AutoSize = true;
            b.FlatStyle = FlatStyle.Flat;
            b.BackColor = danger ? Color.FromArgb(200, 60, 50) : Color.FromArgb(52, 60, 84);
            b.ForeColor = Color.White;
            b.FlatAppearance.BorderSize = 0;
            return b;
        }

        public void EnterRec(Rectangle r)
        {
            lblTimer.Visible = true;
            btnStop.Visible = true;
            btnCancel.Visible = false;
            btnFull.Visible = false;
            btnStart.Visible = false;
            cmbSrc.Enabled = false;
            cmbCam.Enabled = false; chkVb.Enabled = false;
            txtKey.Enabled = false; txtTol.Enabled = false; txtBg.Enabled = false;
            Place(r);
        }
        public void SetTimer(string id, double sec, bool stopping)
        {
            lblTimer.Text = (id.Length > 0 ? id + " \u00b7 " : "") + sec.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture) + "s" + (stopping ? M("\uff08\u505c\u6b62\u4e2d\uff09", " (stopping)") : "");
        }
        // 工具栏定位：选区下方（放不下上方/区内顶部）；无选区（camera/选区相）光标屏右上。affinity 保证录不进。
        public void Place(Rectangle r)
        {
            anchor = r;
            var vs = SystemInformation.VirtualScreen;
            int w = Width, h = Height;
            int x, y;
            if (r.Width > 0)
            {
                x = Math.Max(vs.X, Math.Min(r.X, vs.Right - w));
                y = r.Bottom + R(8 * k);
                if (y + h > vs.Bottom) y = r.Y - h - R(8 * k);
                if (y < vs.Y) y = Math.Min(r.Y + R(8 * k), vs.Bottom - h);
            }
            else
            {
                var mb = Screen.FromPoint(MousePosition).Bounds;
                x = mb.Right - w - R(12 * k);
                y = mb.Y + R(12 * k);
            }
            Location = new Point(Math.Max(vs.X, x), Math.Max(vs.Y, y));
        }
        protected override void OnShown(EventArgs e) { base.OnShown(e); Place(anchor); }
        protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); RecBar.Exclude(Handle); }
        protected override bool ShowWithoutActivation { get { return true; } }
    }

    sealed class Overlay : Form
    {
        readonly Rectangle vs;
        readonly bool annotate;
        readonly bool linger;
        readonly Bitmap bg;
        // v0.94 卡顿修复：bg+全屏暗化预合成为不透明底图（每帧 alpha 混合→不透明 blit）；
        // 鼠标移动置 needPaint，33ms tick 节流重绘（原每鼠标事件全虚拟屏重绘，4K 下单核近满）
        readonly Bitmap dimmed;
        // 底图/原图 256px 瓦片：GDI+ 任何读 4K 源的操作（DrawImage 小源矩形/Clone/GetHdc）都整幅处理 ~20-35ms/帧
        // （探针实测）；小源瓦片绘制才便宜。脏区 blit 与放大镜只取相交瓦片
        const int TILE = 256;
        readonly Bitmap[] tilesBg;
        readonly int tilesX, tilesY;
        readonly Font infoFont, magFont, hintFont;
        bool needPaint;
        bool fullPaint; // 点击/工具栏等低频操作：下一 tick 全部小窗重绘
        System.Windows.Forms.Timer paintTick;
        // v0.94 卡顿修复·拆窗架构：本机 GDI/ULW 提交成本∝窗体可见面积（全幅 6336×2160 ~25ms/帧、
        // 200×257 ~0.1ms，smallwin/overlay 探针实测；双缓冲 Render/ULW/直绘皆然）。故全屏 Overlay 只绘
        // 静态底图一次（每帧零提交），动态元素各占一个小 owned 窗：sel/info/toolbar/十字线/放大镜/提示/flash。
        // 小窗 WS_EX_TRANSPARENT 命中穿透回 Overlay（鼠标逻辑层不变）；文字框/精调面板宿主窗不穿透
        Mini selF, infoF, tbF, crossV, crossH, magF, hintF, flashF, tbHost, adjHost;
        Rectangle? lastSel;
        bool lastEditing, lastHintVis, lastTbVis;
#if DEBUGAFF
        long pN, pMs, mN, mMs, tN, tMs, tAll, lastPaintMs;
        int dN, dbgDrag, dmN, duN, kN; bool dbgCap;
        [DllImport("user32.dll")] static extern IntPtr GetCapture();
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll", CharSet = CharSet.Auto)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
        string DbgWin(IntPtr h)
        {
            if (h == IntPtr.Zero) return "0";
            var sb = new System.Text.StringBuilder(64); GetClassName(h, sb, 64);
            return sb.ToString() + (h == Handle ? "(self)" : "");
        }
        Rectangle lastRg;
        string dbgRects = "";
        long wMs, wN;
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x000F) { var sw = System.Diagnostics.Stopwatch.StartNew(); base.WndProc(ref m); wMs += sw.ElapsedMilliseconds; wN++; return; }
            if (m.Msg == 0x0201) dmN++;
            if (m.Msg == 0x0202) duN++;
            base.WndProc(ref m);
        }
        void WritePerf()
        {
            try
            {
                System.IO.File.AppendAllText(System.IO.Path.Combine(System.IO.Path.GetTempPath(), "nowqs-perf-dbg.txt"),
                    "tc=" + Environment.TickCount + " pN=" + pN + " last=" + lastPaintMs + " mN=" + mN + " tAll=" + tAll + " rg=" + lastRg
                    + " tAvg=" + (tN > 0 ? tMs / tN : 0) + " mAvg=" + (mN > 0 ? mMs / mN : 0) + " wAvg=" + (wN > 0 ? wMs / wN : 0)
                    + " dN=" + dN + "/" + dmN + "/" + duN + " cap=" + dbgCap + " drag=" + dbgDrag + " ed=" + editing
                    + " sel=" + (sel.HasValue ? sel.Value.ToString() : "null") + " tool=" + tool
                    + " kN=" + kN + " adj=" + (adj != null) + " tb=" + (tb != null)
                    + " adjV=" + (adjHost != null && adjHost.Visible) + " adjR=" + (adjHost != null ? adjHost.Rect.ToString() : "")
                    + " fg=" + DbgWin(GetForegroundWindow()) + " hit=" + DbgWin(WindowFromPoint(new POINT { X = mouse.X + vs.X, Y = mouse.Y + vs.Y }))
                    + " " + dbgRects + "\n");
            }
            catch { }
        }
#endif
        Point? start;
        Rectangle? sel;
        Point mouse;
        bool done;
        bool editing;
        Bitmap resultImage;

        readonly List<Anno> annos = new List<Anno>();
        int tool;          // 0 移动 1 矩形 2 椭圆 3 箭头 4 画笔 5 文字 6 马赛克 7 取色器 8 模糊
        int colorIdx;      // 默认红
        int widthIdx = 1;  // 默认 4px
        int radiusIdx;     // 圆角档
        int featherIdx;    // 羽化档
        bool colorOpen;    // 颜色弹层
        bool widthOpen;    // 线宽弹层
        bool radiusOpen;   // 圆角弹层
        bool featherOpen;  // 羽化弹层
        bool useCustom;    // 取色器吸取的自定义色
        Color customColor;
        string flashText;  // 未选区单击复制色值后的短暂提示
        DateTime flashUntil;
        System.Windows.Forms.Timer flashTimer;
        Anno drawing;
        int dragMode;      // 0 无 1 新选区 2 移动 3 缩放 4 绘制
        int resizeHandle;
        Point dragStart;
        Rectangle dragOrigSel;
        TextBox tb;
        Panel adj;         // F2 选区四则运算精调面板
        TextBox adjX, adjY, adjW, adjH;
        EventHandler tbLostFocus;
        Point tbPos;
        Color tbColor;
        int tbPx;

        static readonly Color[] Colors = {
            Color.FromArgb(255, 59, 48), Color.FromArgb(255, 149, 0), Color.FromArgb(255, 204, 0),
            Color.FromArgb(52, 199, 89), Color.FromArgb(0, 122, 255), Color.FromArgb(175, 82, 222),
            Color.FromArgb(20, 20, 20), Color.FromArgb(255, 255, 255),
        };
        static readonly int[] Widths = { 2, 4, 8 };
        static readonly int[] TextPx = { 14, 20, 28 };
        static readonly int[] RadiusPx = { 0, 6, 12, 24 };
        static readonly int[] FeatherPx = { 0, 4, 8, 16 };
        // 工具栏/手柄尺寸按 DPI 缩放（物理像素），逻辑基准再放大一档保证 4K 高 DPI 下可读
        readonly float k;
        readonly int PAD, CELL, SEP, TBH, TBW, BTN, GAP, HANDLE, iconW, COLGAP, MAGCZ;
        const int MAGN = 13; // 放大镜源像素格数（奇数）
        static int R(float x) { return (int)Math.Floor(x + 0.5f); }
        Color CurColor() { return useCustom ? customColor : Colors[colorIdx]; }
        int CurRadius() { return R(RadiusPx[radiusIdx] * k); }
        int CurFeather() { return R(FeatherPx[featherIdx] * k); }

        public Overlay(Rectangle vs, bool annotate) : this(vs, annotate, false) { }

        public Overlay(Rectangle vs, bool annotate, bool linger)
        {
            this.vs = vs;
            this.annotate = annotate;
            this.linger = linger;
            using (var dg = Graphics.FromHwnd(IntPtr.Zero)) k = dg.DpiX / 96f;
            PAD = R(7 * k); CELL = R(36 * k); SEP = R(9 * k);
            BTN = R(32 * k); GAP = R(8 * k); HANDLE = R(5 * k);
            COLGAP = R(6 * k); MAGCZ = R(9 * k);
            iconW = Math.Max(2, R(2 * k));
            // eSearch 风格竖排双列：左操作列(取消/确认/撤销) + 右工具列(9工具+分隔+色/宽/圆角/羽化弹层触发)
            TBW = 2 * (CELL + 2 * PAD) + COLGAP;
            TBH = 2 * PAD + 13 * CELL + SEP;
            bg = new Bitmap(vs.Width, vs.Height);
            using (var g = Graphics.FromImage(bg)) g.CopyFromScreen(vs.X, vs.Y, 0, 0, bg.Size);
            dimmed = new Bitmap(vs.Width, vs.Height);
            using (var g = Graphics.FromImage(dimmed))
            {
                g.DrawImage(bg, 0, 0);
                using (var dim = new SolidBrush(Color.FromArgb(89, 0, 0, 0))) g.FillRectangle(dim, 0, 0, vs.Width, vs.Height);
            }
            tilesX = (vs.Width + TILE - 1) / TILE; tilesY = (vs.Height + TILE - 1) / TILE;
            tilesBg = new Bitmap[tilesX * tilesY];
            for (int ty = 0; ty < tilesY; ty++)
                for (int tx = 0; tx < tilesX; tx++)
                {
                    var tr = new Rectangle(tx * TILE, ty * TILE, Math.Min(TILE, vs.Width - tx * TILE), Math.Min(TILE, vs.Height - ty * TILE));
                    tilesBg[ty * tilesX + tx] = bg.Clone(tr, bg.PixelFormat);
                }
            infoFont = new Font("Segoe UI", R(12 * k), FontStyle.Bold, GraphicsUnit.Pixel);
            magFont = new Font("Segoe UI", R(11 * k), FontStyle.Regular, GraphicsUnit.Pixel);
            hintFont = new Font("Segoe UI", R(12 * k), FontStyle.Regular, GraphicsUnit.Pixel);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = vs;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.Black;
            Cursor = Cursors.Cross;
            KeyPreview = true;
            // 双缓冲 + 事件驱动 tick + 脏区直传（v0.94 卡顿修复，见 OnPaint 注释）
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                foreach (var t in tilesBg) t.Dispose();
                foreach (var mf in new[] { selF, infoF, tbF, crossV, crossH, magF, hintF, flashF, tbHost, adjHost })
                    if (mf != null) mf.Dispose();
                bg.Dispose(); dimmed.Dispose(); infoFont.Dispose(); magFont.Dispose(); hintFont.Dispose();
                if (paintTick != null) paintTick.Dispose();
                if (tb != null) tb.Dispose(); if (flashTimer != null) flashTimer.Dispose();
#if DEBUGAFF
                WritePerf();
#endif
            }
            base.Dispose(disposing);
        }

        public SelectResult Run()
        {
            Application.Run(this);
            return TakeResult();
        }

        // 无模式用法（recbar）：FormClosed 后取结果，避免嵌套消息循环
        public SelectResult TakeResult()
        {
            if (!done || !sel.HasValue) return null;
            return new SelectResult { Rect = sel.Value, Image = resultImage };
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
#if DEBUGAFF
            WritePerf();
#endif
            // 动态元素小窗（owned，恒在 Overlay 之上）；Z 序自底向上：选区<信息<工具栏<十字线<放大镜<提示<flash<宿主
            selF = NewMini(delegate(Graphics g) { if (sel.HasValue) PaintSelContent(g); }, null, true, true);
            infoF = NewMini(PaintInfoBox, delegate(Rectangle r) { return RoundRegion(r, R(6 * k)); });
            infoF.NoRedrawMove = true; // infoF 小窗同步重绘消抖动；selF 走 layered ULW 原子提交（见 Mini.Render）
            tbF = NewMini(PaintToolbar, TbShape);
            crossV = NewMini(delegate(Graphics g) { using (var p = new Pen(Color.FromArgb(210, 210, 210), 1)) g.DrawLine(p, mouse.X + 0.5f, 0, mouse.X + 0.5f, Height); }, null);
            crossH = NewMini(delegate(Graphics g) { using (var p = new Pen(Color.FromArgb(210, 210, 210), 1)) g.DrawLine(p, 0, mouse.Y + 0.5f, Width, mouse.Y + 0.5f); }, null);
            magF = NewMini(PaintMagnifier, delegate(Rectangle r) { return RoundRegion(r, R(8 * k)); });
            magF.NoRedrawMove = true; // 放大镜内容=光标处背景（随位置变）→禁系统滚动+同步重绘，免移动光标时旧背景滚动抖动
            hintF = NewMini(PaintPreHint, delegate(Rectangle r) { return RoundRegion(r, R(6 * k)); });
            flashF = NewMini(PaintCopyFlash, delegate(Rectangle r) { return RoundRegion(r, R(6 * k)); });
            tbHost = NewMini(null, null, false);
            adjHost = NewMini(null, null, false);
            foreach (var mf in new[] { selF, infoF, tbF, crossV, crossH, magF, hintF, flashF, tbHost, adjHost })
                SetWindowPos(mf.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // SWP_NOSIZE|NOMOVE|NOACTIVATE
            Invalidate(); // 静态底图首帧（此后 Overlay 每帧零提交）
#if DEBUGAFF
            try { System.IO.File.WriteAllText(System.IO.Path.Combine(System.IO.Path.GetTempPath(), "nowqs-overlay-hwnd.txt"), Handle.ToInt64().ToString()); } catch { }
#endif
            paintTick = new System.Windows.Forms.Timer();
            paintTick.Interval = 33;
            paintTick.Tick += delegate
            {
#if DEBUGAFF
                tAll++; if (tAll % 20 == 0) WritePerf();
#endif
                if (!needPaint) return;
                needPaint = false;
#if DEBUGAFF
                var sw = System.Diagnostics.Stopwatch.StartNew();
#endif
                // 拆窗更新：小窗移动/重绘各自脏元素；移动不改内容的小窗（十字线/提示）只移不绘
                bool mag = MagShown(); var mr = MagRectAt(mouse);
                bool fl = flashText != null; var fr = FlashRectAt(mouse);
                bool hi = !sel.HasValue; var hr = HintRectAt(mouse);
                bool selChanged = sel.HasValue != lastSel.HasValue || (sel.HasValue && sel.Value != lastSel.Value);
                bool edChanged = editing != lastEditing;
                crossV.Visible = crossH.Visible = !editing;
                if (!editing)
                {
                    crossV.Rect = new Rectangle(mouse.X, 0, 1, Height);
                    crossH.Rect = new Rectangle(0, mouse.Y, Width, 1);
                }
                magF.Visible = mag;
                if (mag) { magF.Rect = mr; magF.Invalidate(); magF.Update(); }
                hintF.Visible = hi;
                if (hi) { hintF.Rect = hr; if (!lastHintVis) hintF.Invalidate(); }
                flashF.Visible = fl;
                if (fl) { flashF.Rect = fr; flashF.Invalidate(); }
                selF.Visible = sel.HasValue;
                infoF.Visible = sel.HasValue;
                if (sel.HasValue)
                {
                    // sel 存屏幕坐标；Mini.Rect 收 Overlay 客户坐标（内部再加 vs）→先减 vs 免双重偏移
                    selF.Rect = Rectangle.Inflate(new Rectangle(sel.Value.X - vs.X, sel.Value.Y - vs.Y, sel.Value.Width, sel.Value.Height), iconW + HANDLE, iconW + HANDLE);
                    if (selChanged || edChanged || dragMode == 4 || fullPaint) { selF.Render(); } // layered ULW 原子提交位置+内容，免快速移动抖动
                    infoF.Rect = InfoBoxRect(sel.Value);
                    if (selChanged || edChanged || fullPaint) { infoF.Invalidate(); infoF.Update(); }
                }
                bool tbv = editing && annotate;
                tbF.Visible = tbv;
                if (tbv) { tbF.Rect = ToolbarUnionRect(); if (fullPaint || !lastTbVis) tbF.Invalidate(); }
                if (fullPaint)
                {
                    if (mag) magF.Invalidate();
                    if (hi) hintF.Invalidate();
                    if (fl) flashF.Invalidate();
                    fullPaint = false;
                }
                lastSel = sel; lastEditing = editing; lastHintVis = hi; lastTbVis = tbv;
#if DEBUGAFF
                var bb = mr;
                if (hi) bb = Rectangle.Union(bb, hr);
                if (sel.HasValue) bb = Rectangle.Union(bb, Rectangle.Inflate(sel.Value, iconW + HANDLE, iconW + HANDLE));
                lastRg = bb;
                dbgRects = "mr=" + mr + " m=" + mouse;
                tMs += sw.ElapsedMilliseconds; tN++; if (tN % 50 == 0) WritePerf();
#endif
            };
            paintTick.Start();
            needPaint = true; fullPaint = true; // 首帧交给首个 tick
            // Activate 放最后：小窗插顶会连带 owner 上浮；runner 的 Activated→RecBar.Top(tool) 须最后执行把工具栏压回最上
            Activate();
        }

        // ---------- 键盘 ----------
        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
#if DEBUGAFF
            kN++;
#endif
            // KeyPreview：文字输入框/精调面板优先处理自己的 Enter/Esc/Tab，表单不拦截
            if (tb != null || adj != null) return;
            if (e.KeyCode == Keys.Escape) { Close(); return; }
            if (e.KeyCode == Keys.F2) { OpenAdjust(); return; }
            if (!editing) return;
            if (e.KeyCode == Keys.Enter) { Confirm(); return; }
            if (e.Control && e.KeyCode == Keys.Z) { Undo(); return; }
            int step = e.Shift ? 10 : 1;
            int dx = 0, dy = 0;
            if (e.KeyCode == Keys.Left) dx = -step;
            else if (e.KeyCode == Keys.Right) dx = step;
            else if (e.KeyCode == Keys.Up) dy = -step;
            else if (e.KeyCode == Keys.Down) dy = step;
            if (dx != 0 || dy != 0)
            {
                var r = sel.Value;
                r.X = Math.Max(vs.X, Math.Min(vs.Right - r.Width, r.X + dx));
                r.Y = Math.Max(vs.Y, Math.Min(vs.Bottom - r.Height, r.Y + dy));
                sel = r;
                MarkPaint();
            }
        }

        // ---------- 鼠标 ----------
        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
#if DEBUGAFF
            dN++; dbgCap = GetCapture() == Handle; dbgDrag = dragMode;
#endif
            if (e.Button == MouseButtons.Right) { Close(); return; }
            if (e.Button != MouseButtons.Left) return;
            // HTTRANSPARENT 穿透只投递鼠标消息、不激活窗体→物理点击后前景仍停在原应用，Enter/Esc/F2 落空。
            // 异步激活 Overlay（BeginInvoke 免与注入线程 SendMessage 互等死锁）；宿主窗激活在其后排队故仍由宿主持焦。
            BeginInvoke((MethodInvoker)delegate { Activate(); });
            if (tb != null) CommitText();
            if (adj != null) { RemoveAdjust(); return; }  // 点面板外=收起精调（不启动选区）
            mouse = new Point(e.X, e.Y);
            var scr = new Point(e.X + vs.X, e.Y + vs.Y);
            if (editing)
            {
                // 点弹层/工具栏以外区域先收起弹层
                if ((colorOpen || widthOpen || radiusOpen || featherOpen) && !PopContains(mouse) && !ToolbarRect().Contains(mouse))
                { ClosePops(); MarkPaint(); }
                var btn = annotate ? ToolbarHit(mouse) : null;
                if (btn != null) { ToolbarAction(btn); return; }
                int h = HandleHit(mouse);
                if (h >= 0)
                {
                    dragMode = 3; resizeHandle = h; dragStart = scr; dragOrigSel = sel.Value;
                    return;
                }
                if (tool == 7) // 取色器：吸取光标像素为当前色
                {
                    int px = Math.Max(0, Math.Min(bg.Width - 1, scr.X - vs.X));
                    int py = Math.Max(0, Math.Min(bg.Height - 1, scr.Y - vs.Y));
                    customColor = bg.GetPixel(px, py); useCustom = true;
                    MarkPaint(); return;
                }
                if (sel.HasValue && sel.Value.Contains(scr))
                {
                    if (tool == 0) { dragMode = 2; dragStart = scr; dragOrigSel = sel.Value; }
                    else if (tool == 5) StartText(scr);
                    else { dragMode = 4; BeginDraw(scr); }
                    return;
                }
            }
            // 选区外（或初始）：开始新选区
            dragMode = 1;
            start = scr;
            if (!editing) { sel = null; }
            MarkPaint();
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
#if DEBUGAFF
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try { MoveCore(e); } finally { mMs += sw.ElapsedMilliseconds; mN++; if (mN % 500 == 0) WritePerf(); }
#else
            MoveCore(e);
#endif
        }

        void MoveCore(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            mouse = new Point(e.X, e.Y);
            var scr = new Point(e.X + vs.X, e.Y + vs.Y);
            if (dragMode == 1 && start.HasValue)
            {
                if (editing)
                {
                    if (Math.Abs(scr.X - start.Value.X) <= 3 && Math.Abs(scr.Y - start.Value.Y) <= 3) return;
                    editing = false; annos.Clear(); drawing = null;
                }
                sel = Rectangle.FromLTRB(
                    Math.Min(start.Value.X, scr.X), Math.Min(start.Value.Y, scr.Y),
                    Math.Max(start.Value.X, scr.X), Math.Max(start.Value.Y, scr.Y));
            }
            else if (dragMode == 2)
            {
                var r = dragOrigSel;
                r.X = Math.Max(vs.X, Math.Min(vs.Right - r.Width, r.X + scr.X - dragStart.X));
                r.Y = Math.Max(vs.Y, Math.Min(vs.Bottom - r.Height, r.Y + scr.Y - dragStart.Y));
                sel = r;
            }
            else if (dragMode == 3)
            {
                sel = ResizeSel(dragOrigSel, resizeHandle, scr.X - dragStart.X, scr.Y - dragStart.Y);
            }
            else if (dragMode == 4 && drawing != null)
            {
                UpdateDraw(scr);
            }
            else
            {
                UpdateCursor();
            }
            needPaint = true; // 节流：33ms tick 统一重绘
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left) return;
            if (dragMode == 4 && drawing != null)
            {
                if (ValidDraw(drawing)) annos.Add(drawing);
                drawing = null;
            }
            else if (dragMode == 1 && !editing)
            {
                start = null;
                if (sel.HasValue && sel.Value.Width >= 5 && sel.Value.Height >= 5)
                {
                    if (annotate) { editing = true; }
                    else if (linger) { editing = true; }
                    else { done = true; Close(); }
                }
                else
                {
                    // 未形成有效选区=单击：未选区时单击复制放大镜显示的色值
                    sel = null;
                    if (annotate) CopyColorAt(new Point(e.X, e.Y));
                }
            }
            dragMode = 0;
            UpdateCursor();
            MarkPaint();
        }

        protected override void OnMouseDoubleClick(MouseEventArgs e)
        {
            base.OnMouseDoubleClick(e);
            if (e.Button != MouseButtons.Left || !editing || tb != null) return;
            var scr = new Point(e.X + vs.X, e.Y + vs.Y);
            if (tool == 0 && sel.HasValue && sel.Value.Contains(scr)) Confirm();
        }

        void UpdateCursor()
        {
            if (!editing) { Cursor = Cursors.Cross; return; }
            if (annotate && (ToolbarRect().Contains(mouse) || PopContains(mouse))) { Cursor = Cursors.Hand; return; }
            int h = HandleHit(mouse);
            if (h >= 0)
            {
                Cursor[] cs = { Cursors.SizeNWSE, Cursors.SizeNS, Cursors.SizeNESW, Cursors.SizeWE,
                                Cursors.SizeNWSE, Cursors.SizeNS, Cursors.SizeNESW, Cursors.SizeWE };
                Cursor = cs[h]; return;
            }
            var scr = new Point(mouse.X + vs.X, mouse.Y + vs.Y);
            if (sel.HasValue && sel.Value.Contains(scr))
                Cursor = tool == 0 ? Cursors.SizeAll : Cursors.Cross;
            else Cursor = Cursors.Cross;
        }

        // ---------- 选区手柄/缩放 ----------
        Rectangle[] HandleRects()
        {
            var r = sel.Value;
            int rx = r.X - vs.X, ry = r.Y - vs.Y, w = r.Width, h = r.Height;
            Point[] pts = {
                new Point(rx, ry), new Point(rx + w / 2, ry), new Point(rx + w, ry),
                new Point(rx + w, ry + h / 2), new Point(rx + w, ry + h),
                new Point(rx + w / 2, ry + h), new Point(rx, ry + h), new Point(rx, ry + h / 2),
            };
            var rects = new Rectangle[8];
            for (int i = 0; i < 8; i++) rects[i] = new Rectangle(pts[i].X - HANDLE, pts[i].Y - HANDLE, HANDLE * 2, HANDLE * 2);
            return rects;
        }

        int HandleHit(Point m)
        {
            if (!sel.HasValue) return -1;
            var rects = HandleRects();
            int inf = (int)Math.Round(3 * k);
            for (int i = 0; i < 8; i++)
            {
                var big = rects[i]; big.Inflate(inf, inf);
                if (big.Contains(m)) return i;
            }
            return -1;
        }

        Rectangle ResizeSel(Rectangle orig, int h, int dx, int dy)
        {
            int l = orig.Left, t = orig.Top, r = orig.Right, b = orig.Bottom;
            if (h == 0 || h == 6 || h == 7) l = Math.Min(orig.Left + dx, orig.Right - 5);
            if (h == 2 || h == 3 || h == 4) r = Math.Max(orig.Right + dx, orig.Left + 5);
            if (h == 0 || h == 1 || h == 2) t = Math.Min(orig.Top + dy, orig.Bottom - 5);
            if (h == 4 || h == 5 || h == 6) b = Math.Max(orig.Bottom + dy, orig.Top + 5);
            l = Math.Max(vs.X, l); t = Math.Max(vs.Y, t);
            r = Math.Min(vs.Right, r); b = Math.Min(vs.Bottom, b);
            return Rectangle.FromLTRB(l, t, r, b);
        }

        // ---------- 绘制 ----------
        void BeginDraw(Point scr)
        {
            var loc = new Point(scr.X - sel.Value.X, scr.Y - sel.Value.Y);
            var c = CurColor(); var w = Widths[widthIdx];
            if (tool == 1) drawing = new RectAnno { r = new Rectangle(loc.X, loc.Y, 0, 0), c = c, w = w, rad = CurRadius() };
            else if (tool == 2) drawing = new EllipseAnno { r = new Rectangle(loc.X, loc.Y, 0, 0), c = c, w = w };
            else if (tool == 3) drawing = new ArrowAnno { a = loc, b = loc, c = c, w = w };
            else if (tool == 4)
            {
                var pa = new PenAnno { c = c, w = w };
                pa.pts.Add(loc);
                drawing = pa;
            }
            else if (tool == 6) drawing = new MosaicAnno { r = new Rectangle(loc.X, loc.Y, 0, 0), feather = CurFeather() };
            else if (tool == 8) drawing = new BlurAnno { r = new Rectangle(loc.X, loc.Y, 0, 0), feather = CurFeather() };
        }

        void UpdateDraw(Point scr)
        {
            var loc = new Point(scr.X - sel.Value.X, scr.Y - sel.Value.Y);
            var ra = drawing as RectAnno;
            if (ra != null) { ra.r = DragRect(ra.r.Location, loc); return; }
            var ea = drawing as EllipseAnno;
            if (ea != null) { ea.r = DragRect(ea.r.Location, loc); return; }
            var aa = drawing as ArrowAnno;
            if (aa != null) { aa.b = loc; return; }
            var pa = drawing as PenAnno;
            if (pa != null)
            {
                var last = pa.pts[pa.pts.Count - 1];
                if (Math.Abs(loc.X - last.X) >= 2 || Math.Abs(loc.Y - last.Y) >= 2) pa.pts.Add(loc);
                return;
            }
            var ma = drawing as MosaicAnno;
            if (ma != null) { ma.r = DragRect(ma.r.Location, loc); return; }
            var ba = drawing as BlurAnno;
            if (ba != null) { ba.r = DragRect(ba.r.Location, loc); return; }
        }

        static Rectangle DragRect(Point anchor, Point cur)
        {
            return Rectangle.FromLTRB(
                Math.Min(anchor.X, cur.X), Math.Min(anchor.Y, cur.Y),
                Math.Max(anchor.X, cur.X), Math.Max(anchor.Y, cur.Y));
        }

        static bool ValidDraw(Anno a)
        {
            var ra = a as RectAnno; if (ra != null) return ra.r.Width >= 3 && ra.r.Height >= 3;
            var ea = a as EllipseAnno; if (ea != null) return ea.r.Width >= 3 && ea.r.Height >= 3;
            var aa = a as ArrowAnno; if (aa != null) return Math.Abs(aa.b.X - aa.a.X) + Math.Abs(aa.b.Y - aa.a.Y) >= 4;
            var pa = a as PenAnno; if (pa != null) return pa.pts.Count >= 2;
            var ma = a as MosaicAnno; if (ma != null) return ma.r.Width >= 6 && ma.r.Height >= 6;
            var ba = a as BlurAnno; if (ba != null) return ba.r.Width >= 3 && ba.r.Height >= 3;
            return true;
        }

        void Undo()
        {
            if (annos.Count > 0) annos.RemoveAt(annos.Count - 1);
            MarkPaint();
        }

        // ---------- 文字工具 ----------
        void StartText(Point scr)
        {
            tbPos = scr;
            tbColor = CurColor();
            tbPx = TextPx[widthIdx];
            tb = new TextBox();
            tb.BorderStyle = BorderStyle.FixedSingle;
            tb.Font = new Font("Segoe UI", tbPx, FontStyle.Regular, GraphicsUnit.Pixel);
            tb.ForeColor = tbColor;
            tb.BackColor = Color.White;
            tb.Location = new Point(scr.X - vs.X, scr.Y - vs.Y);
            tb.Width = 240;
            tb.KeyDown += delegate(object s, KeyEventArgs ev)
            {
                if (ev.KeyCode == Keys.Enter) { CommitText(); ev.Handled = true; }
                else if (ev.KeyCode == Keys.Escape) { CancelText(); ev.Handled = true; }
            };
            tbLostFocus = delegate { CommitText(); };
            // 宿主小窗（不穿透）：文字框需真实命中/焦点；Overlay 本体每帧零提交不能承载子控件重绘
            tbHost.Rect = new Rectangle(tb.Location.X, tb.Location.Y, tb.Width, tb.PreferredHeight);
            tb.Location = Point.Empty;
            tbHost.Controls.Add(tb);
            tbHost.Visible = true;
            // 延迟激活：鼠标按下处理内同步 SetForegroundWindow 会与注入线程（阻塞在 SendMessage）跨线程死锁；
            // BeginInvoke 让 DOWN 立即返回，真实点击 likewise 避免输入处理中的前景争用。
            // LostFocus 待激活/焦点落定后再挂：初始焦点抖动会触发空提交把文字框立刻收掉
            var box = tb;
            BeginInvoke((MethodInvoker)delegate { if (tb == box) { tbHost.Activate(); box.Focus(); box.LostFocus += tbLostFocus; } });
        }

        void RemoveTb()
        {
            if (tb == null) return;
            var box = tb;
            tb = null;                       // 先置空：Controls.Remove/Dispose 触发的 LostFocus 重入 CommitText 时直接返回
            box.LostFocus -= tbLostFocus;    // 摘掉处理器，杜绝重入
            tbHost.Controls.Remove(box);
            tbHost.Visible = false;
            box.Dispose();
            BeginInvoke((MethodInvoker)delegate { Activate(); });
        }

        void CommitText()
        {
            if (tb == null) return;
            string t = tb.Text;
            var pos = tbPos;
            var c = tbColor; var px = tbPx;
            RemoveTb();
            if (t.Trim().Length > 0 && sel.HasValue)
                annos.Add(new TextAnno { pos = new Point(pos.X - sel.Value.X, pos.Y - sel.Value.Y), text = t, c = c, px = px });
            MarkPaint();
        }

        void CancelText() { RemoveTb(); MarkPaint(); }

        // ---------- 选区四则运算精调（F2） ----------
        void OpenAdjust()
        {
            if (tb != null) return;
            if (!sel.HasValue)
            {
                if (!linger) return;
                // linger 未选区按 F2：以光标为中心默认 800×600，直接输入自定义大小
                int dw = 800, dh = 600;
                int nx = Math.Max(vs.X, Math.Min(vs.Right - dw, mouse.X + vs.X - dw / 2));
                int ny = Math.Max(vs.Y, Math.Min(vs.Bottom - dh, mouse.Y + vs.Y - dh / 2));
                sel = new Rectangle(nx, ny, dw, dh);
                editing = true;
            }
            RemoveAdjust();
            var r = sel.Value;
            int pad = R(8 * k), labW = R(16 * k), boxW = R(76 * k), boxH = R(24 * k), gap = R(6 * k);
            int rowW = labW + gap + boxW;
            int w = pad * 2 + rowW * 4 + gap * 3;
            int hintH = R(18 * k);
            int h = pad * 2 + boxH + R(4 * k) + hintH;
            adj = new Panel();
            adj.BackColor = Color.FromArgb(235, 24, 28, 44);
            adj.Size = new Size(w, h);
            int x = r.X - vs.X, y = r.Y - vs.Y - h - R(8 * k);
            if (y < 0) y = r.Bottom - vs.Y + R(8 * k);
            x = Math.Max(0, Math.Min(Width - w, x));
            y = Math.Max(0, Math.Min(Height - h, y));
            adj.Location = new Point(x, y);
            var font = new Font("Segoe UI", R(12 * k), FontStyle.Regular, GraphicsUnit.Pixel);
            string[] labs = { "X", "Y", "W", "H" };
            var boxes = new TextBox[4];
            for (int i = 0; i < 4; i++)
            {
                var lb = new Label();
                lb.Text = labs[i];
                lb.ForeColor = Color.White;
                lb.Font = font;
                lb.AutoSize = false;
                lb.TextAlign = ContentAlignment.MiddleRight;
                lb.Size = new Size(labW, boxH);
                lb.Location = new Point(pad + i * (rowW + gap), pad);
                adj.Controls.Add(lb);
                var bx = new TextBox();
                bx.BorderStyle = BorderStyle.FixedSingle;
                bx.Multiline = true;
                bx.Font = font;
                bx.BackColor = Color.White;
                bx.Size = new Size(boxW, boxH);
                bx.Location = new Point(pad + i * (rowW + gap) + labW + gap, pad);
                bx.KeyDown += delegate(object s, KeyEventArgs ev)
                {
                    if (ev.KeyCode == Keys.Enter) { ApplyAdjust(); ev.Handled = true; ev.SuppressKeyPress = true; }
                    else if (ev.KeyCode == Keys.Escape) { RemoveAdjust(); ev.Handled = true; ev.SuppressKeyPress = true; }
                };
                adj.Controls.Add(bx);
                boxes[i] = bx;
            }
            adjX = boxes[0]; adjY = boxes[1]; adjW = boxes[2]; adjH = boxes[3];
            adjX.Text = r.X.ToString(); adjY.Text = r.Y.ToString();
            adjW.Text = r.Width.ToString(); adjH.Text = r.Height.ToString();
            var hint = new Label();
            hint.Text = M("Enter\u5e94\u7528 \u00b7 Esc\u5173\u95ed \u00b7 \u9996\u4f4d+-*/\u76f8\u5bf9\u5f53\u524d\u503c", "Enter applies \u00b7 Esc closes \u00b7 a leading +-*/ is relative to the current value");
            hint.ForeColor = Color.FromArgb(200, 220, 228, 240);
            hint.Font = new Font("Segoe UI", R(10 * k), FontStyle.Regular, GraphicsUnit.Pixel);
            hint.AutoSize = false;
            hint.Size = new Size(w - pad * 2, hintH);
            hint.Location = new Point(pad, pad + boxH + R(4 * k));
            adj.Controls.Add(hint);
            adjHost.Rect = new Rectangle(adj.Location.X, adj.Location.Y, adj.Width, adj.Height);
            adj.Location = Point.Empty;
            adjHost.Controls.Add(adj);
            adjHost.Visible = true;
            var ax = adjX;
            BeginInvoke((MethodInvoker)delegate { if (adjX == ax) { adjHost.Activate(); ax.Focus(); ax.SelectAll(); } });
        }

        void ApplyAdjust()
        {
            if (adj == null || !sel.HasValue) return;
            var r = sel.Value;
            int nx, ny, nw, nh;
            if (!EvalAdj(adjX.Text, r.X, out nx) || !EvalAdj(adjY.Text, r.Y, out ny)
                || !EvalAdj(adjW.Text, r.Width, out nw) || !EvalAdj(adjH.Text, r.Height, out nh))
            { Flash(M("\u8868\u8fbe\u5f0f\u9519\u8bef", "Invalid expression")); return; }
            nw = Math.Max(1, nw); nh = Math.Max(1, nh);
            nx = Math.Max(vs.X, Math.Min(vs.Right - nw, nx));
            ny = Math.Max(vs.Y, Math.Min(vs.Bottom - nh, ny));
            sel = new Rectangle(nx, ny, nw, nh);
            RemoveAdjust();
        }

        void RemoveAdjust()
        {
            if (adj == null) return;
            var p = adj;
            adj = null; adjX = adjY = adjW = adjH = null;  // 先置空防重入
            adjHost.Controls.Remove(p);
            adjHost.Visible = false;
            p.Dispose();
            BeginInvoke((MethodInvoker)delegate { Activate(); });
            MarkPaint();
        }

        // 表达式求值：空=保持；首位 + - * / = 相对当前值；否则绝对赋值；支持括号/小数/一元负号
        static bool EvalAdj(string s, int cur, out int val)
        {
            val = cur;
            s = (s ?? "").Trim();
            if (s.Length == 0) return true;
            if (s[0] == '+' || s[0] == '-' || s[0] == '*' || s[0] == '/')
                s = cur.ToString(System.Globalization.CultureInfo.InvariantCulture) + s;
            int p = 0;
            double v;
            if (!ParseExpr(s, ref p, out v)) return false;
            SkipWs(s, ref p);
            if (p != s.Length || double.IsNaN(v) || double.IsInfinity(v)) return false;
            val = (int)Math.Floor(v + 0.5);
            return true;
        }

        static void SkipWs(string s, ref int p) { while (p < s.Length && s[p] == ' ') p++; }

        static bool ParseNum(string s, ref int p, out double v)
        {
            SkipWs(s, ref p);
            int start = p;
            while (p < s.Length && ((s[p] >= '0' && s[p] <= '9') || s[p] == '.')) p++;
            if (p == start) { v = 0; return false; }
            return double.TryParse(s.Substring(start, p - start), System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out v);
        }

        static bool ParseFactor(string s, ref int p, out double v)
        {
            SkipWs(s, ref p);
            if (p < s.Length && s[p] == '(')
            {
                p++;
                if (!ParseExpr(s, ref p, out v)) return false;
                SkipWs(s, ref p);
                if (p >= s.Length || s[p] != ')') return false;
                p++;
                return true;
            }
            if (p < s.Length && (s[p] == '-' || s[p] == '+'))
            {
                bool neg = s[p] == '-';
                p++;
                if (!ParseFactor(s, ref p, out v)) return false;
                if (neg) v = -v;
                return true;
            }
            return ParseNum(s, ref p, out v);
        }

        static bool ParseTerm(string s, ref int p, out double v)
        {
            double a;
            if (!ParseFactor(s, ref p, out a)) { v = 0; return false; }
            while (true)
            {
                SkipWs(s, ref p);
                if (p < s.Length && (s[p] == '*' || s[p] == '/'))
                {
                    char op = s[p]; p++;
                    double b;
                    if (!ParseFactor(s, ref p, out b)) { v = 0; return false; }
                    if (op == '/') { if (b == 0) { v = 0; return false; } a /= b; }
                    else a *= b;
                }
                else break;
            }
            v = a; return true;
        }

        static bool ParseExpr(string s, ref int p, out double v)
        {
            double a;
            if (!ParseTerm(s, ref p, out a)) { v = 0; return false; }
            while (true)
            {
                SkipWs(s, ref p);
                if (p < s.Length && (s[p] == '+' || s[p] == '-'))
                {
                    char op = s[p]; p++;
                    double b;
                    if (!ParseTerm(s, ref p, out b)) { v = 0; return false; }
                    a = op == '+' ? a + b : a - b;
                }
                else break;
            }
            v = a; return true;
        }

        // ---------- 工具栏 ----------
        Rectangle ToolbarRect()
        {
            var r = sel.Value;
            int x = r.Right + GAP;
            if (x + TBW > vs.Right) x = r.Left - TBW - GAP;
            if (x < vs.X) x = Math.Max(vs.X, Math.Min(r.Right + GAP, vs.Right - TBW));
            int y = r.Top;
            if (y + TBH > vs.Bottom) y = vs.Bottom - TBH;
            if (y < vs.Y) y = vs.Y;
            return new Rectangle(x - vs.X, y - vs.Y, TBW, TBH);
        }

        List<ToolbarBtn> ToolbarLayout()
        {
            var tr = ToolbarRect();
            var list = new List<ToolbarBtn>();
            int off = (CELL - BTN) / 2;
            int colW = CELL + 2 * PAD;
            int ax = tr.X + PAD;                 // 左操作列
            int tx = tr.X + colW + COLGAP + PAD; // 右工具列
            int y = tr.Y + PAD;
            list.Add(new ToolbarBtn { kind = 5, index = 0, rect = new Rectangle(ax + off, y + off, BTN, BTN) }); y += CELL;
            list.Add(new ToolbarBtn { kind = 4, index = 0, rect = new Rectangle(ax + off, y + off, BTN, BTN) }); y += CELL;
            list.Add(new ToolbarBtn { kind = 3, index = 0, rect = new Rectangle(ax + off, y + off, BTN, BTN) });
            y = tr.Y + PAD;
            for (int i = 0; i < 9; i++) { list.Add(new ToolbarBtn { kind = 0, index = i, rect = new Rectangle(tx + off, y + off, BTN, BTN) }); y += CELL; }
            y += SEP;
            list.Add(new ToolbarBtn { kind = 6, index = 0, rect = new Rectangle(tx + off, y + off, BTN, BTN) }); y += CELL;
            list.Add(new ToolbarBtn { kind = 7, index = 0, rect = new Rectangle(tx + off, y + off, BTN, BTN) }); y += CELL;
            list.Add(new ToolbarBtn { kind = 8, index = 0, rect = new Rectangle(tx + off, y + off, BTN, BTN) }); y += CELL;
            list.Add(new ToolbarBtn { kind = 9, index = 0, rect = new Rectangle(tx + off, y + off, BTN, BTN) });
            return list;
        }

        // 颜色/线宽弹层（eSearch 式：色块/线宽按钮点开小弹层，保持竖栏紧凑）
        Rectangle ColorPopRect()
        {
            var tr = ToolbarRect();
            int w = 2 * PAD + 4 * CELL, h = 2 * PAD + 2 * CELL;
            int x = tr.X - w - GAP;
            if (x < 0) x = tr.Right + GAP;
            if (x + w > Width) x = Math.Max(0, Width - w);
            int y = tr.Y + PAD + 9 * CELL + SEP;
            if (y + h > Height) y = Math.Max(0, Height - h);
            return new Rectangle(x, y, w, h);
        }

        Rectangle WidthPopRect()
        {
            var tr = ToolbarRect();
            int w = 2 * PAD + CELL, h = 2 * PAD + 3 * CELL;
            int x = tr.X - w - GAP;
            if (x < 0) x = tr.Right + GAP;
            if (x + w > Width) x = Math.Max(0, Width - w);
            int y = tr.Y + PAD + 10 * CELL + SEP;
            if (y + h > Height) y = Math.Max(0, Height - h);
            return new Rectangle(x, y, w, h);
        }

        Rectangle RadiusPopRect()
        {
            var tr = ToolbarRect();
            int w = 2 * PAD + CELL, h = 2 * PAD + 4 * CELL;
            int x = tr.X - w - GAP;
            if (x < 0) x = tr.Right + GAP;
            if (x + w > Width) x = Math.Max(0, Width - w);
            int y = tr.Y + PAD + 11 * CELL + SEP;
            if (y + h > Height) y = Math.Max(0, Height - h);
            return new Rectangle(x, y, w, h);
        }

        Rectangle FeatherPopRect()
        {
            var tr = ToolbarRect();
            int w = 2 * PAD + CELL, h = 2 * PAD + 4 * CELL;
            int x = tr.X - w - GAP;
            if (x < 0) x = tr.Right + GAP;
            if (x + w > Width) x = Math.Max(0, Width - w);
            int y = tr.Y + PAD + 12 * CELL + SEP;
            if (y + h > Height) y = Math.Max(0, Height - h);
            return new Rectangle(x, y, w, h);
        }

        List<ToolbarBtn> PopLayout()
        {
            var list = new List<ToolbarBtn>();
            int off = (CELL - BTN) / 2;
            if (colorOpen)
            {
                var p = ColorPopRect();
                for (int i = 0; i < 8; i++)
                    list.Add(new ToolbarBtn { kind = 1, index = i, rect = new Rectangle(p.X + PAD + (i % 4) * CELL + off, p.Y + PAD + (i / 4) * CELL + off, BTN, BTN) });
            }
            if (widthOpen)
            {
                var p = WidthPopRect();
                for (int i = 0; i < 3; i++)
                    list.Add(new ToolbarBtn { kind = 2, index = i, rect = new Rectangle(p.X + PAD + off, p.Y + PAD + i * CELL + off, BTN, BTN) });
            }
            if (radiusOpen)
            {
                var p = RadiusPopRect();
                for (int i = 0; i < 4; i++)
                    list.Add(new ToolbarBtn { kind = 10, index = i, rect = new Rectangle(p.X + PAD + off, p.Y + PAD + i * CELL + off, BTN, BTN) });
            }
            if (featherOpen)
            {
                var p = FeatherPopRect();
                for (int i = 0; i < 4; i++)
                    list.Add(new ToolbarBtn { kind = 11, index = i, rect = new Rectangle(p.X + PAD + off, p.Y + PAD + i * CELL + off, BTN, BTN) });
            }
            return list;
        }

        bool PopContains(Point m)
        {
            return (colorOpen && ColorPopRect().Contains(m)) || (widthOpen && WidthPopRect().Contains(m))
                || (radiusOpen && RadiusPopRect().Contains(m)) || (featherOpen && FeatherPopRect().Contains(m));
        }

        ToolbarBtn ToolbarHit(Point m)
        {
            if (!editing || !sel.HasValue) return null;
            foreach (var b in PopLayout()) if (b.rect.Contains(m)) return b;
            if (!ToolbarRect().Contains(m)) return null;
            foreach (var b in ToolbarLayout()) if (b.rect.Contains(m)) return b;
            return null;
        }

        void ClosePops() { colorOpen = false; widthOpen = false; radiusOpen = false; featherOpen = false; }

        void ToolbarAction(ToolbarBtn b)
        {
            if (b.kind == 0) { tool = b.index; ClosePops(); }
            else if (b.kind == 1) { colorIdx = b.index; useCustom = false; colorOpen = false; }
            else if (b.kind == 2) { widthIdx = b.index; widthOpen = false; }
            else if (b.kind == 3) Undo();
            else if (b.kind == 4) Confirm();
            else if (b.kind == 5) Close();
            else if (b.kind == 6) { bool o = colorOpen; ClosePops(); colorOpen = !o; }
            else if (b.kind == 7) { bool o = widthOpen; ClosePops(); widthOpen = !o; }
            else if (b.kind == 8) { bool o = radiusOpen; ClosePops(); radiusOpen = !o; }
            else if (b.kind == 9) { bool o = featherOpen; ClosePops(); featherOpen = !o; }
            else if (b.kind == 10) { radiusIdx = b.index; radiusOpen = false; }
            else if (b.kind == 11) { featherIdx = b.index; featherOpen = false; }
            MarkPaint();
        }

        void Confirm()
        {
            if (tb != null) CommitText();
            if (!sel.HasValue) return;
            done = true;
            resultImage = Composite();
            Close();
        }

        Bitmap Composite()
        {
            var r = sel.Value;
            var bmp = new Bitmap(r.Width, r.Height);
            using (var g = Graphics.FromImage(bmp))
            {
                g.DrawImage(bg, new Rectangle(0, 0, r.Width, r.Height),
                    new Rectangle(r.X - vs.X, r.Y - vs.Y, r.Width, r.Height), GraphicsUnit.Pixel);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                foreach (var a in annos) a.Draw(g, r.Location, bg, vs.Location);
            }
            return bmp;
        }

        // ---------- 渲染（拆窗架构） ----------
        // 全屏 Overlay 只绘静态暗化底图（首帧一次）；动态元素见各 Mini 小窗（字段区注释）
        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.DrawImageUnscaled(dimmed, 0, 0);
        }

        void MarkPaint() { fullPaint = true; needPaint = true; }

        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);

        // 小 owned 窗：OnPaint 以 -origin 平移回 Overlay 客户坐标，复用全部绘制函数；
        // Shape 生成圆角/并集 region（SetWindowRgn 裁剪可见与命中，免不透明窗黑角/黑缝）
        sealed class Mini : Form
        {
            readonly Overlay o;
            readonly Rectangle vs;
            public Action<Graphics> PaintFn;
            public Func<Rectangle, Region> Shape; // 入参=窗体本地矩形
            public bool click = true;
            Rectangle cr;
            public Mini(Overlay o)
            {
                this.o = o;
                vs = o.vs;
                FormBorderStyle = FormBorderStyle.None;
                StartPosition = FormStartPosition.Manual;
                ShowInTaskbar = false;
                TopMost = true;
                SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
            }
            protected override CreateParams CreateParams
            {
                get { var cp = base.CreateParams; if (click) cp.ExStyle |= 0x00000020 | 0x08000000; if (Layered) cp.ExStyle |= 0x00080000; return cp; } // WS_EX_TRANSPARENT|WS_EX_NOACTIVATE (+WS_EX_LAYERED)
            }
            // 与 Overlay 一致：正式编译排除录制（否则十字线/放大镜烧进录屏）；探针编译可见以核对几何
            protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); RecBar.Exclude(Handle); }
            // 创建/显示一律不抢激活：Show() 曾把前景从 Overlay 偷走→注入/真实点击路由丢 DOWN（探针实测 dN=0）
            protected override bool ShowWithoutActivation { get { return true; } }
            [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
            [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
            // ShowWithoutActivation 对 owned+TopMost 小窗的 Visible=true 仍会抢前景（实测编辑相工具栏 tbF 成前景→Enter 落空）。
            // 视觉小窗(click=true)永不需持焦：显示后若前景被抢到本窗，还原给显示前的前景窗（Overlay 或持焦宿主，同 UI 线程安全）。
            protected override void SetVisibleCore(bool value)
            {
                if (click && value && !Visible)
                {
                    IntPtr prev = GetForegroundWindow();
                    base.SetVisibleCore(value);
                    if (GetForegroundWindow() == Handle && prev != IntPtr.Zero && prev != Handle) SetForegroundWindow(prev);
                    return;
                }
                base.SetVisibleCore(value);
            }
            // 物理命中穿透：WS_EX_TRANSPARENT 对非 layered 窗只影响兄弟绘制顺序、不穿透 hit-test
            // （实测 WindowFromPoint/物理 DOWN 落在过光标的 2px 十字线窗被吞→选区画不出）。
            // WM_NCHITTEST 回 HTTRANSPARENT 才把鼠标输入让给 z 序下方的 Overlay；宿主窗(click=false)不穿透以承载子控件。
            protected override void WndProc(ref Message m)
            {
                if (click && m.Msg == 0x0084) { m.Result = new IntPtr(-1); return; } // WM_NCHITTEST → HTTRANSPARENT
                base.WndProc(ref m);
            }
            // 内容随位置变的小窗（infoF）置 true：移动时禁系统滚动旧位图（SWP_NOREDRAW），
            // 配合 paintTick 的 Invalidate+Update 同步重绘——否则旧背景被滚到新位置再 snap 回正确内容=移动选框画面抖动。
            // 十字线等位置无关小窗保持默认 false（靠系统滚动免重绘）。
            public bool NoRedrawMove;
            // selF 用 layered+UpdateLayeredWindow：位置+内容一次调用原子提交。
            // 非 layered 即使用 SWP_NOREDRAW+同步 Update，SetWindowPos 与 Update 完成之间仍有 ~1ms 间隙，
            // DWM vsync 落在间隙即合成「新位置+旧表面」=快速移动选框抖动（settled 抓帧测不到）。ULW 无此间隙。
            public bool Layered;
            Bitmap lbuf;
            [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
            [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
            [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
            [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
            [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
            [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr o);
            [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr h, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, uint dwFlags);
            [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx; public int cy; }
            [StructLayout(LayoutKind.Sequential)] struct BLENDFUNCTION { public byte BlendOp; public byte BlendFlags; public byte SourceConstantAlpha; public byte AlphaFormat; }
            // 重绘入口：layered 走 ULW 原子提交；非 layered 走 Invalidate+Update 同步重绘
            public void Render()
            {
                if (!Layered) { Invalidate(); Update(); return; }
                if (PaintFn == null || cr.Width <= 0 || cr.Height <= 0) return;
                if (lbuf == null || lbuf.Width != cr.Width || lbuf.Height != cr.Height)
                {
                    if (lbuf != null) lbuf.Dispose();
                    lbuf = new Bitmap(cr.Width, cr.Height, PixelFormat.Format32bppArgb);
                }
                using (var g = Graphics.FromImage(lbuf))
                {
                    g.Clear(Color.Transparent);
                    g.TranslateTransform(-cr.X, -cr.Y);
                    PaintFn(g);
                }
                IntPtr sdc = GetDC(IntPtr.Zero);
                IntPtr mdc = CreateCompatibleDC(sdc);
                IntPtr hb = lbuf.GetHbitmap(Color.FromArgb(0));
                IntPtr old = SelectObject(mdc, hb);
                var pos = new POINT(); pos.X = vs.X + cr.X; pos.Y = vs.Y + cr.Y;
                var sz = new SIZE(); sz.cx = cr.Width; sz.cy = cr.Height;
                var src = new POINT(); src.X = 0; src.Y = 0;
                var bf = new BLENDFUNCTION(); bf.BlendOp = 0; bf.BlendFlags = 0; bf.SourceConstantAlpha = 255; bf.AlphaFormat = 1; // AC_SRC_ALPHA
                UpdateLayeredWindow(Handle, sdc, ref pos, ref sz, mdc, ref src, 0, ref bf, 2); // ULW_ALPHA
                SelectObject(mdc, old); DeleteObject(hb); DeleteDC(mdc); ReleaseDC(IntPtr.Zero, sdc);
            }
            protected override void Dispose(bool disposing)
            {
                if (disposing && lbuf != null) { lbuf.Dispose(); lbuf = null; }
                base.Dispose(disposing);
            }
            public Rectangle Rect
            {
                get { return cr; }
                set
                {
                    cr = value;
                    if (Layered) return; // 位置由 Render() 的 ULW 原子提交，不走 SetWindowPos
                    // NOZORDER：Bounds setter 会 HWND_TOP 插顶（连带 owner 压住 recbar 工具栏，探针实测）；z 序由创建时一次性排定
                    uint f = 0x0004 | 0x0010; // SWP_NOZORDER|SWP_NOACTIVATE
                    if (NoRedrawMove) f |= 0x0008; // SWP_NOREDRAW：不滚动旧内容，由调用方立即重绘
                    SetWindowPos(Handle, IntPtr.Zero, vs.X + value.X, vs.Y + value.Y, value.Width, value.Height, f);
                    if (Shape != null) { var old = Region; Region = Shape(new Rectangle(0, 0, value.Width, value.Height)); if (old != null) old.Dispose(); }
                }
            }
            protected override void OnPaint(PaintEventArgs e)
            {
                if (PaintFn == null) return;
                e.Graphics.TranslateTransform(-cr.X, -cr.Y);
#if DEBUGAFF
                var sw = System.Diagnostics.Stopwatch.StartNew();
                try { PaintFn(e.Graphics); } finally { o.lastPaintMs = sw.ElapsedMilliseconds; o.pMs += o.lastPaintMs; o.pN++; }
#else
                PaintFn(e.Graphics);
#endif
            }
        }

        Mini NewMini(Action<Graphics> paint, Func<Rectangle, Region> shape, bool click = true, bool layered = false)
        {
            var mf = new Mini(this);
            mf.PaintFn = paint; mf.Shape = shape;
            mf.click = click; // 必须在建句柄前：CreateParams 一次性定 ex 风格（宿主窗曾误带 TRANSPARENT|NOACTIVATE→真实鼠标点不中/无法持焦）
            mf.Layered = layered; // 同在建句柄前：WS_EX_LAYERED 一次性定型
            AddOwnedForm(mf); // owned：恒在 Overlay 之上；关闭随 Overlay
            var h = mf.Handle; // 只建句柄不 Show：避免激活弹跳偷前景
            mf.Visible = false;
            return mf;
        }

        static Region RoundRegion(Rectangle r, int rad)
        {
            using (var p = new GraphicsPath())
            {
                int d = rad * 2;
                p.AddArc(r.X, r.Y, d, d, 180, 90);
                p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
                p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
                p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
                p.CloseFigure();
                return new Region(p);
            }
        }

        static Rectangle Off(Rectangle r, Point p) { return new Rectangle(r.X - p.X, r.Y - p.Y, r.Width, r.Height); }

        // 工具栏窗 region=两圆角列+弹层并集（列间缝隙透明，露底图）
        Region TbShape(Rectangle local)
        {
            var o0 = tbF.Rect.Location;
            int colW = CELL + 2 * PAD;
            var tr = ToolbarRect();
            var reg = RoundRegion(Off(new Rectangle(tr.X, tr.Y, colW, 2 * PAD + 3 * CELL), o0), R(8 * k));
            reg.Union(RoundRegion(Off(new Rectangle(tr.X + colW + COLGAP, tr.Y, colW, TBH), o0), R(8 * k)));
            if (colorOpen) reg.Union(RoundRegion(Off(ColorPopRect(), o0), R(8 * k)));
            if (widthOpen) reg.Union(RoundRegion(Off(WidthPopRect(), o0), R(8 * k)));
            if (radiusOpen) reg.Union(RoundRegion(Off(RadiusPopRect(), o0), R(8 * k)));
            if (featherOpen) reg.Union(RoundRegion(Off(FeatherPopRect(), o0), R(8 * k)));
            return reg;
        }

        Rectangle ToolbarUnionRect()
        {
            var u = ToolbarRect();
            if (colorOpen) u = Rectangle.Union(u, ColorPopRect());
            if (widthOpen) u = Rectangle.Union(u, WidthPopRect());
            if (radiusOpen) u = Rectangle.Union(u, RadiusPopRect());
            if (featherOpen) u = Rectangle.Union(u, FeatherPopRect());
            u.Inflate(2, 2);
            return u;
        }

        string InfoText(Rectangle sr)
        {
            return sr.Left + ", " + sr.Top + "  " + sr.Right + ", " + sr.Bottom + "  " + sr.Width + " \u00d7 " + sr.Height + "  " + M("F2\u7cbe\u8c03", "F2 fine-tune") + (linger && editing ? "  " + M("Enter\u786e\u8ba4", "Enter confirms") : "");
        }

        Rectangle InfoBoxRect(Rectangle sr)
        {
            using (var g = CreateGraphics())
            {
                var sz = g.MeasureString(InfoText(sr), infoFont);
                int w = (int)sz.Width + R(16 * k), h = (int)sz.Height + R(8 * k);
                var mb = Screen.FromRectangle(sr).Bounds;
                int ix = mb.X - vs.X + (mb.Width - w) / 2;
                int iy = mb.Y - vs.Y + R(10 * k);
                ix = Math.Max(0, Math.Min(Width - w, ix));
                iy = Math.Max(0, Math.Min(Height - h, iy));
                return new Rectangle(ix, iy, w, h);
            }
        }

        void PaintInfoBox(Graphics gr)
        {
            if (!sel.HasValue) return;
            var rr = InfoBoxRect(sel.Value);
            string info = InfoText(sel.Value);
            var sz = gr.MeasureString(info, infoFont);
            FillRound(gr, rr, R(6 * k), Color.FromArgb(210, 20, 24, 40));
            gr.DrawString(info, infoFont, Brushes.White, rr.X + (rr.Width - sz.Width) / 2, rr.Y + (rr.Height - sz.Height) / 2);
        }

        // 选区小窗内容：亮底图+笔迹+边框+手柄（Overlay 客户坐标，Mini 已平移）
        void PaintSelContent(Graphics gr)
        {
            var sr = sel.Value;
            int sx = sr.X - vs.X, sy = sr.Y - vs.Y;
            BlitTiles(gr, new Rectangle(sx, sy, sr.Width, sr.Height), tilesBg);
            if (editing)
            {
                var st = gr.Save();
                gr.SetClip(new Rectangle(sx, sy, sr.Width, sr.Height));
                gr.TranslateTransform(sx, sy);
                gr.SmoothingMode = SmoothingMode.AntiAlias;
                gr.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                foreach (var a in annos) a.Draw(gr, sr.Location, bg, vs.Location);
                if (drawing != null) drawing.Draw(gr, sr.Location, bg, vs.Location);
                gr.Restore(st);
            }
            using (var pen = new Pen(Color.FromArgb(255, 80, 120, 255), iconW))
                gr.DrawRectangle(pen, sx, sy, sr.Width, sr.Height);
            if (editing)
            {
                foreach (var hr in HandleRects())
                {
                    gr.FillRectangle(Brushes.White, hr);
                    using (var pen = new Pen(Color.FromArgb(255, 80, 120, 255), 1))
                        gr.DrawRectangle(pen, hr);
                }
            }
        }

        // ---------- 动态元素几何（小窗定位与绘制共用） ----------
        bool MagShown()
        {
            bool overUi = editing && annotate && (ToolbarRect().Contains(mouse) || PopContains(mouse));
            return tb == null && adj == null && dragMode != 4 && !overUi;
        }

        Rectangle MagRectAt(Point m)
        {
            int n = MAGN, cz = MAGCZ;
            int gw = n * cz;
            int pad = R(6 * k);
            int lh = R(16 * k);
            int w = gw + pad * 2;
            int h = gw + pad * 2 + lh * 2 + R(6 * k);
            int x = m.X + R(18 * k), y = m.Y + R(18 * k);
            if (x + w > Width) x = m.X - w - R(18 * k);
            if (y + h > Height) y = m.Y - h - R(18 * k);
            if (x < 0) x = 0; if (y < 0) y = 0;
            return new Rectangle(x, y, w, h);
        }

        Rectangle FlashRectAt(Point m)
        {
            if (flashText == null) return Rectangle.Empty;
            using (var g = CreateGraphics())
            {
                var sz = g.MeasureString(flashText, infoFont);
                int w = (int)sz.Width + R(16 * k), h = (int)sz.Height + R(8 * k);
                int x = m.X + R(18 * k), y = m.Y - h - R(12 * k);
                if (x + w > Width) x = m.X - w - R(18 * k);
                if (y < 0) y = m.Y + R(18 * k);
                x = Math.Max(0, Math.Min(Width - w, x));
                y = Math.Max(0, Math.Min(Height - h, y));
                return new Rectangle(x, y, w, h);
            }
        }

        Rectangle HintRectAt(Point m)
        {
            string hint = annotate
                ? M("\u62d6\u62fd\u9009\u533a \u00b7 \u5355\u51fb\u590d\u5236\u8272\u503c \u00b7 Esc/\u53f3\u952e\u53d6\u6d88", "Drag to select \u00b7 click to copy the color value \u00b7 Esc/right-click cancels")
                : M("\u62d6\u62fd\u9009\u533a \u00b7 Esc/\u53f3\u952e\u53d6\u6d88", "Drag to select \u00b7 Esc/right-click cancels");
            using (var g = CreateGraphics())
            {
                var sz = g.MeasureString(hint, hintFont);
                int w = (int)sz.Width + R(16 * k), h = (int)sz.Height + R(8 * k);
                var mb = Screen.FromPoint(new Point(m.X + vs.X, m.Y + vs.Y)).WorkingArea;
                int x = mb.X - vs.X + (mb.Width - w) / 2;
                int y = mb.Bottom - vs.Y - h - R(16 * k);
                x = Math.Max(0, Math.Min(Width - w, x));
                y = Math.Max(0, Math.Min(Height - h, y));
                return new Rectangle(x, y, w, h);
            }
        }


        void PaintToolbar(Graphics gr)
        {
            var tr = ToolbarRect();
            int colW = CELL + 2 * PAD;
            gr.SmoothingMode = SmoothingMode.AntiAlias;
            var act = new Rectangle(tr.X, tr.Y, colW, 2 * PAD + 3 * CELL);
            var tools = new Rectangle(tr.X + colW + COLGAP, tr.Y, colW, TBH);
            FillRound(gr, act, R(8 * k), Color.FromArgb(235, 24, 28, 44));
            FillRound(gr, tools, R(8 * k), Color.FromArgb(235, 24, 28, 44));
            foreach (var b in ToolbarLayout()) PaintBtn(gr, b);
            if (colorOpen) FillRound(gr, ColorPopRect(), R(8 * k), Color.FromArgb(235, 24, 28, 44));
            if (widthOpen) FillRound(gr, WidthPopRect(), R(8 * k), Color.FromArgb(235, 24, 28, 44));
            if (radiusOpen) FillRound(gr, RadiusPopRect(), R(8 * k), Color.FromArgb(235, 24, 28, 44));
            if (featherOpen) FillRound(gr, FeatherPopRect(), R(8 * k), Color.FromArgb(235, 24, 28, 44));
            foreach (var b in PopLayout()) PaintBtn(gr, b);
        }

        static void FillRound(Graphics gr, Rectangle r, int rad, Color c)
        {
            using (var p = new GraphicsPath())
            {
                int d = rad * 2;
                p.AddArc(r.X, r.Y, d, d, 180, 90);
                p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
                p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
                p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
                p.CloseFigure();
                using (var b = new SolidBrush(c)) gr.FillPath(b, p);
            }
        }

        // eSearch 式放大镜：像素格 + 实时坐标 + 取样 hex 色值
        // 脏区矩形 ∩ 瓦片 → 小源 DrawImage（源≤256px 才便宜）
        void BlitTiles(Graphics gr, Rectangle cr, Bitmap[] tiles)
        {
            int x0 = cr.X / TILE, x1 = (cr.Right - 1) / TILE, y0 = cr.Y / TILE, y1 = (cr.Bottom - 1) / TILE;
            for (int ty = y0; ty <= y1; ty++)
                for (int tx = x0; tx <= x1; tx++)
                {
                    var t = tiles[ty * tilesX + tx];
                    var tr = new Rectangle(tx * TILE, ty * TILE, t.Width, t.Height);
                    var ov = Rectangle.Intersect(cr, tr);
                    if (ov.Width <= 0 || ov.Height <= 0) continue;
                    gr.DrawImage(t, ov, new Rectangle(ov.X - tr.X, ov.Y - tr.Y, ov.Width, ov.Height), GraphicsUnit.Pixel);
                }
        }

        void PaintMagnifier(Graphics gr)
        {
            int n = MAGN, cz = MAGCZ;
            int gw = n * cz;
            int pad = R(6 * k);
            int lh = R(16 * k);
            var rr = MagRectAt(mouse);
            int x = rr.X, y = rr.Y, w = rr.Width, h = rr.Height;
            FillRound(gr, rr, R(8 * k), Color.FromArgb(235, 24, 28, 44));
            int sx = mouse.X - n / 2, sy = mouse.Y - n / 2;
            var src = Rectangle.Intersect(new Rectangle(sx, sy, n, n), new Rectangle(0, 0, bg.Width, bg.Height));
            if (src.Width > 0 && src.Height > 0)
            {
                var oldIm = gr.InterpolationMode; var oldPo = gr.PixelOffsetMode;
                gr.InterpolationMode = InterpolationMode.NearestNeighbor;
                gr.PixelOffsetMode = PixelOffsetMode.Half;
                int x0 = src.X / TILE, x1 = (src.Right - 1) / TILE, y0 = src.Y / TILE, y1 = (src.Bottom - 1) / TILE;
                for (int ty = y0; ty <= y1; ty++)
                    for (int tx = x0; tx <= x1; tx++)
                    {
                        var t = tilesBg[ty * tilesX + tx];
                        var tr = new Rectangle(tx * TILE, ty * TILE, t.Width, t.Height);
                        var ov = Rectangle.Intersect(src, tr);
                        if (ov.Width <= 0 || ov.Height <= 0) continue;
                        gr.DrawImage(t,
                            new Rectangle(x + pad + (ov.X - sx) * cz, y + pad + (ov.Y - sy) * cz, ov.Width * cz, ov.Height * cz),
                            new Rectangle(ov.X - tr.X, ov.Y - tr.Y, ov.Width, ov.Height), GraphicsUnit.Pixel);
                    }
                gr.InterpolationMode = oldIm; gr.PixelOffsetMode = oldPo;
            }
            using (var mp = new Pen(Color.White, Math.Max(1, R(1 * k))))
                gr.DrawRectangle(mp, x + pad + (n / 2) * cz, y + pad + (n / 2) * cz, cz, cz);
            {
                var f = magFont;
                string coord = "(" + (mouse.X + vs.X) + ", " + (mouse.Y + vs.Y) + ")";
                var cs = gr.MeasureString(coord, f);
                gr.DrawString(coord, f, Brushes.White, x + (w - cs.Width) / 2, y + pad + gw + R(2 * k));
                int px = Math.Max(0, Math.Min(bg.Width - 1, mouse.X));
                int py = Math.Max(0, Math.Min(bg.Height - 1, mouse.Y));
                Color pc = tilesBg[(py / TILE) * tilesX + px / TILE].GetPixel(px % TILE, py % TILE); // 4K GetPixel 整幅锁，瓦片便宜
                string hex = "#" + pc.R.ToString("X2") + pc.G.ToString("X2") + pc.B.ToString("X2");
                int hy = y + pad + gw + lh + R(2 * k);
                using (var hb = new SolidBrush(pc)) gr.FillRectangle(hb, x + pad, hy, gw, lh);
                var hs = gr.MeasureString(hex, f);
                bool light = (pc.R * 299 + pc.G * 587 + pc.B * 114) / 1000 > 140;
                using (var hb2 = new SolidBrush(light ? Color.Black : Color.White))
                    gr.DrawString(hex, f, hb2, x + (w - hs.Width) / 2, hy + (lh - hs.Height) / 2);
            }
        }

        // 未选区时单击：复制放大镜显示的 hex 色值到剪贴板，并短暂提示
        void CopyColorAt(Point client)
        {
            int px = Math.Max(0, Math.Min(bg.Width - 1, client.X));
            int py = Math.Max(0, Math.Min(bg.Height - 1, client.Y));
            Color pc = tilesBg[(py / TILE) * tilesX + px / TILE].GetPixel(px % TILE, py % TILE);
            string hex = "#" + pc.R.ToString("X2") + pc.G.ToString("X2") + pc.B.ToString("X2");
            bool ok = false;
            for (int i = 0; i < 3 && !ok; i++)
            {
                try { Clipboard.SetText(hex); ok = true; }
                catch { System.Threading.Thread.Sleep(30); }
            }
            Flash((ok ? M("\u5df2\u590d\u5236 ", "Copied ") : M("\u590d\u5236\u5931\u8d25 ", "Copy failed ")) + hex);
        }

        void Flash(string text)
        {
            flashText = text;
            flashUntil = DateTime.UtcNow.AddMilliseconds(1200);
            if (flashTimer == null)
            {
                flashTimer = new System.Windows.Forms.Timer();
                flashTimer.Interval = 100;
                flashTimer.Tick += delegate
                {
                    if (DateTime.UtcNow >= flashUntil) { flashTimer.Stop(); flashText = null; }
                    needPaint = true;
                };
            }
            flashTimer.Start();
            needPaint = true;
        }

        void PaintCopyFlash(Graphics gr)
        {
            if (flashText == null) return;
            {
                var f = infoFont;
                var sz = gr.MeasureString(flashText, f);
                var rr = FlashRectAt(mouse);
                int x = rr.X, y = rr.Y, w = rr.Width, h = rr.Height;
                FillRound(gr, new Rectangle(x, y, w, h), R(6 * k), Color.FromArgb(225, 20, 24, 40));
                gr.DrawString(flashText, f, Brushes.White, x + (w - sz.Width) / 2, y + (h - sz.Height) / 2);
            }
        }

        // 未选区时底部提示：拖拽选区 / 单击复制色值 / 取消
        void PaintPreHint(Graphics gr)
        {
            string hint = annotate
                ? M("\u62d6\u62fd\u9009\u533a \u00b7 \u5355\u51fb\u590d\u5236\u8272\u503c \u00b7 Esc/\u53f3\u952e\u53d6\u6d88", "Drag to select \u00b7 click to copy the color value \u00b7 Esc/right-click cancels")
                : M("\u62d6\u62fd\u9009\u533a \u00b7 Esc/\u53f3\u952e\u53d6\u6d88", "Drag to select \u00b7 Esc/right-click cancels");
            {
                var f = hintFont;
                var sz = gr.MeasureString(hint, f);
                // 工作区底（任务栏上方），避免被同为 topmost 的任务栏遮挡
                var rr = HintRectAt(mouse);
                int x = rr.X, y = rr.Y, w = rr.Width, h = rr.Height;
                FillRound(gr, rr, R(6 * k), Color.FromArgb(210, 20, 24, 40));
                gr.DrawString(hint, f, Brushes.White, x + (w - sz.Width) / 2, y + (h - sz.Height) / 2);
            }
        }

        void PaintBtn(Graphics gr, ToolbarBtn b)
        {
            var r = b.rect;
            float W = r.Width, H = r.Height;
            float cx = r.X + W / 2f, cy = r.Y + H / 2f;
            // 归一化坐标→按钮矩形，图标随按钮尺寸缩放（不再硬编码 28px 偏移）
            Func<float, float, PointF> P = delegate(float nx, float ny) { return new PointF(r.X + nx * W, r.Y + ny * H); };
            Func<float, float, float, float, RectangleF> RF = delegate(float nx, float ny, float nw, float nh) { return new RectangleF(r.X + nx * W, r.Y + ny * H, nw * W, nh * H); };
            bool active = (b.kind == 0 && tool == b.index) || (b.kind == 6 && colorOpen) || (b.kind == 7 && widthOpen)
                || (b.kind == 8 && radiusOpen) || (b.kind == 9 && featherOpen);
            if (active)
            {
                using (var ab = new SolidBrush(Color.FromArgb(90, 80, 140, 255)))
                    gr.FillRectangle(ab, r);
            }
            using (var pen = new Pen(Color.FromArgb(230, 235, 240, 250), iconW))
            {
                if (b.kind == 0)
                {
                    if (b.index == 0) // 移动：箭头光标
                    {
                        using (var br = new SolidBrush(Color.FromArgb(230, 235, 240, 250)))
                            gr.FillPolygon(br, new PointF[] {
                                P(0.286f,0.214f), P(0.286f,0.75f), P(0.429f,0.607f), P(0.536f,0.821f),
                                P(0.643f,0.75f), P(0.536f,0.571f), P(0.714f,0.536f) });
                    }
                    else if (b.index == 1) { var rr = RF(0.25f, 0.321f, 0.5f, 0.393f); gr.DrawRectangle(pen, rr.X, rr.Y, rr.Width, rr.Height); }
                    else if (b.index == 2) gr.DrawEllipse(pen, RF(0.25f, 0.286f, 0.5f, 0.429f));
                    else if (b.index == 3)
                    {
                        gr.DrawLine(pen, P(0.25f, 0.75f), P(0.714f, 0.286f));
                        using (var br = new SolidBrush(pen.Color))
                            gr.FillPolygon(br, new PointF[] { P(0.786f, 0.214f), P(0.464f, 0.286f), P(0.714f, 0.536f) });
                    }
                    else if (b.index == 4)
                    {
                        gr.DrawLines(pen, new PointF[] { P(0.214f, 0.714f), P(0.393f, 0.357f), P(0.571f, 0.643f), P(0.786f, 0.286f) });
                    }
                    else if (b.index == 5)
                    {
                        // 像素字体 + 居中，避免 Point 字体在高 DPI 下放大下坠
                        using (var f = new Font("Segoe UI", H * 0.55f, FontStyle.Bold, GraphicsUnit.Pixel))
                        {
                            var ts = gr.MeasureString("T", f);
                            gr.DrawString("T", f, Brushes.White, r.X + (W - ts.Width) / 2, r.Y + (H - ts.Height) / 2);
                        }
                    }
                    else if (b.index == 6)
                    {
                        for (int yy = 0; yy < 3; yy++)
                            for (int xx = 0; xx < 3; xx++)
                            {
                                using (var br = new SolidBrush((xx + yy) % 2 == 0 ? Color.FromArgb(230, 235, 240, 250) : Color.FromArgb(110, 120, 140, 160)))
                                    gr.FillRectangle(br, RF(0.214f + xx * 0.214f, 0.214f + yy * 0.214f, 0.179f, 0.179f));
                            }
                    }
                    else if (b.index == 7) // 取色器：滴管
                    {
                        gr.DrawLine(pen, P(0.32f, 0.68f), P(0.6f, 0.4f));
                        gr.DrawEllipse(pen, RF(0.55f, 0.18f, 0.27f, 0.27f));
                        using (var br = new SolidBrush(pen.Color))
                            gr.FillPolygon(br, new PointF[] { P(0.22f, 0.78f), P(0.36f, 0.66f), P(0.3f, 0.6f) });
                    }
                    else if (b.index == 8) // 模糊：柔化方块
                    {
                        var rr = RF(0.25f, 0.25f, 0.5f, 0.5f);
                        gr.DrawRectangle(pen, rr.X, rr.Y, rr.Width, rr.Height);
                        using (var gp = new Pen(Color.FromArgb(120, 235, 240, 250), Math.Max(1, R(3 * k))))
                        { var r2 = RF(0.36f, 0.36f, 0.28f, 0.28f); gr.DrawRectangle(gp, r2.X, r2.Y, r2.Width, r2.Height); }
                    }
                }
                else if (b.kind == 1)
                {
                    using (var br = new SolidBrush(Colors[b.index]))
                        gr.FillEllipse(br, RF(0.214f, 0.214f, 0.571f, 0.571f));
                    if (colorIdx == b.index)
                        gr.DrawEllipse(Pens.White, RF(0.107f, 0.107f, 0.786f, 0.786f));
                    else
                        using (var gp = new Pen(Color.FromArgb(70, 255, 255, 255), 1))
                            gr.DrawEllipse(gp, RF(0.214f, 0.214f, 0.571f, 0.571f));
                }
                else if (b.kind == 2)
                {
                    float d = (4 + b.index * 3) / 28f * W;
                    using (var br = new SolidBrush(Color.FromArgb(230, 235, 240, 250)))
                        gr.FillEllipse(br, cx - d / 2, cy - d / 2, d, d);
                    if (widthIdx == b.index)
                        gr.DrawEllipse(Pens.White, RF(0.107f, 0.107f, 0.786f, 0.786f));
                }
                else if (b.kind == 3) // 撤销：弧形箭头
                {
                    gr.DrawArc(pen, RF(0.25f, 0.286f, 0.5f, 0.5f), 180, 200);
                    using (var br = new SolidBrush(pen.Color))
                        gr.FillPolygon(br, new PointF[] { P(0.179f, 0.429f), P(0.429f, 0.357f), P(0.286f, 0.607f) });
                }
                else if (b.kind == 4) // 确认
                {
                    using (var br = new SolidBrush(Color.FromArgb(52, 199, 89)))
                        gr.FillEllipse(br, RF(0.143f, 0.143f, 0.714f, 0.714f));
                    using (var wp = new Pen(Color.White, iconW))
                        gr.DrawLines(wp, new PointF[] { P(0.321f, 0.5f), P(0.464f, 0.643f), P(0.679f, 0.357f) });
                }
                else if (b.kind == 5) // 取消
                {
                    using (var br = new SolidBrush(Color.FromArgb(255, 69, 58)))
                        gr.FillEllipse(br, RF(0.143f, 0.143f, 0.714f, 0.714f));
                    using (var wp = new Pen(Color.White, iconW))
                    {
                        gr.DrawLine(wp, P(0.357f, 0.357f), P(0.643f, 0.643f));
                        gr.DrawLine(wp, P(0.643f, 0.357f), P(0.357f, 0.643f));
                    }
                }
                else if (b.kind == 6) // 色块（当前颜色）→ 点开颜色弹层
                {
                    var rr = RF(0.2f, 0.2f, 0.6f, 0.6f);
                    using (var br = new SolidBrush(CurColor())) gr.FillRectangle(br, rr);
                    using (var wp = new Pen(Color.White, Math.Max(1, R(1 * k))))
                        gr.DrawRectangle(wp, rr.X, rr.Y, rr.Width, rr.Height);
                }
                else if (b.kind == 7) // 线宽（≡，中线粗细=当前线宽）→ 点开线宽弹层
                {
                    using (var lp = new Pen(Color.FromArgb(230, 235, 240, 250), Math.Max(1, R(1 * k))))
                    {
                        gr.DrawLine(lp, P(0.25f, 0.3f), P(0.75f, 0.3f));
                        gr.DrawLine(lp, P(0.25f, 0.7f), P(0.75f, 0.7f));
                    }
                    float mw = Math.Max(2, Widths[widthIdx] * 0.6f * k);
                    using (var mp2 = new Pen(Color.FromArgb(230, 235, 240, 250), mw))
                        gr.DrawLine(mp2, P(0.25f, 0.5f), P(0.75f, 0.5f));
                }
                else if (b.kind == 8) // 圆角触发：圆角方框
                {
                    var rr = RF(0.22f, 0.22f, 0.56f, 0.56f);
                    int d = (int)(Math.Min(rr.Width, rr.Height) * 0.4f);
                    using (var path = new GraphicsPath())
                    {
                        path.AddArc(rr.X, rr.Y, d, d, 180, 90);
                        path.AddArc(rr.Right - d, rr.Y, d, d, 270, 90);
                        path.AddArc(rr.Right - d, rr.Bottom - d, d, d, 0, 90);
                        path.AddArc(rr.X, rr.Bottom - d, d, d, 90, 90);
                        path.CloseFigure();
                        gr.DrawPath(pen, path);
                    }
                }
                else if (b.kind == 9) // 羽化触发：软边渐变方块
                {
                    var rr = RF(0.22f, 0.22f, 0.56f, 0.56f);
                    using (var path = new GraphicsPath())
                    {
                        path.AddRectangle(rr);
                        using (var pgb = new PathGradientBrush(path))
                        {
                            pgb.CenterColor = Color.FromArgb(230, 235, 240, 250);
                            pgb.SurroundColors = new Color[] { Color.FromArgb(0, 235, 240, 250) };
                            gr.FillPath(pgb, path);
                        }
                    }
                }
                else if (b.kind == 10) // 圆角档：圆角程度示意
                {
                    var rr = RF(0.22f, 0.22f, 0.56f, 0.56f);
                    int d = (int)(Math.Min(rr.Width, rr.Height) * 0.5f * RadiusPx[b.index] / 24f);
                    if (d > 0)
                    {
                        using (var path = new GraphicsPath())
                        {
                            path.AddArc(rr.X, rr.Y, d, d, 180, 90);
                            path.AddArc(rr.Right - d, rr.Y, d, d, 270, 90);
                            path.AddArc(rr.Right - d, rr.Bottom - d, d, d, 0, 90);
                            path.AddArc(rr.X, rr.Bottom - d, d, d, 90, 90);
                            path.CloseFigure();
                            gr.DrawPath(pen, path);
                        }
                    }
                    else gr.DrawRectangle(pen, rr.X, rr.Y, rr.Width, rr.Height);
                    if (radiusIdx == b.index) gr.DrawRectangle(Pens.White, r.X + 1, r.Y + 1, r.Width - 2, r.Height - 2);
                }
                else if (b.kind == 11) // 羽化档：软边程度示意
                {
                    var rr = RF(0.22f, 0.22f, 0.56f, 0.56f);
                    int sa = (int)(255 * (1 - FeatherPx[b.index] / 16f));
                    using (var path = new GraphicsPath())
                    {
                        path.AddRectangle(rr);
                        using (var pgb = new PathGradientBrush(path))
                        {
                            pgb.CenterColor = Color.FromArgb(230, 235, 240, 250);
                            pgb.SurroundColors = new Color[] { Color.FromArgb(sa, 235, 240, 250) };
                            gr.FillPath(pgb, path);
                        }
                    }
                    if (featherIdx == b.index) gr.DrawRectangle(Pens.White, r.X + 1, r.Y + 1, r.Width - 2, r.Height - 2);
                }
            }
        }
    }
}
