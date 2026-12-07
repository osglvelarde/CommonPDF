#include "PanelWindow.hpp"

#include "Log.hpp"
#include "WinFile.hpp"
#include "remediate/utf.hpp"

#include <objbase.h>

#include "WebView2.h"

#include <cstdio>

namespace remediate {

namespace {

const wchar_t kClassName[] = L"AcroRemediatePanel";
const wchar_t kRegKey[] = L"Software\\AcroRemediate\\Panel";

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

std::wstring widen(const std::string& utf8) {
    std::u16string u = utf::utf8ToUtf16(utf8);
    return std::wstring(u.begin(), u.end());
}

std::string narrow(const wchar_t* w) {
    if (!w) return std::string();
    size_t n = wcslen(w);
    return utf::utf16ToUtf8(reinterpret_cast<const char16_t*>(w), n);
}

std::string hr(HRESULT h) {
    char buf[16];
    std::snprintf(buf, sizeof buf, "0x%08lx", static_cast<unsigned long>(h));
    return buf;
}

std::wstring moduleDir(HINSTANCE inst) {
    wchar_t path[MAX_PATH * 2] = {0};
    GetModuleFileNameW(inst, path, MAX_PATH * 2);
    std::wstring p(path);
    size_t slash = p.find_last_of(L"\\/");
    return slash == std::wstring::npos ? std::wstring() : p.substr(0, slash);
}

bool loadPlacement(RECT& r) {
    HKEY key;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, kRegKey, 0, KEY_READ, &key) != ERROR_SUCCESS) return false;
    DWORD vals[4] = {0};
    const wchar_t* names[4] = {L"Left", L"Top", L"Right", L"Bottom"};
    bool ok = true;
    for (int i = 0; i < 4; ++i) {
        DWORD size = sizeof(DWORD);
        if (RegQueryValueExW(key, names[i], nullptr, nullptr, reinterpret_cast<BYTE*>(&vals[i]), &size) != ERROR_SUCCESS) ok = false;
    }
    RegCloseKey(key);
    if (!ok) return false;
    r = {static_cast<LONG>(vals[0]), static_cast<LONG>(vals[1]), static_cast<LONG>(vals[2]), static_cast<LONG>(vals[3])};
    if (r.right - r.left < 200 || r.bottom - r.top < 200) return false;
    RECT virt = {GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN),
                 GetSystemMetrics(SM_XVIRTUALSCREEN) + GetSystemMetrics(SM_CXVIRTUALSCREEN),
                 GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN)};
    RECT inter;
    return IntersectRect(&inter, &r, &virt) != 0;
}

void savePlacement(HWND hwnd) {
    WINDOWPLACEMENT wp{sizeof(wp)};
    if (!GetWindowPlacement(hwnd, &wp)) return;
    HKEY key;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, kRegKey, 0, nullptr, 0, KEY_WRITE, nullptr, &key, nullptr) != ERROR_SUCCESS) return;
    const RECT& r = wp.rcNormalPosition;
    DWORD vals[4] = {static_cast<DWORD>(r.left), static_cast<DWORD>(r.top), static_cast<DWORD>(r.right), static_cast<DWORD>(r.bottom)};
    const wchar_t* names[4] = {L"Left", L"Top", L"Right", L"Bottom"};
    for (int i = 0; i < 4; ++i)
        RegSetValueExW(key, names[i], 0, REG_DWORD, reinterpret_cast<const BYTE*>(&vals[i]), sizeof(DWORD));
    RegCloseKey(key);
}

}  // namespace

bool PanelWindow::create(HINSTANCE instance, HWND owner, const std::wstring& htmlPath, MessageHandler onMessage) {
    instance_ = instance;
    owner_ = owner;
    htmlPath_ = htmlPath;
    onMessage_ = std::move(onMessage);

    WNDCLASSEXW wc{sizeof(wc)};
    wc.lpfnWndProc = &PanelWindow::wndProc;
    wc.hInstance = instance;
    wc.lpszClassName = kClassName;
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    wc.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    RegisterClassExW(&wc);

    hwnd_ = CreateWindowExW(WS_EX_TOOLWINDOW, kClassName, L"Remediate", WS_OVERLAPPEDWINDOW & ~WS_MINIMIZEBOX,
                            CW_USEDEFAULT, CW_USEDEFAULT, 420, 720, owner, nullptr, instance, this);
    if (!hwnd_) {
        log::error("CreateWindowExW failed: " + std::to_string(GetLastError()));
        return false;
    }
    startWebView();
    return true;
}

void PanelWindow::startWebView() {
    std::wstring loaderPath = moduleDir(instance_) + L"\\WebView2Loader.dll";
    loader_ = LoadLibraryW(loaderPath.c_str());
    if (!loader_) loader_ = LoadLibraryW(L"WebView2Loader.dll");
    if (!loader_) {
        lastError_ = "WebView2Loader.dll was not found next to the plug-in. Reinstall the plug-in.";
        log::error(lastError_);
        InvalidateRect(hwnd_, nullptr, TRUE);
        return;
    }
    using CreateEnvFn = HRESULT(STDAPICALLTYPE*)(PCWSTR, PCWSTR, ICoreWebView2EnvironmentOptions*,
                                                 ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler*);
    auto createEnv = reinterpret_cast<CreateEnvFn>(GetProcAddress(loader_, "CreateCoreWebView2EnvironmentWithOptions"));
    if (!createEnv) {
        lastError_ = "WebView2Loader.dll is damaged (entry point missing).";
        log::error(lastError_);
        return;
    }

    std::wstring userData = log::dataDir() + L"\\WebView2";
    auto* envHandler = new Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, HRESULT, ICoreWebView2Environment*>(
        IID_ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler, [this](HRESULT result, ICoreWebView2Environment* env) -> HRESULT {
            if (FAILED(result) || !env) {
                lastError_ = "Microsoft Edge WebView2 Runtime is not available (" + hr(result) +
                             "). Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703";
                log::error(lastError_);
                InvalidateRect(hwnd_, nullptr, TRUE);
                return S_OK;
            }
            env_ = env;
            env_->AddRef();
            auto* ctlHandler = new Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler, HRESULT, ICoreWebView2Controller*>(
                IID_ICoreWebView2CreateCoreWebView2ControllerCompletedHandler,
                [this](HRESULT r2, ICoreWebView2Controller* controller) -> HRESULT {
                    if (FAILED(r2) || !controller) {
                        lastError_ = "Could not create the panel browser (" + hr(r2) + ").";
                        log::error(lastError_);
                        InvalidateRect(hwnd_, nullptr, TRUE);
                        return S_OK;
                    }
                    onControllerCreated(controller);
                    return S_OK;
                });
            HRESULT h = env_->CreateCoreWebView2Controller(hwnd_, ctlHandler);
            ctlHandler->Release();
            if (FAILED(h)) log::error("CreateCoreWebView2Controller: " + hr(h));
            return S_OK;
        });
    HRESULT h = createEnv(nullptr, userData.c_str(), nullptr, envHandler);
    envHandler->Release();
    if (FAILED(h)) {
        lastError_ = "Microsoft Edge WebView2 Runtime is not available (" + hr(h) +
                     "). Install it from https://go.microsoft.com/fwlink/p/?LinkId=2124703";
        log::error(lastError_);
        InvalidateRect(hwnd_, nullptr, TRUE);
    }
}

void PanelWindow::onControllerCreated(ICoreWebView2Controller* controller) {
    controller_ = controller;
    controller_->AddRef();
    controller_->get_CoreWebView2(&webview_);
    if (!webview_) {
        log::error("get_CoreWebView2 returned null");
        return;
    }

    ICoreWebView2Settings* settings = nullptr;
    if (SUCCEEDED(webview_->get_Settings(&settings)) && settings) {
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_IsZoomControlEnabled(FALSE);
        settings->put_AreDevToolsEnabled(TRUE);
        ICoreWebView2Settings3* s3 = nullptr;
        if (SUCCEEDED(settings->QueryInterface(IID_ICoreWebView2Settings3, reinterpret_cast<void**>(&s3))) && s3) {
            // Lets the panel own Ctrl+F, Ctrl+R, F5, etc. instead of the browser.
            s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
            s3->Release();
        }
        settings->Release();
    }

    EventRegistrationToken token;
    auto* msgHandler = new Callback<ICoreWebView2WebMessageReceivedEventHandler, ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs*>(
        IID_ICoreWebView2WebMessageReceivedEventHandler,
        [this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
            LPWSTR raw = nullptr;
            if (SUCCEEDED(args->TryGetWebMessageAsString(&raw)) && raw) {
                std::string msg = narrow(raw);
                CoTaskMemFree(raw);
                if (onMessage_) onMessage_(msg);
            }
            return S_OK;
        });
    webview_->add_WebMessageReceived(msgHandler, &token);
    msgHandler->Release();

    auto* navHandler = new Callback<ICoreWebView2NavigationCompletedEventHandler, ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs*>(
        IID_ICoreWebView2NavigationCompletedEventHandler,
        [](ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args) -> HRESULT {
            BOOL ok = FALSE;
            args->get_IsSuccess(&ok);
            if (!ok) {
                COREWEBVIEW2_WEB_ERROR_STATUS status;
                args->get_WebErrorStatus(&status);
                log::error("Panel navigation failed, status " + std::to_string(static_cast<int>(status)));
            }
            return S_OK;
        });
    webview_->add_NavigationCompleted(navHandler, &token);
    navHandler->Release();

    auto* failHandler = new Callback<ICoreWebView2ProcessFailedEventHandler, ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs*>(
        IID_ICoreWebView2ProcessFailedEventHandler, [this](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) -> HRESULT {
            COREWEBVIEW2_PROCESS_FAILED_KIND kind;
            args->get_ProcessFailedKind(&kind);
            log::error("Panel browser process failed, kind " + std::to_string(static_cast<int>(kind)));
            ready_ = false;
            if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED && webview_) webview_->Reload();
            return S_OK;
        });
    webview_->add_ProcessFailed(failHandler, &token);
    failHandler->Release();

    resize();

    std::string html;
    if (!readFile(htmlPath_, html)) {
        lastError_ = "Panel file not found: " + narrow(htmlPath_.c_str());
        log::error(lastError_);
        webview_->NavigateToString(L"<p style='font-family:sans-serif'>Panel files are missing. Reinstall the plug-in.</p>");
        return;
    }
    HRESULT h = webview_->NavigateToString(widen(html).c_str());
    if (FAILED(h)) log::error("NavigateToString: " + hr(h));
    log::info("Panel browser created");
}

void PanelWindow::destroy() {
    if (hwnd_) savePlacement(hwnd_);
    if (controller_) {
        controller_->Close();
        controller_->Release();
        controller_ = nullptr;
    }
    if (webview_) { webview_->Release(); webview_ = nullptr; }
    if (env_) { env_->Release(); env_ = nullptr; }
    if (hwnd_) {
        SetWindowLongPtrW(hwnd_, GWLP_USERDATA, 0);
        DestroyWindow(hwnd_);
        hwnd_ = nullptr;
    }
    ready_ = false;
    pending_.clear();
}

void PanelWindow::placeNextToOwner() {
    if (placed_) return;
    placed_ = true;
    RECT saved;
    if (loadPlacement(saved)) {
        SetWindowPos(hwnd_, nullptr, saved.left, saved.top, saved.right - saved.left, saved.bottom - saved.top, SWP_NOZORDER | SWP_NOACTIVATE);
        return;
    }
    RECT r;
    if (!owner_ || !GetWindowRect(owner_, &r)) return;
    int w = 420;
    int h = (r.bottom - r.top) - 200;
    if (h < 420) h = 420;
    SetWindowPos(hwnd_, nullptr, r.right - w - 24, r.top + 150, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
}

void PanelWindow::show(bool focus) {
    if (!hwnd_) return;
    placeNextToOwner();
    ShowWindow(hwnd_, focus ? SW_SHOW : SW_SHOWNOACTIVATE);
    if (focus) {
        SetForegroundWindow(hwnd_);
        focusWeb();
    }
}

void PanelWindow::hide() {
    if (!hwnd_) return;
    savePlacement(hwnd_);
    ShowWindow(hwnd_, SW_HIDE);
}

bool PanelWindow::visible() const { return hwnd_ && IsWindowVisible(hwnd_); }

void PanelWindow::focusWeb() {
    if (controller_) controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
}

void PanelWindow::post(const std::string& utf8Json) {
    std::wstring w = widen(utf8Json);
    if (!ready_ || !webview_) {
        if (pending_.size() < 256) pending_.push_back(std::move(w));
        return;
    }
    HRESULT h = webview_->PostWebMessageAsJson(w.c_str());
    if (FAILED(h)) log::error("PostWebMessageAsJson: " + hr(h));
}

void PanelWindow::markReady() {
    ready_ = true;
    std::vector<std::wstring> queued;
    queued.swap(pending_);
    for (const std::wstring& w : queued)
        if (webview_) webview_->PostWebMessageAsJson(w.c_str());
}

void PanelWindow::resize() {
    if (!controller_ || !hwnd_) return;
    RECT r;
    GetClientRect(hwnd_, &r);
    controller_->put_Bounds(r);
}

LRESULT CALLBACK PanelWindow::wndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_NCCREATE) {
        auto* cs = reinterpret_cast<CREATESTRUCTW*>(lp);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(cs->lpCreateParams));
    }
    auto* self = reinterpret_cast<PanelWindow*>(GetWindowLongPtrW(hwnd, GWLP_USERDATA));
    if (self) {
        switch (msg) {
            case WM_SIZE:
                self->resize();
                return 0;
            case WM_MOVE:
                if (self->controller_) self->controller_->NotifyParentWindowPositionChanged();
                return 0;
            case WM_ACTIVATE:
                if (LOWORD(wp) != WA_INACTIVE) self->focusWeb();
                return 0;
            case WM_CLOSE:
                self->hide();
                return 0;
            case WM_DPICHANGED: {
                auto* r = reinterpret_cast<RECT*>(lp);
                SetWindowPos(hwnd, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
                return 0;
            }
            case WM_PAINT:
                if (!self->lastError_.empty() && !self->controller_) {
                    PAINTSTRUCT ps;
                    HDC dc = BeginPaint(hwnd, &ps);
                    RECT rc;
                    GetClientRect(hwnd, &rc);
                    InflateRect(&rc, -16, -16);
                    std::wstring text = widen(self->lastError_);
                    DrawTextW(dc, text.c_str(), -1, &rc, DT_WORDBREAK);
                    EndPaint(hwnd, &ps);
                    return 0;
                }
                break;
        }
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

}  // namespace remediate
