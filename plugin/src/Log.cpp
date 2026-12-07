#include "Log.hpp"

#include <windows.h>
#include <shlobj.h>

#include <cstdio>
#include <mutex>

namespace remediate::log {

namespace {
std::mutex gMutex;
std::wstring gPath;

void write(const char* level, const std::string& msg) {
    std::lock_guard<std::mutex> lock(gMutex);
    if (gPath.empty()) return;
    FILE* f = _wfopen(gPath.c_str(), L"ab");
    if (!f) return;
    SYSTEMTIME t;
    GetLocalTime(&t);
    std::fprintf(f, "%04d-%02d-%02d %02d:%02d:%02d.%03d [%s] %s\r\n", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
                 t.wSecond, t.wMilliseconds, level, msg.c_str());
    std::fclose(f);
}
}  // namespace

std::wstring dataDir() {
    PWSTR base = nullptr;
    std::wstring dir;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &base))) {
        dir = std::wstring(base) + L"\\AcroRemediate";
        CoTaskMemFree(base);
    } else {
        wchar_t tmp[MAX_PATH];
        GetTempPathW(MAX_PATH, tmp);
        dir = std::wstring(tmp) + L"AcroRemediate";
    }
    CreateDirectoryW(dir.c_str(), nullptr);
    return dir;
}

void init() {
    std::wstring path = dataDir() + L"\\remediate.log";
    WIN32_FILE_ATTRIBUTE_DATA attr;
    if (GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &attr) && attr.nFileSizeLow > 2 * 1024 * 1024) {
        std::wstring old = path + L".old";
        DeleteFileW(old.c_str());
        MoveFileW(path.c_str(), old.c_str());
    }
    {
        std::lock_guard<std::mutex> lock(gMutex);
        gPath = path;
    }
}

void info(const std::string& msg) { write("info", msg); }
void error(const std::string& msg) { write("error", msg); }

}  // namespace remediate::log
