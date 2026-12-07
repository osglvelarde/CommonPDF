#pragma once

#include "PIHeaders.h"
#include "remediate/json.hpp"

#include <cstdint>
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

// Everything the plug-in knows about the front document. Element ids are Cos
// object numbers, which stay stable while the document is open.
class StructTree {
public:
    void attach(AVDoc avDoc);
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

    // Rectangles (user space) of the content owned by an element and its descendants.
    std::vector<PageRect> contentRects(CosID id, size_t limit = 4000);
    // Element owning the smallest marked-content box at a page point, or 0.
    CosID hitTest(ASInt32 page, const ASFixedPoint& pt);

    void clearPageCache() { pageBoxes_.clear(); }

private:
    bool resolve(CosID id, PDSElement& out);
    ASInt32 pageNumberOf(CosObj pageObj);
    const std::vector<McBox>& pageBoxes(ASInt32 page);
    void writeElement(json::Writer& out, PDSElement el, int depth);
    std::string readText(PDSElement el, const char* field);
    std::string fileName();
    std::string mappedType(ASAtom type);
    void markDirty();

    AVDoc avDoc_ = nullptr;
    PDDoc pdDoc_ = nullptr;
    CosDoc cosDoc_ = nullptr;
    PDSTreeRoot root_{};
    bool hasRoot_ = false;
    PDSRoleMap roleMap_{};
    bool hasRoleMap_ = false;
    std::unordered_map<CosID, ASInt32> pageIndex_;
    std::unordered_map<ASInt32, std::vector<McBox>> pageBoxes_;
};

}  // namespace remediate
