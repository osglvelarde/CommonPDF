#include "PIHeaders.h"

#include "AcroGuard.hpp"
#include "Log.hpp"
#include "PanelWindow.hpp"
#include "StructTree.hpp"
#include "WinFile.hpp"
#include "remediate/json.hpp"

#include <shellapi.h>

#include <algorithm>
#include <cstring>
#include <stdexcept>
#include <unordered_map>
#include <unordered_set>

#ifndef REMEDIATE_VERSION
#define REMEDIATE_VERSION "0.1.0"
#endif

using namespace remediate;

extern HINSTANCE gHINSTANCE;

namespace {

struct App {
    StructTree tree;
    PanelWindow panel;
    bool panelCreated = false;
    bool docSent = false;
    bool tagMode = false;
    CosID selected = 0;
    std::vector<PageRect> rects;
    std::unordered_set<std::string> chords;
    std::unordered_map<ASInt32, ASFixedRect> cropBoxes;
    DWORD lastToggleTick = 0;
    int keyLogBudget = 300;
    LARGE_INTEGER freq{};
};

App* gApp = nullptr;

double nowMs() {
    LARGE_INTEGER t;
    QueryPerformanceCounter(&t);
    return static_cast<double>(t.QuadPart) * 1000.0 / static_cast<double>(gApp->freq.QuadPart);
}

std::wstring moduleDir() {
    wchar_t path[MAX_PATH * 2] = {0};
    GetModuleFileNameW(gHINSTANCE, path, MAX_PATH * 2);
    std::wstring p(path);
    size_t slash = p.find_last_of(L"\\/");
    return slash == std::wstring::npos ? std::wstring() : p.substr(0, slash);
}

AVPageView frontPageView() {
    AVPageView pv = nullptr;
    guarded([&] {
        AVDoc d = AVAppGetActiveDoc();
        if (d) pv = AVDocGetPageView(d);
    });
    return pv;
}

void invalidateView() {
    AVPageView pv = frontPageView();
    if (pv) guarded([&] { AVPageViewInvalidateRect(pv, nullptr); });
}

void handleMessage(const std::string& raw);

bool ensurePanel() {
    if (gApp->panelCreated) return true;
    HWND owner = nullptr;
    guarded([&] { owner = WinAppGetModelessParent(); });
    std::wstring html = moduleDir() + L"\\panel\\index.html";
    gApp->panelCreated = gApp->panel.create(gHINSTANCE, owner, html, handleMessage);
    return gApp->panelCreated;
}

void sendDocument() {
    double t0 = nowMs();
    std::string doc = gApp->tree.exportDocument();
    double ms = nowMs() - t0;
    log::info("Exported tag tree: " + std::to_string(doc.size()) + " bytes in " + std::to_string(static_cast<int>(ms)) + " ms");
    gApp->panel.post(doc);
    gApp->docSent = true;
}

void sendMode() {
    json::Writer w;
    w.beginObject().key("type").value("mode").key("tagMode").value(gApp->tagMode).endObject();
    gApp->panel.post(w.str());
}

void showPanel(bool focus) {
    if (!ensurePanel()) return;
    gApp->panel.show(focus);
    if (!gApp->docSent) sendDocument();
}

void attachFrontDoc() {
    AVDoc d = nullptr;
    guarded([&] { d = AVAppGetActiveDoc(); });
    if (d == gApp->tree.avDoc() && gApp->tree.attached()) return;
    gApp->tree.attach(d);
    gApp->selected = 0;
    gApp->rects.clear();
    gApp->cropBoxes.clear();
    gApp->docSent = false;
    if (gApp->panelCreated && gApp->panel.visible()) sendDocument();
}

void setTagMode(bool on) {
    DWORD now = GetTickCount();
    gApp->lastToggleTick = now;
    if (gApp->tagMode == on) return;
    gApp->tagMode = on;
    log::info(std::string("Tag Mode ") + (on ? "on" : "off"));
    if (on) {
        attachFrontDoc();
        showPanel(false);
    }
    sendMode();
}

void toggleTagMode() {
    // A menu shortcut and the page-view key handler can both fire for one press.
    if (GetTickCount() - gApp->lastToggleTick < 250) return;
    setTagMode(!gApp->tagMode);
}

void togglePanel() {
    if (GetTickCount() - gApp->lastToggleTick < 250) return;
    gApp->lastToggleTick = GetTickCount();
    attachFrontDoc();
    if (gApp->panelCreated && gApp->panel.visible()) gApp->panel.hide();
    else showPanel(true);
}

ASFixedRect cropBoxOf(ASInt32 page) {
    auto it = gApp->cropBoxes.find(page);
    if (it != gApp->cropBoxes.end()) return it->second;
    ASFixedRect r{};
    PDDoc pd = gApp->tree.pdDoc();
    guarded([&] {
        PDPage p = PDDocAcquirePage(pd, page);
        PDPageGetCropBox(p, &r);
        PDPageRelease(p);
    });
    gApp->cropBoxes[page] = r;
    return r;
}

bool deviceRectFor(AVPageView pv, const PageRect& pr, AVDevRect& out) {
    ASFixedRect r = pr.rect;
    return guarded([&] {
               PDPageNumber old = AVPageViewSetPageNum(pv, pr.page);
               AVPageViewRectToDevice(pv, &r, &out);
               AVPageViewSetPageNum(pv, old);
           }) == 0;
}

void scrollToSelection() {
    if (gApp->rects.empty()) return;
    AVPageView pv = frontPageView();
    if (!pv) return;
    const PageRect& first = gApp->rects.front();
    ASBool visible = false;
    guarded([&] { visible = AVPageViewPageNumIsVisible(pv, first.page); });
    if (!visible) guarded([&] { AVPageViewGoTo(pv, first.page); });
    AVDevRect dev, aperture;
    if (!deviceRectFor(pv, first, dev)) return;
    guarded([&] { AVPageViewGetAperture(pv, &aperture); });
    bool inside = dev.left >= aperture.left && dev.right <= aperture.right && dev.top >= aperture.top && dev.bottom <= aperture.bottom;
    if (!inside) guarded([&] { AVPageViewScrollToRect(pv, &dev, false, true, 24); });
}

void select(CosID id, bool scroll) {
    gApp->selected = id;
    gApp->rects = id ? gApp->tree.contentRects(id) : std::vector<PageRect>();
    if (scroll) scrollToSelection();
    invalidateView();
}

void reply(int64_t req, bool ok, const std::string& error, double ms, const std::vector<CosID>& changed) {
    json::Writer w;
    w.beginObject().key("type").value("done").key("req").value(req).key("ok").value(ok).key("ms").value(ms);
    if (!error.empty()) w.key("error").value(error);
    w.key("nodes").beginArray();
    for (CosID id : changed) w.raw(gApp->tree.exportNode(id));
    w.endArray().endObject();
    gApp->panel.post(w.str());
}

std::string readKeymapOverride() {
    std::string text;
    if (!readFile(log::dataDir() + L"\\keymap.json", text)) return std::string();
    try {
        json::Value v = json::parse(text);
        if (!v.isObject()) throw std::runtime_error("not an object");
    } catch (const std::exception& e) {
        log::error(std::string("keymap.json ignored: ") + e.what());
        return std::string();
    }
    return text;
}

void focusAcrobat() {
    HWND frame = nullptr;
    guarded([&] { frame = WinAppGetModelessParent(); });
    if (frame) SetForegroundWindow(frame);
}

void handleMessage(const std::string& raw) {
    json::Value msg;
    try {
        msg = json::parse(raw);
    } catch (const std::exception& e) {
        log::error(std::string("Bad message from panel: ") + e.what());
        return;
    }
    const std::string& cmd = msg["cmd"].asString();
    int64_t req = msg["req"].asInt();
    double t0 = nowMs();

    if (cmd == "ready") {
        gApp->panel.markReady();
        json::Writer w;
        w.beginObject().key("type").value("hello").key("version").value(REMEDIATE_VERSION).key("host").value("acrobat");
        w.key("tagMode").value(gApp->tagMode);
        std::string km = readKeymapOverride();
        w.key("keymap");
        if (km.empty()) w.null(); else w.raw(km);
        w.endObject();
        gApp->panel.post(w.str());
        attachFrontDoc();
        sendDocument();
        if (gApp->selected) {
            json::Writer s;
            s.beginObject().key("type").value("select").key("id").value(static_cast<int64_t>(gApp->selected)).endObject();
            gApp->panel.post(s.str());
        }
    } else if (cmd == "keys") {
        gApp->chords.clear();
        for (const json::Value& c : msg["chords"].items()) gApp->chords.insert(c.asString());
    } else if (cmd == "select") {
        select(static_cast<CosID>(msg["id"].asInt()), msg["scroll"].asBool(true));
    } else if (cmd == "setType") {
        std::vector<CosID> changed;
        std::string err;
        bool ok = true;
        for (const json::Value& v : msg["ids"].items()) {
            CosID id = static_cast<CosID>(v.asInt());
            if (gApp->tree.setType(id, msg["value"].asString(), err)) changed.push_back(id);
            else ok = false;
        }
        reply(req, ok, err, nowMs() - t0, changed);
    } else if (cmd == "setText") {
        CosID id = static_cast<CosID>(msg["id"].asInt());
        std::string err;
        bool ok = gApp->tree.setText(id, msg["field"].asString(), msg["value"].asString(), err);
        reply(req, ok, err, nowMs() - t0, ok ? std::vector<CosID>{id} : std::vector<CosID>{});
    } else if (cmd == "move") {
        CosID id = static_cast<CosID>(msg["id"].asInt());
        std::string err;
        bool ok = gApp->tree.moveTo(id, static_cast<CosID>(msg["parent"].asInt()), static_cast<CosID>(msg["before"].asInt()), err);
        reply(req, ok, err, nowMs() - t0, {});
        if (ok && id == gApp->selected) invalidateView();
    } else if (cmd == "tagMode") {
        gApp->lastToggleTick = 0;
        setTagMode(msg["on"].asBool());
    } else if (cmd == "focusPage") {
        focusAcrobat();
    } else if (cmd == "focusPanel") {
        showPanel(true);
    } else if (cmd == "refresh") {
        gApp->tree.clearPageCache();
        AVDoc d = gApp->tree.avDoc();
        gApp->tree.attach(d);
        sendDocument();
        if (gApp->selected) select(gApp->selected, false);
    } else if (cmd == "openLogFolder") {
        ShellExecuteW(nullptr, L"open", log::dataDir().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    } else if (cmd == "log") {
        log::info("panel: " + msg["text"].asString());
    } else {
        log::error("Unknown panel command: " + cmd);
    }
}

std::string chordFor(AVKeyCode key, AVFlagBits16 flags) {
    bool shift = flags & AV_SHIFT;
    bool ctrl = flags & (AV_COMMAND | AV_CONTROL);
    bool alt = flags & AV_OPTION;
    std::string base;
    bool letterLike = false;
    if (ctrl && key >= 1 && key <= 26) { base = std::string(1, static_cast<char>('a' + key - 1)); letterLike = true; }
    else if (key == ASKEY_ARROW_U) base = "up";
    else if (key == ASKEY_ARROW_D) base = "down";
    else if (key == ASKEY_ARROW_L) base = "left";
    else if (key == ASKEY_ARROW_R) base = "right";
    else if (key == ASKEY_ESCAPE) base = "escape";
    else if (key == ASKEY_ENTER) base = "enter";
    else if (key == ASKEY_TAB) base = "tab";
    else if (key == ASKEY_SPACE) base = "space";
    else if (key == ASKEY_BACKSPACE) base = "backspace";
    else if (key == ASKEY_RIGHT_DELETE) base = "delete";
    else if ((key >= 'a' && key <= 'z') || (key >= 'A' && key <= 'Z')) {
        base = std::string(1, static_cast<char>(key | 0x20));
        letterLike = true;
        if (key >= 'A' && key <= 'Z' && !ctrl) shift = true;
    } else if (key > 32 && key < 127) {
        // Punctuation already reflects Shift/AltGr on the user's layout, so the
        // character itself is the chord ("?" not "shift+/").
        if (ctrl && alt) { ctrl = false; alt = false; }
        shift = false;
        base = std::string(1, static_cast<char>(key));
    } else {
        return std::string();
    }
    if (!letterLike && base.size() == 1) shift = false;
    std::string chord;
    if (ctrl) chord += "ctrl+";
    if (alt) chord += "alt+";
    if (shift) chord += "shift+";
    return chord + base;
}

ACCB1 ASBool ACCB2 onPageViewKeyDown(AVPageView pv, AVKeyCode key, AVFlagBits16 flags, void*) {
    std::string chord = chordFor(key, flags);
    if (gApp->tagMode && gApp->keyLogBudget > 0) {
        --gApp->keyLogBudget;
        log::info("key code=" + std::to_string(key) + " flags=" + std::to_string(flags) + " chord=" + chord);
    }
    if (chord == "ctrl+alt+t") { toggleTagMode(); return true; }
    if (chord == "ctrl+alt+p") { togglePanel(); return true; }
    if (!gApp->tagMode || chord.empty()) return false;
    if (chord == "escape") { setTagMode(false); return true; }
    if (!gApp->chords.count(chord)) return false;
    AVDoc d = nullptr;
    guarded([&] { d = AVPageViewGetAVDoc(pv); });
    if (d != gApp->tree.avDoc()) attachFrontDoc();
    json::Writer w;
    w.beginObject().key("type").value("key").key("chord").value(chord).endObject();
    gApp->panel.post(w.str());
    return true;
}

ACCB1 ASBool ACCB2 onPageViewClick(AVPageView pv, AVDevCoord x, AVDevCoord y, AVFlagBits16, AVTCount, void*) {
    if (!gApp->tagMode || !gApp->tree.attached()) return false;
    PDPageNumber first = 0, last = -1;
    guarded([&] {
        first = AVPageViewGetFirstVisiblePageNum(pv);
        last = AVPageViewGetLastVisiblePageNum(pv);
    });
    for (PDPageNumber p = first; p <= last && p >= 0; ++p) {
        ASFixedPoint pt{};
        if (guarded([&] {
                PDPageNumber old = AVPageViewSetPageNum(pv, p);
                AVPageViewDevicePointToPage(pv, x, y, &pt);
                AVPageViewSetPageNum(pv, old);
            }))
            continue;
        ASFixedRect crop = cropBoxOf(p);
        ASFixed l = std::min(crop.left, crop.right), r = std::max(crop.left, crop.right);
        ASFixed b = std::min(crop.bottom, crop.top), t = std::max(crop.bottom, crop.top);
        if (pt.h < l || pt.h > r || pt.v < b || pt.v > t) continue;
        CosID id = gApp->tree.hitTest(p, pt);
        if (!id) return false;
        select(id, false);
        json::Writer w;
        w.beginObject().key("type").value("select").key("id").value(static_cast<int64_t>(id)).endObject();
        gApp->panel.post(w.str());
        return true;
    }
    return false;
}

ACCB1 void ACCB2 onPageViewDraw(AVPageView pv, AVDevRect*, void*) {
    if (!gApp || gApp->rects.empty()) return;
    AVDoc d = nullptr;
    guarded([&] { d = AVPageViewGetAVDoc(pv); });
    if (d != gApp->tree.avDoc()) return;
    PDColorValueRec magenta{};
    magenta.space = PDDeviceRGB;
    magenta.value[0] = fixedOne;
    magenta.value[1] = 0;
    magenta.value[2] = fixedOne;
    guarded([&] { AVPageViewSetColor(pv, &magenta); });
    for (const PageRect& pr : gApp->rects) {
        ASBool visible = false;
        guarded([&] { visible = AVPageViewPageNumIsVisible(pv, pr.page); });
        if (!visible) continue;
        AVDevRect dev;
        if (!deviceRectFor(pv, pr, dev)) continue;
        guarded([&] { AVPageViewDrawRectOutline(pv, &dev, 2, nullptr, 0); });
    }
}

ACCB1 void ACCB2 onFrontDocChanged(AVDoc, void*) { attachFrontDoc(); }

ACCB1 void ACCB2 onDocWillClose(AVDoc doc, void*) {
    if (doc != gApp->tree.avDoc()) return;
    gApp->tree.detach();
    gApp->selected = 0;
    gApp->rects.clear();
    gApp->cropBoxes.clear();
    gApp->docSent = false;
    if (gApp->panelCreated) sendDocument();
}

ACCB1 void ACCB2 menuTogglePanel(void*) { togglePanel(); }
ACCB1 void ACCB2 menuToggleTagMode(void*) { toggleTagMode(); }
ACCB1 ASBool ACCB2 menuTagModeMarked(void*) { return gApp && gApp->tagMode; }
ACCB1 void ACCB2 menuRefresh(void*) {
    gApp->tree.attach(nullptr);
    attachFrontDoc();
    if (gApp->panelCreated) sendDocument();
}
ACCB1 void ACCB2 menuShortcuts(void*) {
    showPanel(true);
    gApp->panel.post(R"({"type":"command","name":"help"})");
}
ACCB1 void ACCB2 menuOpenLog(void*) {
    ShellExecuteW(nullptr, L"open", log::dataDir().c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}
ACCB1 void ACCB2 menuAbout(void*) {
    AVAlertNote("Remediate " REMEDIATE_VERSION " (test version)\n\n"
                "Ctrl+Alt+P  show or hide the Remediation panel\n"
                "Ctrl+Alt+T  turn Tag Mode on or off\n"
                "Esc         leave Tag Mode");
}

void addItem(AVMenu menu, const char* title, const char* name, char shortcut, AVFlagBits16 flags, AVExecuteProc proc,
             AVComputeMarkedProc marked = nullptr) {
    AVMenuItem item = AVMenuItemNew(title, name, nullptr, false, shortcut, flags, nullptr, gExtensionID);
    AVMenuItemSetExecuteProc(item, ASCallbackCreateProto(AVExecuteProc, proc), nullptr);
    if (marked) AVMenuItemSetComputeMarkedProc(item, ASCallbackCreateProto(AVComputeMarkedProc, marked), nullptr);
    AVMenuAddMenuItem(menu, item, APPEND_MENUITEM);
    AVMenuItemRelease(item);
}

void buildMenus() {
    AVMenubar bar = AVAppGetMenubar();
    if (!bar) return;
    AVMenu menu = AVMenuNew("Re&mediate", "RMDT:RemediateMenu", gExtensionID);
    const AVFlagBits16 ctrlAlt = AV_COMMAND | AV_OPTION;
    addItem(menu, "Remediation &Panel", "RMDT:Panel", 'P', ctrlAlt, &menuTogglePanel);
    addItem(menu, "&Tag Mode", "RMDT:TagMode", 'T', ctrlAlt, &menuToggleTagMode, &menuTagModeMarked);
    addItem(menu, "&Reload Tag Tree", "RMDT:Refresh", NO_SHORTCUT, 0, &menuRefresh);
    addItem(menu, "&Keyboard Shortcuts", "RMDT:Shortcuts", NO_SHORTCUT, 0, &menuShortcuts);
    addItem(menu, "Open &Log Folder", "RMDT:Log", NO_SHORTCUT, 0, &menuOpenLog);
    addItem(menu, "&About Remediate", "RMDT:About", NO_SHORTCUT, 0, &menuAbout);
    AVMenubarAddMenu(bar, menu, APPEND_MENU);
    AVMenuRelease(menu);
}

}  // namespace

ACCB1 ASBool ACCB2 PluginExportHFTs(void) { return true; }

ACCB1 ASBool ACCB2 PluginImportReplaceAndRegister(void) { return true; }

ACCB1 ASBool ACCB2 PluginInit(void) {
    log::init();
    log::info("Remediate " REMEDIATE_VERSION " loading");
    gApp = new App();
    QueryPerformanceFrequency(&gApp->freq);

    ASInt32 err = guarded([&] {
        buildMenus();
        AVAppRegisterForPageViewKeyDown(ASCallbackCreateProto(AVPageViewKeyDownProc, &onPageViewKeyDown), nullptr);
        AVAppRegisterForPageViewClicks(ASCallbackCreateProto(AVPageViewClickProc, &onPageViewClick), nullptr);
        AVAppRegisterForPageViewDrawing(ASCallbackCreateProto(AVPageViewDrawProc, &onPageViewDraw), nullptr);
        AVAppRegisterNotification(AVAppFrontDocDidChangeNSEL, gExtensionID,
                                  (void*)ASCallbackCreateNotification(AVAppFrontDocDidChange, &onFrontDocChanged), nullptr);
        AVAppRegisterNotification(AVDocWillCloseNSEL, gExtensionID,
                                  (void*)ASCallbackCreateNotification(AVDocWillClose, &onDocWillClose), nullptr);
    });
    if (err) {
        log::error("Init failed: " + errorString(err));
        return false;
    }
    log::info("Remediate loaded");
    return true;
}

ACCB1 ASBool ACCB2 PluginUnload(void) {
    if (gApp) {
        gApp->panel.destroy();
        delete gApp;
        gApp = nullptr;
    }
    log::info("Remediate unloaded");
    return true;
}

ASAtom GetExtensionName() { return ASAtomFromString("RMDT:Remediate"); }

ACCB1 ASBool ACCB2 PIHandshake(Uns32 handshakeVersion, void* handshakeData) {
    if (handshakeVersion != HANDSHAKE_V0200) return false;
    const char* product = static_cast<const char*>(ASGetConfiguration(ASAtomFromString("Product")));
    if (product && std::strcmp(product, "Reader") == 0) return false;

    auto* hs = static_cast<PIHandshakeData_V0200*>(handshakeData);
    hs->extensionName = GetExtensionName();
    hs->exportHFTsCallback = (void*)ASCallbackCreateProto(PIExportHFTsProcType, &PluginExportHFTs);
    hs->importReplaceAndRegisterCallback =
        (void*)ASCallbackCreateProto(PIImportReplaceAndRegisterProcType, &PluginImportReplaceAndRegister);
    hs->initCallback = (void*)ASCallbackCreateProto(PIInitProcType, &PluginInit);
    hs->unloadCallback = (void*)ASCallbackCreateProto(PIUnloadProcType, &PluginUnload);
    return true;
}
