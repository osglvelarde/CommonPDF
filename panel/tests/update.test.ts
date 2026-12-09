import { describe, expect, it } from "vitest";
import { checkForUpdate, isNewer, offerFromRelease, offerFromShared, parseVersion } from "../src/update";

const release = (tag: string, name: string, url: string) => ({ tag_name: tag, body: "Fixes tables\n", assets: [{ name, browser_download_url: url }] });

describe("versions", () => {
  it("compares dotted versions and ignores a dev suffix", () => {
    expect(parseVersion("v0.3.1")).toEqual([0, 3, 1]);
    expect(isNewer("0.3.0", "0.3.1")).toBe(true);
    expect(isNewer("0.3.1-dev", "0.3.1")).toBe(false);
    expect(isNewer("0.9.0", "0.10.0")).toBe(true);
    expect(isNewer("1.0.0", "0.9.9")).toBe(false);
    expect(isNewer("0.3.1", "0.3.1")).toBe(false);
  });
});

describe("release offers", () => {
  const good = "https://github.com/osglvelarde/CommonPDF/releases/download/v0.4.0/CommonPDF-Setup-0.4.0.exe";

  it("accepts the installer published for this repository", () => {
    const offer = offerFromRelease("0.3.1", release("v0.4.0", "CommonPDF-Setup-0.4.0.exe", good));
    expect(offer).toMatchObject({ version: "0.4.0", source: "github", url: good });
  });

  it("ignores the current version, other files and other addresses", () => {
    expect(offerFromRelease("0.4.0", release("v0.4.0", "CommonPDF-Setup-0.4.0.exe", good))).toBeNull();
    expect(offerFromRelease("0.3.1", release("v0.4.0", "CommonPDF-0.4.0-portable.zip", good.replace("CommonPDF-Setup", "CommonPDF")))).toBeNull();
    expect(offerFromRelease("0.3.1", release("v0.4.0", "CommonPDF-Setup-0.4.0.exe", "https://example.com/CommonPDF-Setup-0.4.0.exe"))).toBeNull();
    expect(offerFromRelease("0.3.1", release("v0.4.0", "CommonPDF-Setup-9.9.9.exe", good.replace("0.4.0", "9.9.9")))).toBeNull();
  });

  it("reads a shared-folder manifest and rejects a path in the file name", () => {
    const offer = offerFromShared("0.3.1", "\\\\server\\share", JSON.stringify({ version: "0.4.2", file: "CommonPDF-Setup-0.4.2.exe" }));
    expect(offer).toMatchObject({ version: "0.4.2", source: "shared", path: "\\\\server\\share\\CommonPDF-Setup-0.4.2.exe", url: "" });
    expect(offerFromShared("0.3.1", "\\\\server\\share", JSON.stringify({ version: "0.4.2", file: "..\\CommonPDF-Setup-0.4.2.exe" }))).toBeNull();
    expect(offerFromShared("0.4.2", "\\\\server\\share", JSON.stringify({ version: "0.4.2", file: "CommonPDF-Setup-0.4.2.exe" }))).toBeNull();
  });
});

describe("checkForUpdate", () => {
  const body = JSON.stringify(release("v0.4.0", "CommonPDF-Setup-0.4.0.exe", "https://github.com/osglvelarde/CommonPDF/releases/download/v0.4.0/CommonPDF-Setup-0.4.0.exe"));

  it("prefers the newer of GitHub and the shared folder", async () => {
    const fetchFn = (async () => new Response(body, { status: 200 })) as typeof fetch;
    const read = async () => JSON.stringify({ version: "0.5.0", file: "CommonPDF-Setup-0.5.0.exe" });
    const r = await checkForUpdate("0.3.1", "\\\\server\\share", read, fetchFn);
    expect(r.offer).toMatchObject({ version: "0.5.0", source: "shared" });
  });

  it("explains a private repository when GitHub hides the release", async () => {
    const fetchFn = (async () => new Response("{}", { status: 404 })) as typeof fetch;
    const r = await checkForUpdate("0.3.1", "", async () => null, fetchFn);
    expect(r.offer).toBeNull();
    expect(r.message).toMatch(/private/i);
  });

  it("reports the current version when nothing newer exists", async () => {
    const fetchFn = (async () => new Response(JSON.stringify(release("v0.3.0", "CommonPDF-Setup-0.3.0.exe", "https://github.com/osglvelarde/CommonPDF/releases/download/v0.3.0/CommonPDF-Setup-0.3.0.exe")), { status: 200 })) as typeof fetch;
    const r = await checkForUpdate("0.3.1", "", async () => null, fetchFn);
    expect(r.message).toMatch(/up to date/);
  });
});
