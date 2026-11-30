using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal static class SparseFileHelper {
    private const uint FsctlSetSparse = 0x000900C4;

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct FileSetSparseBuffer {
        public byte SetSparse;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DeviceIoControl(
        SafeFileHandle file,
        uint controlCode,
        ref FileSetSparseBuffer input,
        uint inputSize,
        IntPtr output,
        uint outputSize,
        out uint bytesReturned,
        IntPtr overlapped);

    public static int Main(string[] args) {
        if (args.Length != 2 || (args[0] != "--set" && args[0] != "--clear")) return 2;

        try {
            using (var file = new FileStream(
                args[1],
                FileMode.Open,
                FileAccess.ReadWrite,
                FileShare.ReadWrite | FileShare.Delete)) {
                var input = new FileSetSparseBuffer { SetSparse = args[0] == "--set" ? (byte)1 : (byte)0 };
                uint bytesReturned;
                return DeviceIoControl(
                    file.SafeFileHandle,
                    FsctlSetSparse,
                    ref input,
                    (uint)Marshal.SizeOf(typeof(FileSetSparseBuffer)),
                    IntPtr.Zero,
                    0,
                    out bytesReturned,
                    IntPtr.Zero) ? 0 : 1;
            }
        } catch {
            return 1;
        }
    }
}
