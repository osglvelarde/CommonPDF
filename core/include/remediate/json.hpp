#pragma once

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace remediate::json {

class Value {
public:
    enum class Kind { Null, Bool, Number, String, Array, Object };

    Value() = default;
    static Value boolean(bool b) { Value v; v.kind_ = Kind::Bool; v.bool_ = b; return v; }
    static Value number(double d) { Value v; v.kind_ = Kind::Number; v.num_ = d; return v; }
    static Value string(std::string s) { Value v; v.kind_ = Kind::String; v.str_ = std::move(s); return v; }
    static Value array() { Value v; v.kind_ = Kind::Array; return v; }
    static Value object() { Value v; v.kind_ = Kind::Object; return v; }

    Kind kind() const { return kind_; }
    bool isNull() const { return kind_ == Kind::Null; }
    bool isBool() const { return kind_ == Kind::Bool; }
    bool isString() const { return kind_ == Kind::String; }
    bool isNumber() const { return kind_ == Kind::Number; }
    bool isArray() const { return kind_ == Kind::Array; }
    bool isObject() const { return kind_ == Kind::Object; }

    bool asBool(bool fallback = false) const { return kind_ == Kind::Bool ? bool_ : fallback; }
    double asNumber(double fallback = 0) const { return kind_ == Kind::Number ? num_ : fallback; }
    int64_t asInt(int64_t fallback = 0) const { return kind_ == Kind::Number ? static_cast<int64_t>(num_) : fallback; }
    const std::string& asString() const { static const std::string empty; return kind_ == Kind::String ? str_ : empty; }

    const std::vector<Value>& items() const { return arr_; }
    std::vector<Value>& items() { return arr_; }
    void push(Value v) { arr_.push_back(std::move(v)); }

    bool has(const std::string& key) const { return obj_.count(key) != 0; }
    const Value& operator[](const std::string& key) const;
    void set(const std::string& key, Value v) { obj_[key] = std::move(v); }
    const std::map<std::string, Value>& members() const { return obj_; }

private:
    Kind kind_ = Kind::Null;
    bool bool_ = false;
    double num_ = 0;
    std::string str_;
    std::vector<Value> arr_;
    std::map<std::string, Value> obj_;
};

// Throws std::runtime_error on malformed input.
Value parse(const std::string& text);

void appendEscaped(std::string& out, const std::string& utf8);

// Streaming writer: the tag tree of a large document is written straight into
// one buffer instead of building a Value tree first.
class Writer {
public:
    Writer& beginObject();
    Writer& endObject();
    Writer& beginArray();
    Writer& endArray();
    Writer& key(const std::string& k);
    Writer& value(const std::string& s);
    Writer& value(const char* s) { return value(std::string(s)); }
    Writer& value(int64_t n);
    Writer& value(int n) { return value(static_cast<int64_t>(n)); }
    Writer& value(double d);
    Writer& value(bool b);
    Writer& null();
    Writer& raw(const std::string& json);

    const std::string& str() const { return out_; }
    std::string take() { return std::move(out_); }

private:
    void separator();
    std::string out_;
    std::vector<bool> first_;
    bool afterKey_ = false;
};

}  // namespace remediate::json
