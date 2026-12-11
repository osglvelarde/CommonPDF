// CommonPDF.exe: a WebView2 window that hosts the remediation UI (ui\index.html next to the exe)
// and gives it the file system operations it asks for over postMessage.

#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <winhttp.h>

#include "WebView2.h"
#include "remediate/json.hpp"

#include <cstdint>
#include <cstdio>
#include <functional>
#include <set>
#include <string>
#include <thread>
#include <vector>

#ifndef COMMONPDF_VERSION
#define COMMONPDF_VERSION "0.0.0"
#endif

namespace {

using remediate::json::Value;
using remediate::json::Writer;

const wchar_t kClassName[] = L"CommonPDFWindow";
const wchar_t kRegKey[] = L"Software\\CommonPDF\\Window";
const wchar_t kAppHost[] = L"app.commonpdf";
const wchar_t kFilePrefix[] = L"https://native.commonpdf/file?path=";

template <typename Iface, typename... Args>
class Callback final : public Iface {
public:
    using Fn = std::function<HRESULT(Args...)>;
    Callback(const IID& iid, Fn fn) : iid_(iid), fn_(std::move(fn)) {}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) || IsEqualIID(riid, iid_)) {
            *ppv = static_cast<Iface*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&ref_); }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = InterlockedDecrement(&ref_);
        if (r == 0) delete this;
        return r;
    }
    HRESULT STDMETHODCALLTYPE Invoke(Args... args) override { return fn_ ? fn_(args...) : S_OK; }

private:
    IID iid_;
    Fn fn_;
    LONG ref_ = 1;
};

// ---------- strings and files ----------

std::wstring widen(const std::string& s) {
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    std::wstring w(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), &w[0], n);
    return w;
}

std::string narrow(const std::wstring& w) {
    if (w.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    std::string s(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), &s[0], n, nullptr, nullptr);
    return s;
}

std::string hr(HRESULT h) {
    char buf[16];
    std::snprintf(buf, sizeof buf, "0x%08lx", static_cast<unsigned long>(h));
    return buf;
}

std::wstring lower(std::wstring s) {
    CharLowerBuffW(&s[0], static_cast<DWORD>(s.size()));
    return s;
}

bool endsWithI(const std::wstring& s, const wchar_t* suffix) {
    size_t n = wcslen(suffix);
    return s.size() >= n && _wcsicmp(s.c_str() + s.size() - n, suffix) == 0;
}

std::wstring parentDir(const std::wstring& p) {
    size_t slash = p.find_last_of(L"\\/");
    return slash == std::wstring::npos ? std::wstring() : p.substr(0, slash);
}

std::wstring exeDir() {
    wchar_t path[MAX_PATH * 2] = {0};
    GetModuleFileNameW(nullptr, path, MAX_PATH * 2);
    return parentDir(path);
}

bool isDir(const std::wstring& p) {
    DWORD a = GetFileAttributesW(p.c_str());
    return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY);
}

bool ensureDir(const std::wstring& p) {
    if (p.empty() || isDir(p)) return !p.empty();
    std::wstring parent = parentDir(p);
    if (parent.size() > 3) ensureDir(parent);
    return CreateDirectoryW(p.c_str(), nullptr) || GetLastError() == ERROR_ALREADY_EXISTS;
}

bool readAll(const std::wstring& path, std::string& out) {
    HANDLE h = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    LARGE_INTEGER size;
    if (!GetFileSizeEx(h, &size) || size.QuadPart > (1LL << 31)) {
        CloseHandle(h);
        return false;
    }
    out.resize(static_cast<size_t>(size.QuadPart));
    size_t done = 0;
    bool ok = true;
    while (done < out.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(out.size() - done, 1 << 24)), got = 0;
        if (!ReadFile(h, &out[done], chunk, &got, nullptr) || got == 0) {
            ok = false;
            break;
        }
        done += got;
    }
    CloseHandle(h);
    return ok;
}

// Writes to a temporary file first so a failed save never truncates the original.
std::string writeAll(const std::wstring& path, const std::string& data) {
    ensureDir(parentDir(path));
    std::wstring tmp = path + L".commonpdf-tmp";
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return "Can't write to " + narrow(parentDir(path)) + " (error " + std::to_string(GetLastError()) + ")";
    size_t done = 0;
    bool ok = true;
    while (done < data.size()) {
        DWORD chunk = static_cast<DWORD>(std::min<size_t>(data.size() - done, 1 << 24)), put = 0;
        if (!WriteFile(h, data.data() + done, chunk, &put, nullptr) || put == 0) {
            ok = false;
            break;
        }
        done += put;
    }
    FlushFileBuffers(h);
    CloseHandle(h);
    if (!ok) {
        DeleteFileW(tmp.c_str());
        return "Disk write failed (error " + std::to_string(GetLastError()) + ")";
    }
    if (!MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DWORD e = GetLastError();
        DeleteFileW(tmp.c_str());
        if (e == ERROR_SHARING_VIOLATION || e == ERROR_ACCESS_DENIED)
            return "The file is open in another program or read-only. Close it there, or use Save as.";
        return "Could not replace the file (error " + std::to_string(e) + ")";
    }
    return {};
}

// Only used for the bundled veraPDF executable; the WebView never supplies a program path.
std::string runVeraPdf(const std::wstring& input, const std::wstring& profile, std::string& xml) {
    const std::wstring exe = exeDir() + L"\\verapdf\\verapdf.exe";
    if (GetFileAttributesW(exe.c_str()) == INVALID_FILE_ATTRIBUTES) return "Bundled veraPDF was not found";
    const std::wstring output = input + L"." + profile + L".xml";
    DeleteFileW(output.c_str());
    // veraPDF 1.30 emits XML on stdout. Use the fixed bundled executable and a
    // shell redirection; both input and output are generated by this process.
    std::wstring command = L"cmd.exe /C \"\"" + exe + L"\" --format xml --flavour " + profile + L" \"" + input + L"\" > \"" + output + L"\"\"";
    std::vector<wchar_t> buffer(command.begin(), command.end());
    buffer.push_back(L'\0');
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, buffer.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, exeDir().c_str(), &si, &pi))
        return "Could not start bundled veraPDF (error " + std::to_string(GetLastError()) + ")";
    DWORD waited = WaitForSingleObject(pi.hProcess, 120000);
    if (waited == WAIT_TIMEOUT) {
        TerminateProcess(pi.hProcess, 1);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return "veraPDF timed out";
    }
    DWORD exitCode = 1;
    GetExitCodeProcess(pi.hProcess, &exitCode);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    if (!readAll(output, xml)) return "veraPDF did not produce an XML report (exit " + std::to_string(exitCode) + ")";
    DeleteFileW(output.c_str());
    return {};
}

const char kB64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string base64(const std::string& in) {
    std::string out;
    out.reserve((in.size() + 2) / 3 * 4);
    size_t i = 0;
    for (; i + 2 < in.size(); i += 3) {
        uint32_t v = (uint8_t(in[i]) << 16) | (uint8_t(in[i + 1]) << 8) | uint8_t(in[i + 2]);
        out += kB64[v >> 18];
        out += kB64[(v >> 12) & 63];
        out += kB64[(v >> 6) & 63];
        out += kB64[v & 63];
    }
    if (i < in.size()) {
        uint32_t v = uint8_t(in[i]) << 16;
        if (i + 1 < in.size()) v |= uint8_t(in[i + 1]) << 8;
        out += kB64[v >> 18];
        out += kB64[(v >> 12) & 63];
        out += i + 1 < in.size() ? kB64[(v >> 6) & 63] : '=';
        out += '=';
    }
    return out;
}

std::string unbase64(const std::string& in) {
    static int8_t table[256];
    static bool init = false;
    if (!init) {
        for (int k = 0; k < 256; ++k) table[k] = -1;
        for (int k = 0; k < 64; ++k) table[uint8_t(kB64[k])] = static_cast<int8_t>(k);
        init = true;
    }
    std::string out;
    out.reserve(in.size() / 4 * 3);
    uint32_t acc = 0;
    int bits = 0;
    for (char c : in) {
        int8_t v = table[uint8_t(c)];
        if (v < 0) continue;
        acc = (acc << 6) | uint32_t(v);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out += static_cast<char>((acc >> bits) & 0xff);
        }
    }
    return out;
}

std::string urlDecode(const std::string& s) {
    std::string out;
    for (size_t i = 0; i < s.size(); ++i) {
        if (s[i] == '%' && i + 2 < s.size()) {
            out += static_cast<char>(std::stoi(s.substr(i + 1, 2), nullptr, 16));
            i += 2;
        } else if (s[i] == '+') {
            out += ' ';
        } else {
            out += s[i];
        }
    }
    return out;
}

std::wstring localAppData() {
    PWSTR p = nullptr;
    std::wstring out;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p)) && p) out = p;
    if (p) CoTaskMemFree(p);
    return out.empty() ? exeDir() : out + L"\\CommonPDF";
}

// ---------- the window ----------

class App {
public:
    bool create(HINSTANCE inst, const std::wstring& file, const std::wstring& selftest);
    int run();

private:
    static LRESULT CALLBACK wndProc(HWND, UINT, WPARAM, LPARAM);
    void startWebView();
    void onController(ICoreWebView2Controller* c);
    void onMessage(const std::string& text);
    void reply(int64_t id, bool ok, const std::string& resultJson, const std::string& error = {});
    void post(const std::string& json);
    void log(const std::string& text);
    void finishSelftest(int code, const std::string& text);
    void resize();
    bool requestClose();
    void beginInstall(int64_t id, const std::wstring& installerPath);
    void beginDownload(int64_t id, const std::wstring& url);
    HRESULT serveFile(ICoreWebView2WebResourceRequestedEventArgs* args);

    std::string dialog(bool save, const std::wstring& name);
    std::string pickFolder(const std::wstring& title);
    bool readable(const std::wstring& p) const { return endsWithI(p, L".pdf") || allowed_.count(lower(p)) != 0; }
    void allow(const std::wstring& p) { allowed_.insert(lower(p)); }

    HINSTANCE inst_ = nullptr;
    HWND hwnd_ = nullptr;
    HMODULE loader_ = nullptr;
    ICoreWebView2Environment* env_ = nullptr;
    ICoreWebView2Controller* controller_ = nullptr;
    ICoreWebView2* web_ = nullptr;
    std::wstring dataDir_;
    std::wstring file_;
    std::wstring selftest_;
    std::string error_;
    std::set<std::wstring> allowed_;
    bool allowClose_ = false;
    bool updateBusy_ = false;
    DWORD closeAsked_ = 0;
};

const UINT WM_UPDATE = WM_APP + 7;

struct UpdateMsg {
    int64_t id;
    bool done;
    bool ok;
    uint64_t got;
    uint64_t total;
    std::string error;
};

void postUpdate(HWND hwnd, UpdateMsg* msg) {
    if (!PostMessageW(hwnd, WM_UPDATE, 0, reinterpret_cast<LPARAM>(msg))) delete msg;
}

void App::log(const std::string& text) {
    ensureDir(dataDir_);
    std::wstring path = dataDir_ + L"\\commonpdf.log";
    WIN32_FILE_ATTRIBUTE_DATA fa;
    if (GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &fa) && fa.nFileSizeLow > 2 * 1024 * 1024 && fa.nFileSizeHigh == 0)
        MoveFileExW(path.c_str(), (path + L".old").c_str(), MOVEFILE_REPLACE_EXISTING);
    HANDLE h = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return;
    SYSTEMTIME t;
    GetLocalTime(&t);
    char stamp[64];
    std::snprintf(stamp, sizeof stamp, "%04d-%02d-%02d %02d:%02d:%02d ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
    std::string line = stamp + text + "\r\n";
    DWORD put = 0;
    WriteFile(h, line.data(), static_cast<DWORD>(line.size()), &put, nullptr);
    CloseHandle(h);
}

void App::finishSelftest(int code, const std::string& text) {
    if (selftest_.empty()) return;
    writeAll(selftest_, text + "\n");
    ExitProcess(static_cast<UINT>(code));
}

bool App::create(HINSTANCE inst, const std::wstring& file, const std::wstring& selftest) {
    inst_ = inst;
    file_ = file;
    selftest_ = selftest;
    dataDir_ = localAppData();
    ensureDir(dataDir_);
    if (!file_.empty()) allow(file_);
    log(std::string("start ") + COMMONPDF_VERSION + (file_.empty() ? "" : " " + narrow(file_)));

    WNDCLASSEXW wc{sizeof(wc)};
    wc.lpfnWndProc = &App::wndProc;
    wc.hInstance = inst;
    wc.lpszClassName = kClassName;
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    wc.hIcon = LoadIconW(inst, L"APPICON");
    wc.hIconSm = wc.hIcon;
    RegisterClassExW(&wc);

    RECT r{CW_USEDEFAULT, CW_USEDEFAULT, 1400, 900};
    int show = SW_SHOWDEFAULT;
    HKEY key;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, kRegKey, 0, KEY_READ, &key) == ERROR_SUCCESS) {
        WINDOWPLACEMENT wp{};
        DWORD size = sizeof(wp);
        if (RegQueryValueExW(key, L"Placement", nullptr, nullptr, reinterpret_cast<BYTE*>(&wp), &size) == ERROR_SUCCESS && size == sizeof(wp)) {
            RECT virt = {GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN),
                         GetSystemMetrics(SM_XVIRTUALSCREEN) + GetSystemMetrics(SM_CXVIRTUALSCREEN),
                         GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN)};
            RECT inter;
            const RECT& n = wp.rcNormalPosition;
            if (n.right - n.left > 400 && IntersectRect(&inter, &n, &virt)) {
                r = {n.left, n.top, n.right - n.left, n.bottom - n.top};
                if (wp.showCmd == SW_SHOWMAXIMIZED) show = SW_SHOWMAXIMIZED;
            }
        }
        RegCloseKey(key);
    }
    hwnd_ = CreateWindowExW(0, kClassName, L"iAccessiblePDF", WS_OVERLAPPEDWINDOW, r.left, r.top, r.right, r.bottom, nullptr, nullptr, inst, this);
    if (!hwnd_) return false;
    ShowWindow(hwnd_, selftest_.empty() ? show : SW_SHOWMINNOACTIVE);
    UpdateWindow(hwnd_);
    startWebView();
    if (!selftest_.empty()) SetTimer(hwnd_, 2, 90000, nullptr);
    return true;
}

void App::startWebView() {
    std::wstring dll = exeDir() + L"\\WebView2Loader.dll";
    loader_ = LoadLibraryW(dll.c_str());
    if (!loader_) loader_ = LoadLibraryW(L"WebView2Loader.dll");
    using CreateEnvFn = HRESULT(STDAPICALLTYPE*)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*,
                                                 ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
    auto createEnv = loader_ ? reinterpret_cast<CreateEnvFn>(GetProcAddress(loader_, "CreateCoreWebView2EnvironmentWithOptions")) : nullptr;
    if (!createEnv) {
        error_ = "WebView2Loader.dll is missing next to CommonPDF.exe. Reinstall iAccessiblePDF.";
        log(error_);
        InvalidateRect(hwnd_, nullptr, TRUE);
        finishSelftest(3, "error: " + error_);
        return;
    }
    auto* envDone = new Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, HRESULT, ICoreWebView2Environment*>(
        IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, [this](HRESULT res, ICoreWebView2Environment* env) -> HRESULT {
            if (FAILED(res) || !env) {
                error_ = "Microsoft Edge WebView2 Runtime is not installed (" + hr(res) +
                         "). Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703 and start CommonPDF again.";
                log(error_);
                InvalidateRect(hwnd_, nullptr, TRUE);
                finishSelftest(4, "error: " + error_);
                return S_OK;
            }
            env_ = env;
            env_->AddRef();
            auto* ctlDone = new Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, HRESULT, ICoreWebView2Controller*>(
                IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, [this](HRESULT r2, ICoreWebView2Controller* c) -> HRESULT {
                    if (FAILED(r2) || !c) {
                        error_ = "Could not start the WebView2 browser (" + hr(r2) + ").";
                        log(error_);
                        InvalidateRect(hwnd_, nullptr, TRUE);
                        finishSelftest(5, "error: " + error_);
                        return S_OK;
                    }
                    onController(c);
                    return S_OK;
                });
            env_->CreateCoreWebView2Controller(hwnd_, ctlDone);
            ctlDone->Release();
            return S_OK;
        });
    std::wstring userData = dataDir_ + L"\\WebView2";
    HRESULT h = createEnv(nullptr, userData.c_str(), nullptr, envDone);
    envDone->Release();
    if (FAILED(h)) {
        error_ = "Microsoft Edge WebView2 Runtime is not installed (" + hr(h) + ").";
        log(error_);
        InvalidateRect(hwnd_, nullptr, TRUE);
        finishSelftest(4, "error: " + error_);
    }
}

void App::onController(ICoreWebView2Controller* c) {
    controller_ = c;
    controller_->AddRef();
    controller_->get_CoreWebView2(&web_);
    if (!web_) return;

    ICoreWebView2Settings* s = nullptr;
    if (SUCCEEDED(web_->get_Settings(&s)) && s) {
        s->put_IsStatusBarEnabled(FALSE);
        s->put_AreDefaultContextMenusEnabled(TRUE);
        s->put_IsZoomControlEnabled(FALSE);
        s->put_AreDevToolsEnabled(TRUE);
        ICoreWebView2Settings3* s3 = nullptr;
        if (SUCCEEDED(s->QueryInterface(IID_ICoreWebView2Settings3, reinterpret_cast<void**>(&s3))) && s3) {
            // The app owns Ctrl+S, Ctrl+F, F5, Ctrl+P and friends.
            s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
            s3->Release();
        }
        s->Release();
    }

    ICoreWebView2_3* w3 = nullptr;
    std::wstring ui = exeDir() + L"\\ui";
    if (SUCCEEDED(web_->QueryInterface(IID_ICoreWebView2_3, reinterpret_cast<void**>(&w3))) && w3) {
        w3->SetVirtualHostNameToFolderMapping(kAppHost, ui.c_str(), COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS);
        w3->Release();
    } else {
        error_ = "The installed WebView2 Runtime is too old. Update Microsoft Edge WebView2.";
        log(error_);
        finishSelftest(6, "error: " + error_);
    }

    EventRegistrationToken token;
    web_->AddWebResourceRequestedFilter(L"https://native.commonpdf/*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
    auto* resHandler = new Callback<ICoreWebView2WebResourceRequestedEventHandler, ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs*>(
        IID_ICoreWebView2WebResourceRequestedEventHandler,
        [this](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT { return serveFile(args); });
    web_->add_WebResourceRequested(resHandler, &token);
    resHandler->Release();

    auto* msgHandler = new Callback<ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs*>(
        IID_ICoreWebView2WebMessageReceivedEventHandler, [this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
            LPWSTR raw = nullptr;
            if (SUCCEEDED(args->TryGetWebMessageAsString(&raw)) && raw) {
                std::string text = narrow(raw);
                CoTaskMemFree(raw);
                onMessage(text);
            }
            return S_OK;
        });
    web_->add_WebMessageReceived(msgHandler, &token);
    msgHandler->Release();

    auto* navHandler = new Callback<ICoreWebView2NavigationStartingEventHandler, ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs*>(
        IID_ICoreWebView2NavigationStartingEventHandler, [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
            LPWSTR uri = nullptr;
            if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
                std::wstring u = uri;
                CoTaskMemFree(uri);
                if (u.rfind(L"https://app.commonpdf/", 0) != 0) {
                    args->put_Cancel(TRUE);
                    if (u.rfind(L"https://", 0) == 0 || u.rfind(L"http://", 0) == 0 || u.rfind(L"mailto:", 0) == 0)
                        ShellExecuteW(nullptr, L"open", u.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
                }
            }
            return S_OK;
        });
    web_->add_NavigationStarting(navHandler, &token);
    navHandler->Release();

    auto* winHandler = new Callback<ICoreWebView2NewWindowRequestedEventHandler, ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs*>(
        IID_ICoreWebView2NewWindowRequestedEventHandler, [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT {
            args->put_Handled(TRUE);
            LPWSTR uri = nullptr;
            if (SUCCEEDED(args->get_Uri(&uri)) && uri) {
                std::wstring u = uri;
                CoTaskMemFree(uri);
                if (u.rfind(L"https://", 0) == 0 || u.rfind(L"http://", 0) == 0) ShellExecuteW(nullptr, L"open", u.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
            }
            return S_OK;
        });
    web_->add_NewWindowRequested(winHandler, &token);
    winHandler->Release();

    auto* failHandler = new Callback<ICoreWebView2ProcessFailedEventHandler, ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs*>(
        IID_ICoreWebView2ProcessFailedEventHandler, [this](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) -> HRESULT {
            COREWEBVIEW2_PROCESS_FAILED_KIND kind;
            args->get_ProcessFailedKind(&kind);
            log("browser process failed, kind " + std::to_string(static_cast<int>(kind)));
            if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE) {
                MessageBoxW(hwnd_, L"The iAccessiblePDF page stopped responding and will reload. Unsaved changes are lost; backups of saved files are in %LOCALAPPDATA%\\CommonPDF\\backups.",
                            L"iAccessiblePDF", MB_ICONWARNING);
                if (web_) web_->Reload();
            }
            return S_OK;
        });
    web_->add_ProcessFailed(failHandler, &token);
    failHandler->Release();

    resize();
    if (!isDir(ui)) {
        error_ = "The ui folder is missing next to CommonPDF.exe. Reinstall iAccessiblePDF.";
        log(error_);
        web_->NavigateToString(L"<p style='font-family:Segoe UI,sans-serif;padding:24px'>The <b>ui</b> folder is missing next to CommonPDF.exe. Reinstall iAccessiblePDF.</p>");
        finishSelftest(7, "error: " + error_);
        return;
    }
    web_->Navigate(L"https://app.commonpdf/index.html?host=app");
}

HRESULT App::serveFile(ICoreWebView2WebResourceRequestedEventArgs* args) {
    ICoreWebView2WebResourceRequest* req = nullptr;
    if (FAILED(args->get_Request(&req)) || !req) return S_OK;
    LPWSTR uri = nullptr;
    req->get_Uri(&uri);
    req->Release();
    if (!uri) return S_OK;
    std::wstring u = uri;
    CoTaskMemFree(uri);
    int status = 404;
    std::string body = "not found";
    const wchar_t* type = L"text/plain";
    if (u.rfind(kFilePrefix, 0) == 0) {
        std::wstring path = widen(urlDecode(narrow(u.substr(wcslen(kFilePrefix)))));
        if (!readable(path)) {
            status = 403;
            body = "not allowed";
        } else if (readAll(path, body)) {
            status = 200;
            type = L"application/pdf";
        } else {
            body = "Can't read " + narrow(path) + " (error " + std::to_string(GetLastError()) + ")";
        }
    }
    IStream* stream = SHCreateMemStream(reinterpret_cast<const BYTE*>(body.data()), static_cast<UINT>(body.size()));
    std::wstring headers = std::wstring(L"Content-Type: ") + type + L"\r\nAccess-Control-Allow-Origin: https://app.commonpdf\r\nCache-Control: no-store";
    ICoreWebView2WebResourceResponse* resp = nullptr;
    if (env_ && SUCCEEDED(env_->CreateWebResourceResponse(stream, status, status == 200 ? L"OK" : L"Error", headers.c_str(), &resp)) && resp) {
        args->put_Response(resp);
        resp->Release();
    }
    if (stream) stream->Release();
    return S_OK;
}

std::string App::dialog(bool save, const std::wstring& name) {
    IFileDialog* dlg = nullptr;
    HRESULT h = CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                                 save ? IID_IFileSaveDialog : IID_IFileOpenDialog, reinterpret_cast<void**>(&dlg));
    if (FAILED(h) || !dlg) return "null";
    COMDLG_FILTERSPEC types[] = {{L"PDF files", L"*.pdf"}, {L"All files", L"*.*"}};
    dlg->SetFileTypes(2, types);
    dlg->SetDefaultExtension(L"pdf");
    DWORD opts = 0;
    dlg->GetOptions(&opts);
    dlg->SetOptions(opts | FOS_FORCEFILESYSTEM | (save ? FOS_OVERWRITEPROMPT : FOS_FILEMUSTEXIST));
    if (save) {
        dlg->SetTitle(L"Save PDF as");
        dlg->SetFileName(name.c_str());
    } else {
        dlg->SetTitle(L"Open PDF");
    }
    std::string out = "null";
    if (SUCCEEDED(dlg->Show(hwnd_))) {
        IShellItem* item = nullptr;
        if (SUCCEEDED(dlg->GetResult(&item)) && item) {
            PWSTR p = nullptr;
            if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) {
                allow(p);
                Writer w;
                w.value(narrow(p));
                out = w.take();
                CoTaskMemFree(p);
            }
            item->Release();
        }
    }
    dlg->Release();
    return out;
}

std::string App::pickFolder(const std::wstring& title) {
    IFileOpenDialog* dlg = nullptr;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_IFileOpenDialog, reinterpret_cast<void**>(&dlg))) || !dlg)
        return "null";
    DWORD opts = 0;
    dlg->GetOptions(&opts);
    dlg->SetOptions(opts | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
    dlg->SetTitle(title.c_str());
    std::string out = "null";
    if (SUCCEEDED(dlg->Show(hwnd_))) {
        IShellItem* item = nullptr;
        if (SUCCEEDED(dlg->GetResult(&item)) && item) {
            PWSTR p = nullptr;
            if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &p)) && p) {
                Writer w;
                w.value(narrow(p));
                out = w.take();
                CoTaskMemFree(p);
            }
            item->Release();
        }
    }
    dlg->Release();
    return out;
}

void App::post(const std::string& json) {
    if (web_) web_->PostWebMessageAsJson(widen(json).c_str());
}

void App::reply(int64_t id, bool ok, const std::string& resultJson, const std::string& error) {
    std::string out = "{\"type\":\"native\",\"id\":" + std::to_string(id) + ",\"ok\":" + (ok ? "true" : "false");
    if (ok) out += ",\"result\":" + (resultJson.empty() ? std::string("null") : resultJson);
    else {
        Writer w;
        w.value(error);
        out += ",\"error\":" + w.take();
    }
    out += "}";
    post(out);
}

// ---------- updates ----------

struct CrackedUrl {
    std::wstring host;
    std::wstring path;
    INTERNET_PORT port;
};

bool crackUrl(const std::wstring& url, CrackedUrl& out) {
    URL_COMPONENTS uc{};
    wchar_t host[256] = {0};
    wchar_t path[4096] = {0};
    wchar_t extra[8192] = {0};
    uc.dwStructSize = sizeof(uc);
    uc.lpszHostName = host;
    uc.dwHostNameLength = 255;
    uc.lpszUrlPath = path;
    uc.dwUrlPathLength = 4095;
    uc.lpszExtraInfo = extra;
    uc.dwExtraInfoLength = 8191;
    if (!WinHttpCrackUrl(url.c_str(), 0, 0, &uc) || uc.nScheme != INTERNET_SCHEME_HTTPS) return false;
    out.host = host;
    out.path = std::wstring(path) + extra;
    out.port = uc.nPort ? uc.nPort : INTERNET_DEFAULT_HTTPS_PORT;
    return !out.host.empty() && !out.path.empty();
}

bool versionTriplet(const std::wstring& ver) {
    int dots = 0;
    if (ver.empty() || ver.front() == L'.' || ver.back() == L'.') return false;
    for (wchar_t c : ver) {
        if (c == L'.') {
            dots++;
            continue;
        }
        if (c < L'0' || c > L'9') return false;
    }
    return dots == 2;
}

bool isSetupUrl(const std::wstring& url) {
    const std::wstring prefix = L"https://github.com/osglvelarde/CommonPDF/releases/download/v";
    if (url.rfind(prefix, 0) != 0) return false;
    std::wstring rest = url.substr(prefix.size());
    size_t slash = rest.find(L'/');
    if (slash == std::wstring::npos) return false;
    std::wstring ver = rest.substr(0, slash);
    return versionTriplet(ver) && rest.substr(slash + 1) == L"CommonPDF-Setup-" + ver + L".exe";
}

bool isInstallerName(const std::wstring& name) {
    const std::wstring prefix = L"CommonPDF-Setup-";
    if (name.rfind(prefix, 0) != 0 || !endsWithI(name, L".exe")) return false;
    return versionTriplet(name.substr(prefix.size(), name.size() - prefix.size() - 4));
}

bool allowedDownloadHost(const std::wstring& host) {
    std::wstring h = lower(host);
    return h == L"github.com" || h == L"objects.githubusercontent.com" || h == L"release-assets.githubusercontent.com" ||
           h == L"github-releases.githubusercontent.com";
}

std::wstring resolveUrl(const std::wstring& base, const std::wstring& loc) {
    if (loc.rfind(L"https://", 0) == 0 || loc.rfind(L"http://", 0) == 0) return loc;
    CrackedUrl u;
    if (!crackUrl(base, u)) return loc;
    if (!loc.empty() && loc[0] == L'/') return L"https://" + u.host + loc;
    return loc;
}

std::wstring psQuote(const std::wstring& s) {
    std::wstring out = L"'";
    for (wchar_t c : s) out += c == L'\'' ? L"''" : std::wstring(1, c);
    return out + L"'";
}

// Waits for this process to exit, runs the installer silently over this copy, then reopens CommonPDF.
std::string launchUpdater(const std::wstring& installer, const std::wstring& dataDir, const std::wstring& installDir) {
    if (installer.find(L'\'') != std::wstring::npos || installer.find(L'\n') != std::wstring::npos)
        return "The installer path can't be used";
    HANDLE h = CreateFileW(installer.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return "Can't read the installer (error " + std::to_string(GetLastError()) + ")";
    LARGE_INTEGER sz{};
    GetFileSizeEx(h, &sz);
    char mz[2] = {0};
    DWORD got = 0;
    ReadFile(h, mz, 2, &got, nullptr);
    CloseHandle(h);
    if (sz.QuadPart < 100 * 1024 || sz.QuadPart > 256LL * 1024 * 1024) return "The installer file is an unexpected size";
    if (mz[0] != 'M' || mz[1] != 'Z') return "The downloaded file is not a Windows program";

    std::wstring body;
    body += L"Start-Sleep -Seconds 3\r\n";
    body += L"$psi = New-Object System.Diagnostics.ProcessStartInfo\r\n";
    body += L"$psi.FileName = " + psQuote(installer) + L"\r\n";
    body += L"$psi.Arguments = " + psQuote(L"/S /D=" + installDir) + L"\r\n";
    body += L"$psi.UseShellExecute = $true\r\n";
    body += L"$p = [Diagnostics.Process]::Start($psi)\r\n";
    body += L"if ($p) { $p.WaitForExit() }\r\n";
    body += L"Start-Process -FilePath " + psQuote(installDir + L"\\CommonPDF.exe") + L"\r\n";
    std::string bytes;
    bytes.push_back(static_cast<char>(0xFF));
    bytes.push_back(static_cast<char>(0xFE));
    for (wchar_t c : body) {
        bytes.push_back(static_cast<char>(c & 0xFF));
        bytes.push_back(static_cast<char>((c >> 8) & 0xFF));
    }
    ensureDir(dataDir);
    std::wstring script = dataDir + L"\\update.ps1";
    std::string err = writeAll(script, bytes);
    if (!err.empty()) return err;

    wchar_t sys[MAX_PATH] = {0};
    GetSystemDirectoryW(sys, MAX_PATH);
    std::wstring ps = std::wstring(sys) + L"\\WindowsPowerShell\\v1.0\\powershell.exe";
    std::wstring cmd = L"\"" + ps + L"\" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + L"\"";
    std::vector<wchar_t> buf(cmd.begin(), cmd.end());
    buf.push_back(0);
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESHOWWINDOW;
    si.wShowWindow = SW_HIDE;
    PROCESS_INFORMATION pi{};
    DWORD flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB;
    if (!CreateProcessW(nullptr, buf.data(), nullptr, nullptr, FALSE, flags, nullptr, nullptr, &si, &pi)) {
        flags = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
        if (!CreateProcessW(nullptr, buf.data(), nullptr, nullptr, FALSE, flags, nullptr, nullptr, &si, &pi))
            return "Couldn't start the installer (error " + std::to_string(GetLastError()) + "). It was saved at " + narrow(installer);
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return {};
}

// Downloads a release installer, following redirects only to GitHub's own hosts.
std::string downloadInstaller(HWND hwnd, int64_t id, const std::wstring& startUrl, const std::wstring& dest) {
    HINTERNET ses = WinHttpOpen(L"CommonPDF", WINHTTP_ACCESS_TYPE_DEFAULT_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0);
    if (!ses) return "Couldn't start the download (error " + std::to_string(GetLastError()) + ")";
    WinHttpSetTimeouts(ses, 10000, 15000, 30000, 180000);
    std::wstring url = startUrl;
    std::string error = "The download was redirected too many times";
    for (int hop = 0; hop < 6; ++hop) {
        CrackedUrl u;
        if (!crackUrl(url, u) || !allowedDownloadHost(u.host)) {
            error = "The download left GitHub, so it was stopped";
            break;
        }
        HINTERNET con = WinHttpConnect(ses, u.host.c_str(), u.port, 0);
        if (!con) {
            error = "Couldn't connect to " + narrow(u.host);
            break;
        }
        HINTERNET req = WinHttpOpenRequest(con, L"GET", u.path.c_str(), nullptr, WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE);
        if (!req) {
            WinHttpCloseHandle(con);
            error = "Couldn't start the request";
            break;
        }
        DWORD policy = WINHTTP_OPTION_REDIRECT_POLICY_NEVER;
        WinHttpSetOption(req, WINHTTP_OPTION_REDIRECT_POLICY, &policy, sizeof(policy));
        BOOL sent = WinHttpSendRequest(req, WINHTTP_NO_ADDITIONAL_HEADERS, 0, WINHTTP_NO_REQUEST_DATA, 0, 0, 0) && WinHttpReceiveResponse(req, nullptr);
        DWORD status = 0;
        DWORD sz = sizeof(status);
        if (sent)
            WinHttpQueryHeaders(req, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX, &status, &sz, WINHTTP_NO_HEADER_INDEX);
        if (!sent || status == 0) {
            error = "Download failed (error " + std::to_string(GetLastError()) + ")";
            WinHttpCloseHandle(req);
            WinHttpCloseHandle(con);
            break;
        }
        if (status >= 300 && status < 400) {
            wchar_t loc[8192] = {0};
            DWORD n = sizeof(loc);
            if (!WinHttpQueryHeaders(req, WINHTTP_QUERY_LOCATION, WINHTTP_HEADER_NAME_BY_INDEX, loc, &n, WINHTTP_NO_HEADER_INDEX)) {
                error = "The download redirect had no address";
                WinHttpCloseHandle(req);
                WinHttpCloseHandle(con);
                break;
            }
            url = resolveUrl(url, loc);
            WinHttpCloseHandle(req);
            WinHttpCloseHandle(con);
            continue;
        }
        if (status != 200) {
            error = "Download failed (HTTP " + std::to_string(status) + ")";
            WinHttpCloseHandle(req);
            WinHttpCloseHandle(con);
            break;
        }
        uint64_t total = 0;
        wchar_t len[32] = {0};
        DWORD n = sizeof(len);
        if (WinHttpQueryHeaders(req, WINHTTP_QUERY_CONTENT_LENGTH, WINHTTP_HEADER_NAME_BY_INDEX, len, &n, WINHTTP_NO_HEADER_INDEX)) total = _wcstoui64(len, nullptr, 10);
        if (total > 256LL * 1024 * 1024) {
            error = "The installer is unexpectedly large";
            WinHttpCloseHandle(req);
            WinHttpCloseHandle(con);
            break;
        }
        ensureDir(parentDir(dest));
        std::wstring tmp = dest + L".part";
        HANDLE file = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file == INVALID_HANDLE_VALUE) {
            error = "Can't save the installer (error " + std::to_string(GetLastError()) + ")";
            WinHttpCloseHandle(req);
            WinHttpCloseHandle(con);
            break;
        }
        uint64_t got = 0;
        uint64_t reported = 0;
        bool failed = false;
        for (;;) {
            DWORD avail = 0;
            if (!WinHttpQueryDataAvailable(req, &avail)) {
                failed = true;
                break;
            }
            if (avail == 0) break;
            if (avail > 1 << 20) avail = 1 << 20;
            std::vector<char> buf(avail);
            DWORD read = 0;
            if (!WinHttpReadData(req, buf.data(), avail, &read) || read == 0) {
                failed = true;
                break;
            }
            DWORD put = 0;
            if (!WriteFile(file, buf.data(), read, &put, nullptr) || put != read) {
                failed = true;
                break;
            }
            got += read;
            if (got > 256LL * 1024 * 1024) {
                failed = true;
                break;
            }
            if (got - reported >= 64 * 1024) {
                reported = got;
                postUpdate(hwnd, new UpdateMsg{id, false, true, got, total, {}});
            }
        }
        CloseHandle(file);
        WinHttpCloseHandle(req);
        WinHttpCloseHandle(con);
        if (failed || got < 100 * 1024) {
            DeleteFileW(tmp.c_str());
            error = failed ? "The download stopped before it finished" : "The downloaded file is too small";
            break;
        }
        if (!MoveFileExW(tmp.c_str(), dest.c_str(), MOVEFILE_REPLACE_EXISTING)) {
            DeleteFileW(tmp.c_str());
            error = "Couldn't save the installer (error " + std::to_string(GetLastError()) + ")";
            break;
        }
        postUpdate(hwnd, new UpdateMsg{id, false, true, got, total ? total : got, {}});
        error.clear();
        break;
    }
    WinHttpCloseHandle(ses);
    return error;
}

void App::beginInstall(int64_t id, const std::wstring& installerPath) {
    updateBusy_ = true;
    HWND hwnd = hwnd_;
    std::wstring data = dataDir_;
    std::wstring dir = exeDir();
    std::thread([hwnd, id, installerPath, data, dir] {
        std::string err = launchUpdater(installerPath, data, dir);
        postUpdate(hwnd, new UpdateMsg{id, true, err.empty(), 0, 0, err});
    }).detach();
}

void App::beginDownload(int64_t id, const std::wstring& url) {
    updateBusy_ = true;
    HWND hwnd = hwnd_;
    std::wstring data = dataDir_;
    std::wstring dir = exeDir();
    std::wstring ver = url.substr(url.rfind(L"CommonPDF-Setup-"));
    std::thread([hwnd, id, url, data, dir, ver] {
        ensureDir(data + L"\\updates");
        std::wstring dest = data + L"\\updates\\" + ver;
        std::string err = downloadInstaller(hwnd, id, url, dest);
        if (err.empty()) err = launchUpdater(dest, data, dir);
        postUpdate(hwnd, new UpdateMsg{id, true, err.empty(), 0, 0, err});
    }).detach();
}

void App::onMessage(const std::string& text) {
    Value m;
    try {
        m = remediate::json::parse(text);
    } catch (const std::exception& e) {
        log(std::string("bad message: ") + e.what());
        return;
    }
    const std::string& op = m["op"].asString();
    int64_t id = m["id"].asInt();
    auto str = [&](const char* k) { return widen(m[k].asString()); };
    auto ok = [&](const std::string& json = "null") { reply(id, true, json); };
    auto fail = [&](const std::string& e) { reply(id, false, "", e); };
    auto jsonString = [](const std::string& s) {
        Writer w;
        w.value(s);
        return w.take();
    };

    if (op == "startup") {
        Writer w;
        w.beginObject().key("version").value(COMMONPDF_VERSION).key("dataDir").value(narrow(dataDir_));
        if (!file_.empty()) w.key("file").value(narrow(file_));
        w.endObject();
        ok(w.take());
        if (!selftest_.empty()) SetTimer(hwnd_, 3, 4000, nullptr);
    } else if (op == "openDialog") {
        ok(dialog(false, L""));
    } else if (op == "saveDialog") {
        ok(dialog(true, str("name")));
    } else if (op == "pickFolder") {
        ok(pickFolder(str("title")));
    } else if (op == "readFile") {
        std::wstring p = str("path");
        std::string data;
        if (!readable(p)) return fail("Not allowed");
        if (!readAll(p, data)) return fail("Can't read " + narrow(p));
        ok(jsonString(base64(data)));
    } else if (op == "writeFile") {
        std::wstring p = str("path");
        if (!endsWithI(p, L".pdf")) return fail("Only PDF files can be written here");
        std::string err = writeAll(p, unbase64(m["data"].asString()));
        if (!err.empty()) return fail(err);
        allow(p);
        ok();
    } else if (op == "readText") {
        std::string data;
        if (!readAll(str("path"), data)) return ok("null");
        ok(jsonString(data));
    } else if (op == "writeText") {
        std::wstring p = str("path");
        if (endsWithI(p, L".exe") || endsWithI(p, L".dll") || endsWithI(p, L".pdf")) return fail("Not allowed");
        std::string err = writeAll(p, m["text"].asString());
        if (!err.empty()) return fail(err);
        ok();
    } else if (op == "listDir") {
        Writer w;
        w.beginArray();
        WIN32_FIND_DATAW fd;
        HANDLE h = FindFirstFileW((str("folder") + L"\\*").c_str(), &fd);
        if (h != INVALID_HANDLE_VALUE) {
            do {
                if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) w.value(narrow(fd.cFileName));
            } while (FindNextFileW(h, &fd));
            FindClose(h);
        }
        w.endArray();
        ok(w.take());
    } else if (op == "findPdfs") {
        std::vector<std::wstring> out;
        std::vector<std::wstring> stack{str("folder")};
        bool recursive = m["recursive"].asBool();
        while (!stack.empty() && out.size() < 5000) {
            std::wstring dir = stack.back();
            stack.pop_back();
            WIN32_FIND_DATAW fd;
            HANDLE h = FindFirstFileW((dir + L"\\*").c_str(), &fd);
            if (h == INVALID_HANDLE_VALUE) continue;
            std::vector<std::wstring> subdirs;
            do {
                std::wstring name = fd.cFileName;
                if (name == L"." || name == L"..") continue;
                if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
                    if (recursive && !(fd.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) subdirs.push_back(dir + L"\\" + name);
                } else if (endsWithI(name, L".pdf")) {
                    out.push_back(dir + L"\\" + name);
                }
            } while (FindNextFileW(h, &fd));
            FindClose(h);
            for (auto it = subdirs.rbegin(); it != subdirs.rend(); ++it) stack.push_back(*it);
        }
        Writer w;
        w.beginArray();
        for (const auto& p : out) w.value(narrow(p));
        w.endArray();
        ok(w.take());
    } else if (op == "copyFile") {
        std::wstring to = str("to");
        ensureDir(parentDir(to));
        if (!CopyFileW(str("from").c_str(), to.c_str(), FALSE)) return fail("Copy failed (error " + std::to_string(GetLastError()) + ")");
        ok();
    } else if (op == "runVeraPdf") {
        std::wstring input = str("path");
        if (!readable(input) || !endsWithI(input, L".pdf")) return fail("veraPDF input is not an approved PDF file");
        const auto& profiles = m["profiles"].items();
        Writer w;
        w.beginObject();
        for (const Value& value : profiles) {
            const std::string profile = value.asString();
            if (profile != "ua1" && profile != "ua2") continue;
            std::string xml;
            std::string error = runVeraPdf(input, widen(profile), xml);
            if (!error.empty()) return fail(error);
            w.key(profile).value(xml);
        }
        w.endObject();
        ok(w.take());
    } else if (op == "openPath") {
        std::wstring p = str("path");
        if (endsWithI(p, L".exe") || endsWithI(p, L".bat") || endsWithI(p, L".cmd") || endsWithI(p, L".js") || endsWithI(p, L".vbs"))
            return fail("Not allowed");
        if (isDir(p)) ensureDir(p);
        else ensureDir(parentDir(p));
        auto r = reinterpret_cast<INT_PTR>(ShellExecuteW(hwnd_, L"open", p.c_str(), nullptr, nullptr, SW_SHOWNORMAL));
        if (r <= 32) return fail("Could not open " + narrow(p));
        ok();
    } else if (op == "setTitle") {
        SetWindowTextW(hwnd_, str("title").c_str());
        ok();
    } else if (op == "log") {
        log(m["text"].asString());
        ok();
    } else if (op == "quit") {
        allowClose_ = true;
        PostMessageW(hwnd_, WM_CLOSE, 0, 0);
    } else if (op == "applyUpdate") {
        if (updateBusy_) return fail("An update is already running");
        std::wstring url = str("url");
        std::wstring path = str("path");
        if (!url.empty()) {
            if (!isSetupUrl(url)) return fail("That address is not a CommonPDF release installer");
            log("update download " + narrow(url));
            beginDownload(id, url);
        } else {
            std::wstring name = path.substr(path.find_last_of(L"\\/") == std::wstring::npos ? 0 : path.find_last_of(L"\\/") + 1);
            if (!isInstallerName(name) || path.find(L"..") != std::wstring::npos) return fail("That file is not a CommonPDF installer");
            log("update install " + narrow(path));
            beginInstall(id, path);
        }
    } else {
        fail("Unknown operation " + op);
    }
}

bool App::requestClose() {
    if (allowClose_ || !web_ || !error_.empty()) return true;
    DWORD now = GetTickCount();
    // The page normally answers at once; if it is hung, a second close after a pause wins.
    if (closeAsked_ && now - closeAsked_ > 8000) return true;
    if (!closeAsked_ || now - closeAsked_ > 1000) {
        closeAsked_ = now;
        post("{\"type\":\"closeRequest\"}");
    }
    return false;
}

void App::resize() {
    if (!controller_ || !hwnd_) return;
    RECT r;
    GetClientRect(hwnd_, &r);
    controller_->put_Bounds(r);
}

LRESULT CALLBACK App::wndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_NCCREATE) {
        auto* cs = reinterpret_cast<CREATESTRUCTW*>(lp);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(cs->lpCreateParams));
    }
    auto* self = reinterpret_cast<App*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (!self) return DefWindowProcW(hwnd, msg, wp, lp);
    switch (msg) {
        case WM_SIZE:
            self->resize();
            return 0;
        case WM_MOVE:
            if (self->controller_) self->controller_->NotifyParentWindowPositionChanged();
            return 0;
        case WM_SETFOCUS:
            if (self->controller_) self->controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            return 0;
        case WM_DPICHANGED: {
            auto* r = reinterpret_cast<RECT*>(lp);
            SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_UPDATE: {
            auto* m = reinterpret_cast<UpdateMsg*>(lp);
            if (!m->done && self->web_) {
                self->post("{\"type\":\"updateProgress\",\"id\":" + std::to_string(m->id) + ",\"received\":" + std::to_string(m->got) +
                           ",\"total\":" + std::to_string(m->total) + "}");
            } else if (m->done) {
                self->updateBusy_ = false;
                if (m->ok) {
                    self->log("update installer started");
                    self->reply(m->id, true, "null");
                    self->allowClose_ = true;
                    SetTimer(hwnd, 4, 700, nullptr);
                } else {
                    self->log("update failed: " + m->error);
                    self->reply(m->id, false, "", m->error);
                }
            }
            delete m;
            return 0;
        }
        case WM_TIMER:
            if (wp == 2) self->finishSelftest(8, "error: timed out waiting for the page");
            if (wp == 4) {
                KillTimer(hwnd, 4);
                self->allowClose_ = true;
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
            }
            if (wp == 3) {
                wchar_t title[512] = {0};
                GetWindowTextW(hwnd, title, 512);
                self->finishSelftest(0, "ok: " + narrow(title));
            }
            return 0;
        case WM_CLOSE:
            if (!self->requestClose()) return 0;
            {
                WINDOWPLACEMENT wpl{sizeof(wpl)};
                HKEY key;
                if (GetWindowPlacement(hwnd, &wpl) &&
                    RegCreateKeyExW(HKEY_CURRENT_USER, kRegKey, 0, nullptr, 0, KEY_WRITE, nullptr, &key, nullptr) == ERROR_SUCCESS) {
                    RegSetValueExW(key, L"Placement", 0, REG_BINARY, reinterpret_cast<const BYTE*>(&wpl), sizeof(wpl));
                    RegCloseKey(key);
                }
            }
            if (self->controller_) self->controller_->Close();
            DestroyWindow(hwnd);
            return 0;
        case WM_DESTROY:
            PostQuitMessage(0);
            return 0;
        case WM_PAINT:
            if (!self->error_.empty() && !self->web_) {
                PAINTSTRUCT ps;
                HDC dc = BeginPaint(hwnd, &ps);
                RECT rc;
                GetClientRect(hwnd, &rc);
                InflateRect(&rc, -24, -24);
                std::wstring t = widen(self->error_);
                DrawTextW(dc, t.c_str(), -1, &rc, DT_WORDBREAK);
                EndPaint(hwnd, &ps);
                return 0;
            }
            break;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

int App::run() {
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    return static_cast<int>(msg.wParam);
}

}  // namespace

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE, PWSTR, int) {
    using SetCtx = BOOL(WINAPI*)(HANDLE);
    if (auto fn = reinterpret_cast<SetCtx>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetProcessDpiAwarenessContext")))
        fn(reinterpret_cast<HANDLE>(-4));  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

    int argc = 0;
    LPWSTR* argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    std::wstring file, selftest;
    for (int i = 1; i < argc; ++i) {
        std::wstring a = argv[i];
        if (a == L"--selftest" && i + 1 < argc) selftest = argv[++i];
        else if (a == L"--version") {
            AttachConsole(ATTACH_PARENT_PROCESS);
            std::printf("CommonPDF %s\n", COMMONPDF_VERSION);
            return 0;
        } else if (!a.empty() && a[0] != L'-') {
            wchar_t full[MAX_PATH * 4] = {0};
            file = GetFullPathNameW(a.c_str(), MAX_PATH * 4, full, nullptr) ? full : a;
        }
    }
    LocalFree(argv);

    App app;
    if (!app.create(inst, file, selftest)) return 1;
    int code = app.run();
    CoUninitialize();
    return code;
}
