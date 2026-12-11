import { joinPath } from "./native";

/** Installers are accepted only from this repository's GitHub releases. */
const SETUP_URL =
  /^https:\/\/github\.com\/osglvelarde\/CommonPDF\/releases\/download\/v(\d+\.\d+\.\d+)\/CommonPDF-Setup-\1\.exe$/;

export const RELEASE_API = "https://api.github.com/repos/osglvelarde/CommonPDF/releases/latest";

export interface UpdateOffer {
  version: string;
  source: "github" | "shared";
  /** GitHub installer URL. Empty when the installer is a file in the shared folder. */
  url: string;
  /** Full path of an installer already on disk. */
  path: string;
  notes: string;
}

export interface UpdateResult {
  offer: UpdateOffer | null;
  /** Shown when the user checks and nothing is installed. */
  message: string;
}

export function parseVersion(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function versionText(v: string): string {
  return parseVersion(v)?.join(".") ?? v;
}

/** True when `latest` is a newer x.y.z than `current` (a -dev suffix is ignored). */
export function isNewer(current: string, latest: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i];
  return false;
}

export function offerFromRelease(current: string, release: unknown): UpdateOffer | null {
  if (!release || typeof release !== "object") return null;
  const r = release as { tag_name?: string; body?: string; assets?: Array<{ name?: string; browser_download_url?: string }> };
  const version = parseVersion(r.tag_name ?? "");
  if (!version || !isNewer(current, r.tag_name ?? "")) return null;
  const ver = version.join(".");
  const url = (r.assets ?? []).find((a) => a.name === `CommonPDF-Setup-${ver}.exe`)?.browser_download_url ?? "";
  if (!SETUP_URL.test(url)) return null;
  const notes = (r.body ?? "").replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 4).join("\n");
  return { version: ver, source: "github", url, path: "", notes };
}

/** `{ "version": "0.4.0", "file": "CommonPDF-Setup-0.4.0.exe" }` placed in the shared folder. */
export function offerFromShared(current: string, folder: string, json: string): UpdateOffer | null {
  let v: { version?: unknown; file?: unknown };
  try {
    v = JSON.parse(json) as { version?: unknown; file?: unknown };
  } catch {
    return null;
  }
  if (typeof v.version !== "string" || typeof v.file !== "string" || !isNewer(current, v.version)) return null;
  const ver = parseVersion(v.version)!.join(".");
  if (v.file !== `CommonPDF-Setup-${ver}.exe`) return null;
  return { version: ver, source: "shared", url: "", path: joinPath(folder, v.file), notes: "" };
}

function newer(a: UpdateOffer | null, b: UpdateOffer | null): UpdateOffer | null {
  if (!a) return b;
  if (!b) return a;
  return isNewer(a.version, b.version) ? b : a;
}

/**
 * Looks for a newer installer on GitHub and, when a shared folder is set, in
 * `CommonPDF-latest.json` there. A private GitHub repository is not visible from
 * the app; the shared folder is how a team updates while the source stays private.
 */
export async function checkForUpdate(
  current: string,
  sharedFolder: string,
  readText: (path: string) => Promise<string | null>,
  fetchFn: typeof fetch = fetch,
): Promise<UpdateResult> {
  let shared: UpdateOffer | null = null;
  if (sharedFolder) {
    const text = await readText(joinPath(sharedFolder, "CommonPDF-latest.json")).catch(() => null);
    if (text) shared = offerFromShared(current, sharedFolder, text);
  }

  let github: UpdateOffer | null = null;
  let status = 0;
  let reached = false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetchFn(RELEASE_API, { headers: { Accept: "application/vnd.github+json" }, signal: ctrl.signal, cache: "no-store" });
    status = res.status;
    reached = true;
    if (res.ok) github = offerFromRelease(current, await res.json());
  } catch {
    reached = false;
  } finally {
    clearTimeout(timer);
  }

  const offer = newer(shared, github);
  if (offer) return { offer, message: "" };
  const here = versionText(current);
  if (reached && status === 200) return { offer: null, message: `iAccessiblePDF ${here} is up to date.` };
  if (!reached) return { offer: null, message: "Couldn't reach GitHub to check for updates. Try again when this PC is online." };
  if (status === 404)
    return {
      offer: null,
      message:
        "No newer version is visible from this PC. The GitHub repository is private, so releases can't be downloaded from it. Make the repository public, or put CommonPDF-latest.json and the installer in the shared folder (Bulk › Team settings).",
    };
  return { offer: null, message: `Couldn't check GitHub for updates (HTTP ${status}).` };
}
