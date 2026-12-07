/* Smoke test run under Wine: loads Remediate.api the way Acrobat does and calls PlugInMain. */
#include <windows.h>
#include <stdio.h>

typedef struct { HWND hWnd; HINSTANCE hInstance; } V0200_DATA;
typedef BOOL(CALLBACK* PlugInMainProc)(DWORD, DWORD*, void**, void*);

int wmain(int argc, wchar_t** argv) {
    if (argc < 2) { fprintf(stderr, "usage: loadtest <Remediate.api>\n"); return 2; }
    HMODULE m = LoadLibraryW(argv[1]);
    if (!m) { fprintf(stderr, "LoadLibrary failed: %lu\n", GetLastError()); return 1; }
    PlugInMainProc main = (PlugInMainProc)GetProcAddress(m, "PlugInMain");
    if (!main) { fprintf(stderr, "PlugInMain not exported\n"); return 1; }
    DWORD hv = 0;
    void* setup = NULL;
    V0200_DATA data = { NULL, m };
    BOOL ok = main(2u << 16, &hv, &setup, &data);
    printf("PlugInMain=%d handshake=0x%lx setup=%s\n", ok, hv, setup ? "set" : "null");
    FreeLibrary(m);
    return ok && setup && hv == (2u << 16) ? 0 : 1;
}
