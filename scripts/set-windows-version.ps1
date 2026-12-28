param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string]$Resource
)
$ErrorActionPreference = 'Stop'
$executablePath = (Resolve-Path -LiteralPath $Executable).ProviderPath
$resourcePath = (Resolve-Path -LiteralPath $Resource).ProviderPath
# Bun's compile.windows fields leave InternalName as "bun". Replace the
# VERSIONINFO resource through Windows APIs, retaining the icon and manifest.
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class LurukaVersionResource {
    private delegate bool LanguageCallback(IntPtr module, IntPtr type, IntPtr name, ushort language, IntPtr parameter);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryExW(string file, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr module);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EnumResourceLanguagesW(IntPtr module, IntPtr type, IntPtr name, LanguageCallback callback, IntPtr parameter);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr BeginUpdateResourceW(string file, bool deleteExisting);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResourceW(IntPtr update, IntPtr type, IntPtr name, ushort language, byte[] data, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EndUpdateResourceW(IntPtr update, bool discard);

    public static void Write(string file, byte[] data) {
        var languages = new List<ushort>();
        IntPtr module = LoadLibraryExW(file, IntPtr.Zero, 0x22);
        if (module == IntPtr.Zero) throw new Win32Exception();
        try {
            LanguageCallback collect = delegate(IntPtr m, IntPtr t, IntPtr n, ushort language, IntPtr p) {
                languages.Add(language);
                return true;
            };
            if (!EnumResourceLanguagesW(module, (IntPtr)16, (IntPtr)1, collect, IntPtr.Zero)) {
                int error = Marshal.GetLastWin32Error();
                if (error != 1813 && error != 1814 && error != 1815) throw new Win32Exception(error);
            }
            GC.KeepAlive(collect);
        } finally {
            FreeLibrary(module);
        }
        if (languages.Count == 0) languages.Add(0x409);
        IntPtr update = BeginUpdateResourceW(file, false);
        if (update == IntPtr.Zero) throw new Win32Exception();
        bool committed = false;
        try {
            foreach (ushort language in languages) {
                if (!UpdateResourceW(update, (IntPtr)16, (IntPtr)1, language, data, (uint)data.Length))
                    throw new Win32Exception();
            }
            if (!EndUpdateResourceW(update, false)) throw new Win32Exception();
            committed = true;
        } finally {
            if (!committed) EndUpdateResourceW(update, true);
        }
    }
}
'@
[LurukaVersionResource]::Write($executablePath, [IO.File]::ReadAllBytes($resourcePath))
