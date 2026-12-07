// Document-level settings: Info/XMP, catalog flags, tab order, fonts, form
// fields, bookmarks and the role map.
#include "StructTree.hpp"

#include "AcroGuard.hpp"
#include "Log.hpp"
#include "remediate/utf.hpp"

#include <algorithm>

namespace remediate {

namespace {

ASAtom atom(const char* s) { return ASAtomFromString(s); }

const char* kUaNs = "http://www.aiim.org/pdfua/ns/id/";

std::string asTextToUtf8(ASText text) {
    if (!text) return std::string();
    ASUTF16Val* u = nullptr;
    guarded([&] { u = ASTextGetUnicodeCopy(text, kUTF16HostEndian); });
    if (!u) return std::string();
    size_t len = 0;
    while (u[len]) ++len;
    std::string out = utf::utf16ToUtf8(reinterpret_cast<const char16_t*>(u), len);
    guarded([&] { ASfree(u); });
    return out;
}

ASText utf8ToAsText(const std::string& s) {
    std::u16string u = utf::utf8ToUtf16(s);
    const ASUTF16Val* data = reinterpret_cast<const ASUTF16Val*>(u.data());
    ASTArraySize len = static_cast<ASTArraySize>(u.size());
    ASText t = nullptr;
    guarded([&] { t = ASTextFromSizedUnicode(data, kUTF16HostEndian, len); });
    return t;
}

struct FontEntry {
    std::string name;
    std::string subtype;
    bool embedded;
};

ACCB1 ASBool ACCB2 onFont(PDFont font, PDFontFlags*, void* client) {
    auto* list = static_cast<std::vector<FontEntry>*>(client);
    if (list->size() >= 2000) return false;
    char name[256] = {0};
    PDFontGetName(font, name, sizeof name - 1);
    ASAtom sub = PDFontGetSubtype(font);
    ASBool embedded = PDFontIsEmbedded(font);
    const char* subName = ASAtomGetString(sub);
    list->push_back({name, subName ? subName : "", embedded || sub == ASAtomFromString("Type3")});
    return true;
}

using RoleEntries = std::vector<std::pair<std::string, std::string>>;

ACCB1 ASBool ACCB2 onRole(CosObj key, CosObj value, void* client) {
    auto* out = static_cast<RoleEntries*>(client);
    if (CosObjGetType(value) != CosName || out->size() >= 500) return true;
    const char* k = ASAtomGetString(CosNameValue(key));
    const char* v = ASAtomGetString(CosNameValue(value));
    out->push_back({k ? k : "", v ? v : ""});
    return true;
}

struct FieldEntry {
    std::string name;
    std::string type;
    std::string tooltip;
    ASInt32 page;
};

}  // namespace

void StructTree::writeMeta(json::Writer& out) {
    out.beginObject();
    if (!pdDoc_) {
        out.endObject();
        return;
    }
    PDDoc pd = pdDoc_;
    CosDoc cd = cosDoc_;

    ASInt32 n = 0;
    guarded([&] { n = PDDocGetInfo(pd, "Title", nullptr, 0); });
    std::string title;
    if (n > 0 && n < 65536) {
        std::vector<char> buf(static_cast<size_t>(n) + 2, 0);
        char* raw = buf.data();
        ASInt32 cap = n + 1;
        guarded([&] { PDDocGetInfo(pd, "Title", raw, cap); });
        CosObj s = CosNewNull();
        guarded([&] { s = CosNewString(cd, false, raw, n); });
        title = cosText(s);
    }
    out.key("title").value(title);

    CosObj root = CosNewNull(), lang = CosNewNull();
    bool displayTitle = false, marked = false, suspects = false;
    guarded([&] {
        root = CosDocGetRoot(cd);
        lang = CosDictGet(root, atom("Lang"));
        CosObj vp = CosDictGet(root, atom("ViewerPreferences"));
        if (CosObjGetType(vp) == CosDict) {
            CosObj d = CosDictGet(vp, atom("DisplayDocTitle"));
            displayTitle = CosObjGetType(d) == CosBoolean && CosBooleanValue(d);
        }
        CosObj mi = CosDictGet(root, atom("MarkInfo"));
        if (CosObjGetType(mi) == CosDict) {
            CosObj m = CosDictGet(mi, atom("Marked"));
            marked = CosObjGetType(m) == CosBoolean && CosBooleanValue(m);
            CosObj s = CosDictGet(mi, atom("Suspects"));
            suspects = CosObjGetType(s) == CosBoolean && CosBooleanValue(s);
        }
    });
    out.key("lang").value(cosText(lang));
    out.key("displayDocTitle").value(displayTitle);
    out.key("marked").value(marked);
    out.key("suspects").value(suspects);

    ASText ns = utf8ToAsText(kUaNs), path = utf8ToAsText("part");
    ASText part = nullptr;
    guarded([&] { part = PDDocGetXAPMetadataProperty(pd, ns, path); });
    out.key("pdfua").value(asTextToUtf8(part));
    guarded([&] {
        if (part) ASTextDestroy(part);
        ASTextDestroy(ns);
        ASTextDestroy(path);
    });

    ASInt32 pages = 0;
    guarded([&] { pages = PDDocGetNumPages(pd); });
    std::vector<ASInt32> tabsMissing;
    struct Annot { ASInt32 page; std::string subtype; };
    std::vector<Annot> untaggedAnnots;
    for (ASInt32 p = 0; p < pages; ++p) {
        CosObj page = CosNewNull(), annots = CosNewNull();
        ASTArraySize count = 0;
        bool tabsS = false;
        guarded([&] {
            page = PDDocGetPageObjByNum(pd, p);
            annots = CosDictGet(page, atom("Annots"));
            if (CosObjGetType(annots) == CosArray) count = CosArrayLength(annots);
            CosObj tabs = CosDictGet(page, atom("Tabs"));
            tabsS = CosObjGetType(tabs) == CosName && CosNameValue(tabs) == atom("S");
        });
        bool hasVisible = false;
        for (ASTArraySize i = 0; i < count && untaggedAnnots.size() < 500; ++i) {
            const char* subtype = nullptr;
            bool tagged = false, hidden = false;
            guarded([&] {
                CosObj a = CosArrayGet(annots, i);
                if (CosObjGetType(a) != CosDict) return;
                CosObj st = CosDictGet(a, atom("Subtype"));
                if (CosObjGetType(st) == CosName) subtype = ASAtomGetString(CosNameValue(st));
                tagged = CosDictKnown(a, atom("StructParent"));
                CosObj f = CosDictGet(a, atom("F"));
                hidden = CosObjGetType(f) == CosInteger && (CosIntegerValue(f) & 2);
            });
            std::string st = subtype ? subtype : "";
            if (hidden || st == "Popup" || st == "PrinterMark" || st == "TrapNet") continue;
            hasVisible = true;
            if (!tagged) untaggedAnnots.push_back({p, st});
        }
        if (hasVisible && !tabsS) tabsMissing.push_back(p);
    }
    out.key("pages").value(static_cast<int64_t>(pages));
    out.key("tabsMissing").beginArray();
    for (ASInt32 p : tabsMissing) out.value(static_cast<int64_t>(p));
    out.endArray();
    out.key("untaggedAnnots").beginArray();
    for (const Annot& a : untaggedAnnots) out.beginObject().key("pg").value(static_cast<int64_t>(a.page)).key("subtype").value(a.subtype).endObject();
    out.endArray();

    // Form fields (fully qualified names).
    std::vector<FieldEntry> fields;
    std::vector<std::pair<CosObj, std::string>> stack;
    CosObj acro = CosNewNull(), list = CosNewNull();
    guarded([&] {
        acro = CosDictGet(root, atom("AcroForm"));
        if (CosObjGetType(acro) == CosDict) list = CosDictGet(acro, atom("Fields"));
    });
    ASTArraySize nf = 0;
    guarded([&] { if (CosObjGetType(list) == CosArray) nf = CosArrayLength(list); });
    for (ASTArraySize i = nf; i > 0; --i) {
        CosObj f = CosNewNull();
        guarded([&] { f = CosArrayGet(list, i - 1); });
        stack.push_back({f, std::string()});
    }
    int guardCount = 0;
    while (!stack.empty() && fields.size() < 1000 && ++guardCount < 20000) {
        auto [f, prefix] = stack.back();
        stack.pop_back();
        CosObj t = CosNewNull(), tu = CosNewNull(), ft = CosNewNull(), kids = CosNewNull(), pageRef = CosNewNull();
        bool isDict = false;
        guarded([&] {
            isDict = CosObjGetType(f) == CosDict;
            if (!isDict) return;
            t = CosDictGet(f, atom("T"));
            tu = CosDictGet(f, atom("TU"));
            ft = CosDictGet(f, atom("FT"));
            kids = CosDictGet(f, atom("Kids"));
            pageRef = CosDictGet(f, atom("P"));
        });
        if (!isDict) continue;
        std::string part = cosText(t);
        std::string name = part.empty() ? prefix : prefix.empty() ? part : prefix + "." + part;
        ASTArraySize nk = 0;
        bool kidFields = false;
        guarded([&] {
            if (CosObjGetType(kids) != CosArray) return;
            nk = CosArrayLength(kids);
            for (ASTArraySize k = 0; k < nk; ++k)
                if (CosDictKnown(CosArrayGet(kids, k), atom("T"))) kidFields = true;
        });
        if (kidFields) {
            for (ASTArraySize k = nk; k > 0; --k) {
                CosObj kid = CosNewNull();
                guarded([&] { kid = CosArrayGet(kids, k - 1); });
                stack.push_back({kid, name});
            }
            continue;
        }
        const char* type = nullptr;
        guarded([&] { if (CosObjGetType(ft) == CosName) type = ASAtomGetString(CosNameValue(ft)); });
        if (CosObjGetType(pageRef) == CosNull && nk > 0) guarded([&] { pageRef = CosDictGet(CosArrayGet(kids, 0), atom("P")); });
        fields.push_back({name, type ? type : "", cosText(tu), pageNumberOf(pageRef)});
    }
    out.key("fields").beginArray();
    for (const FieldEntry& f : fields) {
        out.beginObject().key("name").value(f.name).key("type").value(f.type).key("tu").value(f.tooltip);
        if (f.page >= 0) out.key("pg").value(static_cast<int64_t>(f.page));
        out.endObject();
    }
    out.endArray();

    ASInt32 bookmarks = 0;
    guarded([&] {
        PDBookmark b = PDDocGetBookmarkRoot(pd);
        bookmarks = PDBookmarkHasChildren(b) ? PDBookmarkGetCount(b) : 0;
    });
    out.key("bookmarks").value(static_cast<int64_t>(bookmarks < 0 ? -bookmarks : bookmarks));

    out.key("roleMap").beginObject();
    if (hasRoleMap_) {
        RoleEntries entries;
        CosObj rm = roleMap_;
        void* client = &entries;
        guarded([&] { if (CosObjGetType(rm) == CosDict) CosObjEnum(rm, &onRole, client); });
        for (auto& [k, v] : entries) out.key(k).value(v);
    }
    out.endObject();
    out.endObject();
}

bool StructTree::setMeta(const json::Value& msg, std::string& err) {
    if (!pdDoc_) { err = "No document"; return false; }
    PDDoc pd = pdDoc_;
    CosDoc cd = cosDoc_;
    ASInt32 e = 0;
    if (msg["title"].isString()) {
        std::u16string u = utf::utf8ToUtf16(msg["title"].asString());
        std::string bytes("\xFE\xFF", 2);
        for (char16_t c : u) {
            bytes += static_cast<char>(c >> 8);
            bytes += static_cast<char>(c & 0xFF);
        }
        const char* data = bytes.data();
        ASInt32 len = static_cast<ASInt32>(bytes.size());
        e = guarded([&] { PDDocSetInfo(pd, "Title", data, len); });
        if (e) { err = "Title: " + errorString(e); return false; }
    }
    if (msg["lang"].isString()) {
        std::string lang = msg["lang"].asString();
        CosObj str = lang.empty() ? CosNewNull() : makeCosText(lang);
        bool remove = lang.empty();
        e = guarded([&] {
            CosObj root = CosDocGetRoot(cd);
            if (remove) { if (CosDictKnown(root, atom("Lang"))) CosDictRemove(root, atom("Lang")); }
            else CosDictPut(root, atom("Lang"), str);
        });
        if (e) { err = "Language: " + errorString(e); return false; }
    }
    auto setFlag = [&](const char* dictKey, const char* flag, bool on) {
        return guarded([&] {
            CosObj root = CosDocGetRoot(cd);
            CosObj d = CosDictGet(root, atom(dictKey));
            if (CosObjGetType(d) != CosDict) {
                d = CosNewDict(cd, false, 2);
                CosDictPut(root, atom(dictKey), d);
                d = CosDictGet(root, atom(dictKey));
            }
            CosDictPut(d, atom(flag), CosNewBoolean(cd, false, on));
        });
    };
    if (msg["displayDocTitle"].isBool() && (e = setFlag("ViewerPreferences", "DisplayDocTitle", msg["displayDocTitle"].asBool()))) {
        err = "Display title: " + errorString(e);
        return false;
    }
    if (msg["marked"].isBool() && (e = setFlag("MarkInfo", "Marked", msg["marked"].asBool()))) {
        err = "Marked: " + errorString(e);
        return false;
    }
    if (msg["pdfua"].isString() && !msg["pdfua"].asString().empty()) {
        ASText ns = utf8ToAsText(kUaNs), prefix = utf8ToAsText("pdfuaid"), path = utf8ToAsText("part"),
               value = utf8ToAsText(msg["pdfua"].asString());
        e = guarded([&] { PDDocSetXAPMetadataProperty(pd, ns, prefix, path, value); });
        guarded([&] {
            ASTextDestroy(ns);
            ASTextDestroy(prefix);
            ASTextDestroy(path);
            ASTextDestroy(value);
        });
        if (e) { err = "PDF/UA identifier: " + errorString(e); return false; }
    }
    if (msg["fixTabs"].asBool()) {
        ASInt32 pages = 0;
        guarded([&] { pages = PDDocGetNumPages(pd); });
        for (ASInt32 p = 0; p < pages; ++p) {
            e = guarded([&] {
                CosObj page = PDDocGetPageObjByNum(pd, p);
                CosDictPut(page, atom("Tabs"), CosNewName(cd, false, atom("S")));
            });
            if (e) { err = "Tab order: " + errorString(e); return false; }
        }
    }
    markDirty();
    return true;
}

void StructTree::writeFonts(json::Writer& out) {
    std::vector<FontEntry> fonts;
    ASInt32 pages = 0;
    PDDoc pd = pdDoc_;
    guarded([&] { pages = PDDocGetNumPages(pd); });
    if (pages > 0) {
        void* client = &fonts;
        ASInt32 e = guarded([&] { PDDocEnumFonts(pd, 0, pages - 1, &onFont, client, nullptr, nullptr); });
        if (e) log::error("PDDocEnumFonts: " + errorString(e));
    }
    std::sort(fonts.begin(), fonts.end(), [](const FontEntry& a, const FontEntry& b) { return a.name < b.name; });
    fonts.erase(std::unique(fonts.begin(), fonts.end(), [](const FontEntry& a, const FontEntry& b) { return a.name == b.name && a.embedded == b.embedded; }),
                fonts.end());
    out.beginArray();
    for (const FontEntry& f : fonts)
        out.beginObject().key("name").value(f.name).key("subtype").value(f.subtype).key("embedded").value(f.embedded).endObject();
    out.endArray();
}

bool StructTree::setRole(const std::string& from, const std::string& to, std::string& err) {
    if (!hasRoot_) { err = "Document is not tagged"; return false; }
    if (from.empty() || from.size() > 64) { err = "Missing tag name"; return false; }
    PDSRoleMap rm = roleMap_;
    PDSTreeRoot root = root_;
    ASInt32 e = 0;
    if (!hasRoleMap_) {
        if (to.empty()) return true;
        e = guarded([&] { PDSTreeRootCreateRoleMap(root, &rm); });
        if (e) { err = errorString(e); return false; }
        roleMap_ = rm;
        hasRoleMap_ = true;
    }
    ASAtom src = ASAtomFromString(from.c_str());
    ASAtom dst = to.empty() ? ASAtomNull : ASAtomFromString(to.c_str());
    e = guarded([&] {
        if (PDSRoleMapGetDirectMap(rm, src) != ASAtomNull) PDSRoleMapUnMapSrc(rm, src, false);
        if (dst != ASAtomNull) PDSRoleMapMap(rm, src, dst);
    });
    if (e) { err = errorString(e); return false; }
    markDirty();
    return true;
}

bool StructTree::setTooltip(const std::string& field, const std::string& value, std::string& err) {
    if (!pdDoc_) { err = "No document"; return false; }
    CosDoc cd = cosDoc_;
    CosObj list = CosNewNull();
    guarded([&] {
        CosObj acro = CosDictGet(CosDocGetRoot(cd), atom("AcroForm"));
        if (CosObjGetType(acro) == CosDict) list = CosDictGet(acro, atom("Fields"));
    });
    // Walk the qualified name one part at a time.
    std::vector<std::string> parts;
    size_t start = 0;
    while (true) {
        size_t dot = field.find('.', start);
        parts.push_back(field.substr(start, dot == std::string::npos ? std::string::npos : dot - start));
        if (dot == std::string::npos) break;
        start = dot + 1;
    }
    CosObj cur = CosNewNull();
    CosObj kids = list;
    for (const std::string& part : parts) {
        ASTArraySize n = 0;
        guarded([&] { if (CosObjGetType(kids) == CosArray) n = CosArrayLength(kids); });
        bool found = false;
        for (ASTArraySize i = 0; i < n && !found; ++i) {
            CosObj k = CosNewNull(), t = CosNewNull();
            guarded([&] {
                k = CosArrayGet(kids, i);
                t = CosDictGet(k, atom("T"));
            });
            if (cosText(t) == part) {
                cur = k;
                found = true;
            }
        }
        if (!found) { err = "Form field not found: " + field; return false; }
        guarded([&] { kids = CosDictGet(cur, atom("Kids")); });
    }
    CosObj str = value.empty() ? CosNewNull() : makeCosText(value);
    bool remove = value.empty();
    ASInt32 e = guarded([&] {
        if (remove) { if (CosDictKnown(cur, atom("TU"))) CosDictRemove(cur, atom("TU")); }
        else CosDictPut(cur, atom("TU"), str);
    });
    if (e) { err = errorString(e); return false; }
    markDirty();
    return true;
}

bool StructTree::setBookmarks(const json::Value& items, std::string& err) {
    if (!pdDoc_) { err = "No document"; return false; }
    PDDoc pd = pdDoc_;
    PDBookmark root{};
    ASInt32 e = guarded([&] {
        root = PDDocGetBookmarkRoot(pd);
        while (PDBookmarkHasChildren(root)) PDBookmarkDestroy(PDBookmarkGetFirstChild(root));
    });
    if (e) { err = errorString(e); return false; }
    std::vector<std::pair<int, PDBookmark>> stack{{0, root}};
    for (const json::Value& it : items.items()) {
        int level = std::max(1, static_cast<int>(it["level"].asInt()));
        while (stack.size() > 1 && stack.back().first >= level) stack.pop_back();
        PDBookmark parent = stack.back().second;
        ASText title = utf8ToAsText(it["title"].asString());
        ASInt32 pg = static_cast<ASInt32>(it["pg"].asInt());
        CosID id = static_cast<CosID>(it["id"].asInt());
        std::vector<PageRect> rects = id ? contentRects(id, 1) : std::vector<PageRect>();
        ASFixedRect r{};
        bool hasRect = !rects.empty();
        if (hasRect) {
            r = rects.front().rect;
            pg = rects.front().page;
        }
        PDBookmark b{};
        e = guarded([&] {
            b = PDBookmarkAddNewChild(parent, "");
            PDBookmarkSetTitleASText(b, title);
            PDPage page = PDDocAcquirePage(pd, pg);
            if (!hasRect) {
                PDPageGetCropBox(page, &r);
                r.left = std::min(r.left, r.right);
                r.top = std::max(r.top, r.bottom);
            }
            PDViewDestination dest = PDViewDestCreate(pd, page, ASAtomFromString("XYZ"), &r, 0, pg);
            PDBookmarkSetAction(b, PDActionNewFromDest(pd, dest, pd));
            PDPageRelease(page);
        });
        guarded([&] { ASTextDestroy(title); });
        if (e) { err = errorString(e); return false; }
        stack.push_back({level, b});
    }
    markDirty();
    return true;
}

}  // namespace remediate
