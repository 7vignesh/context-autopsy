import { describe, expect, it } from "vitest";
import { WorkspaceError } from "./errors.js";
import { validateRelativePath } from "./paths.js";

const rejected = [
  ["empty string", ""],
  ["POSIX absolute", "/etc/passwd"],
  ["Windows drive absolute", "C:\\Windows\\system.ini"],
  ["Windows drive absolute with forward slash", "C:/Windows/system.ini"],
  ["Windows drive relative", "C:foo.txt"],
  ["lowercase drive", "d:\\x"],
  ["UNC with backslashes", "\\\\server\\share\\x.txt"],
  ["UNC with forward slashes", "//server/share/x.txt"],
  ["device namespace", "\\\\?\\C:\\x.txt"],
  ["leading parent", "../x.ts"],
  ["nested parent", "src/../../x.ts"],
  ["parent hidden after dot", "src/./../x.ts"],
  ["single dot segment", "src/./x.ts"],
  ["empty segment", "src//x.ts"],
  ["trailing slash", "src/"],
  ["backslash separator", "src\\x.ts"],
  ["mixed separators", "src/..\\x.ts"],
  ["NUL byte", "src/x\0.ts"],
  ["NTFS alternate data stream", "src/x.ts:stream"],
  ["NTFS stream type suffix", "src/x.ts::$DATA"],
  ["8.3 short name", "PROGRA~1/x.ts"],
  ["reserved device name", "src/con"],
  ["reserved device name with extension", "src/NUL.txt"],
  ["reserved device name, mixed case", "src/Com1.ts"],
  ["trailing dot", "src/x.ts."],
  ["space in name", "src/my file.ts"],
  ["trailing space", "src/x.ts "],
  ["non-ASCII", "src/é.ts"],
  ["percent-encoded traversal", "%2e%2e/x.ts"],
  ["glob", "src/*.ts"],
  ["home shortcut", "~/x.ts"],
  ["too long", `${"a".repeat(201)}`],
  ["too deep", "a/b/c/d/e/f/g/h/i.ts"],
] as const;

describe("validateRelativePath", () => {
  it.each(rejected)("rejects %s", (_label, input) => {
    expect(() => validateRelativePath(input)).toThrow(WorkspaceError);
    try {
      validateRelativePath(input);
    } catch (error) {
      expect((error as WorkspaceError).code).toBe("invalid_path");
    }
  });

  it.each([undefined, null, 5, {}, ["a"]])("rejects non-string input %j", (input) => {
    expect(() => validateRelativePath(input)).toThrow(WorkspaceError);
  });

  it("accepts plain relative paths and returns their segments", () => {
    expect(validateRelativePath("src/text.ts")).toEqual(["src", "text.ts"]);
    expect(validateRelativePath("a-b_c/d.e@1+2.json")).toEqual(["a-b_c", "d.e@1+2.json"]);
    expect(validateRelativePath(".")).toEqual([]);
    expect(validateRelativePath(".eslintrc.json")).toEqual([".eslintrc.json"]);
  });

  it("does not echo the offending path in its message", () => {
    try {
      validateRelativePath("C:\\Users\\someone\\secret.txt");
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain("someone");
    }
  });
});
