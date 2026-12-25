import { test } from "node:test";
import assert from "node:assert/strict";
import { isReadable, parseReadFolders, readScopeWarnings, showsFolder, visibleWriteRules } from "./read-scope.js";
import { allowedActions, checkWrite, describeFolders, describeWriteScope, parseWriteFolders, writeScopeWarnings, WRITE_ACTIONS, type WriteAction } from "./write-scope.js";
import { readScopedVault, refuseWrite } from "./vault-readscope.js";
import type { VaultBackend } from "./vault-backend.js";

const readable = (path: string, raw: string) => isReadable(path, parseReadFolders(raw));

/** Both variables wired as in main.ts: the refusal for a write, or null when it is allowed. */
function configure(write: string | undefined, read: string) {
    const readFolders = parseReadFolders(read);
    const writeFolders = visibleWriteRules(parseWriteFolders(write), readFolders);
    const vault = readScopedVault({} as VaultBackend, readFolders);
    return { writeFolders, refuse: (path: string, action: WriteAction) => refuseWrite(vault, path, action, writeFolders) };
}
const writable = (path: string, write: string | undefined, read: string) => configure(write, read).refuse(path, "create") === null;

test("parseReadFolders: unset or empty is unrestricted", () => {
    for (const raw of [undefined, "", "  "]) assert.equal(parseReadFolders(raw), null);
    assert.equal(isReadable("any/where.md", null), true);
});

test("parseReadFolders: refuses what can't be meant, never falling back to 'everything'", () => {
    assert.throws(() => parseReadFolders(","), /lists no folder/);
    assert.throws(() => parseReadFolders("Private:none"), /hides the whole vault.*'\/,Private:none'/);
    assert.throws(() => parseReadFolders("Notes:read"), /READ_FOLDERS: unknown permission 'read' in 'Notes:read'/);
    assert.throws(() => parseReadFolders("Notes:"), /unknown permission ''/);
    assert.throws(() => parseReadFolders("Notes:none+none"), /unknown permission 'none\+none'/);
    assert.throws(() => parseReadFolders(":none"), /READ_FOLDERS: ':none' has no folder/);
    assert.throws(() => parseReadFolders("/,Private:none,private"), /READ_FOLDERS: 'private' is listed more than once/);
    assert.throws(() => parseReadFolders("/,a\\b:none"), /backslash/);
    // Read as a folder named 'Private:none', this would leave Private visible.
    assert.throws(() => parseReadFolders("/,Private:none:none"), /READ_FOLDERS: 'Private:none:none' has a ':' in the folder name/);
});

test("an allowlist hides everything else, including the vault root", () => {
    assert.equal(readable("Homelab/a.md", "Homelab,Projects"), true);
    assert.equal(readable("Homelab/deep/a.md", "Homelab,Projects"), true);
    assert.equal(readable("root.md", "Homelab"), false);
    assert.equal(readable("Homelab.md", "Homelab"), false);
    assert.equal(readable("Homelab-old/a.md", "Homelab"), false);
});

test("':none' hides a folder; the most specific entry wins", () => {
    const raw = "/,Private:none,Private/Shared";
    assert.equal(readable("root.md", raw), true);
    assert.equal(readable("Private/a.md", raw), false);
    assert.equal(readable("Private/Shared/a.md", raw), true);
    assert.equal(readable("Private/Shared-old/a.md", raw), false);
});

test("other spellings of a hidden folder stay hidden", () => {
    const raw = "/,Private:none,Café:none";
    for (const p of ["private/a.md", "PRIVATE/a.md", "Private./a.md", "Private /a.md", "//Private/a.md", "./Private/a.md", "Private\\a.md", "x/../Private/a.md", "Cafe\u0301/a.md"]) {
        assert.equal(readable(p, raw), false, p);
    }
    // A case variant of an allowed folder isn't the folder that was listed.
    assert.equal(readable("homelab/a.md", "Homelab"), false);
});

test("folder lengths are compared as matched, not as written", () => {
    // 'A....' folds to 'a': written longer than 'A/B', but the less specific of the two.
    assert.equal(readable("a/b/x.md", "/,A....,A/B:none"), false);
});

test("a path that isn't a string is hidden", () => {
    let reads = 0;
    const shifty = { toString: () => (reads++ ? "Private/a.md" : "Public/a.md") };
    assert.equal(isReadable(shifty as any, parseReadFolders("Public")), false);
    assert.equal(isReadable(new String("Public/a.md") as any, parseReadFolders("Public")), false);
});

test("WRITE_FOLDERS accepts 'none': readable, never written", () => {
    const scope = parseWriteFolders("/,Archive:none");
    assert.deepEqual([...allowedActions("Archive/a.md", scope)], []);
    assert.equal(allowedActions("Other/a.md", scope).size, 3);
    assert.equal(checkWrite("Archive/a.md", "update", scope), "Write access denied: Archive/ is read-only, so 'Archive/a.md' can't be changed.");
    assert.equal(describeFolders(scope!), "/, Archive/ (read-only)");
    assert.throws(() => parseWriteFolders("Raw:create+none"), /can't be combined/);
    assert.match(writeScopeWarnings(parseWriteFolders("Archive:none"))[0], /no folder is writable/);
    assert.match(writeScopeWarnings(parseWriteFolders("/,none"))[0], /folder named 'none\/'.*'<folder>:none'/);
});

test("hidden means not writable, whether or not WRITE_FOLDERS is set", () => {
    const read = "Homelab,Projects,Homelab/Keys:none";
    for (const write of [undefined, "/", "Homelab"]) {
        assert.equal(writable("Homelab/a.md", write, read), true);
        for (const hidden of ["Homelab/Keys/a.md", "homelab/keys/a.md", "Diary/a.md", "root.md"]) assert.equal(writable(hidden, write, read), false, hidden);
        assert.equal(writable("Projects/a.md", write, read), write !== "Homelab");
    }
});

test("the two variables may spell a folder differently where each allows it", () => {
    assert.equal(writable("projects/a.md", "projects", "/,Projects"), true);
    assert.equal(writable("projects/a.md", "projects:create", "/,Private:none,Projects"), true);
});

test("a WRITE_FOLDERS entry with nothing readable in it stops startup", () => {
    assert.throws(() => configure("Private", "/,Private:none"), /'Private' is writable but hidden by READ_FOLDERS/);
    assert.throws(() => configure("Private/Sub:create", "Homelab"), /hidden by READ_FOLDERS/);
    assert.throws(() => configure("homelab", "Homelab"), /spell the folder the same way/);
    // Partly readable is fine, and so is an entry that grants nothing.
    assert.doesNotThrow(() => configure("Homelab", "Homelab/Docs"));
    assert.doesNotThrow(() => configure("/,Private:none", "/,Private:none"));
});

test("clients are never told the name of a hidden folder", () => {
    for (const [write, read] of [
        [undefined, "/,Secret:none"],
        ["/,Secret:none", "/,Secret:none"],
        ["Homelab:create", "Homelab,Homelab/Secret:none"],
        ["Homelab,Secret:none", "Homelab,Projects,Secret:none"],
    ] as const) {
        const { writeFolders, refuse } = configure(write, read);
        assert.doesNotMatch(describeWriteScope(writeFolders), /secret/i, read);
        for (const path of ["elsewhere.md", "Homelab/a.md", "Other/a.md"]) {
            for (const action of WRITE_ACTIONS) assert.doesNotMatch(refuse(path, action) ?? "", /secret/i);
        }
    }
    assert.equal(configure(undefined, "/,Secret:none").refuse("Secret/a.md", "create"), "Write access denied: 'Secret/a.md' is not in a writable folder.");
    // Where WRITE_FOLDERS refuses anyway, a hidden folder answers like a visible one.
    const { refuse } = configure("Homelab", "/,Secret:none");
    assert.equal(refuse("Secret/a.md", "create")!.replace("Secret", "Projects"), refuse("Projects/a.md", "create"));
});

test("a rule is only left out of the write scope when it covers nothing visible", () => {
    // Dropping Secret:none here would make the visible Secret/Pub writable through '/'.
    assert.equal(writable("Secret/Pub/a.md", "/,Secret:none", "/,Secret:none,Secret/Pub"), false);
});

test("write permissions, folder visibility and hidden rules agree with both variables, over generated configurations", () => {
    const names = ["A", "B", "a"];
    // mulberry32: every bit is usable, unlike the low bits of a power-of-two LCG, which repeat after a few draws.
    let state = 7;
    const pick = (n: number) => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const folder = () => (pick(4) === 0 ? "/" : Array.from({ length: 1 + pick(3) }, () => names[pick(3)]).join("/"));
    const list = (perms: string[]) => Array.from({ length: 1 + pick(4) }, () => folder() + perms[pick(perms.length)]).join(",");
    // Every folder up to four levels: one deeper than the rules, so each rule is tried from inside too.
    const folders = [""];
    for (let from = 0, level = 0; level < 4; level++) {
        const end = folders.length;
        for (; from < end; from++) for (const n of names) folders.push(folders[from] ? `${folders[from]}/${n}` : n);
    }
    const distinct = new Set<string>();
    for (let i = 0; i < 12000; i++) {
        const readRaw = list(["", "", ":none"]);
        const writeRaw = pick(4) === 0 ? undefined : list(["", ":create", ":update+delete", ":none"]);
        let config: ReturnType<typeof configure>, read: ReturnType<typeof parseReadFolders>, write: ReturnType<typeof parseWriteFolders>;
        try {
            read = parseReadFolders(readRaw);
            write = parseWriteFolders(writeRaw);
            config = configure(writeRaw, readRaw);
        } catch { continue; } // A list this test isn't about: duplicates, nothing visible.
        const path = [...Array.from({ length: pick(4) }, () => names[pick(3)]), "n.md"].join("/");
        distinct.add(`${readRaw}|${writeRaw}|${path}`);
        for (const action of WRITE_ACTIONS) {
            const expected = isReadable(path, read) && allowedActions(path, write).has(action);
            assert.equal(config.refuse(path, action) === null, expected, `${action} ${path} READ=${readRaw} WRITE=${writeRaw}`);
        }
        // Against trying every folder below: does showsFolder miss or invent anything?
        const listed = folders[pick(40)];
        const below = folders.some((f) => (listed === "" || f === listed || f.startsWith(listed + "/")) && isReadable(f ? `${f}/x` : "x", read));
        assert.equal(showsFolder(listed, read), below, `showsFolder '${listed}' READ=${readRaw}`);
    }
    assert.ok(distinct.size > 2000, `only ${distinct.size} distinct cases`);
});

test("readScopeWarnings flags a comma where ':' was meant", () => {
    assert.match(readScopeWarnings(parseReadFolders("/,Private,none"))[0], /folder named 'none\/'/);
    assert.deepEqual(readScopeWarnings(parseReadFolders("/,Private:none")), []);
});
