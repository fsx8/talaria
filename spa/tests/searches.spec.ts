import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useSearchesStore } from "../src/stores/searches";
import { createMockBackend } from "../src/api/mock-backend";

/** WP 1.1 (Tier 1): the body-search surface — matches land in bodies only
 *  when the flag is set, and addon warnings ride the envelope honestly. */
describe("search surface — searchBody + warning plumbing (WP 1.1)", () => {
  it("matches body-only terms only when searchBody is set", async () => {
    const backend = createMockBackend();
    // "umgewandelten" lives inside m-101's body — not in subject, preview
    // or any header column the regular word search scans.
    const headers = await backend.searchMessages({ text: "umgewandelten" });
    const bodies = await backend.searchMessages({ text: "umgewandelten", searchBody: true });
    expect(headers.totalMatches).toBe(0);
    expect(bodies.totalMatches).toBe(1);
    expect(bodies.messages[0]?.subject).toContain("Logo refresh");
  });

  it("surfaces a warning for terms under 3 characters via the envelope", async () => {
    const backend = createMockBackend();
    const result = await backend.searchMessages({ text: "xy", searchBody: true });
    expect(result.warning).toBeTruthy();
    expect(result.warning).toMatch(/3 characters/i);
  });

  it("body search respects the unread flag combination", async () => {
    const backend = createMockBackend();
    const unreadAll = await backend.searchMessages({ text: "", unreadOnly: true });
    const unreadBodies = await backend.searchMessages({ text: "die", unreadOnly: true, searchBody: true });
    expect(unreadBodies.messages.every((m) => !m.read)).toBe(true);
    expect(unreadBodies.totalMatches).toBeLessThanOrEqual(unreadAll.totalMatches);
  });
});

describe("search surface — attachment filters (WP 1.2)", () => {
  it("matches by MIME prefix and lists the matched files per row", async () => {
    const backend = createMockBackend();
    const pdfs = await backend.searchMessages({ text: "", attachmentType: "pdf" });
    expect(pdfs.totalMatches).toBeGreaterThan(0);
    for (const row of pdfs.messages) {
      expect(row.matchedAttachments?.length).toBeGreaterThan(0);
      expect(row.matchedAttachments?.every((a) => (a.contentType ?? "").includes("pdf"))).toBe(true);
    }
    const images = await backend.searchMessages({ text: "", attachmentType: "image" });
    // Exactly one seeded image attachment (the demo PNG beside the logo PDF).
    expect(images.totalMatches).toBe(1);
    expect(images.messages[0]?.matchedAttachments?.[0]?.contentType).toBe("image/png");
  });

  it("matches by filename substring", async () => {
    const backend = createMockBackend();
    const hits = await backend.searchMessages({ text: "", attachmentName: "rechnung" });
    expect(hits.totalMatches).toBeGreaterThan(0);
    expect(hits.messages.every((m) => m.matchedAttachments?.every((a) => a.name.toLowerCase().includes("rechnung")))).toBe(true);
  });

  it("attachment filters and body search are mutually exclusive via the store", () => {
    setActivePinia(createPinia());
    return import("../src/stores/mail").then(({ useMailStore }) => {
      const mail = useMailStore();
      mail.searchText = "invoice";
      mail.bodySearch = true;
      mail.toggleAttachmentType("pdf");
      expect(mail.attachmentType).toBe("pdf");
      expect(mail.bodySearch).toBe(false); // dropped with a one-time note
      expect(mail.buildArgs({}).attachmentType).toBe("pdf");
      expect(mail.buildArgs({}).searchBody).toBeUndefined();
    });
  });
});

describe("search surface — tag filter (WP 1.4)", () => {
  it("narrow by a known tag; an unknown tag answers with the known list", async () => {
    const backend = createMockBackend();
    const important = await backend.searchMessages({ text: "", tag: "Important" });
    expect(important.totalMatches).toBeGreaterThan(0);
    expect(important.messages.every((m) => m.tags.includes("Important"))).toBe(true);
    const unknown = await backend.searchMessages({ text: "", tag: "Nonexistent" });
    expect(unknown.totalMatches).toBe(0);
    expect(unknown.warning).toMatch(/known tags/i);
  });
});

describe("search surface — duplicate collapsing (WP 1.6)", () => {
  it("collapses the seeded copies and lists where the others live", async () => {
    const backend = createMockBackend();
    const all = await backend.searchMessages({ text: "Rechnung 24816" });
    // Two copies seeded (Inbox + Archive); the newest survives, carrying
    // the other's folder in dupLocations.
    expect(all.totalMatches).toBe(1);
    const row = all.messages[0]!;
    expect(row.dupLocations?.length).toBe(1);
    expect(row.dupLocations?.[0]).not.toBe(row.folderPath);
  });

  it("scoping to one folder leaves no copies to report", async () => {
    const backend = createMockBackend();
    const all = await backend.searchMessages({ text: "Rechnung 24816" });
    const scoped = await backend.searchMessages({ text: "Rechnung 24816", scopeFolder: all.messages[0]!.folderPath });
    expect(scoped.totalMatches).toBe(1);
    expect(scoped.messages[0]?.dupLocations).toBeUndefined();
  });
});

describe("search surface — group modes (WP 1.5)", () => {
  it("groups by sender with the newest non-draft member", async () => {
    const backend = createMockBackend();
    const result = await backend.searchMessages({ text: "", groupBy: "sender", maxResults: 50 });
    expect(result.groups?.length).toBeGreaterThan(0);
    expect(result.messages).toEqual([]); // group answers carry no message rows
    const mareike = result.groups?.find((g) => g.kind === "sender" && g.label.includes("Mareike"));
    expect(mareike).toBeTruthy();
    // Her newest non-draft is m-101 (the 42-minute-old reply), never a draft.
    expect(mareike?.latestId).toBe("m-101");
    expect(mareike?.latestFolderPath).toBeTruthy();
    expect(mareike!.count).toBeGreaterThanOrEqual(2);
  });

  it("groups by thread across folders", async () => {
    const backend = createMockBackend();
    const result = await backend.searchMessages({ text: "", groupBy: "thread", maxResults: 50 });
    const logo = result.groups?.find((g) => g.kind === "thread" && g.label.includes("Logo refresh"));
    expect(logo).toBeTruthy();
    // The thread spans Inbox, Archive and Sent; drafts never lead it.
    expect(logo!.count).toBeGreaterThanOrEqual(3);
    expect(logo!.latestId).not.toContain("draft");
  });

  it("grouped args omit fields (the addon refuses the combination)", async () => {
    const { searchArgs } = await import("../src/api/real-backend");
    const args = searchArgs({ text: "", groupBy: "thread" });
    expect(args.groupBy).toBe("thread");
    expect(args.fields).toBeUndefined();
  });
});

describe("searches store — saved-search lifecycle (review finding 7)", () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
  });

  it("adds, persists, and survives a fresh store (the rail reads it)", () => {
    const store = useSearchesStore();
    const saved = store.add("Demo Rechnungen", "Rechnung");
    expect(saved).not.toBeNull();
    expect(store.items).toHaveLength(1);

    const fresh = useSearchesStore();
    expect(fresh.items.map((i) => i.name)).toEqual(["Demo Rechnungen"]);
    expect(fresh.items[0]!.query).toBe("Rechnung");
  });

  it("rename-overwrites on the same query instead of duplicating", () => {
    const store = useSearchesStore();
    store.add("First name", "invoice");
    store.add("Second name", "invoice");
    expect(store.items).toHaveLength(1);
    expect(store.items[0]!.name).toBe("Second name");
  });

  it("removal is instant and persisted (the ✕ button / keyboard path)", () => {
    const store = useSearchesStore();
    const saved = store.add("Demo", "demo-query")!;
    store.remove(saved.id);
    expect(store.items).toHaveLength(0);
    expect(useSearchesStore().items).toHaveLength(0);
  });

  it("refuses empty names/queries and caps the list at 30", () => {
    const store = useSearchesStore();
    expect(store.add("", "query")).toBeNull();
    expect(store.add("name", "   ")).toBeNull();
    for (let i = 0; i < 35; i++) store.add(`S${i}`, `q${i}`);
    expect(store.items).toHaveLength(30);
  });

  it("lists newest first (the rail's order)", () => {
    vi.useFakeTimers();
    const store = useSearchesStore();
    vi.setSystemTime(new Date("2026-11-24T10:00:00Z"));
    const a = store.add("A", "a")!;
    vi.setSystemTime(new Date("2026-11-24T10:01:00Z"));
    const b = store.add("B", "b")!;
    vi.useRealTimers();
    expect(store.sorted[0]!.id).toBe(b.id);
    expect(store.sorted[1]!.id).toBe(a.id);
  });
});
