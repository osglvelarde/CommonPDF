#pragma once

#include "PIHeaders.h"
#include "remediate/json.hpp"

#include <cstdint>
#include <map>
#include <string>
#include <unordered_map>
#include <vector>

namespace remediate {

struct PageRect {
    ASInt32 page;
    ASFixedRect rect;
};

struct McBox {
    ASInt32 mcid;
    ASFixedRect rect;
    double area;
};

// A page opened for PDFEdit access; closePage() writes it back when `changed`.
struct PageContent {
    ASInt32 number = -1;
    PDPage page = nullptr;
    PDEContent content = nullptr;
    CosObj pageObj{};
    bool changed = false;
};

// Everything needed to put an artifacted tag back where it was.
struct ArtifactUndo {
    struct Mc {
        CosID elem;
        ASInt32 page;
        std::vector<ASInt32> path;
        ASAtom tag;
        CosObj dictCopy;  // indirect holder with the original property list entries
        bool hadDict;
        ASInt32 kidIndex;
    };
    CosID top = 0;
    CosID parent = 0;  // 0 = tree root
    ASInt32 index = 0;
    std::vector<Mc> mcs;
};

// Everything the plug-in knows about the front document. Element ids are Cos
// object numbers, which stay stable while the document is open.
class StructTree {
public:
    void attach(AVDoc avDoc);
    // For documents opened without a window (batch checking).
    void attachPD(PDDoc pdDoc);
    void detach();
    bool attached() const { return pdDoc_ != nullptr; }
    AVDoc avDoc() const { return avDoc_; }
    PDDoc pdDoc() const { return pdDoc_; }

    // Writes the {"type":"doc",...} message.
    std::string exportDocument();
    // Writes the attributes of one element as a JSON object (no children).
    std::string exportNode(CosID id);

    bool setType(CosID id, const std::string& type, std::string& err);
    bool setText(CosID id, const std::string& field, const std::string& utf8, std::string& err);
    // Moves `id` under `parent` (0 = tree root) before sibling `before` (0 = at end).
    bool moveTo(CosID id, CosID parent, CosID before, std::string& err);

    // ---- structure editing (StructEdit.cpp) ----
    bool createElement(const std::string& type, CosID parent, CosID before, const std::vector<CosID>& ids, CosID& outId,
                       std::string& err);
    // Replaces a tag by its children (tags and content).
    bool unwrap(CosID id, std::string& err);
    bool removeEmpty(CosID id, std::string& err);
    // Moves the content of ids[1..] into ids[0] and removes them.
    bool merge(const std::vector<CosID>& ids, std::string& err);
    // Turns the content of the tags into artifacts and removes the tags. Returns an undo token.
    bool artifact(const std::vector<CosID>& ids, const std::string& subtype, int& token, std::string& err);
    bool undoArtifact(int token, std::string& err);
    // Table attributes: Scope, RowSpan, ColSpan, Summary. Empty value removes.
    bool setAttr(CosID id, const std::string& key, const std::string& value, std::string& err);

    // ---- page content (StructEdit.cpp) ----
    // Content on a page that is neither tagged nor an artifact.
    void writeUntagged(json::Writer& out, ASInt32 page);
    // Wraps untagged content in marked content owned by a new tag.
    bool tagContent(ASInt32 page, const std::vector<std::vector<ASInt32>>& paths, const std::string& type, CosID parent,
                    CosID before, CosID& outId, std::string& err);
    bool artifactContent(ASInt32 page, const std::vector<std::vector<ASInt32>>& paths, const std::string& subtype,
                         std::string& err);
    // Text, font size and position of each tag's own content, for bulk rules and templates.
    void writeContentInfo(json::Writer& out, ASInt32 firstPage, ASInt32 lastPage);
    std::vector<PageRect> untaggedRects(ASInt32 page, const std::vector<std::vector<ASInt32>>& paths);

    // ---- document level (DocMeta.cpp) ----
    void writeMeta(json::Writer& out);
    bool setMeta(const json::Value& msg, std::string& err);
    void writeFonts(json::Writer& out);
    bool setRole(const std::string& from, const std::string& to, std::string& err);
    bool setTooltip(const std::string& field, const std::string& value, std::string& err);
    bool setBookmarks(const json::Value& items, std::string& err);

    // Rectangles (user space) of the content owned by an element and its descendants.
    std::vector<PageRect> contentRects(CosID id, size_t limit = 4000);
    // Element owning the smallest marked-content box at a page point, or 0.
    CosID hitTest(ASInt32 page, const ASFixedPoint& pt);

    void clearPageCache() { pageBoxes_.clear(); }

private:
    struct Kid {
        enum Kind { Elem, MC, Obj, Other } kind;
        CosObj obj;
        ASInt32 mcid;
        CosObj page;
        ASInt32 index;
    };

    bool resolve(CosID id, PDSElement& out);
    ASInt32 pageNumberOf(CosObj pageObj);
    const std::vector<McBox>& pageBoxes(ASInt32 page);
    void writeElement(json::Writer& out, PDSElement el, int depth);
    std::string readText(PDSElement el, const char* field);
    void writeTableAttrs(json::Writer& out, PDSElement el);
    std::string fileName();
    std::string mappedType(ASAtom type);
    void markDirty();

    std::string cosText(CosObj s);
    CosObj makeCosText(const std::string& utf8);
    std::vector<Kid> kidsOf(PDSElement el);
    bool parentOf(PDSElement el, PDSElement& parent, bool& isRoot, ASInt32& index);
    ASInt32 indexIn(bool isRoot, PDSElement container, PDSElement target);
    ASInt32 countKids(bool isRoot, PDSElement container);
    ASInt32 insertElemAt(bool isRoot, PDSElement container, PDSElement el, ASInt32 pos);
    ASInt32 removeFromParent(PDSElement el);
    bool openPage(ASInt32 n, PageContent& pc);
    ASInt32 closePage(PageContent& pc);
    PageContent* pageFor(std::map<ASInt32, PageContent>& open, ASInt32 n);
    ASInt32 closeAll(std::map<ASInt32, PageContent>& open);

    AVDoc avDoc_ = nullptr;
    PDDoc pdDoc_ = nullptr;
    CosDoc cosDoc_ = nullptr;
    PDSTreeRoot root_{};
    bool hasRoot_ = false;
    PDSRoleMap roleMap_{};
    bool hasRoleMap_ = false;
    std::unordered_map<CosID, ASInt32> pageIndex_;
    std::unordered_map<ASInt32, std::vector<McBox>> pageBoxes_;
    std::map<int, std::vector<ArtifactUndo>> artifactUndo_;
    int nextToken_ = 1;
};

// Content-tree helpers shared by the edit code (StructEdit.cpp).
bool findMcContainer(PDEContent content, ASInt32 mcid, std::vector<ASInt32>& path, PDEContainer& found, int depth = 0);
PDEElement elementAtPath(PDEContent root, const std::vector<ASInt32>& path, PDEContent* parentOut);
std::string errorString(ASInt32 err);

}  // namespace remediate
